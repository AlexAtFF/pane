'use strict';
// Magnets between Pane windows. Pure geometry, used by player-window.js:
//   - moving a window (will-move): an edge that comes within SNAP pixels of another Pane
//     window's opposite edge jumps to touch it, and once two windows touch side by side their
//     tops (or bottoms) line up when they are close; the same for windows stacked up and down.
//   - resizing a window that touches another: its height (side by side) or width (stacked)
//     snaps to the neighbour's when within SIZE_SNAP, lined up with it, so two windows become
//     exactly the same size; and the side that touches the neighbour stays stuck to it.
// Rectangles are { x, y, width, height } in screen DIPs (BaseWindow.getBounds()).

const SNAP = 16;
const SIZE_SNAP = 28;
// Pulling a stuck window away (player-window.js will-move): within HOLD pixels of where it was
// nothing moves; between HOLD and BREAK it comes away slowly (more the further you pull);
// at BREAK it lets go and jumps to the mouse.
const HOLD = 22;
const BREAK = 90;

const right = (r) => r.x + r.width;
const bottom = (r) => r.y + r.height;
const overlapY = (a, b) => Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
const overlapX = (a, b) => Math.min(right(a), right(b)) - Math.max(a.x, b.x);

/** Where a window being moved to `b` should go instead: { x, y } (unchanged if nothing is near). */
function snapMove(b, others) {
  let { x, y } = b;
  let bestX = SNAP + 1;
  let bestY = SNAP + 1;
  const tryX = (target, d) => {
    if (Math.abs(d) < bestX) {
      bestX = Math.abs(d);
      x = target;
    }
  };
  const tryY = (target, d) => {
    if (Math.abs(d) < bestY) {
      bestY = Math.abs(d);
      y = target;
    }
  };
  for (const r of others) {
    // side by side (they must be level with each other, or nearly)
    if (overlapY(b, r) > -SNAP) {
      tryX(right(r), b.x - right(r)); // my left edge to its right edge
      tryX(r.x - b.width, right(b) - r.x); // my right edge to its left edge
    }
    // stacked
    if (overlapX(b, r) > -SNAP) {
      tryY(bottom(r), b.y - bottom(r));
      tryY(r.y - b.height, bottom(b) - r.y);
    }
  }
  // Touching now? Line up with that window: tops/bottoms when side by side, left/right edges
  // when stacked.
  for (const r of others) {
    const sideBySide = (x === right(r) || x + b.width === r.x) && overlapY({ ...b, x, y }, r) > 0;
    const stacked = (y === bottom(r) || y + b.height === r.y) && overlapX({ ...b, x, y }, r) > 0;
    if (sideBySide) {
      if (Math.abs(y - r.y) <= SNAP) y = r.y;
      else if (Math.abs(y + b.height - bottom(r)) <= SNAP) y = bottom(r) - b.height;
    }
    if (stacked) {
      if (Math.abs(x - r.x) <= SNAP) x = r.x;
      else if (Math.abs(x + b.width - right(r)) <= SNAP) x = right(r) - b.width;
    }
  }
  return { x, y };
}

/**
 * Resizing: `next` is the size/place the normal resize maths chose (video shape kept), `from`
 * the window when the drag began, `edge` the edge or corner dragged. `widthFor(h)` / `heightFor(w)`
 * give the window size that keeps the video's shape. Returns the bounds to use.
 */
function snapResize(next, from, edge, others, widthFor, heightFor) {
  let b = { ...next };
  for (const r of others) {
    // Was this window touching r when the drag began? Then that side stays stuck to it.
    const leftOfR = Math.abs(right(from) - r.x) <= 2 && overlapY(from, r) > 0;
    const rightOfR = Math.abs(from.x - right(r)) <= 2 && overlapY(from, r) > 0;
    const aboveR = Math.abs(bottom(from) - r.y) <= 2 && overlapX(from, r) > 0;
    const belowR = Math.abs(from.y - bottom(r)) <= 2 && overlapX(from, r) > 0;
    if (rightOfR && !edge.includes('left')) b.x = right(r);
    if (leftOfR && !edge.includes('right')) b.x = r.x - b.width;
    if (belowR && !edge.includes('top')) b.y = bottom(r);
    if (aboveR && !edge.includes('bottom')) b.y = r.y - b.height;

    // Same size as the neighbour when close to it.
    const besideNow = (Math.abs(b.x - right(r)) <= SNAP || Math.abs(right(b) - r.x) <= SNAP) && overlapY(b, r) > 0;
    const stackedNow = (Math.abs(b.y - bottom(r)) <= SNAP || Math.abs(bottom(b) - r.y) <= SNAP) && overlapX(b, r) > 0;
    if (besideNow && Math.abs(b.height - r.height) <= SIZE_SNAP) {
      const width = widthFor(r.height);
      const isRight = Math.abs(b.x - right(r)) <= SNAP;
      b = { x: isRight ? right(r) : r.x - width, y: r.y, width, height: r.height };
      return b;
    }
    if (stackedNow && Math.abs(b.width - r.width) <= SIZE_SNAP) {
      const height = heightFor(r.width);
      const isBelow = Math.abs(b.y - bottom(r)) <= SNAP;
      b = { x: r.x, y: isBelow ? bottom(r) : r.y - height, width: r.width, height };
      return b;
    }
  }
  return b;
}

/**
 * Is `b` touching `r`, and on which side of it? 'right' = b is to the right of r, and so on;
 * null if they don't touch. `slack` = how many pixels apart still counts as touching.
 */
function touching(b, r, slack = 1) {
  if (Math.abs(b.x - right(r)) <= slack && overlapY(b, r) > 0) return 'right';
  if (Math.abs(right(b) - r.x) <= slack && overlapY(b, r) > 0) return 'left';
  if (Math.abs(b.y - bottom(r)) <= slack && overlapX(b, r) > 0) return 'below';
  if (Math.abs(bottom(b) - r.y) <= slack && overlapX(b, r) > 0) return 'above';
  return null;
}

module.exports = { snapMove, snapResize, touching, SNAP, SIZE_SNAP, HOLD, BREAK };
