import { randomBytes, randomUUID } from "node:crypto";
import { db, save } from "./core.js";
import type { Page, PageType, VerifyMode } from "./types.js";

function pagePath(siteName: string, longPath: boolean, pageType: PageType): string {
  if (pageType === "youtube") {
    return `yt/${randomBytes(6).toString("hex")}`;
  }
  if (longPath) {
    return `${siteName}/${randomBytes(5).toString("hex")}`;
  }
  return siteName;
}

export function createPage(
  userId: string,
  siteName: string,
  icon: string | null,
  longPath: boolean,
  redirectUrl: string | null,
  pageType: PageType,
  comment: string | null,
  verifyCommand: string | null,
  verifyMode: VerifyMode
): Page {
  const now = Date.now();
  const page: Page = {
    id: randomUUID().replace(/-/g, "").slice(0, 16),
    userId,
    siteName,
    icon,
    path: pagePath(siteName, longPath, pageType),
    redirectUrl,
    comment,
    pageType,
    verifyCommand,
    verifyMode,
    createdAt: now,
  };
  db.pages.unshift(page);
  save();
  return page;
}

export function listPages(userId: string): Page[] {
  return db.pages.filter((p) => p.userId === userId);
}

export function getPage(id: string): Page | undefined {
  return db.pages.find((p) => p.id === id);
}

export function getPageByPath(path: string): Page | undefined {
  const norm = String(path ?? "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  if (!norm) return undefined;
  return db.pages.find((p) => p.path === norm || norm.startsWith(`${p.path}/`));
}

export function getPageBySite(siteName: string, userId: string): Page | undefined {
  const key = siteName.trim().toLowerCase();
  return db.pages.find((p) => p.userId === userId && p.siteName.toLowerCase() === key);
}

export function deletePage(id: string, userId: string): boolean {
  const before = db.pages.length;
  db.pages = db.pages.filter((p) => !(p.id === id && p.userId === userId));
  db.visitors = db.visitors.filter((v) => v.pageId !== id);
  if (db.pages.length === before) return false;
  save();
  return true;
}

export function pageOwnedBy(pageId: string, userId: string): boolean {
  const p = db.pages.find((x) => x.id === pageId);
  return p?.userId === userId;
}