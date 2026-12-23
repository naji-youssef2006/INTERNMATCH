/** Pourcentages par catégorie (phase 10) : règle explicite d'ajustement à 100 %. Pur. */
export type Weights = { projects: number; certifications: number; experiences: number };
type K = keyof Weights;
const KEYS: K[] = ["projects", "certifications", "experiences"];

export const weightsTotal = (w: Weights) => KEYS.reduce((s, k) => s + (Number.isFinite(w[k]) ? w[k] : 0), 0);

/**
 * Ajuste à exactement 100 % : catégories sans critère à 0, répartition proportionnelle aux valeurs saisies
 * (parts égales si tout est à 0), arrondi à l'entier par la méthode des plus forts restes.
 */
export function normalizeWeights(w: Weights, has: Record<K, boolean>): Weights {
  const active = KEYS.filter((k) => has[k]);
  const out: Weights = { projects: 0, certifications: 0, experiences: 0 };
  if (!active.length) return out;
  const raw = active.map((k) => Math.max(0, Number.isFinite(w[k]) ? w[k] : 0));
  const sum = raw.reduce((a, b) => a + b, 0);
  const exact = active.map((_, i) => (sum > 0 ? (raw[i] / sum) * 100 : 100 / active.length));
  const floors = exact.map(Math.floor);
  let rest = 100 - floors.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, r: x - floors[i] })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    floors[i]++;
    rest--;
  }
  active.forEach((k, i) => (out[k] = floors[i]));
  return out;
}
