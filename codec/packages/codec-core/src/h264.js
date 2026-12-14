import { spawn } from 'node:child_process';
import { VideoCodec, VideoFlags } from '@rdk/protocol';

/**
 * H.264 encoder backed by an FFmpeg child process (rawvideo in, Annex-B out).
 *
 * Works with libx264 everywhere and with hardware encoders
 * (h264_nvenc / h264_qsv / h264_amf) when the GPU/driver is present.
 * Tuned for interactive latency: zerolatency, no B-frames, short GOP.
 *
 * If the ffmpeg binary is missing, `FfmpegH264Encoder.isAvailable()` is false
 * and the agent should fall back to JpegTileEncoder.
 */
export class FfmpegH264Encoder {
  /**
   * @param {object} opts
   * @param {string} [opts.ffmpegPath]
   * @param {'libx264'|'h264_nvenc'|'h264_qsv'|'h264_amf'} [opts.encoder]
   * @param {number} [opts.fps]
   * @param {number} [opts.gop]        keyframe interval in frames
   * @param {number} [opts.bitrateKbps] target bitrate (0 = encoder default/CRF)
   * @param {number} [opts.maxWidth]
   * @param {string[]} [opts.extraArgs]
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.ffmpegPath = opts.ffmpegPath ?? 'ffmpeg';
    this.encoderName = opts.encoder ?? 'libx264';
    this.fps = opts.fps ?? 30;
    this.gop = opts.gop ?? 60;
    this.bitrateKbps = opts.bitrateKbps ?? 2500;
    this.maxWidth = opts.maxWidth ?? 1440;

    this.proc = null;
    this.dims = null;
    this.chunker = new AnnexBChunker();
    this.pending = [];
    this.sps = null;
    this.pps = null;
    this._spare = [];
    this._idleTimer = null;
  }

  static isAvailable(ffmpegPath = 'ffmpeg') {
    return new Promise((resolve) => {
      let p;
      try {
        p = spawn(ffmpegPath, ['-hide_banner', '-version'], { stdio: 'ignore' });
      } catch {
        return resolve(false);
      }
      p.on('error', () => resolve(false));
      p.on('exit', (code) => resolve(code === 0));
    });
  }

  /**
   * @param {{data:Buffer|Uint8Array,width:number,height:number}} frame raw RGBA
   * @param {{forceKeyframe?:boolean}} [hints]
   * @returns {Promise<{meta:object, packets:Array<{codec:number,flags:number,payload:Buffer}>, skipped:boolean}>}
   */
  async encode(frame, hints = {}) {
    const scaled = await scaleIfNeeded(frame, this.maxWidth);
    this._ensureProcess(scaled);
    if (hints.forceKeyframe) this._requestKeyframe();

    const packets = await this._writeFrame(scaled.data);
    return { meta: this.meta(scaled), packets, skipped: false };
  }

  meta(frame) {
    return {
      codec: 'h264',
      encoder: this.encoderName,
      width: frame.width,
      height: frame.height,
      fps: this.fps,
      sps: this.sps ? this.sps.toString('base64') : undefined,
      pps: this.pps ? this.pps.toString('base64') : undefined,
    };
  }

  close() {
    if (this._idleTimer) {
      clearImmediate(this._idleTimer);
      this._idleTimer = null;
    }
    if (this.proc) {
      this.proc.stdout?.removeAllListeners('data');
      this.proc.stdin?.destroy();
      this.proc.kill('SIGKILL');
      this.proc = null;
    }
    const waiters = this.pending.splice(0);
    for (const w of waiters) w([]);
    this._spare = [];
  }

  _encoderArgs() {
    switch (this.encoderName) {
      case 'h264_nvenc':
        return ['-c:v', 'h264_nvenc', '-preset', 'p3', '-tune', 'll', '-rc', 'cbr',
          '-b:v', `${this.bitrateKbps}k`, '-bf', '0'];
      case 'h264_qsv':
        return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-b:v', `${this.bitrateKbps}k`, '-bf', '0'];
      case 'h264_amf':
        return ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cbr',
          '-b:v', `${this.bitrateKbps}k`, '-bf', '0'];
      default:
        return ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency',
          ...(this.bitrateKbps > 0 ? ['-b:v', `${this.bitrateKbps}k`, '-maxrate', `${this.bitrateKbps}k`,
            '-bufsize', `${this.bitrateKbps * 2}k`] : ['-crf', '23']),
          '-bf', '0', '-x264-params', 'aud=1:repeat-headers=1'];
    }
  }

  _ensureProcess(frame) {
    const dims = `${frame.width}x${frame.height}`;
    if (this.proc && this.dims === dims) return;
    this.close();
    this.dims = dims;
    this.chunker = new AnnexBChunker();

    const args = [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'rawvideo', '-pix_fmt', 'rgba',
      '-s', dims, '-r', String(this.fps),
      '-i', 'pipe:0',
      '-an',
      ...this._encoderArgs(),
      '-g', String(this.gop),
      '-pix_fmt', 'yuv420p',
      '-f', 'h264', 'pipe:1',
      ...(this.opts.extraArgs ?? []),
    ];
    this.proc = spawn(this.ffmpegPath, args, { stdio: ['pipe', 'pipe', 'inherit'] });
    this.proc.on('error', () => {});
    this.proc.on('exit', () => {
      this.proc = null;
    });
    this.proc.stdout.on('data', (chunk) => this._onBitstream(chunk));
  }

  _requestKeyframe() {
    // reliable cross-encoder way: restart GOP by reopening the process
    // (cheap enough on demand; x264 emits IDR on first frame after start)
    const dims = this.dims;
    this.close();
    this.dims = null;
    if (dims) {
      const [w, h] = dims.split('x').map(Number);
      this._ensureProcess({ width: w, height: h });
    }
  }

  _onBitstream(chunk) {
    for (const au of this.chunker.feed(chunk)) this._emitAu(au);
    // With zerolatency the frame's bitstream arrives in one burst; flush the
    // assembled AU on loop idle so delivery does not lag one frame behind
    // while waiting for the *next* AU's first bytes.
    if (!this._idleTimer) {
      this._idleTimer = setImmediate(() => {
        this._idleTimer = null;
        if (this.chunker.auHasVcl) {
          for (const au of this.chunker.flush()) this._emitAu(au);
        }
      });
    }
  }

  _emitAu(au) {
    if (au.sps) this.sps = au.sps;
    if (au.pps) this.pps = au.pps;
    if (!au.hasVcl) return;
    const packet = {
      codec: VideoCodec.H264,
      flags: au.keyframe ? VideoFlags.Keyframe : 0,
      payload: au.data,
    };
    const waiter = this.pending.shift();
    if (waiter) waiter([packet]);
    else this._spare = (this._spare ?? []).concat(packet);
  }

  _writeFrame(data) {
    return new Promise((resolve) => {
      if (this._spare?.length) {
        const out = this._spare;
        this._spare = [];
        return resolve(out);
      }
      this.pending.push(resolve);
      const ok = this.proc.stdin.write(data);
      if (!ok) this.proc.stdin.once('drain', () => {});
    });
  }
}

/**
 * Splits an Annex-B byte stream into NAL units and groups them into
 * access units (one compressed frame each). Handles emulation prevention
 * bytes when reading the slice header to find `first_mb_in_slice`.
 */
export class AnnexBChunker {
  constructor() {
    this.buf = Buffer.alloc(0);
    /** current AU being assembled: array of NAL buffers */
    this.au = [];
    this.auHasVcl = false;
    this.auKeyframe = false;
    this.sps = null;
    this.pps = null;
    this.inNal = false;
  }

  /**
   * @param {Buffer} chunk
   * @returns {Array<{data:Buffer, keyframe:boolean, hasVcl:boolean, sps:Buffer|null, pps:Buffer|null}>}
   */
  feed(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    for (const nal of this._drainNals()) {
      const au = this._pushNal(nal);
      if (au) out.push(au);
    }
    return out;
  }

  /** Emit whatever is buffered (call on stream end). */
  flush() {
    const out = [];
    if (this.inNal && this.buf.length) {
      // trailing NAL that has no following start code because the stream ended
      const nal = this.buf;
      this.buf = Buffer.alloc(0);
      this.inNal = false;
      const au = this._pushNal(nal);
      if (au) out.push(au);
    }
    if (this.au.length) out.push(this._flushAu());
    return out;
  }

  _pushNal(nal) {
    const type = nal[0] & 0x1f;
    const isVcl = type >= 1 && type <= 5;
    const startsNewAu =
      type === 9 || // access unit delimiter
      ((type === 7 || type === 8) && this.auHasVcl) || // SPS/PPS after a frame
      (isVcl && this.auHasVcl && firstMbInSlice(nal) === 0);
    const completed = startsNewAu && this.au.length ? this._flushAu() : null;

    if (type === 7) this.sps = nal;
    if (type === 8) this.pps = nal;
    if (isVcl) {
      this.auHasVcl = true;
      if (type === 5) this.auKeyframe = true;
    }
    this.au.push(nal);
    return completed;
  }

  _flushAu() {
    const data = Buffer.concat(this.au.map((n) => Buffer.concat([START_CODE, n])));
    const au = {
      data,
      keyframe: this.auKeyframe,
      hasVcl: this.auHasVcl,
      sps: this.sps,
      pps: this.pps,
    };
    this.au = [];
    this.auHasVcl = false;
    this.auKeyframe = false;
    return au;
  }

  *_drainNals() {
    const buf = this.buf;
    const ranges = [];
    let i = 0;
    // when the previous feed ended mid-NAL, the buffer *starts* with that
    // NAL's continuation — treat offset 0 as its beginning
    let start = this.inNal ? 0 : -1;
    while (i < buf.length - 3) {
      if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
        if (start >= 0) ranges.push([start, i]);
        start = i + 3;
        i += 3;
      } else if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 0 && buf[i + 3] === 1) {
        if (start >= 0) ranges.push([start, i]);
        start = i + 4;
        i += 4;
      } else {
        i++;
      }
    }
    if (start < 0) {
      // no start code at all: outside a NAL keep only a possible partial prefix
      this.buf = buf.subarray(Math.max(0, buf.length - 4));
      this.inNal = false;
      return;
    }
    if (start === 0 && ranges.length === 0) {
      // still inside the same NAL — keep everything and wait for more data
      this.inNal = true;
      return;
    }
    for (const [s, e] of ranges) {
      const nal = buf.subarray(s, e);
      if (nal.length > 0) yield nal;
    }
    this.buf = buf.subarray(start);
    this.inNal = true;
  }
}

const START_CODE = Buffer.from([0, 0, 0, 1]);

/** Read first_mb_in_slice from a VCL NAL (handles emulation prevention). */
function firstMbInSlice(nal) {
  // strip emulation prevention bytes, skip 1-byte NAL header
  const rbsp = [];
  for (let i = 1; i < nal.length; i++) {
    if (i >= 3 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) continue;
    rbsp.push(nal[i]);
    if (rbsp.length > 8) break; // first ue(v) always fits
  }
  let bitPos = 0;
  const readBit = () => {
    const byte = rbsp[bitPos >> 3];
    if (byte === undefined) return -1;
    return (byte >> (7 - (bitPos++ & 7))) & 1;
  };
  let zeros = 0;
  while (true) {
    const b = readBit();
    if (b < 0) return 0;
    if (b === 1) break;
    zeros++;
    if (zeros > 24) return 0;
  }
  let val = 1;
  for (let i = 0; i < zeros; i++) val = (val << 1) | readBit();
  return val - 1;
}

async function scaleIfNeeded(frame, maxWidth) {
  const data = Buffer.isBuffer(frame.data) ? frame.data : Buffer.from(frame.data);
  if (frame.width <= maxWidth) return { data, width: frame.width, height: frame.height };
  const { default: sharp } = await import('sharp');
  const width = maxWidth;
  const height = Math.round((frame.height * maxWidth) / frame.width) & ~1;
  const out = await sharp(data, { raw: { width: frame.width, height: frame.height, channels: 4 } })
    .resize(width, height, { fit: 'fill' })
    .raw()
    .toBuffer();
  return { data: out, width, height };
}
