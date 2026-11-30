'use strict';
// Keeps a pinned window smooth while something heavy (a game) has the PC.
//
// A pinned Pane is usually sitting on top of the thing that is using the whole machine, and
// by default Windows hands that thing the CPU and the graphics card first. So while any
// window is pinned, every Pane process:
//   - runs at a higher CPU priority (setting `pinnedPriority`: 'high', 'above-normal', 'normal'),
//   - has its graphics work scheduled ahead of ordinary apps (the GPU process), and
//   - is marked as not to be slowed down as a "background" app (Windows 11 efficiency mode).
// With nothing pinned everything goes back to how it was. 'normal' turns all of this off.
//
// Chromium starts new processes as windows open and resets priorities now and then, so while
// the boost is on it is re-applied every few seconds (a handful of system calls).

const { app } = require('electron');
const os = require('os');
const config = require('./config');

const CPU = {
  high: os.constants.priority.PRIORITY_HIGH,
  'above-normal': os.constants.priority.PRIORITY_ABOVE_NORMAL,
};
// Windows' graphics scheduler classes: 2 normal, 3 above normal, 4 high. (5, realtime, needs admin rights.)
const GPU = { high: 4, 'above-normal': 3 };
const GPU_NORMAL = 2;

let native = null;
if (process.platform === 'win32') {
  try {
    const koffi = require('koffi');
    const kernel32 = koffi.load('kernel32.dll');
    const gdi32 = koffi.load('gdi32.dll');
    native = {
      OpenProcess: kernel32.func('uintptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
      CloseHandle: kernel32.func('int __stdcall CloseHandle(uintptr_t handle)'),
      SetProcessInformation: kernel32.func('int __stdcall SetProcessInformation(uintptr_t handle, int kind, const uint32_t *info, uint32_t size)'),
      SetGpuClass: gdi32.func('int32_t __stdcall D3DKMTSetProcessSchedulingPriorityClass(uintptr_t handle, int priority)'),
      GetGpuClass: gdi32.func('int32_t __stdcall D3DKMTGetProcessSchedulingPriorityClass(uintptr_t handle, _Out_ int *priority)'),
    };
  } catch (err) {
    console.warn('[priority] Windows helpers unavailable; CPU priority only:', err.message);
  }
}

const PROCESS_SET_INFORMATION = 0x0200;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const POWER_THROTTLING = 4; // ProcessPowerThrottling
const EXECUTION_SPEED = 0x1;

/** Run fn with a handle on another process; null if the process can't be opened. */
function withProcess(pid, fn) {
  if (!native) return null;
  const handle = native.OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return null;
  try {
    return fn(handle);
  } catch {
    return null;
  } finally {
    native.CloseHandle(handle);
  }
}

function gpuClass(pid) {
  return withProcess(pid, (handle) => {
    const out = [0];
    return native.GetGpuClass(handle, out) === 0 ? out[0] : null;
  });
}

const setGpuClass = (pid, value) => withProcess(pid, (handle) => native.SetGpuClass(handle, value) === 0);

/** on: never treat this process as a background app; off: let Windows decide again. */
const setFullSpeed = (pid, on) =>
  withProcess(pid, (handle) => native.SetProcessInformation(handle, POWER_THROTTLING, [1, on ? EXECUTION_SPEED : 0, 0], 12) !== 0);

const before = new Map(); // pid -> { cpu, gpu } as they were before the boost
let level = null; // 'high' | 'above-normal' while boosted
let timer = null;

function apply() {
  const alive = new Set();
  for (const proc of app.getAppMetrics()) {
    const pid = proc.pid;
    alive.add(pid);
    const isGpu = proc.type === 'GPU';
    if (!before.has(pid)) {
      let cpu = 0;
      try {
        cpu = os.getPriority(pid);
      } catch {}
      before.set(pid, { cpu, gpu: isGpu ? gpuClass(pid) : null });
    }
    try {
      // Only ever raise: a process that already runs above the wanted level is left alone.
      if (os.getPriority(pid) > CPU[level]) os.setPriority(pid, CPU[level]);
    } catch {}
    setFullSpeed(pid, true);
    if (isGpu) setGpuClass(pid, GPU[level]);
  }
  for (const pid of before.keys()) if (!alive.has(pid)) before.delete(pid);
}

function restore() {
  const alive = new Set(app.getAppMetrics().map((proc) => proc.pid));
  for (const [pid, was] of before) {
    if (!alive.has(pid)) continue;
    try {
      os.setPriority(pid, was.cpu);
    } catch {}
    setFullSpeed(pid, false);
    if (was.gpu !== null) setGpuClass(pid, was.gpu);
  }
  before.clear();
}

/** Call whenever a window is pinned, unpinned or closed, and when the settings change. */
function set(anyPinned) {
  const wanted = config.get().pinnedPriority;
  const next = anyPinned && Object.prototype.hasOwnProperty.call(CPU, wanted) ? wanted : null;
  if (next === level) return;
  if (level) restore(); // also covers a change of level: start again from the original values
  level = next;
  clearInterval(timer);
  timer = null;
  if (!level) return;
  apply();
  timer = setInterval(apply, 4000);
}

/** For the probes: what every Pane process is running at right now. */
function report() {
  return app.getAppMetrics().map((proc) => {
    let cpu = null;
    try {
      cpu = os.getPriority(proc.pid);
    } catch {}
    return { type: proc.type, cpu, gpu: proc.type === 'GPU' ? gpuClass(proc.pid) : undefined };
  });
}

module.exports = { set, report, boosted: () => level };
