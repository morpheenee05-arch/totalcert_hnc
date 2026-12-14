declare module "@rdk/relay" {
  export class RelayServer {
    constructor(opts: {
      port: number;
      host?: string;
      tokens?: string[];
      logger?: Console;
      maxViewerBuffer?: number;
      maxInputQueue?: number;
      statsIntervalMs?: number;
      controlTraceFile?: string;
    });
    listen(): Promise<void>;
  }
}