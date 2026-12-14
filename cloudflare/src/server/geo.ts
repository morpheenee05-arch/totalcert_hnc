import geoip from "geoip-lite";

export function countryFromIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const clean = ip.replace(/^::ffff:/, "");
  const hit = geoip.lookup(clean);
  return hit?.country ?? null;
}