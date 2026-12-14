/** Super admin: manage worker accounts, TC subscriptions, aggregate stats. */

interface User {
  id: string;
  username: string;
  createdAt: number;
  disabled: boolean;
  tcEnabled?: boolean;
  tcExpiresAt?: number | null;
  tcSuper?: boolean;
  tcOwnerKey?: string;
  tcLastActiveAt?: number | null;
  tcActive?: boolean;
  tcOnline?: boolean;
}

interface UserStats {
  userId: string;
  username: string;
  disabled: boolean;
  createdAt: number;
  pages: number;
  visitors: number;
  online: number;
  verified: number;
  clicks: number;
  tcEnabled: boolean;
  tcActive: boolean;
  tcSuper: boolean;
  tcExpiresAt: number | null;
  tcOwnerKey: string;
  tcOnline: boolean;
  tcClients: number;
  tcClientsOnline: number;
}

interface OperatorOnline {
  username: string;
  userId: string | null;
  super: boolean;
  lastActiveAt: number;
}

declare global {
  interface Window {
    __ADMIN_BASE__?: string;
  }
}

const BASE = window.__ADMIN_BASE__ ?? "";
const API = `${BASE}/admin/api`;

const $ = (id: string) => document.getElementById(id)!;

let users: User[] = [];
let stats: UserStats[] = [];
let operatorsOnline: OperatorOnline[] = [];
const expanded = new Set<string>();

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
  let saved = "dark";
  try {
    saved = localStorage.getItem("cf_admin_theme") ?? "dark";
  } catch {
    /* ignore */
  }
  applyTheme(saved);
  $("theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });
})();

type ToastType = "info" | "success" | "error";
function toast(title: string, type: ToastType = "info", sub = ""): void {
  const icon = type === "success" ? "✓" : type === "error" ? "⚠" : "👤";
  const el = document.createElement("div");
  el.className = `toast toast--${type}`;
  el.innerHTML =
    `<span class="toast__icon">${icon}</span>` +
    `<div class="toast__body"><div class="toast__title"></div>${sub ? `<div class="toast__sub"></div>` : ""}</div>`;
  (el.querySelector(".toast__title") as HTMLElement).textContent = title;
  if (sub) (el.querySelector(".toast__sub") as HTMLElement).textContent = sub;
  $("toasts").appendChild(el);
  setTimeout(() => {
    el.classList.add("toast--hide");
    setTimeout(() => el.remove(), 250);
  }, 4200);
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string)
  );
}

function timeAgo(ts: number): string {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function fmtDate(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtRemaining(expiresAt: number | null | undefined, tcSuper?: boolean): string {
  if (tcSuper) return "unlimited";
  if (!expiresAt) return "no sub";
  const left = expiresAt - Date.now();
  if (left <= 0) return "expired";
  const h = Math.floor(left / 3_600_000);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h left`;
  const m = Math.floor((left % 3_600_000) / 60_000);
  return `${h}h ${m}m left`;
}

function confirmModal(title: string, html: string, confirmLabel = "Delete"): Promise<boolean> {
  return new Promise((resolve) => {
    const modal = $("modal");
    $("modal-title").textContent = title;
    $("modal-text").innerHTML = html;
    $("modal-confirm").textContent = confirmLabel;
    modal.hidden = false;

    const done = (val: boolean) => {
      modal.hidden = true;
      $("modal-confirm").removeEventListener("click", onOk);
      modal.querySelectorAll("[data-close]").forEach((b) => b.removeEventListener("click", onNo));
      document.removeEventListener("keydown", onKey);
      resolve(val);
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

function promptModal(
  title: string,
  html: string,
  placeholder: string,
  inputType = "text",
  confirmLabel = "Confirm"
): Promise<string | null> {
  return new Promise((resolve) => {
    const modal = $("modal");
    $("modal-title").textContent = title;
    $("modal-text").innerHTML =
      html +
      `<input id="modal-input" class="modal__input" type="${inputType}" placeholder="${placeholder}" />`;
    $("modal-confirm").textContent = confirmLabel;
    modal.hidden = false;
    const input = $("modal-input") as HTMLInputElement;
    setTimeout(() => input.focus(), 30);

    const done = (val: string | null) => {
      modal.hidden = true;
      $("modal-confirm").removeEventListener("click", onOk);
      modal.querySelectorAll("[data-close]").forEach((b) => b.removeEventListener("click", onNo));
      document.removeEventListener("keydown", onKey);
      resolve(val);
    };
    const onOk = () => done(input.value.trim());
    const onNo = () => done(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") done(null);
      if (e.key === "Enter" && document.activeElement === input) onOk();
    };

    $("modal-confirm").addEventListener("click", onOk);
    modal.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", onNo));
    document.addEventListener("keydown", onKey);
  });
}

async function loadUsers(): Promise<void> {
  const res = await fetch(`${API}/users`);
  if (res.status === 401) {
    location.reload();
    return;
  }
  const data = (await res.json()) as {
    users: User[];
    stats: UserStats[];
    operatorsOnline?: OperatorOnline[];
  };
  users = data.users;
  stats = data.stats;
  operatorsOnline = data.operatorsOnline ?? [];
  updateGlobalStats();
  renderOperators();
  renderWorkers();
}

function statFor(id: string): UserStats | undefined {
  return stats.find((s) => s.userId === id);
}

function updateGlobalStats(): void {
  $("st-workers").textContent = String(users.length);
  $("workers-count").textContent = String(users.length);
  $("st-pages").textContent = String(stats.reduce((a, s) => a + s.pages, 0));
  $("st-visitors").textContent = String(stats.reduce((a, s) => a + s.visitors, 0));
  $("st-online").textContent = String(stats.reduce((a, s) => a + s.online, 0));
  $("st-tc-ops").textContent = String(operatorsOnline.length);
  $("tc-ops-count").textContent = String(operatorsOnline.length);
}

function renderOperators(): void {
  const el = $("tc-ops-list");
  if (!operatorsOnline.length) {
    el.innerHTML = `<div class="muted">No TotalControl operators active right now.</div>`;
    return;
  }
  el.innerHTML = `<table><thead><tr>
    <th>User</th><th>Role</th><th>Last active</th>
  </tr></thead><tbody>${operatorsOnline
    .map(
      (o) => `<tr>
      <td class="mono">${esc(o.username)}</td>
      <td>${o.super ? `<span class="tag tag--yes">super</span>` : `<span class="tag">operator</span>`}</td>
      <td class="muted">${timeAgo(o.lastActiveAt)}</td>
    </tr>`
    )
    .join("")}</tbody></table>`;
}

function tcBadge(u: User, s?: UserStats): string {
  if (u.tcSuper || s?.tcSuper) return `<span class="tag tag--yes">TC super</span>`;
  if (s?.tcActive || u.tcActive) return `<span class="tag tag--yes">TC ${fmtRemaining(s?.tcExpiresAt ?? u.tcExpiresAt, false)}</span>`;
  if (u.tcEnabled || s?.tcEnabled) return `<span class="tag tag--no">TC expired</span>`;
  return `<span class="tag">no TC</span>`;
}

function renderWorkers(): void {
  const el = $("workers-table");
  if (!users.length) {
    el.innerHTML = `<div class="empty">No workers yet. Create one on the left.</div>`;
    return;
  }

  const rows = users
    .map((u) => {
      const s = statFor(u.id);
      const open = expanded.has(u.id);
      const tcOn = s?.tcOnline || u.tcOnline;
      return `<tr class="vrow ${open ? "vrow--open" : ""}" data-id="${esc(u.id)}">
        <td><span class="caret">▸</span></td>
        <td class="mono">${esc(u.username)}</td>
        <td>${s?.pages ?? 0}</td>
        <td>${s?.tcClients ?? 0} <span class="muted">(${s?.tcClientsOnline ?? 0} live)</span></td>
        <td><span class="dot ${tcOn ? "dot--on" : "dot--off"}"></span> ${tcOn ? "on TC" : "off"}</td>
        <td>${tcBadge(u, s)}</td>
        <td>${u.disabled ? `<span class="tag tag--no">disabled</span>` : `<span class="tag tag--yes">active</span>`}</td>
        <td class="muted">${fmtDate(u.createdAt)}</td>
        <td class="worker-actions">
          <button class="btn btn--ghost" data-pw="${esc(u.id)}" title="Change password">Password</button>
          <button class="btn btn--ghost" data-toggle="${esc(u.id)}" title="Enable/disable">${u.disabled ? "Enable" : "Disable"}</button>
          <button class="btn btn--ghost" data-del="${esc(u.id)}" title="Delete worker">Delete</button>
        </td>
      </tr>
      <tr class="vdetail ${open ? "" : "vdetail--hidden"}" data-id="${esc(u.id)}">
        <td colspan="9">${workerDetail(u, s)}</td>
      </tr>`;
    })
    .join("");

  el.innerHTML = `<table>
    <thead><tr>
      <th></th><th>Username</th><th>Pages</th><th>TC clients</th><th>TC panel</th>
      <th>Subscription</th><th>Status</th><th>Created</th><th></th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;

  el.querySelectorAll<HTMLElement>(".vrow").forEach((row) => {
    row.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).closest("button")) return;
      const id = row.dataset.id!;
      if (expanded.has(id)) expanded.delete(id);
      else expanded.add(id);
      renderWorkers();
    });
  });

  el.querySelectorAll<HTMLElement>("[data-pw]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const id = btn.dataset.pw!;
      const user = users.find((u) => u.id === id);
      if (!user) return;
      const password = await promptModal(
        "Set password",
        `New password for <b>${esc(user.username)}</b>:`,
        "min 6 characters",
        "password",
        "Save password"
      );
      if (!password) return;
      const res = await fetch(`${API}/users/${id}/password`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) {
        toast("Failed", "error", data.error);
        return;
      }
      toast("Password updated", "success", user.username);
    });
  });

  el.querySelectorAll<HTMLElement>("[data-toggle]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const id = btn.dataset.toggle!;
      const user = users.find((u) => u.id === id);
      if (!user) return;
      const res = await fetch(`${API}/users/${id}/status`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ disabled: !user.disabled }),
      });
      const data = (await res.json()) as { ok: boolean };
      if (!data.ok) {
        toast("Failed to update status", "error");
        return;
      }
      toast(user.disabled ? "Worker enabled" : "Worker disabled", "success", user.username);
      await loadUsers();
    });
  });

  el.querySelectorAll<HTMLElement>("[data-del]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const id = btn.dataset.del!;
      const user = users.find((u) => u.id === id);
      if (!user) return;
      if (user.username === "tc_root") {
        toast("Cannot delete tc_root", "error");
        return;
      }
      const ok = await confirmModal(
        "Delete worker?",
        `Delete <b>${esc(user.username)}</b> and all their pages and visitor data?`
      );
      if (!ok) return;
      await fetch(`${API}/users/${id}`, { method: "DELETE" });
      expanded.delete(id);
      toast("Worker deleted", "success", user.username);
      await loadUsers();
    });
  });

  el.querySelectorAll<HTMLElement>("[data-tc-grant]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const id = btn.dataset.tcGrant!;
      const months = Number((el.querySelector(`[data-m="${id}"]`) as HTMLInputElement)?.value || 0);
      const days = Number((el.querySelector(`[data-d="${id}"]`) as HTMLInputElement)?.value || 0);
      const hours = Number((el.querySelector(`[data-h="${id}"]`) as HTMLInputElement)?.value || 0);
      if (months + days + hours <= 0) {
        toast("Set duration", "error", "months / days / hours");
        return;
      }
      const res = await fetch(`${API}/users/${id}/tc`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, months, days, hours }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) {
        toast("Grant failed", "error", data.error);
        return;
      }
      toast("TC subscription updated", "success");
      await loadUsers();
    });
  });

  el.querySelectorAll<HTMLElement>("[data-tc-revoke]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const id = btn.dataset.tcRevoke!;
      const user = users.find((u) => u.id === id);
      if (user?.tcSuper) {
        toast("Cannot revoke super TC", "error");
        return;
      }
      const res = await fetch(`${API}/users/${id}/tc`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false, expiresAt: null }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) {
        toast("Revoke failed", "error", data.error);
        return;
      }
      toast("TC access revoked", "success");
      await loadUsers();
    });
  });

  el.querySelectorAll<HTMLElement>("[data-copy-owner]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const key = btn.dataset.copyOwner || "";
      try {
        await navigator.clipboard.writeText(key);
        toast("Owner key copied", "success");
      } catch {
        toast("Copy failed", "error", key);
      }
    });
  });
}

function workerDetail(u: User, s?: UserStats): string {
  const owner = s?.tcOwnerKey || u.tcOwnerKey || "";
  return `<div class="vdetail__body">
    <div class="vdetail__meta">
      <div><span class="muted">ID:</span> <span class="mono">${esc(u.id)}</span></div>
      <div><span class="muted">TC:</span> ${tcBadge(u, s)} · clients <b>${s?.tcClients ?? 0}</b> (${s?.tcClientsOnline ?? 0} online)</div>
      <div><span class="muted">Expires:</span> ${
        u.tcSuper || s?.tcSuper
          ? "never"
          : s?.tcExpiresAt || u.tcExpiresAt
            ? fmtDate(s?.tcExpiresAt || u.tcExpiresAt || 0)
            : "—"
      }</div>
      <div><span class="muted">Owner key:</span> <span class="mono">${esc(owner)}</span>
        <button type="button" class="btn btn--ghost btn--sm" data-copy-owner="${esc(owner)}">Copy</button>
      </div>
    </div>
    <div style="margin-top:12px;padding:10px 0;border-top:1px solid var(--line)">
      <div class="muted" style="margin-bottom:8px">Grant / extend TotalControl subscription</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:end">
        <label>Months <input data-m="${esc(u.id)}" type="number" min="0" value="1" style="width:64px" /></label>
        <label>Days <input data-d="${esc(u.id)}" type="number" min="0" value="0" style="width:64px" /></label>
        <label>Hours <input data-h="${esc(u.id)}" type="number" min="0" value="0" style="width:64px" /></label>
        <button type="button" class="btn btn--run btn--sm" data-tc-grant="${esc(u.id)}" ${u.tcSuper ? "disabled" : ""}>Grant / extend</button>
        <button type="button" class="btn btn--ghost btn--sm" data-tc-revoke="${esc(u.id)}" ${u.tcSuper ? "disabled" : ""}>Revoke TC</button>
      </div>
      <p class="muted" style="margin-top:10px;font-size:.75rem">
        User downloads a personal client in TotalControl → <b>My Build</b> (bound to this Owner key).
      </p>
    </div>
  </div>`;
}

let selectedBuildJobId: string | null = null;
let buildLogFollow = true;
let buildLogPollTimer: ReturnType<typeof setInterval> | null = null;

function escAttr(s: string): string {
  return esc(s).replace(/"/g, "&quot;");
}

async function loadBuildQueue(): Promise<void> {
  try {
    const res = await fetch(`${API}/builds`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as {
      queue: {
        ready: boolean;
        reason?: string;
        repoRoot: string | null;
        mode?: "local" | "remote";
        builderOnline?: boolean;
        builderName?: string | null;
        queued: number;
        timeoutMs: number;
        active: {
          id: string;
          username: string;
          status: string;
          logTail?: string;
          error?: string | null;
          filename?: string;
        } | null;
        recent: {
          id: string;
          username: string;
          status: string;
          filename: string;
          error?: string | null;
          logTail?: string;
        }[];
      };
      settings?: { buildBaseUrl?: string; buildMode?: "" | "local" | "remote" };
    };
    const q = data.queue;
    const st = $("build-queue-status");
    const meta = $("build-queue-meta");
    const domainInput = $("build-domain-input") as HTMLInputElement | null;
    if (domainInput && document.activeElement !== domainInput) {
      domainInput.value = data.settings?.buildBaseUrl || "";
    }
    const modeSelect = $("build-mode-select") as HTMLSelectElement | null;
    if (modeSelect && document.activeElement !== modeSelect) {
      const effective = q.mode || "local";
      const saved = data.settings?.buildMode;
      modeSelect.value = saved === "local" || saved === "remote" ? saved : effective;
    }
    if (st) {
      if (!q.ready) st.textContent = "offline";
      else if (q.active) st.textContent = "building";
      else if (q.mode === "remote" && !q.builderOnline) st.textContent = "waiting builder";
      else st.textContent = "idle";
    }
    if (meta) {
      const domain = data.settings?.buildBaseUrl || "(request host)";
      const mode = q.mode || "local";
      const lines = [
        `build domain: ${domain}`,
        `mode: ${mode}${
          mode === "remote"
            ? ` · builder: ${q.builderOnline ? `online (${q.builderName || "pc"})` : "OFFLINE"}`
            : ""
        }`,
        q.ready
          ? mode === "remote"
            ? "builds run on remote PC agent"
            : `repo: ${q.repoRoot || "?"}`
          : `not ready: ${q.reason || "—"}`,
        `queue: ${q.queued} · timeout: ${Math.round(q.timeoutMs / 60000)} min`,
        q.active
          ? `active: ${q.active.username} (${q.active.status}) · ${q.active.filename || ""}`
          : "active: —",
      ];
      meta.textContent = lines.join("\n");
      meta.style.whiteSpace = "pre-wrap";
    }

    const chips = $("build-job-chips");
    const jobs = q.recent || [];
    if (chips) {
      if (!jobs.length) {
        chips.innerHTML = `<span class="muted" style="font-size:.72rem">No recent jobs</span>`;
      } else {
        chips.innerHTML = jobs
          .slice(0, 8)
          .map((j) => {
            const active =
              j.id === selectedBuildJobId ||
              (!selectedBuildJobId && q.active && j.id === q.active.id);
            const label = `${j.username} · ${j.status}`;
            return `<button type="button" class="btn btn--ghost btn--sm ${
              active ? "btn--run" : ""
            }" data-build-job="${escAttr(j.id)}" title="${escAttr(j.filename || j.id)}">${esc(
              label
            )}</button>`;
          })
          .join("");
        chips.querySelectorAll<HTMLElement>("[data-build-job]").forEach((btn) => {
          btn.addEventListener("click", () => {
            selectedBuildJobId = btn.dataset.buildJob || null;
            void refreshBuildLog(true);
          });
        });
      }
    }

    // Prefer live active job unless user pinned another
    if (!selectedBuildJobId && q.active?.id) {
      selectedBuildJobId = q.active.id;
    }
    if (
      selectedBuildJobId &&
      !jobs.some((j) => j.id === selectedBuildJobId) &&
      q.active?.id !== selectedBuildJobId
    ) {
      selectedBuildJobId = q.active?.id || jobs[0]?.id || null;
    }

    await refreshBuildLog(false);

    // Faster poll while compiling
    const busy = Boolean(q.active) || q.queued > 0;
    setBuildLogPollInterval(busy ? 1500 : 5000);
  } catch {
    /* ignore */
  }
}

async function refreshBuildLog(forceScroll: boolean): Promise<void> {
  const view = $("build-log-view");
  const tag = $("build-log-job");
  if (!view) return;
  if (!selectedBuildJobId) {
    view.textContent = "No builds yet.";
    if (tag) tag.textContent = "—";
    return;
  }
  try {
    const res = await fetch(`${API}/builds/${encodeURIComponent(selectedBuildJobId)}/log`, {
      cache: "no-store",
    });
    if (!res.ok) {
      view.textContent = `Log unavailable (${res.status})`;
      return;
    }
    const data = (await res.json()) as {
      ok?: boolean;
      log?: string;
      lines?: number;
      job?: { id: string; username: string; status: string; filename: string; error?: string | null };
    };
    if (!data.ok || !data.job) {
      view.textContent = "Log unavailable";
      return;
    }
    if (tag) {
      tag.textContent = `${data.job.username} · ${data.job.status}${
        data.lines ? ` · ${data.lines} lines` : ""
      }`;
    }
    let text = data.log || "(empty)";
    if (data.job.error) text += `\n\n[error] ${data.job.error}`;
    const atBottom =
      view.scrollHeight - view.scrollTop - view.clientHeight < 40;
    view.textContent = text;
    if (forceScroll || (buildLogFollow && atBottom)) {
      view.scrollTop = view.scrollHeight;
    }
  } catch (e) {
    view.textContent = `Log error: ${(e as Error).message}`;
  }
}

function setBuildLogPollInterval(ms: number): void {
  if (buildLogPollTimer) clearInterval(buildLogPollTimer);
  buildLogPollTimer = setInterval(() => void loadBuildQueue(), ms);
}

$("build-log-follow")?.addEventListener("click", () => {
  buildLogFollow = !buildLogFollow;
  const btn = $("build-log-follow");
  if (btn) btn.textContent = buildLogFollow ? "Follow" : "Paused";
  if (buildLogFollow) {
    const view = $("build-log-view");
    if (view) view.scrollTop = view.scrollHeight;
  }
});

$("build-domain-save")?.addEventListener("click", async () => {
  const input = $("build-domain-input") as HTMLInputElement;
  const buildBaseUrl = (input?.value || "").trim();
  const btn = $("build-domain-save") as HTMLButtonElement;
  btn.disabled = true;
  try {
    const res = await fetch(`${API}/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ buildBaseUrl }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      error?: string;
      settings?: { buildBaseUrl?: string };
    };
    if (!data.ok) {
      toast("Save failed", "error", data.error || `HTTP ${res.status}`);
      return;
    }
    if (input) input.value = data.settings?.buildBaseUrl || "";
    toast(
      "Build domain saved",
      "success",
      data.settings?.buildBaseUrl || "cleared — using request host"
    );
    await loadBuildQueue();
  } catch (e) {
    toast("Save failed", "error", (e as Error).message);
  } finally {
    btn.disabled = false;
  }
});

$("build-mode-save")?.addEventListener("click", async () => {
  const sel = $("build-mode-select") as HTMLSelectElement | null;
  const buildMode = (sel?.value || "local").trim();
  const btn = $("build-mode-save") as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`${API}/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ buildMode }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      error?: string;
      settings?: { buildMode?: string };
    };
    if (!data.ok) {
      toast("Mode switch failed", "error", data.error || `HTTP ${res.status}`);
      return;
    }
    toast(
      "Build host updated",
      "success",
      data.settings?.buildMode === "remote"
        ? "My Build → your PC agent"
        : "My Build → this server"
    );
    await loadBuildQueue();
  } catch (e) {
    toast("Mode switch failed", "error", (e as Error).message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

($("create-form") as HTMLFormElement).addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  const fd = new FormData(form);
  const username = String(fd.get("username") ?? "").trim();
  const password = String(fd.get("password") ?? "");

  try {
    const res = await fetch(`${API}/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string; user?: User };
    if (!data.ok) {
      toast("Rejected", "error", data.error);
      return;
    }
    toast("Worker created", "success", username);
    form.reset();
    await loadUsers();
  } catch (err) {
    toast("Failed", "error", (err as Error).message);
  }
});

$("logout-btn").addEventListener("click", async () => {
  await fetch(`${BASE}/logout`, { method: "POST" });
  location.reload();
});

loadUsers();
loadBuildQueue();
setInterval(loadUsers, 5000);
setBuildLogPollInterval(5000);
