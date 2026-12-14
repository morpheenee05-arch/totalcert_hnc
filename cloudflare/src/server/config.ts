/**
 * Конфигурация сервера. Значения берутся из переменных окружения,
 * иначе — разумные значения по умолчанию для локального демо.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Load cloudflare/.env into process.env (does not override existing vars). */
function loadDotEnv(): void {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    // dist/server/config.js -> ../../.env ; src/server/config.ts -> ../../.env
    const envPath = join(here, "..", "..", ".env");
    if (!existsSync(envPath)) return;
    const text = readFileSync(envPath, "utf8");
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  } catch {
    /* ignore */
  }
}

loadDotEnv();

export const config = {
  port: Number(process.env.PORT) || 9090,
  host: process.env.HOST || "127.0.0.1",

  /** Имя сайта, которое показывается на странице проверки. */
  siteName: process.env.SITE_NAME || "example.com",

  /**
   * Ключи Turnstile. Пока пусто — работает демо-режим (без реальной проверки).
   * Заполни их, чтобы включить настоящую проверку Cloudflare Turnstile.
   *   TURNSTILE_SITE_KEY   — публичный ключ (рендер виджета)
   *   TURNSTILE_SECRET_KEY — секретный ключ (проверка на сервере)
   */
  turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || "",
  turnstileSecretKey: process.env.TURNSTILE_SECRET_KEY || "",

  /** Password to access the admin panel. Override via ADMIN_PASSWORD. */
  adminPassword: process.env.ADMIN_PASSWORD || "3p9unv9uansd93bfuonasd-9u3nsdvbapsiub",

  /**
   * Reverse-proxy public port (one shared CONNECT listener for all agents).
   * Default 18765 — avoids nginx often bound on 8080 (which returns 400 to CONNECT).
   * Open firewall: ufw allow 18765/tcp
   * Use server IP in URL, not Cloudflare domain.
   */
  proxyPublicPort: Number(process.env.PROXY_PUBLIC_PORT) || 18765,
  proxyBindHost: process.env.PROXY_BIND_HOST || "0.0.0.0",
  /**
   * Host/IP put into proxy URL for operators.
   * MUST be the server's public IP when the domain is behind Cloudflare —
   * CONNECT on g-88741.com:8080 hits Cloudflare and returns 400.
   */
  proxyAdvertiseHost: (process.env.PROXY_ADVERTISE_HOST || process.env.PROXY_PUBLIC_IP || "").trim(),

  /**
   * Absolute path to RustNative repo (must contain build-client.ps1).
   * Default: parent of cloudflare/ when running from the monorepo.
   */
  buildRepoRoot: (process.env.JB_REPO_ROOT || process.env.RUSTNATIVE_ROOT || "").trim(),

  /** @rdk/relay HTTP+WS port (separate from Express). */
  rdkRelayPort: Number(process.env.RDK_RELAY_PORT) || 8091,
  /** Shared secret for agent + viewer WebSocket (?token=). Set in production. */
  rdkToken: (process.env.RDK_TOKEN || "").trim(),
  /** When false, panel falls back to legacy JPEG/WS on the main server port. */
  rdkEnabled: process.env.RDK_ENABLED !== "0" && process.env.RDK_ENABLED !== "false",
  /** Use https:// in rdkRelayHttpUrl when the relay is behind TLS termination on the same host. */
  rdkPublicTls: process.env.RDK_PUBLIC_TLS === "1" || process.env.RDK_PUBLIC_TLS === "true",
} as const;

/** Включён ли реальный Turnstile (оба ключа заданы). */
export const turnstileEnabled = Boolean(
  config.turnstileSiteKey && config.turnstileSecretKey
);
