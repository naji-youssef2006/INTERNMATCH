/** Logique pure de la dictée vocale (Web Speech API), testée sans navigateur. */

/** Erreurs fatales : on arrête et on explique. Les autres (silence, coupure) déclenchent une relance. */
export const FATAL_SPEECH_ERRORS = new Set(["not-allowed", "service-not-allowed", "audio-capture", "language-not-supported", "bad-grammar"]);

export function speechErrorMessage(code: string): string | null {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Micro bloqué : autorise l'accès au micro pour ce site (icône à gauche de l'adresse), puis réessaie.";
    case "audio-capture":
      return "Aucun micro détecté : branche ou active un micro, puis réessaie.";
    case "network":
      return "Service de reconnaissance vocale injoignable : vérifie ta connexion internet.";
    case "language-not-supported":
      return "Langue non prise en charge par la dictée de ce navigateur.";
    case "no-speech":
    case "aborted":
      return null; // silence ou arrêt volontaire : pas une erreur à afficher
    default:
      return "Dictée interrompue : réessaie.";
  }
}

/**
 * Partie nouvelle d'un résultat final. Chrome Android renvoie des résultats cumulés (« bonjour », puis
 * « bonjour je cherche ») : on ne garde que ce qui n'a pas encore été émis, pour éviter les doublons.
 */
export function newFinalText(previous: string, final: string): string {
  const prev = previous.trim();
  const next = final.trim();
  if (!next) return "";
  if (!prev) return next;
  const p = prev.toLowerCase();
  const n = next.toLowerCase();
  if (n === p || p.endsWith(n)) return "";
  if (n.startsWith(p)) return next.slice(prev.length).trim();
  return next;
}

/** Ajoute un morceau dicté à un texte existant (espace ou retour à la ligne). */
export const appendDictation = (current: string, chunk: string, separator: " " | "\n" = " ") => {
  const c = chunk.trim();
  if (!c) return current;
  return current.trim() ? `${current.replace(/\s+$/, "")}${separator}${c}` : c;
};

/** Langue de dictée : français par défaut, anglais si la page ou le navigateur est en anglais. */
export const speechLang = (pref?: string | null) => (pref?.toLowerCase().startsWith("en") ? "en-US" : "fr-FR");
