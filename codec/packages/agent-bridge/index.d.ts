declare module '@rdk/agent-bridge' {
  export const BridgeMsg: { readonly Frame: 0x01; readonly InjectAck: 0x02; readonly Control: 0x10 };
  export const PixelFormat: { readonly RGBA: 0; readonly BGRA: 1 };

  export interface BridgeFrame {
    seq: number;
    width: number;
    height: number;
    pixelFormat?: number;
    payload: Buffer | Uint8Array;
  }
  export function encodeFrame(frame: BridgeFrame): Buffer;
  export function decodeFrame(buf: Buffer | Uint8Array): BridgeFrame & { payload: Uint8Array };
  export function encodeInjectAck(batchSeq: number): Buffer;
  export function decodeInjectAck(buf: Buffer | Uint8Array): { batchSeq: number };
  export function encodeBridgeControl(batchSeq: number, controlPacket: Buffer): Buffer;
  export function decodeBridgeControl(buf: Buffer | Uint8Array): { batchSeq: number; controlPacket: Uint8Array };
  export function bgraToRgba(buf: Buffer): Buffer;

  export class BridgeServer {
    constructor(opts?: { port?: number; host?: string; maxFrameBytes?: number; logger?: unknown });
    readonly peerOnline: boolean;
    readonly ackLag: number;
    readonly captureSize: { width: number; height: number } | null;
    hello: unknown;
    listen(): Promise<{ port: number }>;
    close(): Promise<void>;
    onFrame(fn: (frame: { seq: number; data: Buffer; width: number; height: number }) => void): void;
    setCaptureSize(size: { width: number; height: number }): void;
    sendControl(events: unknown[]): number;
  }

  export class BridgeCapturer {
    constructor(bridge: BridgeServer, opts?: { waitTimeoutMs?: number });
    latest: { seq: number; data: Buffer; width: number; height: number } | null;
    start(): Promise<void>;
    capture(opts?: { minSeq?: number }): Promise<{ data: Buffer | Uint8Array; width: number; height: number; seq?: number }>;
    stop(): Promise<void>;
  }

  export class BridgeInjector {
    constructor(bridge: BridgeServer);
    sentBatches: number;
    start(): Promise<void>;
    setCaptureSize(size: { width: number; height: number }): void;
    inject(events: unknown[]): Promise<void>;
  }
}
