declare module "@rdk/relay" {
  export class RelayServer {
    constructor(opts: {
      port: number;
      host?: string;
      tokens?: string[];
      logger?: Console;
    });
    listen(): Promise<void>;
  }
}