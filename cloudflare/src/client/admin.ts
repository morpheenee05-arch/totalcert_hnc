/** Worker panel — minimal restore stub (full UI was on VPS copy). */
declare global {
  interface Window {
    __ADMIN_BASE__?: string;
  }
}

const BASE = window.__ADMIN_BASE__ ?? "";
const API = `${BASE}/api`;

async function loadPages(): Promise<void> {
  const el = document.getElementById("pages-list");
  if (!el) return;
  try {
    const res = await fetch(`${API}/pages`);
    const data = (await res.json()) as { pages?: unknown[] };
    el.textContent = JSON.stringify(data.pages ?? [], null, 2);
  } catch (e) {
    el.textContent = String(e);
  }
}

void loadPages();