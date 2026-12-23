/** Balisage Google for Jobs (schema.org JobPosting) et texte copiable d'une offre (section 6, publication). Pur. */
export type PublicOffer = {
  slug: string; title: string; description: string | null; city: string | null; duration_months: number | null;
  start_date: string | null; published_at: string | null; positions: number | null; company: string | null;
  deadline_at?: string | null;
};

export function jobPostingJsonLd(o: PublicOffer, baseUrl: string) {
  return {
    "@context": "https://schema.org/",
    "@type": "JobPosting",
    title: o.title,
    description: o.description ?? o.title,
    datePosted: (o.published_at ?? new Date().toISOString()).slice(0, 10),
    employmentType: "INTERN",
    ...(o.start_date ? { jobStartDate: o.start_date } : {}),
    ...(o.positions ? { totalJobOpenings: o.positions } : {}),
    ...(o.deadline_at ? { validThrough: o.deadline_at } : {}),
    hiringOrganization: { "@type": "Organization", name: o.company ?? "Entreprise" },
    jobLocation: {
      "@type": "Place",
      address: { "@type": "PostalAddress", ...(o.city ? { addressLocality: o.city } : {}), addressCountry: "MA" },
    },
    url: `${baseUrl.replace(/\/$/, "")}/offres/${o.slug}`,
  };
}

/** JSON sûr à insérer dans une balise <script> (empêche la fermeture prématurée). */
export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

export function offerPlainText(o: PublicOffer, baseUrl: string): string {
  return [
    `${o.title}${o.company ? ` · ${o.company}` : ""}`,
    [o.city, "Stage PFE", o.duration_months ? `${o.duration_months} mois` : null, o.start_date ? `début ${o.start_date}` : null].filter(Boolean).join(" · "),
    "",
    o.description ?? "",
    "",
    `Postuler : ${baseUrl.replace(/\/$/, "")}/offres/${o.slug}`,
  ].join("\n").trim();
}

export const isDemoOffer = (slug: string) => slug.startsWith("demo-");
