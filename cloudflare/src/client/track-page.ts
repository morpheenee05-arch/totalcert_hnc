/** Visitor tracking for /v/:slug pages. */
const SLUG = document.body.dataset.slug || "";
const uidKey = `cf_uid_${SLUG}`;

function uid(): string {
  try {
    let id = localStorage.getItem(uidKey);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(uidKey, id);
    }
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

async function track(type: string): Promise<void> {
  if (!SLUG) return;
  await fetch(`/v/${SLUG}/track`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uid: uid(), type }),
  });
}

void track("visit");