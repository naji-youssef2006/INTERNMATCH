import { describe, expect, it } from "vitest";
import { isDemoOffer, jobPostingJsonLd, offerPlainText, safeJsonForScript } from "@/lib/jobposting";

const offer = {
  slug: "data-engineer-abc123", title: "Data Engineer junior (PFE)", description: "Pipelines de données.", city: "Rabat",
  duration_months: 6, start_date: "2027-02-01", published_at: "2026-12-01T10:00:00Z", positions: 2, company: "OCP",
};

describe("JobPosting (schema.org)", () => {
  const ld = jobPostingJsonLd(offer, "https://pfematch.ma/");
  it("champs requis par Google for Jobs", () => {
    expect(ld["@type"]).toBe("JobPosting");
    expect(ld.title).toBe(offer.title);
    expect(ld.datePosted).toBe("2026-12-01");
    expect(ld.employmentType).toBe("INTERN");
    expect(ld.hiringOrganization.name).toBe("OCP");
    expect(ld.jobLocation.address).toEqual({ "@type": "PostalAddress", addressLocality: "Rabat", addressCountry: "MA" });
    expect(ld.url).toBe("https://pfematch.ma/offres/data-engineer-abc123");
  });
  it("aucune donnée de candidat ni de critère de score", () => {
    expect(JSON.stringify(ld)).not.toMatch(/score|weight|candidat/i);
  });
  it("JSON sûr dans <script> (pas d'injection de balise)", () => {
    const s = safeJsonForScript({ description: "</script><script>alert(1)</script>" });
    expect(s).not.toContain("</script>");
    expect(JSON.parse(s).description).toBe("</script><script>alert(1)</script>");
  });
});

describe("texte copiable et démonstration", () => {
  it("contient titre, entreprise, ville, durée et lien", () => {
    const t = offerPlainText(offer, "https://pfematch.ma");
    expect(t).toContain("Data Engineer junior (PFE) · OCP");
    expect(t).toContain("Rabat · Stage PFE · 6 mois");
    expect(t).toContain("https://pfematch.ma/offres/data-engineer-abc123");
  });
  it("offre de démonstration reconnue par son slug", () => {
    expect(isDemoOffer("demo-data-eng-1-ab12")).toBe(true);
    expect(isDemoOffer(offer.slug)).toBe(false);
  });
});
