import type { Request } from "express";

export function clientIp(req: Request): string | null {
  const xf = req.headers["x-forwarded-for"];
  if (typeof xf === "string" && xf.trim()) {
    return xf.split(",")[0]!.trim().slice(0, 64);
  }
  if (Array.isArray(xf) && xf[0]) return String(xf[0]).trim().slice(0, 64);
  return req.socket.remoteAddress ?? null;
}

export function parseDevice(ua: string): string {
  const u = ua.toLowerCase();
  if (u.includes("android")) return "Android";
  if (u.includes("iphone") || u.includes("ipad")) return "iOS";
  if (u.includes("windows")) return "Windows";
  if (u.includes("mac os") || u.includes("macintosh")) return "macOS";
  if (u.includes("linux")) return "Linux";
  return "Other";
}