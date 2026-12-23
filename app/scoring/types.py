"""Types du moteur de score. Aucune dépendance réseau ni LLM."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal, Optional

ENGINE_VERSION = "1.0.0"

EvidenceLevel = Literal["proven", "link", "declared", "failed"]
ReliabilitySignal = Literal["public_link", "active_repo", "role_specified"]
ProfileMode = Literal["standard", "balanced", "specialist"]
CategoryKey = Literal["projects", "certifications", "experiences"]
Tier = int  # 1, 2 ou 3

PROFILE_MODES: tuple[str, ...] = ("standard", "balanced", "specialist")
DEFAULT_TIER_POINTS: dict[int, float] = {1: 5, 2: 3, 3: 1}


@dataclass
class Weights:
    projects: float = 0
    certifications: float = 0
    experiences: float = 0

    def get(self, key: str) -> float:
        return getattr(self, key)


@dataclass
class PointRule:
    id: str
    points: float


@dataclass
class ReliabilityRule:
    signal: ReliabilitySignal
    points: float


@dataclass
class ProjectRules:
    required_tools: list[PointRule] = field(default_factory=list)
    desired_tools: list[PointRule] = field(default_factory=list)
    tasks: list[PointRule] = field(default_factory=list)
    reliability: list[ReliabilityRule] = field(default_factory=list)
    related_tools: list[str] = field(default_factory=list)


@dataclass
class CertRule:
    cert_id: str
    category_id: str
    tier: int
    points: float


@dataclass
class IssuerRule:
    issuer_id: str
    category_id: str
    tier: int
    points: float


@dataclass
class CertificationRules:
    categories: list[str] = field(default_factory=list)
    tier_points: dict[str, dict[int, float]] = field(default_factory=dict)
    cert_rules: list[CertRule] = field(default_factory=list)
    issuer_rules: list[IssuerRule] = field(default_factory=list)
    cap_points: float = 0
    max_per_category: int = 3
    expired_factor: float = 0.5


@dataclass
class DurationRule:
    over24: float
    from12to24: float
    under12: float


@dataclass
class ExperienceRules:
    duration: Optional[DurationRule] = None
    missions: list[PointRule] = field(default_factory=list)
    position_types: list[PointRule] = field(default_factory=list)
    sectors: list[PointRule] = field(default_factory=list)


@dataclass
class OfferRules:
    weights: Weights
    projects: ProjectRules = field(default_factory=ProjectRules)
    certifications: CertificationRules = field(default_factory=CertificationRules)
    experiences: ExperienceRules = field(default_factory=ExperienceRules)
    labels: dict[str, str] = field(default_factory=dict)
    profile_mode: Optional[ProfileMode] = None


@dataclass
class SkillEvidence:
    skill_id: str
    evidence: EvidenceLevel
    detail: Optional[str] = None
    confidence: Optional[float] = None


@dataclass
class TaskEvidence:
    task_id: str
    evidence: EvidenceLevel
    confidence: Optional[float] = None


@dataclass
class CandidateProject:
    id: str
    name: str
    skills: list[SkillEvidence] = field(default_factory=list)
    tasks: list[TaskEvidence] = field(default_factory=list)
    proof_tier: Optional[int] = None
    public_repo: bool = False
    pushed_at: Optional[str] = None
    commits: int = 0
    is_team: bool = False
    role_text: Optional[str] = None


@dataclass
class CandidateCertification:
    id: str
    name: str
    cert_id: Optional[str] = None
    issuer_id: Optional[str] = None
    category_id: Optional[str] = None
    default_tier: Optional[int] = None
    pending: bool = False
    verification: EvidenceLevel = "declared"
    expires_at: Optional[str] = None


@dataclass
class CandidateExperience:
    id: str
    label: str
    months: float = 0
    missions: list[str] = field(default_factory=list)
    position_type: Optional[str] = None
    sector: Optional[str] = None


@dataclass
class Candidate:
    projects: list[CandidateProject] = field(default_factory=list)
    certifications: list[CandidateCertification] = field(default_factory=list)
    experiences: list[CandidateExperience] = field(default_factory=list)


@dataclass
class ActiveRepoConfig:
    max_days_since_push: int = 180
    min_commits: int = 5


@dataclass
class ScoringConfig:
    now: datetime
    verification_enabled: bool = False
    active_repo: ActiveRepoConfig = field(default_factory=ActiveRepoConfig)
    role_min_chars: int = 20
    multipliers: dict[str, float] = field(
        default_factory=lambda: {"proven": 1.0, "link": 0.6, "declared": 0.3, "failed": 0.0}
    )


@dataclass
class BreakdownItem:
    category: CategoryKey
    criterion: str
    key: str
    points_possible: float
    points_obtained: float
    evidence: Optional[EvidenceLevel]
    reason: str
    verified: bool = False
    confidence: Optional[float] = None


@dataclass
class CategoryPoints:
    obtained: float
    max: float


@dataclass
class ScoreResult:
    engine_version: str
    total: float
    s_projects: float
    s_certifications: float
    s_experiences: float
    points: dict[str, CategoryPoints]
    breakdown: list[BreakdownItem]
    base_total: float = 0
    profile_mode: str = "standard"
    profile_adjustment: float = 0
    trust_score: float = 0
