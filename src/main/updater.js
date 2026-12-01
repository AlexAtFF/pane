'use strict';
// Updates. A few seconds after start-up (and every 12 hours while running) Pane asks GitHub for
// the newest release of UPDATE_REPO. If it is newer than this copy, every window gets an Update
// button (top right, hover UI). Clicking it:
//   1. downloads the release's Pane-<version>-windows.zip to %TEMP%\pane-update\<version>\
//   2. unpacks it there (Windows' own tar.exe) and checks Pane.exe is inside
//   3. writes swap.ps1 and starts it hidden and detached (through wscript.exe, see install()),
//      then quits Pane
//   4. swap.ps1 waits for Pane to exit, copies the new program files over the folder this copy
//      runs from (resources/ and extension/ are mirrored so removed files go), and starts Pane
//      again with the videos that were open (see reopenArgs).
// Only the program folder changes. User data lives in %APPDATA%\Pane and is never touched
// (see store.js). If anything fails before the quit, Pane keeps running and says so; swap.ps1
// relaunches Pane whatever happens and logs to %TEMP%\pane-update\update.log.
//
// Only an installed (packaged) copy checks. For testing from source:
//   PANE_UPDATE_FROM=0.4.0     pretend to be this version (turns checking on)
//   PANE_UPDATE_TARGET=<dir>   the program folder to update (required when not packaged)

const { app, net } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const UPDATE_REPO = 'AlexAtFF/pane';
const API = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
const ASSET = /^Pane-[\d.]+-windows\.zip$/i;
const FIRST_CHECK_MS = 4000;
const RECHECK_MS = 12 * 3600 * 1000;
const WORK = path.join(os.tmpdir(), 'pane-update');

const current = () => process.env.PANE_UPDATE_FROM || app.getVersion();
const targetDir = () => process.env.PANE_UPDATE_TARGET || (app.isPackaged ? path.dirname(process.execPath) : null);
const enabled = () => !!targetDir() && (app.isPackaged || !!process.env.PANE_UPDATE_FROM);

/** 1 if a is newer than b, -1 if older, 0 if equal ("0.10.0" > "0.9.3"). */
function compare(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// status: 'none' | 'available' | 'downloading' | 'installing'
let state = { status: 'none' };
let release = null; // { version, url, size, page }
let listeners = [];
let timer = null;

function set(next) {
  state = next;
  for (const fn of listeners) fn(view());
}

/** What the UI sees. */
function view() {
  return { ...state };
}

let lastError = null; // why the last check failed (shown by "Check for updates"), or null

async function check() {
  if (!enabled() || state.status === 'downloading' || state.status === 'installing') return view();
  lastError = null;
  try {
    const res = await net.fetch(API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Pane-updater' }, cache: 'no-store' });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const data = await res.json();
    const version = String(data.tag_name || '').replace(/^v/i, '');
    const asset = (data.assets || []).find((a) => ASSET.test(a.name || ''));
    if (data.draft || data.prerelease || !version || !asset || compare(version, current()) <= 0) {
      release = null;
      if (state.status === 'available') set({ status: 'none' });
      return view();
    }
    const url = String(asset.browser_download_url || '');
    if (!/^https:\/\/github\.com\//i.test(url)) throw new Error('Unexpected download address');
    release = { version, url, size: Number(asset.size) || 0, page: String(data.html_url || '') };
    if (state.status !== 'available' || state.version !== version) set({ status: 'available', version, from: current() });
  } catch (err) {
    lastError = err.message || 'the check failed';
    console.warn('[update] check failed:', err.message);
  }
  return view();
}

/** "Check for updates" (right-click menu): check now and say what came of it. */
async function checkNow() {
  if (!enabled()) return { text: 'Updates are checked by the installed Pane only', kind: 'info' };
  const v = await check();
  if (lastError) return { text: "Couldn't reach GitHub to check for updates", kind: 'error' };
  if (v.status === 'available') return { text: `Pane ${v.version} is out: click Update at the top right`, kind: 'info' };
  if (v.status === 'downloading' || v.status === 'installing') return { text: 'The update is already being installed', kind: 'info' };
  return { text: `Pane is up to date (${current()})`, kind: 'info' };
}

function start(onChange) {
  if (onChange) listeners.push(onChange);
  if (!enabled()) return;
  cleanOld();
  setTimeout(check, FIRST_CHECK_MS);
  timer = setInterval(check, RECHECK_MS);
  timer.unref?.();
}

/** Leftovers from an earlier update (the log stays, for when something went wrong). */
function cleanOld() {
  try {
    for (const name of fs.readdirSync(WORK)) {
      if (name !== 'update.log') fs.rmSync(path.join(WORK, name), { recursive: true, force: true });
    }
  } catch {}
}

async function download(url, file, size, onProgress) {
  const res = await net.fetch(url, { headers: { 'User-Agent': 'Pane-updater' }, cache: 'no-store' });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || size;
  const out = fs.createWriteStream(file);
  let got = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
      if (total) onProgress(got / total);
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  if (size && got !== size) throw new Error('The download was incomplete');
}

function unzip(zip, dir) {
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return new Promise((resolve, reject) => {
    execFile(tar, ['-xf', zip, '-C', dir], { windowsHide: true }, (err) => {
      if (!err) return resolve();
      // Older Windows without tar.exe: PowerShell can do it too.
      const ps = `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dir.replace(/'/g, "''")}' -Force`;
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true }, (err2) => (err2 ? reject(new Error('Could not unpack the update')) : resolve()));
    });
  });
}

function canWrite(dir) {
  const probe = path.join(dir, `.pane-write-test-${process.pid}`);
  try {
    fs.writeFileSync(probe, '');
    fs.rmSync(probe);
    return true;
  } catch {
    return false;
  }
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

function swapScript({ src, target, work, args }) {
  const log = path.join(WORK, 'update.log');
  return `$ErrorActionPreference = 'Continue'
$log = ${q(log)}
function Log($m) { Add-Content -LiteralPath $log -Value ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $m) }
$src = ${q(src)}
$target = ${q(target)}
$exe = Join-Path $target 'Pane.exe'
Log "update to ${release.version}: waiting for Pane (pid ${process.pid}) to close"
Wait-Process -Id ${process.pid} -Timeout 30 -ErrorAction SilentlyContinue
function Running { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($target + '\\', [StringComparison]::OrdinalIgnoreCase) }) }
$deadline = (Get-Date).AddSeconds(20)
while ((Running).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
if ((Running).Count -gt 0) { Log 'still running, ending it'; Running | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1 }
$ok = $true
robocopy $src $target /E /XD (Join-Path $src 'resources') (Join-Path $src 'extension') /XF 'READ ME.txt' /R:5 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { $ok = $false; Log "copy failed ($LASTEXITCODE)" }
foreach ($sub in 'resources', 'extension') {
  if (Test-Path -LiteralPath (Join-Path $src $sub)) {
    robocopy (Join-Path $src $sub) (Join-Path $target $sub) /MIR /R:5 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { $ok = $false; Log "copy of $sub failed ($LASTEXITCODE)" }
  }
}
if ($ok) { Log 'updated' } else { Log 'FAILED' }
${args.length ? `Start-Process -FilePath $exe -WorkingDirectory $target -ArgumentList @(${args.map(q).join(', ')})` : 'Start-Process -FilePath $exe -WorkingDirectory $target'}
Remove-Item -LiteralPath ${q(work)} -Recurse -Force -ErrorAction SilentlyContinue
`;
}

/**
 * Download, unpack and hand over to swap.ps1. `reopen` = links to open again afterwards.
 * `quit` is called once the swap script is running.
 */
async function install({ reopen = [], quit }) {
  if (state.status !== 'available' || !release) return view();
  const target = targetDir();
  const version = release.version;
  if (!canWrite(target)) {
    set({ status: 'available', version, from: current(), error: "Pane can't write to its own folder; download the update from GitHub instead", page: release.page });
    return view();
  }
  try {
    set({ status: 'downloading', version, progress: 0 });
    const work = path.join(WORK, version);
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    const zip = path.join(work, 'Pane.zip');
    let last = 0;
    await download(release.url, zip, release.size, (p) => {
      if (p - last >= 0.01 || p >= 1) {
        last = p;
        set({ status: 'downloading', version, progress: Math.min(1, p) });
      }
    });
    set({ status: 'installing', version });
    const unpacked = path.join(work, 'unpacked');
    fs.mkdirSync(unpacked);
    await unzip(zip, unpacked);
    const src = path.join(unpacked, 'Pane');
    if (!fs.existsSync(path.join(src, 'Pane.exe')) || !fs.existsSync(path.join(src, 'resources'))) throw new Error('The download is not a Pane build');
    fs.rmSync(zip, { force: true });
    const script = path.join(work, 'swap.ps1');
    fs.writeFileSync(script, `\ufeff${swapScript({ src, target, work, args: reopen })}`, 'utf8');
    // PowerShell started fully detached (no console) exits without running anything, and a
    // child that isn't detached dies with Pane. wscript.exe needs no console: it outlives Pane
    // and starts PowerShell hidden. (UTF-16 so any user-folder name survives.)
    const launcher = path.join(work, 'swap.vbs');
    const command = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${script}"`;
    fs.writeFileSync(launcher, `\ufeffCreateObject("WScript.Shell").Run "${command.replace(/"/g, '""')}", 0, False\r\n`, 'utf16le');
    const child = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe'), ['//B', '//NoLogo', launcher], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', (err) => console.warn('[update] could not start the installer:', err.message));
    child.unref();
    if (quit) setTimeout(quit, 300);
  } catch (err) {
    console.warn('[update] install failed:', err.message);
    set({ status: 'available', version, from: current(), error: err.message || 'The update failed', page: release.page });
  }
  return view();
}

module.exports = { start, check, checkNow, install, view, compare, enabled, WORK };
