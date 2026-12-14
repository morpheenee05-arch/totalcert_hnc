import { db, saveImmediate } from "./core.js";
import type { PanelSettings } from "./core.js";

function ensureSettings(): PanelSettings {
  if (!db.settings) {
    db.settings = { buildBaseUrl: "", buildMode: "" };
  }
  if (typeof db.settings.buildBaseUrl !== "string") {
    db.settings.buildBaseUrl = "";
  }
  if (db.settings.buildMode !== "local" && db.settings.buildMode !== "remote") {
    db.settings.buildMode = "";
  }
  return db.settings;
}

export function getPanelSettings(): PanelSettings {
  const s = ensureSettings();
  return {
    buildBaseUrl: s.buildBaseUrl || "",
    buildMode: s.buildMode === "local" || s.buildMode === "remote" ? s.buildMode : "",
  };
}

/** Normalize domain or URL → https://host (no trailing slash). */
export function normalizeBuildBaseUrl(raw: string): { ok: true; url: string } | { error: string } {
  let u = String(raw ?? "").trim();
  if (!u) return { ok: true, url: "" };
  // Allow bare domain: panel.example.com or example.com:443
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(u)) {
    u = "https://" + u;
  }
  if (!/^https?:\/\//i.test(u)) {
    return { error: "URL must start with http:// or https://" };
  }
  try {
    const parsed = new URL(u);
    if (!parsed.hostname) return { error: "invalid host" };
    // Drop path/query — builds need panel origin only
    const origin = `${parsed.protocol}//${parsed.host}`.replace(/\/+$/, "");
    if (origin.length > 120) return { error: "URL too long (max ~120 chars)" };
    return { ok: true, url: origin };
  } catch {
    return { error: "invalid URL" };
  }
}

export function setBuildBaseUrl(raw: string): { ok: true; settings: PanelSettings } | { error: string } {
  const norm = normalizeBuildBaseUrl(raw);
  if ("error" in norm) return { error: norm.error };
  const s = ensureSettings();
  s.buildBaseUrl = norm.url;
  saveImmediate();
  return { ok: true, settings: getPanelSettings() };
}

export function setBuildMode(
  raw: string
): { ok: true; settings: PanelSettings } | { error: string } {
  const mode = String(raw ?? "").trim().toLowerCase();
  if (mode !== "local" && mode !== "remote") {
    return { error: "buildMode must be local or remote" };
  }
  if (mode === "remote") {
    const tok = (process.env.JB_BUILDER_TOKEN || "").trim();
    if (tok.length < 16) {
      return {
        error:
          "remote mode needs JB_BUILDER_TOKEN in cloudflare/.env (≥16 chars), then restart panel",
      };
    }
  }
  const s = ensureSettings();
  s.buildMode = mode;
  saveImmediate();
  return { ok: true, settings: getPanelSettings() };
}

/** Effective mode for the build queue (UI setting → env → local). */
export function resolveBuildMode(): "local" | "remote" {
  const s = ensureSettings();
  if (s.buildMode === "local" || s.buildMode === "remote") return s.buildMode;
  const env = (process.env.JB_BUILD_MODE || "").trim().toLowerCase();
  if (env === "remote" || env === "agent" || env === "pc") return "remote";
  if (env === "local" || env === "server") return "local";
  return "local";
}

/** Configured build URL, or empty if unset. */
export function getBuildBaseUrl(): string {
  return (ensureSettings().buildBaseUrl || "").trim();
}
