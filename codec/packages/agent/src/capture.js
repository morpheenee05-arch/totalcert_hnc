/**
 * Capturers produce raw RGBA frames: { data: Buffer, width, height }.
 *
 * Implement the interface to plug in a native Windows capturer
 * (BitBlt / PrintWindow / DXGI over a dedicated Win32 desktop):
 *
 *   class MyCapturer {
 *     async start() {}
 *     async capture() => ({ data, width, height })
 *     async stop() {}
 *   }
 */

/**
 * Fallback capturer based on the `screenshot-desktop` npm package
 * (OS-native CLI under the hood). Fine for development and low FPS;
 * for production use a DXGI/GDI native capturer via the same interface.
 */
export class ScreenshotDesktopCapturer {
  /**
   * @param {{screen?: string|number, format?: 'png'|'jpg'}} opts
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.mod = null;
  }

  async start() {
    // lazy: the package is an optional dependency, only needed for this capturer
    this.mod = (await import('screenshot-desktop')).default;
  }

  async capture() {
    const shot = await this.mod({ format: 'png', screen: this.opts.screen });
    const { default: sharp } = await import('sharp');
    const { data, info } = await sharp(shot)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  }

  async stop() {}
}

/** Capturer that replays a user-supplied frame source (tests, demos). */
export class CallbackCapturer {
  /** @param {() => Promise<{data:Buffer,width:number,height:number}>} fn */
  constructor(fn) {
    this.fn = fn;
  }

  async start() {}
  capture() {
    return this.fn();
  }
  async stop() {}
}
