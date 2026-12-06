/*
 * Where things go in a recording frame, in layout units: the frame is drawn
 * 720 units tall (and about 1280 wide), then scaled to the chosen resolution.
 * In the grid, the bottom 54 units hold the meeting title and clock.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const MARGIN = 16;
const GAP = 12;
const FOOTER = 54;
/** Width of the column of small camera tiles beside a shared screen. */
export const STRIP_WIDTH = 240;

/** Everyone in an even grid: used when nobody is sharing a screen. */
export function gridLayout(width: number, height: number, count: number): Rect[] {
  const cols = count <= 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols) || 1;
  const w = (width - MARGIN * 2 - (cols - 1) * GAP) / cols;
  const h = (height - MARGIN - FOOTER - (rows - 1) * GAP) / rows;
  return Array.from({ length: count }, (_, i) => ({
    x: MARGIN + (i % cols) * (w + GAP),
    y: MARGIN + Math.floor(i / cols) * (h + GAP),
    w,
    h,
  }));
}

/**
 * A call's presentation view: the shared screen in the large area on the
 * left, never covered, and a column of small 16:9 camera tiles on the right
 * (the presenter first, then anyone speaking), centred vertically. Tiles
 * shrink only when too many to fit.
 */
export function presenterLayout(width: number, height: number, tileCount: number) {
  const areaHeight = height - MARGIN - FOOTER;
  const screen: Rect = {
    x: MARGIN,
    y: MARGIN,
    w: width - MARGIN * 3 - STRIP_WIDTH,
    h: areaHeight,
  };
  const count = Math.max(1, tileCount);
  const tileH = Math.min(
    (STRIP_WIDTH * 9) / 16,
    (areaHeight - (count - 1) * GAP) / count,
  );
  const tileW = (tileH * 16) / 9;
  const stackHeight = count * tileH + (count - 1) * GAP;
  const top = MARGIN + (areaHeight - stackHeight) / 2;
  const left = width - MARGIN - STRIP_WIDTH + (STRIP_WIDTH - tileW) / 2;
  const tiles: Rect[] = Array.from({ length: tileCount }, (_, i) => ({
    x: left,
    y: top + i * (tileH + GAP),
    w: tileW,
    h: tileH,
  }));
  return { screen, tiles };
}

/** Fits a source of the given size inside a box without cropping. */
export function containIn(box: Rect, sourceWidth: number, sourceHeight: number): Rect {
  const scale = Math.min(box.w / sourceWidth, box.h / sourceHeight);
  const w = sourceWidth * scale,
    h = sourceHeight * scale;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}
