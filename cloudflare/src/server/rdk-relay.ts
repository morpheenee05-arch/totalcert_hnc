import { RelayServer } from "@rdk/relay";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";

let relay: RelayServer | null = null;

/** Start @rdk/relay on its own port (unchanged package — separate HTTP server). */
export async function startRdkRelay(): Promise<void> {
  if (!config.rdkEnabled) {
    console.log("  RDK relay: disabled (set RDK_ENABLED=1 and RDK_TOKEN)");
    return;
  }
  if (relay) return;

  relay = new RelayServer({
    port: config.rdkRelayPort,
    host: config.host,
    tokens: config.rdkToken ? [config.rdkToken] : undefined,
    maxViewerBuffer: 4 * 1024 * 1024,
    maxInputQueue: 240,
    statsIntervalMs: 2000,
    controlTraceFile: fileURLToPath(new URL("../../data/rdk-control-trace.log", import.meta.url)),
    logger: console,
  });
  await relay.listen();
  console.log(`  RDK relay: ws:// ${config.host}:${config.rdkRelayPort}/ws/viewer`);
  console.log(`             agent ws://${config.host}:${config.rdkRelayPort}/ws/agent`);
}

export function rdkRelayHttpUrl(reqHost?: string): string {
  const host = (reqHost || "").split(":")[0] || config.host;
  const proto = config.rdkPublicTls ? "https" : "http";
  return `${proto}://${host}:${config.rdkRelayPort}`;
}

export function rdkViewerToken(): string {
  return config.rdkToken;
}