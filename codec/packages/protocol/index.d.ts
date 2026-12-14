declare module '@rdk/protocol' {
  export const PacketType: {
    readonly Video: 0x01;
    readonly Meta: 0x02;
    readonly Stats: 0x03;
    readonly Control: 0x10;
  };
  export const VideoCodec: {
    readonly Jpeg: 0;
    readonly JpegTiles: 1;
    readonly H264: 2;
  };
  export const VideoFlags: {
    readonly Keyframe: 1;
    readonly FullFrame: 2;
  };
  export const ControlEventType: {
    readonly MouseMove: 1;
    readonly MouseDown: 2;
    readonly MouseUp: 3;
    readonly Wheel: 4;
    readonly KeyDown: 5;
    readonly KeyUp: 6;
    readonly Text: 7;
    readonly KeyframeRequest: 8;
    readonly SetQuality: 9;
    readonly ListWindows: 10;
    readonly CloseWindow: 11;
  };
  export const MouseButton: {
    readonly Left: 0;
    readonly Middle: 1;
    readonly Right: 2;
  };

  export interface VideoFramePacket {
    codec: number;
    width: number;
    height: number;
    seq: number;
    timestampMs: number;
    flags?: number;
    payload: Buffer | Uint8Array;
  }
  export interface DecodedVideoPacket {
    codec: number;
    flags: number;
    keyframe: boolean;
    fullFrame: boolean;
    width: number;
    height: number;
    seq: number;
    timestampMs: number;
    payload: Uint8Array;
  }
  export interface Tile {
    x: number;
    y: number;
    w: number;
    h: number;
    data: Uint8Array;
  }
  export interface ControlEvent {
    type: number;
    timestampMs?: number;
    payload: Record<string, unknown>;
  }

  export function encodeVideo(frame: VideoFramePacket): Buffer;
  export function decodeVideo(buf: Buffer | Uint8Array): DecodedVideoPacket;
  export function encodeTiles(tileSize: number, tiles: Tile[]): Buffer;
  export function decodeTiles(buf: Buffer | Uint8Array): { tileSize: number; tiles: Tile[] };
  export function encodeMeta(meta: Record<string, unknown>): Buffer;
  export function decodeMeta(buf: Buffer | Uint8Array): Record<string, unknown>;
  export function encodeStats(stats: Record<string, unknown>): Buffer;
  export function decodeStats(buf: Buffer | Uint8Array): Record<string, unknown>;
  export function normalizeEvent(type: number, payload?: Record<string, unknown>): Record<string, unknown>;
  export function encodeControl(events: ControlEvent[]): Buffer;
  export function decodeControl(buf: Buffer | Uint8Array): ControlEvent[];
  export function coalesceMouseMoves(events: ControlEvent[]): ControlEvent[];
  export function trimControlQueue(events: ControlEvent[], maxSize: number): { events: ControlEvent[]; dropped: number };
}
