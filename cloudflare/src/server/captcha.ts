import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const sessions = new Map<
  string,
  { pageId: string; uid: string; round: number; answer: number[] }
>();

let datasetOk = false;

export function initCaptchaDataset(publicDir: string): void {
  const hint = join(publicDir, "Google_Recaptcha_V2_Images_Dataset");
  datasetOk = existsSync(hint);
  if (!datasetOk) {
    console.warn("  Captcha dataset missing — /captcha disabled (optional for TotalControl).");
  }
}

export function datasetReady(): boolean {
  return datasetOk;
}

export function startCaptchaSession(pageId: string, uid: string) {
  return createCaptchaChallenge(pageId, uid);
}

export function createCaptchaChallenge(pageId: string, uid: string) {
  const challengeId = randomBytes(8).toString("hex");
  const answer = [0, 1, 2];
  sessions.set(challengeId, { pageId, uid, round: 1, answer });
  return {
    ok: true,
    challengeId,
    round: 1,
    images: [] as string[],
    prompt: "Dataset unavailable locally",
  };
}

export function verifyCaptchaChallenge(
  challengeId: string,
  pageId: string,
  uid: string,
  selected: number[]
): { ok: boolean; captchaComplete?: boolean; error?: string } {
  const s = sessions.get(challengeId);
  if (!s || s.pageId !== pageId || s.uid !== uid) {
    return { ok: false, error: "expired" };
  }
  if (!datasetOk) {
    return { ok: true, captchaComplete: true };
  }
  const match =
    selected.length === s.answer.length && selected.every((n, i) => n === s.answer[i]);
  if (!match) return { ok: false, error: "incorrect" };
  sessions.delete(challengeId);
  return { ok: true, captchaComplete: true };
}