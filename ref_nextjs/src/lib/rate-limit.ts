/**
 * Limitation de débit simple en mémoire (fenêtre glissante), par clé.
 * Limite : par instance de serveur. À remplacer par un stockage partagé si plusieurs instances.
 */
export const GITHUB_ANALYSIS_LIMIT = { max: 10, windowMs: 60 * 60 * 1000 };

const hits = new Map<string, number[]>();

export function checkRateLimit(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}

export function resetRateLimits() {
  hits.clear();
}
