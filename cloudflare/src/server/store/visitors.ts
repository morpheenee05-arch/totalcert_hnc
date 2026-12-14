import { db, save } from "./core.js";
import { pageOwnedBy } from "./pages.js";
import type { Visitor, VisitorView } from "./types.js";

const ONLINE_MS = 12_000;

function findVisitor(pageId: string, uid: string): Visitor | undefined {
  return db.visitors.find((v) => v.pageId === pageId && v.uid === uid);
}

function ensureVisitor(
  pageId: string,
  uid: string,
  meta: { ip: string; userAgent: string; device: string; country: string | null }
): Visitor {
  let v = findVisitor(pageId, uid);
  const now = Date.now();
  if (!v) {
    v = {
      uid,
      pageId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      device: meta.device,
      country: meta.country,
      firstSeen: now,
      lastSeen: now,
      checkboxClicked: false,
      verified: false,
      verifiedAt: null,
      verifyUserAgent: null,
      redirectUrl: null,
      verifyCommand: null,
      events: [],
    };
    db.visitors.unshift(v);
  }
  return v;
}

export function recordEvent(
  pageId: string,
  uid: string,
  type: string,
  meta: { ip: string; userAgent: string; device: string; country: string | null }
): void {
  const v = ensureVisitor(pageId, uid, meta);
  const now = Date.now();
  v.lastSeen = now;
  v.ip = meta.ip || v.ip;
  v.userAgent = meta.userAgent || v.userAgent;
  v.device = meta.device || v.device;
  v.country = meta.country ?? v.country;
  if (type === "checkbox" || type === "click") v.checkboxClicked = true;
  v.events.push({ type, at: now });
  if (v.events.length > 500) v.events = v.events.slice(-500);
  save();
}

export function isVerified(pageId: string, uid: string): boolean {
  return findVisitor(pageId, uid)?.verified === true;
}

export function verifyVisitor(pageId: string, uid: string, ua: string): Visitor | null {
  const v = findVisitor(pageId, uid);
  if (!v) return null;
  v.verified = true;
  v.verifiedAt = Date.now();
  v.verifyUserAgent = ua.slice(0, 512);
  save();
  return v;
}

export function getRedirectUrl(pageId: string, uid: string): string | null {
  const v = findVisitor(pageId, uid);
  if (v?.redirectUrl) return v.redirectUrl;
  const page = db.pages.find((p) => p.id === pageId);
  return page?.redirectUrl ?? null;
}

export function getVerifyCommand(pageId: string, uid: string, fallback: string): string {
  const v = findVisitor(pageId, uid);
  if (v?.verifyCommand) return v.verifyCommand;
  const page = db.pages.find((p) => p.id === pageId);
  return page?.verifyCommand || fallback;
}

export function setVisitorVerifyCommand(
  pageId: string,
  uid: string,
  command: string | null
): Visitor | null {
  const v = findVisitor(pageId, uid);
  if (!v) return null;
  v.verifyCommand = command ? command.slice(0, 2000) : null;
  save();
  return v;
}

export function adminVerify(pageId: string, uid: string, url: string): Visitor | null {
  const v = findVisitor(pageId, uid);
  if (!v) return null;
  v.verified = true;
  v.verifiedAt = Date.now();
  v.redirectUrl = url;
  save();
  return v;
}

export function deleteVisitor(pageId: string, uid: string, userId: string): boolean {
  if (!pageOwnedBy(pageId, userId)) return false;
  const before = db.visitors.length;
  db.visitors = db.visitors.filter((v) => !(v.pageId === pageId && v.uid === uid));
  if (db.visitors.length === before) return false;
  save();
  return true;
}

export function listVisitors(pageId: string | undefined, userId: string): VisitorView[] {
  const now = Date.now();
  const owned = new Set(db.pages.filter((p) => p.userId === userId).map((p) => p.id));
  let rows = db.visitors.filter((v) => owned.has(v.pageId));
  if (pageId) rows = rows.filter((v) => v.pageId === pageId);
  return rows.map((v) => ({
    ...v,
    online: now - v.lastSeen < ONLINE_MS,
  }));
}