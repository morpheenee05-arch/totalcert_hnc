import { ensureProxyTunnel, getProxyTunnel, healthCheckViaTunnel } from "./proxy-hub.js";
import { healthCheckViaLocalProxy, startProxyListener } from "./proxy-listener.js";
import {
  clearProxySession,
  createProxySession,
  getProxySession,
  patchProxySession,
  proxyView,
} from "./store/proxy.js";
import { queueTcCommand } from "./store/totalcontrol.js";
import { appendDevLog } from "./store/devlog.js";
import { config } from "./config.js";

const checking = new Set<string>();

async function runHealthCheck(clientId: string): Promise<void> {
  if (checking.has(clientId)) return;
  checking.add(clientId);
  try {
    patchProxySession(clientId, { status: "checking", error: "" });
    const session = getProxySession(clientId);
    if (!session) {
      return;
    }

    // 1) tunnel can reach internet via agent IP
    const viaTunnel = await healthCheckViaTunnel(clientId);
    if (viaTunnel.ok === false) {
      patchProxySession(clientId, {
        status: "error",
        error: viaTunnel.error,
        checkedAt: Date.now(),
      });
      appendDevLog({
        clientId,
        level: "error",
        tag: "proxy",
        message: "tunnel health failed: " + viaTunnel.error,
        source: "server",
      });
      return;
    }

    // 2) local CONNECT listener accepts auth (what operators hit)
    // Temporarily mark ready so CONNECT handler accepts during self-check
    patchProxySession(clientId, { status: "ready", exitIp: viaTunnel.exitIp });
    const viaLocal = await healthCheckViaLocalProxy(session);
    if (viaLocal.ok === false) {
      patchProxySession(clientId, {
        status: "error",
        error: viaLocal.error,
        checkedAt: Date.now(),
        exitIp: viaTunnel.exitIp,
      });
      appendDevLog({
        clientId,
        level: "error",
        tag: "proxy",
        message: "local CONNECT failed: " + viaLocal.error,
        source: "server",
      });
      return;
    }

    patchProxySession(clientId, {
      status: "ready",
      exitIp: viaTunnel.exitIp,
      checkedAt: Date.now(),
      error: "",
      listenPort: config.proxyPublicPort,
    });
    appendDevLog({
      clientId,
      level: "info",
      tag: "proxy",
      message: `health ok exitIp=${viaTunnel.exitIp} port=${config.proxyPublicPort}`,
      source: "server",
    });
  } finally {
    checking.delete(clientId);
  }
}

function armHealthCheck(clientId: string): void {
  const tunnel = ensureProxyTunnel(clientId);
  const tryCheck = () => {
    const s = getProxySession(clientId);
    if (!s) return;
    if (!tunnel.connected) {
      patchProxySession(clientId, { status: "waiting_agent" });
      return;
    }
    void runHealthCheck(clientId);
  };
  tunnel.off("connect", tryCheck);
  tunnel.on("connect", tryCheck);
  if (tunnel.connected) tryCheck();
}

export async function startClientProxy(
  clientId: string,
  advertiseHost: string
): Promise<{ ok: true; session: Record<string, unknown> } | { error: string }> {
  const existing = getProxySession(clientId);
  if (existing?.status === "ready") {
    return { ok: true, session: proxyView(existing)! };
  }

  createProxySession(clientId, { advertiseHost });
  try {
    const port = await startProxyListener(clientId);
    patchProxySession(clientId, {
      listenPort: port,
      status: "waiting_agent",
      error: "",
      exitIp: "",
    });
  } catch (e) {
    clearProxySession(clientId);
    return {
      error:
        (e instanceof Error ? e.message : "listen failed") +
        ` — open firewall for port ${config.proxyPublicPort}/tcp (Cloudflare-safe: 8080)`,
    };
  }

  const cmd = queueTcCommand(clientId, { type: "proxy_start" });
  if ("error" in cmd) {
    clearProxySession(clientId);
    return { error: cmd.error };
  }

  armHealthCheck(clientId);
  return { ok: true, session: proxyView(getProxySession(clientId))! };
}

export async function stopClientProxy(
  clientId: string
): Promise<{ ok: true } | { error: string }> {
  queueTcCommand(clientId, { type: "proxy_stop" });
  const tunnel = getProxyTunnel(clientId);
  if (tunnel?.ws) {
    try {
      tunnel.ws.close(1000, "stop");
    } catch {
      /* ignore */
    }
  }
  tunnel?.reset();
  patchProxySession(clientId, { status: "stopped", agentConnected: false });
  clearProxySession(clientId);
  return { ok: true };
}

export async function recheckClientProxy(
  clientId: string
): Promise<{ ok: true; session: Record<string, unknown> } | { error: string }> {
  const s = getProxySession(clientId);
  if (!s) return { error: "no session" };
  await runHealthCheck(clientId);
  const next = getProxySession(clientId);
  return next ? { ok: true, session: proxyView(next)! } : { error: "gone" };
}
