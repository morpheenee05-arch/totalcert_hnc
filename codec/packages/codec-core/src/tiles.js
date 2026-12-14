/**
 * Dirty-rectangle detection over raw RGBA frames, split into a fixed tile grid.
 */

/**
 * @typedef {Object} RawFrame
 * @property {Buffer|Uint8Array} data RGBA, tightly packed
 * @property {number} width
 * @property {number} height
 */

/**
 * Compare two same-size RGBA frames tile by tile.
 * Returns the list of changed tile rects plus the share of changed tiles.
 *
 * @param {RawFrame} prev
 * @param {RawFrame} curr
 * @param {number} tileSize
 * @returns {{tiles: Array<{x:number,y:number,w:number,h:number}>, changedRatio:number}}
 */
export function diffTiles(prev, curr, tileSize) {
  if (prev.width !== curr.width || prev.height !== curr.height) {
    const tiles = [];
    for (let y = 0; y < curr.height; y += tileSize) {
      for (let x = 0; x < curr.width; x += tileSize) {
        tiles.push({ x, y, w: Math.min(tileSize, curr.width - x), h: Math.min(tileSize, curr.height - y) });
      }
    }
    return { tiles, changedRatio: 1 };
  }

  const { width, height } = curr;
  const a = prev.data;
  const b = curr.data;
  const stride = width * 4;
  const tiles = [];
  let total = 0;

  for (let ty = 0; ty < height; ty += tileSize) {
    const h = Math.min(tileSize, height - ty);
    for (let tx = 0; tx < width; tx += tileSize) {
      const w = Math.min(tileSize, width - tx);
      total++;
      if (!tileEquals(a, b, stride, tx * 4, ty, w, h)) {
        tiles.push({ x: tx, y: ty, w, h });
      }
    }
  }
  return { tiles, changedRatio: total === 0 ? 0 : tiles.length / total };
}

function tileEquals(a, b, stride, xBytes, y, w, h) {
  const wBytes = w * 4;
  for (let row = 0; row < h; row++) {
    const off = (y + row) * stride + xBytes;
    for (let i = 0; i < wBytes; i++) {
      if (a[off + i] !== b[off + i]) return false;
    }
  }
  return true;
}

/**
 * FNV-1a 32-bit over the whole frame (word-wise) — for idle detection.
 * Every byte participates: a matching hash really means "unchanged".
 */
export function frameHash(frame) {
  const d = frame.data;
  let h = 0x811c9dc5;
  const words = d.length >> 2;
  for (let i = 0; i < words; i++) {
    const o = i * 4;
    h ^= d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24);
    h = Math.imul(h, 0x01000193);
  }
  for (let o = words * 4; o < d.length; o++) {
    h ^= d[o];
    h = Math.imul(h, 0x01000193);
  }
  return (h ^ d.length) >>> 0;
}
