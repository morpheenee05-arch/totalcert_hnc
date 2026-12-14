/** Cloudflare interstitial page logic (Turnstile demo / live). */
declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, opts: Record<string, unknown>) => string };
  }
}

const form = document.querySelector<HTMLFormElement>("#challenge-form");
const btn = document.querySelector<HTMLButtonElement>("#challenge-submit");

async function onSubmit(e: Event): Promise<void> {
  e.preventDefault();
  const token =
    document.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]')?.value ||
    "demo-token";
  try {
    const res = await fetch("/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    const data = (await res.json()) as { ok?: boolean; redirect?: string };
    if (data.ok) location.href = data.redirect || "/welcome";
  } catch {
    /* ignore */
  }
}

form?.addEventListener("submit", onSubmit);
btn?.addEventListener("click", (e) => void onSubmit(e));