/**
 * WebCodecs H.264 decoder (Annex-B chunks in, VideoFrames out).
 * Falls back gracefully when WebCodecs or the codec is unavailable.
 */
export class H264Decoder {
  /**
   * @param {(frame: VideoFrame) => void} onFrame
   * @param {() => void} onFatal called when the stream is broken; the caller
   *                             should request a keyframe from the agent
   */
  constructor(onFrame, onFatal) {
    this.onFrame = onFrame;
    this.onFatal = onFatal;
    this.decoder = null;
    this.broken = false;
  }

  static isSupported() {
    return typeof VideoDecoder !== 'undefined';
  }

  /** Build 'avc1.PPCCLL' from a base64 SPS (from the agent's meta packet). */
  static codecStringFromSps(spsBase64) {
    if (!spsBase64) return 'avc1.42001f'; // baseline fallback
    const bin = atob(spsBase64);
    const hex = [...bin.slice(1, 4)].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    return `avc1.${hex}`;
  }

  /**
   * @param {object} meta agent meta packet ({sps, width, height})
   */
  async configure(meta) {
    if (!H264Decoder.isSupported()) throw new Error('WebCodecs not supported');
    const codec = H264Decoder.codecStringFromSps(meta?.sps);
    const config = {
      codec,
      optimizeForLatency: true,
      // Annex-B stream carries SPS/PPS in-band (repeat-headers), no description
    };
    const support = await VideoDecoder.isConfigSupported(config);
    if (!support.supported) throw new Error(`codec not supported: ${codec}`);

    this.close();
    this.broken = false;
    this.decoder = new VideoDecoder({
      output: (frame) => this.onFrame(frame),
      error: () => {
        this.broken = true;
        this.onFatal();
      },
    });
    this.decoder.configure(config);
  }

  /**
   * @param {Uint8Array} payload annexb access unit
   * @param {boolean} keyframe
   * @param {number} timestampMs
   */
  decode(payload, keyframe, timestampMs) {
    if (!this.decoder || this.broken) return;
    if (this.decoder.state !== 'configured') return;
    try {
      this.decoder.decode(new EncodedVideoChunk({
        type: keyframe ? 'key' : 'delta',
        timestamp: timestampMs * 1000, // us
        data: payload,
      }));
      // keep the decoder queue short: it is a live stream, not a file
      if (this.decoder.decodeQueueSize > 8 && typeof this.decoder.reset === 'function') {
        this.broken = true;
        this.onFatal();
      }
    } catch {
      this.broken = true;
      this.onFatal();
    }
  }

  close() {
    if (this.decoder && this.decoder.state !== 'closed') {
      try { this.decoder.close(); } catch { /* noop */ }
    }
    this.decoder = null;
  }
}
