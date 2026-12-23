export interface MatchBreakdown {
  skillScore: number;
  certScore: number;
  locationBonus: number;
  total: number;
}

export interface InternshipOffer {
  id: string;
  title: string;
  company: string;
  location: string;
  requiredSkills: string[];
}

export interface CandidateSummary {
  id: string;
  fullName: string;
  skills: string[];
  certifications: string[];
}
