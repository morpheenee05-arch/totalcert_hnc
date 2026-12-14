export class RelayServer {
  constructor(opts: {
    port: number;
    host?: string;
    tokens?: string[];
    verifyToken?: (ctx: { token: string; role: string; clientId: string }) => boolean | Promise<boolean>;
    staticDir?: string;
    maxPacketBytes?: number;
    maxViewerBuffer?: number;
    maxInputQueue?: number;
    statsIntervalMs?: number;
    controlTraceFile?: string;
    logger?: Console;
  });
  listen(): Promise<void>;
}

export class ClientSession {
  constructor(clientId: string, opts?: { maxViewerBuffer?: number; maxInputQueue?: number; logger?: Console });
}