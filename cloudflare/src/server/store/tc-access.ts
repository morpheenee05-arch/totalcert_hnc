import { randomUUID } from "node:crypto";
import { hashPassword, verifyPassword } from "../auth.js";
import { db, save, saveImmediate } from "./core.js";
import { getSession, touchSessionActivity } from "./sessions.js";
import type { User } from "./types.js";

function findUser(id: string): User | undefined {
  return db.users.find((u) => u.id === id);
}

function findUserByUsername(username: string): User | undefined {
  const key = username.trim().toLowerCase();
  return db.users.find((u) => u.username === key);
}

/** Universal TotalControl operator — sees every client. Change password after first login. */
export const TC_ROOT_USERNAME = "tc_root";
export const TC_ROOT_TEMP_PASSWORD = "Hx7mK2-TcRoot-9pQ4";

/** Panel presence: active if API hit within this window. */
export const TC_OPERATOR_ONLINE_MS = 90_000;

export interface TcActor {
  /** Session token */
  token: string;
  /** Linked user id (null for legacy admin-password session). */
  userId: string | null;
  username: string;
  /** Sees all owners' clients. */
  super: boolean;
  /** Build owner key for this operator (null when super). */
  ownerKey: string | null;
  /** Subscription still valid (supers always true). */
  active: boolean;
  expiresAt: number | null;
}

export function makeOwnerKey(): string {
  return randomUUID().replace(/-/g, "");
}

/** Ensure TC fields exist on a user object (migrate in place). */
export function ensureUserTcFields(u: User): User {
  let changed = false;
  if (typeof u.tcEnabled !== "boolean") {
    u.tcEnabled = false;
    changed = true;
  }
  if (!("tcExpiresAt" in u) || (u.tcExpiresAt !== null && typeof u.tcExpiresAt !== "number")) {
    u.tcExpiresAt = null;
    changed = true;
  }
  if (typeof u.tcSuper !== "boolean") {
    u.tcSuper = false;
    changed = true;
  }
  if (!u.tcOwnerKey || typeof u.tcOwnerKey !== "string" || u.tcOwnerKey.length < 16) {
    u.tcOwnerKey = makeOwnerKey();
    changed = true;
  }
  if (!("tcLastActiveAt" in u)) {
    u.tcLastActiveAt = null;
    changed = true;
  }
  if (changed) save();
  return u;
}

/** Create / repair the universal TC root account. */
export function ensureTcRootUser(): User {
  let user = findUserByUsername(TC_ROOT_USERNAME);
  if (!user) {
    user = {
      id: randomUUID().replace(/-/g, "").slice(0, 12),
      username: TC_ROOT_USERNAME,
      passwordHash: hashPassword(TC_ROOT_TEMP_PASSWORD),
      createdAt: Date.now(),
      disabled: false,
      tcEnabled: true,
      tcExpiresAt: null,
      tcSuper: true,
      tcOwnerKey: makeOwnerKey(),
      tcLastActiveAt: null,
    };
    db.users.unshift(user);
    saveImmediate();
    console.log(
      `[tc] universal operator created: user=${TC_ROOT_USERNAME} tempPassword=${TC_ROOT_TEMP_PASSWORD}`
    );
    return user;
  }
  ensureUserTcFields(user);
  if (!user.tcSuper || !user.tcEnabled) {
    user.tcSuper = true;
    user.tcEnabled = true;
    user.tcExpiresAt = null;
    saveImmediate();
  }
  return user;
}

export function isTcSubscriptionActive(u: User): boolean {
  if (u.disabled || !u.tcEnabled) return false;
  if (u.tcSuper) return true;
  if (u.tcExpiresAt == null) return false;
  return u.tcExpiresAt > Date.now();
}

export function durationToMs(parts: {
  months?: number;
  days?: number;
  hours?: number;
}): number {
  const months = Math.max(0, Math.floor(Number(parts.months) || 0));
  const days = Math.max(0, Math.floor(Number(parts.days) || 0));
  const hours = Math.max(0, Math.floor(Number(parts.hours) || 0));
  // Approximate month = 30 days
  return ((months * 30 + days) * 24 + hours) * 60 * 60 * 1000;
}

export function grantTcAccess(
  userId: string,
  opts: {
    enabled?: boolean;
    months?: number;
    days?: number;
    hours?: number;
    /** Replace expiry absolutely (ms). null = clear */
    expiresAt?: number | null;
    tcSuper?: boolean;
  }
): { ok: true; user: User } | { error: string } {
  const user = findUser(userId);
  if (!user) return { error: "user not found" };
  ensureUserTcFields(user);

  if (typeof opts.tcSuper === "boolean") {
    user.tcSuper = opts.tcSuper;
    if (opts.tcSuper) {
      user.tcEnabled = true;
      user.tcExpiresAt = null;
    }
  }

  if (typeof opts.enabled === "boolean") {
    user.tcEnabled = opts.enabled;
    if (!opts.enabled && !user.tcSuper) {
      user.tcExpiresAt = null;
    }
  }

  // Only touch expiry when explicitly provided (null clears; number sets).
  // Do NOT use `"expiresAt" in opts` — callers often pass expiresAt: undefined.
  if (opts.expiresAt !== undefined) {
    user.tcExpiresAt = opts.expiresAt;
  } else {
    const add = durationToMs(opts);
    if (add > 0) {
      user.tcEnabled = true;
      const base =
        user.tcExpiresAt && user.tcExpiresAt > Date.now() ? user.tcExpiresAt : Date.now();
      user.tcExpiresAt = base + add;
    }
  }

  if (user.tcSuper) {
    user.tcEnabled = true;
    user.tcExpiresAt = null;
  }

  saveImmediate();
  return { ok: true, user };
}

export function publicUser(u: User): Record<string, unknown> {
  ensureUserTcFields(u);
  return {
    id: u.id,
    username: u.username,
    createdAt: u.createdAt,
    disabled: u.disabled,
    tcEnabled: u.tcEnabled,
    tcExpiresAt: u.tcExpiresAt,
    tcSuper: u.tcSuper,
    tcOwnerKey: u.tcOwnerKey,
    tcLastActiveAt: u.tcLastActiveAt,
    tcActive: isTcSubscriptionActive(u),
    tcOnline: Boolean(
      u.tcLastActiveAt && Date.now() - u.tcLastActiveAt < TC_OPERATOR_ONLINE_MS
    ),
  };
}

export function verifyTcLogin(
  username: string,
  password: string
): { ok: true; user: User } | { error: string } {
  const user = findUserByUsername(username);
  if (!user || user.disabled) return { error: "invalid credentials" };
  ensureUserTcFields(user);
  if (!verifyPassword(password, user.passwordHash)) return { error: "invalid credentials" };
  if (!user.tcEnabled && !user.tcSuper) return { error: "TotalControl access not granted" };
  if (!isTcSubscriptionActive(user)) return { error: "subscription expired" };
  return { ok: true, user };
}

export function resolveTcActor(token: string): TcActor | null {
  const s = getSession(token);
  if (!s || s.role !== "totalcontrol") return null;

  if (s.tcSuper && !s.userId) {
    // Legacy admin-password session
    return {
      token: s.token,
      userId: null,
      username: "admin",
      super: true,
      ownerKey: null,
      active: true,
      expiresAt: null,
    };
  }

  if (!s.userId) return null;
  const user = findUser(s.userId);
  if (!user || user.disabled) return null;
  ensureUserTcFields(user);
  const active = isTcSubscriptionActive(user);
  return {
    token: s.token,
    userId: user.id,
    username: user.username,
    super: user.tcSuper === true,
    ownerKey: user.tcSuper ? null : (user.tcOwnerKey ?? null),
    active,
    expiresAt: user.tcExpiresAt ?? null,
  };
}

export function touchTcOperator(actor: TcActor): void {
  touchSessionActivity(actor.token);
  if (actor.userId) {
    const u = findUser(actor.userId);
    if (u) {
      u.tcLastActiveAt = Date.now();
      save();
    }
  }
}

export function canAccessClient(actor: TcActor, clientOwnerId: string | null | undefined): boolean {
  if (!actor.active) return false;
  if (actor.super) return true;
  if (!actor.ownerKey) return false;
  if (!clientOwnerId) return false;
  return clientOwnerId === actor.ownerKey;
}

export function listOnlineTcOperators(): Array<{
  username: string;
  userId: string | null;
  super: boolean;
  lastActiveAt: number;
}> {
  const now = Date.now();
  const out: Array<{
    username: string;
    userId: string | null;
    super: boolean;
    lastActiveAt: number;
  }> = [];
  const seen = new Set<string>();

  for (const s of db.sessions) {
    if (s.role !== "totalcontrol") continue;
    const last = s.lastActiveAt ?? s.createdAt;
    if (now - last > TC_OPERATOR_ONLINE_MS) continue;
    if (s.userId) {
      if (seen.has(s.userId)) continue;
      seen.add(s.userId);
      const u = findUser(s.userId);
      if (!u) continue;
      out.push({
        username: u.username,
        userId: u.id,
        super: u.tcSuper === true,
        lastActiveAt: Math.max(last, u.tcLastActiveAt ?? 0),
      });
    } else if (s.tcSuper) {
      const key = "admin";
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ username: "admin", userId: null, super: true, lastActiveAt: last });
    }
  }
  return out.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
}

export function normalizeOwnerId(raw: unknown): string | null {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-f0-9]/g, "")
    .slice(0, 64);
  return s.length >= 16 ? s : null;
}
