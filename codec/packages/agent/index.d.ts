declare module '@rdk/agent' {
  export interface RawFrame {
    data: Buffer | Uint8Array;
    width: number;
    height: number;
  }

  export interface Capturer {
    start?(): Promise<void>;
    capture(opts?: { minSeq?: number }): Promise<RawFrame>;
    stop?(): Promise<void>;
  }

  export interface Injector {
    start?(): Promise<void>;
    setCaptureSize?(size: { width: number; height: number }): void;
    inject(events: Array<{ type: number; timestampMs?: number; payload: Record<string, unknown> }>): Promise<void> | void;
  }

  export interface AgentStats {
    captured: number;
    encoded: number;
    sent: number;
    dropped: number;
    lastEncodeMs: number;
    inputEvents: number;
    injectQueueDepth: number;
    injectErrors: number;
    lastInjectMs: number;
  }

  export interface AgentOptions {
    relayUrl: string;
    clientId: string;
    token?: string;
    capturer?: Capturer;
    injector?: Injector;
    encoder?: 'auto' | 'jpeg' | 'h264' | object;
    encoderOpts?: Record<string, unknown>;
    fps?: number;
    minFps?: number;
    maxBufferedBytes?: number;
    adaptive?: boolean;
    reconnectDelayMs?: number;
    logger?: unknown;
  }

  export class Agent {
    constructor(opts: AgentOptions);
    fps: number;
    readonly stats: AgentStats;
    start(): Promise<void>;
    stop(): Promise<void>;
    /** Resolves when every queued input batch has been applied. */
    drainInput(): Promise<void>;
  }

  export class ScreenshotDesktopCapturer implements Capturer {
    constructor(opts?: { screen?: string | number; format?: 'png' | 'jpg' });
    start(): Promise<void>;
    capture(): Promise<RawFrame>;
    stop(): Promise<void>;
  }

  export class CallbackCapturer implements Capturer {
    constructor(fn: () => Promise<RawFrame>);
    start(): Promise<void>;
    capture(): Promise<RawFrame>;
    stop(): Promise<void>;
  }

  export class NullInjector implements Injector {
    constructor(logger?: unknown);
    setCaptureSize(size: { width: number; height: number }): void;
    inject(events: unknown[]): Promise<void>;
  }

  export class SendInputInjector implements Injector {
    constructor(logger?: unknown);
    start(): Promise<void>;
    setCaptureSize(size: { width: number; height: number }): void;
    inject(events: unknown[]): Promise<void>;
  }

  export function denormalize(
    events: Array<{ type: number; payload: Record<string, unknown> }>,
    width: number,
    height: number,
  ): Array<{ type: number; payload: Record<string, unknown> }>;
}
