/** classifyCertification (section 10) : proposition de classement d'une certification inconnue, validée par l'admin. */
import { z } from "zod";
import { CATEGORY_IDS } from "../import/mappers";
import { normalizeKey } from "../import/normalize";
import { CATEGORY_LABELS, EXAM_TYPES, LEVELS } from "../certifications/labels";
import type { LlmClient } from "./client";
import { runLlmFunction, type LlmCacheStore } from "./run";

export const CLASSIFY_CERTIFICATION = "classifyCertification";

export const certificationClassificationSchema = z
  .object({
    category_id: z.enum(CATEGORY_IDS),
    subcategory: z.string().trim().max(80).nullable().default(null),
    level: z.enum(LEVELS).nullable().default(null),
    exam_type: z.enum(EXAM_TYPES).nullable().default(null),
    skills: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  })
  .strict();

export type CertificationClassification = z.infer<typeof certificationClassificationSchema>;

/** Entrée normalisée : uniquement des informations sur la certification (aucune donnée personnelle). */
export function classificationInput(name: string, issuer: string | null, description: string | null) {
  return {
    name: normalizeKey(name).slice(0, 200),
    issuer: normalizeKey(issuer).slice(0, 120),
    description: normalizeKey(description).slice(0, 1000),
  };
}

export function classificationPrompt(input: ReturnType<typeof classificationInput>) {
  const categories = CATEGORY_IDS.map((c) => `- ${c} : ${CATEGORY_LABELS[c]}`).join("\n");
  return {
    system: [
      "Tu classes des certifications professionnelles (informatique surtout). Tu ne notes rien.",
      "Réponds uniquement par un objet JSON, sans texte autour, avec exactement les clés :",
      '{"category_id": string, "subcategory": string|null, "level": string|null, "exam_type": string|null, "skills": string[]}',
      `category_id parmi :\n${categories}`,
      `level parmi : ${LEVELS.join(", ")} (null si inconnu).`,
      `exam_type parmi : ${EXAM_TYPES.join(", ")} (null si inconnu).`,
      "subcategory : précision courte en français (ex. « sécurité cloud »).",
      "skills : au plus 15 noms d'outils ou de compétences techniques (ex. Python, Kubernetes).",
      "Si la certification est inconnue, choisis la catégorie la plus probable d'après le nom et l'émetteur.",
    ].join("\n"),
    user: JSON.stringify(input),
  };
}

export async function classifyCertification(
  args: { name: string; issuer: string | null; description?: string | null },
  deps: { client: LlmClient | null; cache: LlmCacheStore },
) {
  const input = classificationInput(args.name, args.issuer, args.description ?? null);
  return runLlmFunction({
    functionName: CLASSIFY_CERTIFICATION,
    input,
    prompt: classificationPrompt(input),
    schema: certificationClassificationSchema,
    client: deps.client,
    cache: deps.cache,
  });
}
