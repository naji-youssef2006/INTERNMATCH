/** Postes PFE ciblables (importable côté client : aucune dépendance serveur). */
export type RoleId = "fullstack" | "data_ai" | "cloud_devops" | "cybersecurity" | "mobile" | "backend";

export const ROLE_IDS: RoleId[] = ["fullstack", "data_ai", "cloud_devops", "cybersecurity", "mobile", "backend"];

export const ROLE_LABELS: Record<RoleId, { fr: string; en: string }> = {
  fullstack: { fr: "Full-Stack / Web", en: "Full-Stack / Web" },
  data_ai: { fr: "Data & IA", en: "Data & AI" },
  cloud_devops: { fr: "Cloud / DevOps", en: "Cloud / DevOps" },
  cybersecurity: { fr: "Cybersécurité", en: "Cybersecurity" },
  mobile: { fr: "Mobile", en: "Mobile" },
  backend: { fr: "Logiciel / Backend", en: "Software / Backend" },
};

export const isRoleId = (v: unknown): v is RoleId => typeof v === "string" && (ROLE_IDS as string[]).includes(v);
