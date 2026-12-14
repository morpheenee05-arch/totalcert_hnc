import { config, turnstileEnabled } from "./config.js";

export async function verifyToken(
  token: string,
  _ip: string | null
): Promise<{ success: boolean; demo?: boolean; errors?: string[] }> {
  if (!token) return { success: false, errors: ["missing-token"] };
  if (!turnstileEnabled()) {
    return { success: true, demo: true };
  }
  try {
    const body = new URLSearchParams({
      secret: config.turnstileSecretKey,
      response: token,
    });
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    return {
      success: data.success === true,
      errors: data["error-codes"],
    };
  } catch {
    return { success: false, errors: ["verify-failed"] };
  }
}