import sharp from 'sharp';
import { diffTiles, frameHash } from './tiles.js';
import { VideoCodec, VideoFlags, encodeTiles } from '@rdk/protocol';

/**
 * JPEG encoder with dirty-tile diffs.
 *
 * Output packets alternate between:
 *  - codec Jpeg      + FullFrame|Keyframe : whole frame as one JPEG
 *  - codec JpegTiles                       : only changed tiles, each a JPEG
 *
 * A full frame is emitted on the first frame, on request, periodically
 * (fullFrameEvery), and when more than `fullFrameThreshold` of tiles changed
 * (a full JPEG is cheaper than hundreds of small ones).
 */
export class JpegTileEncoder {
  /**
   * @param {object} opts
   * @param {number} [opts.tileSize]      tile edge, px (64–128 works best)
   * @param {number} [opts.quality]       JPEG quality 1..100
   * @param {number} [opts.maxWidth]      downscale longer side to this
   * @param {number} [opts.fullFrameEvery] force a full frame every N encoded frames
   * @param {number} [opts.fullFrameThreshold] ratio of changed tiles that triggers a full frame
   * @param {boolean} [opts.skipIdentical] hash frames, emit nothing when unchanged
   */
  constructor(opts = {}) {
    this.tileSize = opts.tileSize ?? 128;
    this.quality = opts.quality ?? 70;
    this.maxWidth = opts.maxWidth ?? 1440;
    this.fullFrameEvery = opts.fullFrameEvery ?? 120;
    this.fullFrameThreshold = opts.fullFrameThreshold ?? 0.6;
    this.skipIdentical = opts.skipIdentical ?? true;

    /** @type {{data:Buffer,width:number,height:number}|null} */
    this.prev = null;
    this.prevHash = 0;
    this.framesSinceFull = 0;
  }

  setQuality(q) {
    this.quality = Math.max(1, Math.min(100, q | 0));
  }

  /** Forget the reference frame; the next encode() emits a full frame. */
  reset() {
    this.prev = null;
    this.prevHash = 0;
  }

  /**
   * @param {{data:Buffer|Uint8Array, width:number, height:number}} frame raw RGBA
   * @param {{forceFull?:boolean}} [hints]
   * @returns {Promise<{meta:object, packets:Array<{codec:number, flags:number, payload:Buffer}>, skipped:boolean}>}
   */
  async encode(frame, hints = {}) {
    const scaled = await this._scale(frame);

    // a forced full frame must never be swallowed by the idle-hash shortcut
    if (this.skipIdentical && !hints.forceFull) {
      const h = frameHash(scaled);
      if (this.prev && h === this.prevHash) {
        return { meta: this.meta(scaled), packets: [], skipped: true };
      }
      this.prevHash = h;
    } else if (this.skipIdentical) {
      this.prevHash = frameHash(scaled);
    }

    const needFull =
      hints.forceFull ||
      !this.prev ||
      this.framesSinceFull >= this.fullFrameEvery;

    let changed = null;
    if (!needFull) {
      changed = diffTiles(this.prev, scaled, this.tileSize);
    }

    let packets;
    if (needFull || changed.changedRatio > this.fullFrameThreshold || changed.tiles.length === 0) {
      if (!needFull && changed.tiles.length === 0) {
        // identical content with a different hash sample — nothing to send
        this.prev = scaled;
        return { meta: this.meta(scaled), packets: [], skipped: true };
      }
      const jpeg = await encodeJpeg(scaled, this.quality);
      packets = [{
        codec: VideoCodec.Jpeg,
        flags: VideoFlags.Keyframe | VideoFlags.FullFrame,
        payload: jpeg,
      }];
      this.framesSinceFull = 0;
    } else {
      const tiles = await Promise.all(
        changed.tiles.map(async (t) => ({
          ...t,
          data: await encodeJpegRegion(scaled, t, this.quality),
        })),
      );
      packets = [{
        codec: VideoCodec.JpegTiles,
        flags: 0,
        payload: encodeTiles(this.tileSize, tiles),
      }];
      this.framesSinceFull++;
    }

    this.prev = scaled;
    return { meta: this.meta(scaled), packets, skipped: false };
  }

  meta(frame) {
    return {
      codec: 'jpeg-tiles',
      tileSize: this.tileSize,
      width: frame.width,
      height: frame.height,
      quality: this.quality,
    };
  }

  async _scale(frame) {
    const data = Buffer.isBuffer(frame.data) ? frame.data : Buffer.from(frame.data);
    if (frame.width <= this.maxWidth) {
      return { data, width: frame.width, height: frame.height };
    }
    const scale = this.maxWidth / frame.width;
    const width = this.maxWidth;
    const height = Math.round(frame.height * scale) & ~1;
    const out = await sharp(data, {
      raw: { width: frame.width, height: frame.height, channels: 4 },
    })
      .resize(width, height, { fit: 'fill' })
      .raw()
      .toBuffer();
    return { data: out, width, height };
  }
}

function encodeJpeg(frame, quality) {
  return sharp(frame.data, {
    raw: { width: frame.width, height: frame.height, channels: 4 },
  })
    .jpeg({ quality, chromaSubsampling: '4:2:0' })
    .toBuffer();
}

function encodeJpegRegion(frame, rect, quality) {
  return sharp(frame.data, {
    raw: { width: frame.width, height: frame.height, channels: 4 },
  })
    .extract({ left: rect.x, top: rect.y, width: rect.w, height: rect.h })
    .jpeg({ quality, chromaSubsampling: '4:2:0' })
    .toBuffer();
}
