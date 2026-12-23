/** Détection de langue FR / EN (pure, déterministe, importable côté client). */
import { normalizeKey } from "../import/normalize";

export type Lang = "fr" | "en";

const EN_WORDS = new Set([
  "hi", "hello", "hey", "hiya", "thanks", "thank", "please", "how", "what", "which", "why", "who", "where", "when", "can", "could",
  "should", "would", "want", "need", "i'm", "im", "my", "the", "for", "internship", "skills", "skill", "recommend", "help",
  "morning", "evening", "afternoon", "is", "are", "do", "does", "you", "your", "and", "with", "about", "best", "good", "great",
  "certificates", "projects", "project", "ideas", "idea", "improve", "learn", "show", "tell",
  "an", "of", "to", "in", "it", "this", "that", "doing", "going", "fine", "yes", "weak", "trend", "bye", "goodbye",
]);
const FR_WORDS = new Set([
  "bonjour", "bonsoir", "salut", "coucou", "merci", "ca", "va", "comment", "quel", "quelle", "quels", "quelles", "pourquoi", "je",
  "j'ai", "tu", "vous", "mon", "ma", "mes", "le", "la", "les", "des", "du", "un", "une", "pour", "avec", "stage", "est-ce", "aide",
  "svp", "s'il", "veux", "voudrais", "peux", "dois", "est", "sont", "et", "ou", "sur", "dans", "moi", "toi", "quoi", "faire", "bien",
  "oui", "non", "competences", "projets", "idee", "idees", "ameliorer", "apprendre", "montre", "dis", "points", "faibles", "plan",
  "tendances", "poste", "entreprises", "demandent", "plus", "certifications",
]);

/** Langue du message ; égalité (ex. « DevOps », « Data Engineer ») : langue précédente, sinon français. */
export function detectLang(text: string, previous: Lang | null = null): Lang {
  const words = normalizeKey(text).replace(/[?!.,;:()«»"]/g, " ").split(/\s+/).filter(Boolean);
  let en = 0;
  let fr = 0;
  for (const w of words) {
    // Mots communs aux deux langues (« plan », « certifications ») : ne départagent pas.
    const e = EN_WORDS.has(w);
    const f = FR_WORDS.has(w);
    if (e && !f) en++;
    else if (f && !e) fr++;
  }
  if (en > fr) return "en";
  if (fr > en) return "fr";
  return previous ?? "fr";
}

/** Langue de la conversation : dernier message utilisateur qui permet de trancher. */
export function conversationLang(history: { role: string; content: string }[]): Lang | null {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role !== "user") continue;
    const a = detectLang(history[i].content, null);
    const b = detectLang(history[i].content, "en");
    if (a === b) return a; // langue nette (indépendante du repli)
  }
  return null;
}
