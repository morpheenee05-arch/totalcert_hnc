import { randomUUID } from "node:crypto";
import type { Session, SessionRole, SessionInfo } from "./types.js";
import { db, save } from "./core.js";

export const SESSION_TTL = 24 * 60 * 60 * 1000; // 24 hours

export function createSession(
  role: SessionRole,
  userId: string | null = null,
  opts: { tcSuper?: boolean } = {}
): string {
  const now = Date.now();
  const token = randomUUID() + randomUUID().replace(/-/g, "");
  db.sessions = db.sessions.filter((s) => s.expiresAt > now);
  const session: Session = {
    token,
    role,
    userId,
    createdAt: now,
    expiresAt: now + SESSION_TTL,
    lastActiveAt: now,
  };
  if (opts.tcSuper) session.tcSuper = true;
  db.sessions.push(session);
  save();
  return token;
}

export function getSession(token: string): Session | null {
  if (!token) return null;
  const s = db.sessions.find((x) => x.token === token);
  if (!s || s.expiresAt <= Date.now()) return null;
  return s;
}

export function isValidSession(token: string, role?: SessionRole): boolean {
  const s = getSession(token);
  if (!s) return false;
  if (role && s.role !== role) return false;
  return true;
}

export function getSessionInfo(token: string): SessionInfo | null {
  const s = getSession(token);
  if (!s) return null;
  return { role: s.role, userId: s.userId, tcSuper: s.tcSuper };
}

export function touchSessionActivity(token: string): void {
  const s = getSession(token);
  if (!s) return;
  s.lastActiveAt = Date.now();
  // extend soft TTL on activity for TC operators
  if (s.role === "totalcontrol") {
    s.expiresAt = Date.now() + SESSION_TTL;
  }
  save();
}

export function destroySession(token: string): void {
  if (!token) return;
  db.sessions = db.sessions.filter((s) => s.token !== token);
  save();
}
