/**
 * Remplissage du profil depuis la conversation : « je maîtrise Python et Docker, j'ai réalisé une application de
 * gestion de stock avec React (github.com/moi/stock), j'ai obtenu l'AZ-900, je vise un PFE DevOps ».
 * Extraction déterministe par dictionnaires (mêmes référentiels que le CV), jamais d'invention.
 * Rien n'est enregistré ici : l'étudiant confirme en un clic, par les actions habituelles (validation + RLS).
 */
import { normalizeKey } from "../import/normalize";
import { buildCertIndex, matchCertification } from "../certifications/match";
import { detectRole } from "../roles";
import type { RoleId } from "../roles-catalog";
import { findSkills, findTasks, type PrefillDictionary } from "./match";

export type ProfileFillProject = {
  name: string; description: string | null; source_url: string | null; demo_url: string | null; skills: string[]; tasks: string[];
};
export type ProfileFill = {
  skills: { skill_id: string; label: string }[];
  projects: ProfileFillProject[];
  certifications: { cert_id: string; name: string }[];
  /** Certifications nommées mais absentes du catalogue (saisie libre, à compléter). */
  otherCertifications: string[];
  targetRole: RoleId | null;
};
/** « une certif Scrum Master PSM I », « la certification ITIL 4 » : nom cité après le mot certification. */
const CERT_NAME = /certif(?:ication|icat)?s?\s+(?:en |de |d'|du |:\s*)?([\p{L}0-9][\p{L}0-9 +.#/-]{1,60}?)(?=\s+(?:et|en|depuis|obtenue?|validee?|chez|avec|aupres|cette|l'an|il y a)\b|[,.;!?()]|$)/iu;

const apos = (s: string) => s.replace(/[’`´]/g, "'");
/** Phrase à la première personne qui décrit le profil (et non une simple question). */
const STATEMENT = /(je maitrise|je connais|je sais (coder|programmer|utiliser)|je travaille (avec|sur|en)|j'?utilise|j'?ai (?:aussi |egalement |en plus |deja )?(de l'experience|des competences|deja |realise|developpe|cree|construit|fait|code|concu|monte|deploye|obtenu|passe|valide|un projet|une certif|travaille|appris)|j ai (?:aussi |egalement )?(realise|developpe|cree|construit|fait|code|obtenu|passe|valide|appris|travaille)|jai (realise|developpe|cree|fait|obtenu|passe)|mes competences|mon projet|mes projets|je suis certifie|i know|i master|i use|i built|i created|i developed|i made|i have built|i've built|my skills|my project|i passed|i got (the )?(az|aws|certif)|i am certified|i'm certified)/;
/** Possession au passé ou présent (« j'ai obtenu », « je détiens ») ; jamais un projet (« je veux passer l'AZ-900 »). */
const POSSESSION = /((j'?ai|j ai|jai)\s+(obtenu|passe|valide|reussi|eu|la|le|l'|une|un|aussi)\b|\b(obtenu|detiens|possede|certifiee?)\b|\bi (have|got|passed|earned|hold)\b|\bi('m| am) certified\b)/;
const PROJECT_CUE = /(projet|application|appli|site( web)?|plateforme|api|chatbot|dashboard|tableau de bord|bot|jeu|outil|systeme|app|project|website|platform|pipeline)/;
const CREATION = /(j'?ai|j ai|jai|nous avons|on a|i|we|i've|i have)\s+(\w+\s+)?(realise|developpe|cree|construit|fait|code|concu|monte|deploye|programme|built|created|developed|made|designed|coded)|mon projet|mon pfe|my project/;
const URL_RE = /https?:\/\/[^\s)>\],]+|(?:www\.)?github\.com\/[^\s)>\],]+/gi;
/** Objet du projet : « une application de gestion de stock », « un chatbot pour le support ». */
const OBJECT = /(?:un|une|mon|ma|a|an|my)\s+((?:application|appli|site web|site|plateforme|api|chatbot|dashboard|tableau de bord|bot|jeu|outil|systeme|app|pipeline|website|platform|project|projet)(?:\s+(?:web|mobile|de|d'|du|des|pour|qui|of|for|to)\s*[a-z0-9' -]{0,50}?)?)(?=\s+(?:avec|en utilisant|utilisant|sous|sur|grace|using|with|in|et|and)\b|[,.;:!?(]|$)/;

const collapse = (s: string) => apos(s).replace(/\s+/g, " ").trim();
const sentencesOf = (text: string) => collapse(text).split(/(?<=[.!?;])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

/** Message de chat qui décrit le profil de l'étudiant (test rapide, avant de charger les dictionnaires). */
export function looksLikeProfileStatement(text: string): boolean {
  return STATEMENT.test(normalizeKey(apos(text)));
}

function projectName(sentence: string, skills: string[], label: Map<string, string>): string {
  const n = normalizeKey(sentence);
  const quoted = /[«"“]\s*([^»"”]{2,80}?)\s*[»"”]/.exec(sentence)?.[1];
  if (quoted) return quoted.trim();
  const m = OBJECT.exec(n);
  if (m) {
    const at = m.index + m[0].indexOf(m[1]);
    // normalizeKey retire les accents caractère par caractère : mêmes positions => nom repris avec ses accents.
    const raw = (n.length === sentence.length ? sentence.slice(at, at + m[1].length) : m[1]).trim().replace(/\s+(de|d'|du|des|pour|qui|of|for|to)$/i, "");
    if (raw.length >= 3) return (raw.charAt(0).toUpperCase() + raw.slice(1)).slice(0, 120);
  }
  const names = skills.slice(0, 3).map((s) => label.get(s) ?? s);
  return names.length ? `Projet ${names.join(" / ")}` : "Mon projet";
}

/** Compétences, projets, certifications et objectif extraits d'un message ; null si rien d'exploitable. */
export function parseProfileMessage(raw: string, dict: PrefillDictionary): ProfileFill | null {
  const text = collapse(raw).slice(0, 4000);
  if (!looksLikeProfileStatement(text)) return null;
  const label = new Map(dict.skills.map((s) => [s.skill_id, s.label]));
  const taskIds = dict.tasks.map((t) => t.id);
  const skills = findSkills(text, dict.skills).slice(0, 40);

  // Projets : une phrase de création qui nomme un objet (application, site, API...) ou contient un lien.
  const sents = sentencesOf(text);
  const projects: ProfileFillProject[] = [];
  for (const s of sents) {
    const n = normalizeKey(s);
    const urls = [...s.matchAll(URL_RE)].map((m) => (m[0].startsWith("http") ? m[0] : `https://${m[0]}`).replace(/[.,;:!?)]+$/, ""));
    if (!(CREATION.test(n) && (PROJECT_CUE.test(n) || urls.length))) continue;
    const own = findSkills(s, dict.skills);
    const gh = urls.find((u) => /github\.com\/[^/]+\/[^/\s]+/i.test(u)) ?? null;
    projects.push({
      name: projectName(s, own, label),
      description: s.replace(URL_RE, "").trim().slice(0, 2000) || null,
      source_url: gh,
      demo_url: urls.find((u) => u !== gh && !/github\.com/i.test(u)) ?? null,
      skills: own,
      tasks: findTasks(s, taskIds),
    });
    if (projects.length >= 5) break;
  }
  // Un seul projet : il reçoit aussi les compétences citées ailleurs dans le message (« ... avec Python. J'ai aussi utilisé Docker »).
  if (projects.length === 1) projects[0].skills = [...new Set([...projects[0].skills, ...skills])];

  // Certifications : seulement si l'étudiant dit les avoir (« j'ai obtenu l'AZ-900 »), jamais pour une question.
  const index = buildCertIndex(dict.certs);
  const name = new Map(dict.certs.map((c) => [c.cert_id, c.name]));
  const certIds = new Set<string>();
  const otherCerts = new Set<string>();
  for (const s of sents) {
    if (!POSSESSION.test(normalizeKey(s))) continue;
    const before = certIds.size;
    const pieces = [s, ...s.split(/\s*[,;]\s*|\s+(?:et|and|ainsi que)\s+/i)];
    for (const piece of pieces) {
      const cleaned = piece.replace(/^(?:.*?\b(?:obtenu|passe|passé|valide|validé|detiens|détiens|possede|possède|got|passed|earned|have)\s+(?:la |le |l'|une |un |the |a |an )?(?:certification |certificat |certif )?)/i, "").replace(/[.!?]+$/, "").trim();
      const id = matchCertification(cleaned, index) ?? matchCertification(piece.trim(), index);
      if (id) certIds.add(id);
    }
    for (const code of s.match(/\b[A-Z]{2,5}-?[A-Z]?\d{2,4}\b/g) ?? []) {
      const id = matchCertification(code, index);
      if (id) certIds.add(id);
    }
    // Rien au catalogue dans cette phrase : le nom cité est conservé en saisie libre.
    const named = certIds.size === before ? CERT_NAME.exec(s)?.[1]?.trim() : undefined;
    if (named && named.length >= 2) otherCerts.add(named.slice(0, 120));
  }

  const fill: ProfileFill = {
    skills: skills.map((id) => ({ skill_id: id, label: label.get(id) ?? id })),
    projects,
    certifications: [...certIds].slice(0, 10).map((id) => ({ cert_id: id, name: name.get(id) ?? id })),
    otherCertifications: [...otherCerts].slice(0, 10),
    targetRole: detectRole(text),
  };
  return fill.skills.length || fill.projects.length || fill.certifications.length || fill.otherCertifications.length ? fill : null;
}
