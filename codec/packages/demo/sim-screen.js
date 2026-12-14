import sharp from 'sharp';
import { ControlEventType } from '@rdk/protocol';

/**
 * Synthetic remote screen: animated desktop rendered from SVG.
 * Input events are reflected back into the picture (click ripples, last key),
 * so the whole video+control loop can be verified visually.
 */
export class SimScreen {
  constructor(width = 960, height = 540) {
    this.width = width;
    this.height = height;
    this.clicks = [];
    this.lastKey = '';
    this.t0 = Date.now();
  }

  handleInput(events, captureSize) {
    for (const ev of events) {
      const p = ev.payload ?? {};
      const x = Math.round((p.x ?? 0) * this.width);
      const y = Math.round((p.y ?? 0) * this.height);
      if (ev.type === ControlEventType.MouseDown) {
        this.clicks.push({ x, y, at: Date.now(), button: p.button ?? 0 });
        if (this.clicks.length > 24) this.clicks.shift();
      } else if (ev.type === ControlEventType.MouseMove) {
        this.mouse = { x, y };
      } else if (ev.type === ControlEventType.KeyDown) {
        this.lastKey = p.key ?? '';
      } else if (ev.type === ControlEventType.Wheel) {
        this.wheel = (this.wheel ?? 0) + (p.dy ?? 0);
      }
    }
  }

  svg() {
    const t = (Date.now() - this.t0) / 1000;
    const { width: w, height: h } = this;
    const bx = w / 2 + Math.sin(t * 1.3) * (w / 3);
    const by = h / 2 + Math.cos(t * 0.9) * (h / 4);
    const now = new Date().toLocaleTimeString('ru-RU');

    const ripples = this.clicks
      .filter((c) => Date.now() - c.at < 4000)
      .map((c) => {
        const age = (Date.now() - c.at) / 1000;
        const r = 8 + age * 24;
        const op = Math.max(0, 0.9 - age / 4);
        const color = c.button === 2 ? '#ff5555' : c.button === 1 ? '#ffcc00' : '#4da3ff';
        return `<circle cx="${c.x}" cy="${c.y}" r="${r.toFixed(1)}" fill="none" stroke="${color}" stroke-width="3" opacity="${op.toFixed(2)}"/>`;
      })
      .join('');

    const cursor = this.mouse
      ? `<circle cx="${this.mouse.x}" cy="${this.mouse.y}" r="5" fill="#4da3ff" opacity="0.8"/>`
      : '';

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#182430"/>
          <stop offset="1" stop-color="#0d141b"/>
        </linearGradient>
      </defs>
      <rect width="${w}" height="${h}" fill="url(#bg)"/>
      ${gridLines(w, h)}
      <rect x="${(bx - 45).toFixed(1)}" y="${(by - 30).toFixed(1)}" width="90" height="60" rx="8" fill="#2f81f7" opacity="0.9"/>
      <rect x="${(w - bx - 35).toFixed(1)}" y="${(h - by - 25).toFixed(1)}" width="70" height="50" rx="8" fill="#3fb950" opacity="0.85"/>
      <text x="24" y="48" font-family="monospace" font-size="28" fill="#e6edf3">RDK demo desktop</text>
      <text x="24" y="84" font-family="monospace" font-size="20" fill="#8b949e">${now}</text>
      <text x="24" y="${h - 56}" font-family="monospace" font-size="18" fill="#8b949e">last key: ${escapeXml(this.lastKey || '-')}   wheel: ${this.wheel ?? 0}</text>
      <text x="24" y="${h - 24}" font-family="monospace" font-size="18" fill="#8b949e">click the canvas: ripples are injected by the remote agent</text>
      ${ripples}
      ${cursor}
    </svg>`;
  }

  async capture() {
    const { data, info } = await sharp(Buffer.from(this.svg()), { density: 96 })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  }
}

function gridLines(w, h) {
  const lines = [];
  for (let x = 0; x < w; x += 48) {
    lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#ffffff" stroke-opacity="0.04"/>`);
  }
  for (let y = 0; y < h; y += 48) {
    lines.push(`<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#ffffff" stroke-opacity="0.04"/>`);
  }
  return lines.join('');
}

function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
}
