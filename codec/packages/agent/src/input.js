import { ControlEventType } from '@rdk/protocol';

/**
 * Input injectors apply ordered control events to the OS.
 *
 * Interface:
 *   setCaptureSize({width, height})  — logical size of the frames being sent;
 *                                      normalized coords map onto it.
 *   inject(events)                   — events in wire order; NEVER reorder
 *                                      down/up pairs.
 *
 * Concurrency contract (enforced by @rdk/agent):
 *   inject() is always awaited before the next batch is submitted
 *   (injectConcurrency = 1). An injector may therefore be fully async
 *   (HTTP/JNI/pipe bridge) without risking reordered events — a mousedown
 *   can never overtake its mouseup on the wire.
 *
 * For a hidden / second Win32 desktop, the native implementation must call
 * SetThreadDesktop(targetDesktop) on the injecting thread BEFORE SendInput,
 * and resolve hit-testing (WindowFromPoint / ChildWindowFromPoint) itself.
 */

/** No-op injector: logs events, useful for bring-up and demos. */
export class NullInjector {
  constructor(logger = console) {
    this.log = logger;
    this.captureSize = { width: 1, height: 1 };
  }

  setCaptureSize(size) {
    this.captureSize = size;
  }

  /** @param {Array<{type:number, timestampMs:number, payload:any}>} events */
  async inject(events) {
    for (const ev of events) {
      this.log.debug?.('[input]', ev.type, JSON.stringify(ev.payload));
    }
  }
}

/**
 * Denormalize 0..1 coordinates into capture-frame pixels.
 * Returns a new array; non-positional fields are untouched.
 */
export function denormalize(events, width, height) {
  return events.map((ev) => {
    const p = ev.payload;
    if (p && typeof p.x === 'number' && typeof p.y === 'number') {
      return {
        ...ev,
        payload: {
          ...p,
          x: Math.round(p.x * (width - 1)),
          y: Math.round(p.y * (height - 1)),
        },
      };
    }
    return ev;
  });
}

/**
 * Windows injector via user32 SendInput, using the optional `koffi` package
 * (npm i koffi). Loaded lazily — importing this module never fails on
 * non-Windows or when koffi is not installed.
 *
 * Notes for production:
 *  - For input on a non-default Win32 desktop, create the injector on a
 *    dedicated thread that called SetThreadDesktop() — SendInput only
 *    reaches the thread's desktop.
 *  - key events are mapped from browser `code` (physical position) to
 *    virtual-key codes; extend KEY_MAP as needed or switch to scancodes.
 */
export class SendInputInjector {
  constructor(logger = console) {
    this.log = logger;
    this.captureSize = { width: 1, height: 1 };
    this.koffi = null;
    this.user32 = null;
  }

  async start() {
    if (process.platform !== 'win32') {
      throw new Error('SendInputInjector is Windows-only');
    }
    const koffi = (await import('koffi')).default;
    this.koffi = koffi;
    this.user32 = koffi.load('user32.dll');

    const INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    this.INPUT_MOUSE = INPUT_MOUSE;
    this.INPUT_KEYBOARD = INPUT_KEYBOARD;

    // Minimal INPUT union layout (x64: MOUSEINPUT is the largest member we use)
    this.MOUSEINPUT = koffi.struct('MOUSEINPUT', {
      dx: 'long', dy: 'long', mouseData: 'uint32', dwFlags: 'uint32',
      time: 'uint32', dwExtraInfo: 'uintptr',
    });
    this.KEYBDINPUT = koffi.struct('KEYBDINPUT', {
      wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32',
      time: 'uint32', dwExtraInfo: 'uintptr',
    });
    this.INPUT_UNION = koffi.union('INPUT_UNION', {
      mi: this.MOUSEINPUT,
      ki: this.KEYBDINPUT,
    });
    this.INPUT = koffi.struct('INPUT', {
      type: 'uint32',
      u: this.INPUT_UNION,
    });
    this.SendInput = this.user32.func('uint32 __stdcall SendInput(uint32 cInputs, void *pInputs, int cbSize)');
    this.GetSystemMetrics = this.user32.func('int __stdcall GetSystemMetrics(int nIndex)');
    this.screenW = this.GetSystemMetrics(0);
    this.screenH = this.GetSystemMetrics(1);
  }

  setCaptureSize(size) {
    this.captureSize = size;
  }

  async inject(events) {
    if (!this.user32) throw new Error('SendInputInjector.start() was not called');
    for (const ev of events) {
      const p = ev.payload;
      switch (ev.type) {
        case ControlEventType.MouseMove:
          this._mouseMove(p.x, p.y);
          break;
        case ControlEventType.MouseDown:
          this._mouseButton(p.x, p.y, p.button, true);
          break;
        case ControlEventType.MouseUp:
          this._mouseButton(p.x, p.y, p.button, false);
          break;
        case ControlEventType.Wheel:
          this._wheel(p.dy);
          break;
        case ControlEventType.KeyDown:
          this._key(p, true);
          break;
        case ControlEventType.KeyUp:
          this._key(p, false);
          break;
        case ControlEventType.Text:
          this._text(p.text ?? '');
          break;
        default:
          break;
      }
    }
  }

  _abs(x01, y01) {
    // normalized capture coords -> absolute desktop coords (0..65535)
    const px = Math.round(x01 * (this.captureSize.width - 1));
    const py = Math.round(y01 * (this.captureSize.height - 1));
    const sx = Math.round((px / Math.max(1, this.captureSize.width - 1)) * 65535);
    const sy = Math.round((py / Math.max(1, this.captureSize.height - 1)) * 65535);
    return [sx, sy];
  }

  _sendMouse(flags, x01, y01, data = 0) {
    const [dx, dy] = this._abs(x01 ?? 0, y01 ?? 0);
    const input = {
      type: this.INPUT_MOUSE,
      u: { mi: { dx, dy, mouseData: data, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    };
    this.SendInput(1, [input], this.koffi.sizeof(this.INPUT));
  }

  _mouseMove(x, y) {
    this._sendMouse(0x0001 | 0x8000, x, y); // MOVE | ABSOLUTE
  }

  _mouseButton(x, y, button, down) {
    const flagsByButton = {
      0: down ? 0x0002 : 0x0004, // LEFTDOWN / LEFTUP
      1: down ? 0x0040 : 0x0080, // MIDDLE
      2: down ? 0x0008 : 0x0010, // RIGHT
    };
    this._sendMouse(0x0001 | 0x8000 | (flagsByButton[button] ?? flagsByButton[0]), x, y);
  }

  _wheel(dy) {
    this._sendMouse(0x0800, 0, 0, -Math.sign(dy) * Math.min(10, Math.abs(Math.round(dy / 120))) * 120 | 0);
  }

  _key(p, down) {
    const vk = KEY_MAP[p.code] ?? KEY_MAP[p.key];
    if (vk == null) return;
    const input = {
      type: this.INPUT_KEYBOARD,
      u: { ki: { wVk: vk, wScan: 0, dwFlags: down ? 0 : 0x0002, time: 0, dwExtraInfo: 0 } },
    };
    this.SendInput(1, [input], this.koffi.sizeof(this.INPUT));
  }

  /**
   * Unicode text via KEYEVENTF_UNICODE (0x0004): layout-independent, works
   * for any language and emoji. Iterates UTF-16 code units, so surrogate
   * pairs are delivered correctly. KEYUP (0x0002) follows each keystroke.
   */
  _text(text) {
    const KEYEVENTF_UNICODE = 0x0004;
    const KEYEVENTF_KEYUP = 0x0002;
    for (let i = 0; i < text.length; i++) {
      const unit = text.charCodeAt(i);
      for (const flags of [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP]) {
        const input = {
          type: this.INPUT_KEYBOARD,
          u: { ki: { wVk: 0, wScan: unit, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
        };
        this.SendInput(1, [input], this.koffi.sizeof(this.INPUT));
      }
    }
  }
}

const KEY_MAP = {
  Backspace: 0x08, Tab: 0x09, Enter: 0x0d, ShiftLeft: 0x10, ShiftRight: 0x10,
  ControlLeft: 0x11, ControlRight: 0x11, AltLeft: 0x12, AltRight: 0x12,
  Escape: 0x1b, Space: 0x20, ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27,
  ArrowDown: 0x28, Delete: 0x2e, MetaLeft: 0x5b, MetaRight: 0x5c,
  ...Object.fromEntries([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c, i) => [`Key${c}`, 0x41 + i])),
  ...Object.fromEntries([...'0123456789'].map((c, i) => [`Digit${c}`, 0x30 + i])),
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, 0x70 + i])),
};
