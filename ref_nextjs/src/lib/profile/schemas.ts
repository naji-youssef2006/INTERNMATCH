/** Schémas zod des étapes du profil (validation serveur, section 15.3). */
import { z } from "zod";

const optText = (max: number) =>
  z.string().trim().max(max).optional().transform((v) => (v ? v : null));

export const PROJECT_KINDS = [
  "Backend", "Front-end", "Full stack", "Data / pipeline", "Modèle ML", "Mobile", "DevOps / infra", "Autre",
] as const;
export const POSITION_TYPES = ["stage", "cdd", "cdi", "freelance", "projet_academique", "associatif"] as const;
export const POSITION_TYPE_LABELS: Record<(typeof POSITION_TYPES)[number], string> = {
  stage: "Stage", cdd: "CDD", cdi: "CDI", freelance: "Freelance",
  projet_academique: "Projet académique", associatif: "Associatif",
};
export const ROLE_MIN_CHARS = 20; // aligné sur app_config.role_specified_min_chars

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    try {
      return ["http:", "https:"].includes(new URL(v).protocol);
    } catch {
      return false;
    }
  }, "URL invalide (http ou https)");

export const step1Schema = z
  .object({
    full_name: z.string().trim().min(2, "Nom obligatoire").max(120),
    email: z.email("Email invalide").max(200),
    phone: z
      .string()
      .trim()
      .max(20)
      .optional()
      .transform((v) => (v ? v.replace(/[\s.-]/g, "") : null))
      .refine((v) => v === null || /^\+\d{8,15}$/.test(v), "Format international attendu (+212...)"),
    city: z.string().trim().min(1, "Ville obligatoire").max(80),
    institution_id: optText(200),
    institution_free_text: optText(200),
    study_level: z.string().trim().min(1, "Niveau d'études obligatoire").max(60),
    field: optText(120),
    graduation_year: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v ? Number(v) : null))
      .refine((v) => v === null || (Number.isInteger(v) && v >= 2000 && v <= 2100), "Année invalide"),
    github_username: z
      .string()
      .trim()
      .max(39)
      .optional()
      .transform((v) => (v ? v.replace(/^@/, "") : null))
      .refine((v) => v === null || /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(v), "Identifiant GitHub invalide"),
  })
  .refine((d) => d.institution_id || d.institution_free_text, {
    message: "Établissement obligatoire (liste ou saisie libre)",
    path: ["institution_id"],
  });

export const projectSchema = z
  .object({
    name: z.string().trim().min(1, "Nom du projet obligatoire").max(120),
    kind: z.enum(PROJECT_KINDS).nullable().optional(),
    description: optText(2000),
    source_url: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v ? v : null))
      .pipe(httpUrl.nullable()),
    is_team_project: z.boolean(),
    role_text: optText(500),
    declared_tasks: z.array(z.string().max(60)).max(30),
    declared_skills: z.array(z.string().max(200)).max(50),
    // Phase 9 : preuves sans dépôt public.
    demo_url: z.string().trim().optional().transform((v) => (v ? v : null)).pipe(httpUrl.nullable()),
    video_url: z.string().trim().optional().transform((v) => (v ? v : null)).pipe(httpUrl.nullable()),
    architecture: optText(4000),
    attestation_ref: optText(500),
  })
  .refine((d) => !d.is_team_project || (d.role_text?.length ?? 0) > 0, {
    message: "Votre rôle est obligatoire pour un projet en équipe",
    path: ["role_text"],
  });

export const experienceSchema = z
  .object({
    company_name: z.string().trim().min(1, "Entreprise obligatoire").max(200),
    sector: optText(80),
    position: optText(120),
    position_type: z.enum(POSITION_TYPES).nullable(),
    start_date: z.iso.date().nullable(),
    end_date: z.iso.date().nullable(),
    missions: z.array(z.string().max(60)).max(20),
  })
  .refine((d) => !d.start_date || !d.end_date || d.start_date <= d.end_date, {
    message: "La date de fin doit suivre la date de début",
    path: ["end_date"],
  });

export type Step1Input = z.infer<typeof step1Schema>;
export type ProjectInput = z.infer<typeof projectSchema>;
export type ExperienceInput = z.infer<typeof experienceSchema>;
