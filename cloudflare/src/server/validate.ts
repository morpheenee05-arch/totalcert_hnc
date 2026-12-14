const DOMAIN =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function validateDomain(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]!
    .replace(/:\d+$/, "");
  if (!value || value.length > 253) {
    return { ok: false, error: "Invalid domain" };
  }
  if (!DOMAIN.test(value)) {
    return { ok: false, error: "Invalid domain format" };
  }
  return { ok: true, value };
}