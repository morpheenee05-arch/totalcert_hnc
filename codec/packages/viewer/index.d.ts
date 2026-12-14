declare module '@rdk/viewer' {
  export interface RemoteViewerStats {
    fps: number;
    kbps: number;
    codec?: string;
    width: number;
    height: number;
  }

  export interface RemoteViewerOptions {
    url: string;
    clientId: string;
    token?: string;
    canvas: HTMLCanvasElement;
    mouse?: boolean;
    keyboard?: boolean;
    moveThrottleMs?: number;
    reconnectDelayMs?: number;
    onStats?: (stats: RemoteViewerStats) => void;
    onAgentStatus?: (online: boolean) => void;
    onMeta?: (meta: Record<string, unknown>) => void;
  }

  export class RemoteViewer {
    constructor(opts: RemoteViewerOptions);
    meta: Record<string, unknown> | null;
    connect(): void;
    disconnect(): void;
    requestKeyframe(): void;
    setQuality(q: { fps?: number; quality?: number; maxWidth?: number }): void;
  }

  export class H264Decoder {
    static isSupported(): boolean;
    static codecStringFromSps(spsBase64?: string): string;
  }
}
