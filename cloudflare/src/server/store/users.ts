import { randomUUID } from "node:crypto";
import { db, save } from "./core.js";
import type { User } from "./types.js";
import { hashPassword, verifyPassword } from "../auth.js";
import { ensureUserTcFields, isTcSubscriptionActive, makeOwnerKey, TC_OPERATOR_ONLINE_MS } from "./tc-access.js";

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,31}$/;

export function validateUsername(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim().toLowerCase();
  if (!value) return { ok: false, error: "Username required" };
  if (!USERNAME_RE.test(value)) {
    return { ok: false, error: "3–32 chars: lowercase letters, digits, _ or -" };
  }
  return { ok: true, value };
}

export function createUser(username: string, password: string): User | { error: string } {
  const check = validateUsername(username);
  if (check.ok === false) return { error: check.error };
  if (!password || password.length < 6) return { error: "Password must be at least 6 characters" };
  if (db.users.some((u) => u.username === check.value)) return { error: "Username already taken" };

  const isFirst = db.users.length === 0;
  const user: User = {
    id: randomUUID().replace(/-/g, "").slice(0, 12),
    username: check.value,
    passwordHash: hashPassword(password),
    createdAt: Date.now(),
    disabled: false,
    tcEnabled: false,
    tcExpiresAt: null,
    tcSuper: false,
    tcOwnerKey: makeOwnerKey(),
    tcLastActiveAt: null,
  };
  db.users.unshift(user);
  if (isFirst) {
    for (const p of db.pages) {
      if (p.userId === "__legacy__") p.userId = user.id;
    }
  }
  save();
  return user;
}

export function listUsers(): User[] {
  for (const u of db.users) ensureUserTcFields(u);
  return db.users;
}

export function getUser(id: string): User | undefined {
  const u = db.users.find((x) => x.id === id);
  if (u) ensureUserTcFields(u);
  return u;
}

export function getUserByUsername(username: string): User | undefined {
  const key = username.trim().toLowerCase();
  const u = db.users.find((x) => x.username === key);
  if (u) ensureUserTcFields(u);
  return u;
}

export function setUserPassword(id: string, password: string): boolean {
  const user = getUser(id);
  if (!user || !password || password.length < 6) return false;
  user.passwordHash = hashPassword(password);
  save();
  return true;
}

export function setUserDisabled(id: string, disabled: boolean): boolean {
  const user = getUser(id);
  if (!user) return false;
  user.disabled = disabled;
  save();
  return true;
}

export function deleteUser(id: string): boolean {
  const user = getUser(id);
  if (!user) return false;
  if (user.tcSuper && user.username === "tc_root") return false;
  const pageIds = new Set(db.pages.filter((p) => p.userId === id).map((p) => p.id));
  db.users = db.users.filter((u) => u.id !== id);
  db.pages = db.pages.filter((p) => p.userId !== id);
  db.visitors = db.visitors.filter((v) => !pageIds.has(v.pageId));
  db.sessions = db.sessions.filter((s) => s.userId !== id);
  save();
  return true;
}

export function verifyWorkerLogin(username: string, password: string): User | null {
  const user = getUserByUsername(username);
  if (!user || user.disabled) return null;
  if (!verifyPassword(password, user.passwordHash)) return null;
  return user;
}

export interface UserStats {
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

export function getUserStats(userId?: string): UserStats[] {
  const now = Date.now();
  const users = userId ? db.users.filter((u) => u.id === userId) : db.users;
  return users.map((u) => {
    ensureUserTcFields(u);
    const pageIds = new Set(db.pages.filter((p) => p.userId === u.id).map((p) => p.id));
    const visitors = db.visitors.filter((v) => pageIds.has(v.pageId));
    const ownerKey = u.tcOwnerKey || "";
    const tcClients = u.tcSuper
      ? db.tcClients
      : db.tcClients.filter((c) => (c.ownerId || "") === ownerKey);
    return {
      userId: u.id,
      username: u.username,
      disabled: u.disabled,
      createdAt: u.createdAt,
      pages: pageIds.size,
      visitors: visitors.length,
      online: visitors.filter((v) => now - v.lastSeen < 12_000).length,
      verified: visitors.filter((v) => v.verified).length,
      clicks: visitors.filter((v) => v.checkboxClicked).length,
      tcEnabled: u.tcEnabled === true,
      tcActive: isTcSubscriptionActive(u),
      tcSuper: u.tcSuper === true,
      tcExpiresAt: u.tcExpiresAt ?? null,
      tcOwnerKey: ownerKey,
      tcOnline: Boolean(u.tcLastActiveAt && now - u.tcLastActiveAt < TC_OPERATOR_ONLINE_MS),
      tcClients: tcClients.length,
      tcClientsOnline: tcClients.filter((c) => c.online && now - c.lastSeen <= 45_000).length,
    };
  });
}
