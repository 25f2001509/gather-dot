import { describe, expect, it } from "vitest";
import {
  STRIP_WIDTH,
  containIn,
  gridLayout,
  presenterLayout,
  type Rect,
} from "../src/lib/recordingLayout";

const W = 1280,
  H = 720;
const area = (r: Rect) => r.w * r.h;
const inside = (r: Rect) =>
  r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H - 54;
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("recording layout without a shared screen", () => {
  it("keeps the original grid", () => {
    expect(gridLayout(W, H, 1)).toEqual([{ x: 16, y: 16, w: 1248, h: 650 }]);
    const six = gridLayout(W, H, 6);
    expect(six).toHaveLength(6);
    six.forEach((tile) => expect(inside(tile)).toBe(true));
  });
});

describe("recording layout while someone presents", () => {
  it("gives the screen most of the frame and far more room than any tile", () => {
    const { screen, tiles } = presenterLayout(W, H, 1);
    const shown = containIn(screen, 1920, 1080);
    expect(area(shown) / (W * H)).toBeGreaterThan(0.58);
    expect(area(shown)).toBeGreaterThan(area(tiles[0]) * 15);
  });

  it("never covers the screen: small tiles sit in a column beside it", () => {
    for (let count = 1; count <= 6; count++) {
      const { screen, tiles } = presenterLayout(W, H, count);
      expect(tiles).toHaveLength(count);
      expect(inside(screen)).toBe(true);
      for (const tile of tiles) {
        expect(inside(tile)).toBe(true);
        expect(overlaps(tile, screen)).toBe(false);
        expect(tile.x).toBeGreaterThanOrEqual(W - 16 - STRIP_WIDTH);
        expect(tile.w).toBeLessThanOrEqual(STRIP_WIDTH);
        expect(tile.w / tile.h).toBeCloseTo(16 / 9);
      }
      for (let i = 1; i < tiles.length; i++)
        expect(overlaps(tiles[i - 1], tiles[i])).toBe(false);
    }
  });

  it("keeps tiles full size until too many to fit, centred vertically", () => {
    expect(presenterLayout(W, H, 4).tiles[0].w).toBe(STRIP_WIDTH);
    const six = presenterLayout(W, H, 6).tiles;
    expect(six[0].w).toBeLessThan(STRIP_WIDTH);
    expect(six[0].y - 16).toBeCloseTo(16 + 650 - (six[5].y + six[5].h));
  });
});

describe("fitting a screen into a box", () => {
  it("letterboxes without cropping", () => {
    const fit = containIn({ x: 0, y: 0, w: 1000, h: 1000 }, 1920, 1080);
    expect(fit.x).toBeCloseTo(0);
    expect(fit.y).toBeCloseTo(218.75);
    expect(fit.w).toBeCloseTo(1000);
    expect(fit.h).toBeCloseTo(562.5);
  });
});
