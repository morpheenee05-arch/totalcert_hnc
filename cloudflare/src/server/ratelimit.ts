type Bucket = { n: number; resetAt: number };

const buckets = new Map<string, Bucket>();

export function ipKey(ip: string, tag: string): string {
  return `${tag}:${ip}`;
}

export function checkRateLimit(
  key: string,
  opts: { limit: number; windowMs: number }
): boolean {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { n: 0, resetAt: now + opts.windowMs };
    buckets.set(key, b);
  }
  if (b.n >= opts.limit) return false;
  b.n += 1;
  return true;
}