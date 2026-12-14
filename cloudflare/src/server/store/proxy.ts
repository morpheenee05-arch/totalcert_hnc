import { randomBytes } from "node:crypto";
import { config } from "../config.js";
import { touchTcClient } from "./totalcontrol.js";

export type ProxyStatus =
  | "idle"
  | "starting"
  | "waiting_agent"
  | "checking"
  | "ready"
  | "error"
  | "stopped";

export interface ProxySession {
  clientId: string;
  status: ProxyStatus;
  /** Bind address for CONNECT listener */
  bindHost: string;
  listenPort: number;
  username: string;
  password: string;
  /** Host shown to operator (public IP / domain) */
  advertiseHost: string;
  agentConnected: boolean;
  checkedAt: number;
  exitIp: string;
  error: string;
  startedAt: number;
  updatedAt: number;
  bytesUp: number;
  bytesDown: number;
  streams: number;
}

const sessions = new Map<string, ProxySession>();

function now(): number {
  return Date.now();
}

function randToken(bytes = 9): string {
  return randomBytes(bytes).toString("base64url");
}

export function getProxySession(clientId: string): ProxySession | null {
  return sessions.get(clientId) ?? null;
}

export function listProxySessions(): ProxySession[] {
  return [...sessions.values()];
}

export function createProxySession(
  clientId: string,
  opts: { bindHost?: string; advertiseHost?: string; listenPort?: number } = {}
): ProxySession {
  const prev = sessions.get(clientId);
  if (prev && (prev.status === "ready" || prev.status === "checking" || prev.status === "waiting_agent")) {
    return prev;
  }
  const session: ProxySession = {
    clientId,
    status: "starting",
    bindHost: opts.bindHost || config.proxyBindHost,
    listenPort: opts.listenPort || config.proxyPublicPort,
    username: "tc_" + randToken(6),
    password: randToken(12),
    advertiseHost:
      (opts.advertiseHost || process.env.PROXY_ADVERTISE_HOST || "").trim() || "127.0.0.1",
    agentConnected: false,
    checkedAt: 0,
    exitIp: "",
    error: "",
    startedAt: now(),
    updatedAt: now(),
    bytesUp: 0,
    bytesDown: 0,
    streams: 0,
  };
  sessions.set(clientId, session);
  touchTcClient(clientId, "proxy:create");
  return session;
}

export function patchProxySession(
  clientId: string,
  patch: Partial<ProxySession>
): ProxySession | null {
  const s = sessions.get(clientId);
  if (!s) return null;
  Object.assign(s, patch, { updatedAt: now() });
  return s;
}

export function markProxyAgent(clientId: string, connected: boolean): void {
  const s = sessions.get(clientId);
  if (!s) return;
  s.agentConnected = connected;
  s.updatedAt = now();
  if (connected && (s.status === "waiting_agent" || s.status === "starting")) {
    s.status = "checking";
  }
  if (!connected && s.status === "ready") {
    s.status = "waiting_agent";
    s.error = "agent tunnel disconnected";
  }
  touchTcClient(clientId, connected ? "proxy:ws-up" : "proxy:ws-down");
}

export function addProxyTraffic(clientId: string, up: number, down: number): void {
  const s = sessions.get(clientId);
  if (!s) return;
  s.bytesUp += up;
  s.bytesDown += down;
}

export function setProxyStreams(clientId: string, n: number): void {
  const s = sessions.get(clientId);
  if (!s) return;
  s.streams = n;
}

export function clearProxySession(clientId: string): void {
  sessions.delete(clientId);
}

export function findProxySessionByAuth(user: string, pass: string): ProxySession | null {
  for (const s of sessions.values()) {
    if (s.username === user && s.password === pass) return s;
  }
  return null;
}

export function proxyView(s: ProxySession | null): Record<string, unknown> | null {
  if (!s) return null;
  const url =
    s.listenPort > 0
      ? `http://${s.username}:${s.password}@${s.advertiseHost}:${s.listenPort}`
      : "";
  return {
    clientId: s.clientId,
    status: s.status,
    listenPort: s.listenPort,
    bindHost: s.bindHost,
    advertiseHost: s.advertiseHost,
    username: s.username,
    password: s.password,
    proxyUrl: url,
    agentConnected: s.agentConnected,
    checkedAt: s.checkedAt,
    exitIp: s.exitIp,
    error: s.error,
    startedAt: s.startedAt,
    updatedAt: s.updatedAt,
    bytesUp: s.bytesUp,
    bytesDown: s.bytesDown,
    streams: s.streams,
    ready: s.status === "ready",
  };
}
