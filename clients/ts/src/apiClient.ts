import type { CandidateSummary, InternshipOffer, MatchBreakdown } from "./types";

export interface ClientConfig {
  baseUrl: string;
  timeoutMs?: number;
}

export class InternMatchClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(config: ClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = config.timeoutMs ?? 8000;
  }

  async health(): Promise<{ status: string; service: string }> {
    return this.request<{ status: string; service: string }>("/health");
  }

  async listOffers(query = ""): Promise<InternshipOffer[]> {
    const q = query ? `?q=${encodeURIComponent(query)}` : "";
    return this.request<InternshipOffer[]>(`/offers${q}`);
  }

  async scoreMatch(
    candidate: CandidateSummary,
    offerId: string,
    sameRegion = false
  ): Promise<MatchBreakdown> {
    return this.request<MatchBreakdown>("/matching/score", {
      method: "POST",
      body: JSON.stringify({
        candidate_id: candidate.id,
        skills: candidate.skills,
        certifications: candidate.certifications,
        offer_id: offerId,
        same_region: sameRegion,
      }),
    });
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          ...(init?.headers ?? {}),
        },
      });
      if (!response.ok) {
        throw new Error(`InternMatch API error: ${response.status}`);
      }
      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }
}
