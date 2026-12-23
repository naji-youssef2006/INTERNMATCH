/**
 * Vrai nom d'entreprise ? Exclut les libellés vides ou génériques (« PFE », « Stage PFE », « Projet PFE »,
 * « Entreprise », « Inconnu »...) et les codes de test (« P13 », « P14 xxxx », « test_... »). Pur.
 */
const GENERIC = /^(pfe|stage|stages|stage pfe|projet|projet pfe|project|offre|offres|entreprise|mon entreprise|company|societe|inconnu|inconnue|unknown|n\/?a|na|none|null|test|demo|demonstration|-|—|\?)$/;
const CODE_LIKE = /^(p\d{1,3}|pfe\s*\d*|test[\s_-]|demo[\s_-]|entreprise de\b)/;

export function isRealCompany(name: string | null | undefined): boolean {
  const n = (name ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  if (n.length < 2 || /^[\d\s.,_-]+$/.test(n)) return false;
  if (GENERIC.test(n) || CODE_LIKE.test(n)) return false;
  return /[a-z]{2,}/.test(n);
}

/**
 * Identifiant de test : « PFE P13 1 », « P13 d5b16104 »... (seeds de tests automatisés). Pur.
 * Mêmes motifs que le script de nettoyage SQL (supabase/cleanup/cleanup_test_offers.sql).
 */
export const TEST_TITLE_RE = /^PFE\s+P\d+/i;
export const TEST_NAME_RE = /^P\d+\s+[0-9a-f]{6,}$/i;
/** Titre de test exact : « PFE closed ». */
export const TEST_TITLE_EXACT_RE = /^PFE\s+closed$/i;
/** Suffixe hexadécimal en fin de titre (« PFE java c9c3d186 ») ; au moins un chiffre pour ne pas toucher un mot réel (« facade »). */
export const TEST_TITLE_HEX_RE = /\s(?=[0-9a-f]*\d)[0-9a-f]{6,}$/i;
/** Entreprise de test : « Test (5849b5) ». */
export const TEST_COMPANY_RE = /^test\s*\(/i;
export function looksLikeTestTitle(value: string | null | undefined): boolean {
  const v = (value ?? "").trim();
  return TEST_TITLE_RE.test(v) || TEST_TITLE_EXACT_RE.test(v) || TEST_TITLE_HEX_RE.test(v);
}
export function looksLikeTestCompany(value: string | null | undefined): boolean {
  const v = (value ?? "").trim();
  return TEST_NAME_RE.test(v) || TEST_COMPANY_RE.test(v) || TEST_TITLE_RE.test(v);
}
/** Titre ou nom d'entreprise ressemblant à un identifiant de test. */
export const looksLikeTestIdentifier = (value: string | null | undefined): boolean => looksLikeTestTitle(value) || looksLikeTestCompany(value);
/** Offre de test : titre ou nom d'entreprise ressemblant à un identifiant de test. */
export const isTestOffer = (o: { title?: string | null; company?: string | null }): boolean => looksLikeTestTitle(o.title) || looksLikeTestCompany(o.company);
/** Retire les offres de test (sans toucher aux autres). */
export const withoutTestOffers = <T extends { title?: string | null; company?: string | null }>(xs: T[]): T[] => xs.filter((x) => !isTestOffer(x));
/** Garde uniquement les éléments rattachés à une vraie entreprise, hors offres de test. */
export const withRealCompany = <T extends { company: string | null; title?: string | null }>(xs: T[]): T[] => withoutTestOffers(xs.filter((x) => isRealCompany(x.company)));
