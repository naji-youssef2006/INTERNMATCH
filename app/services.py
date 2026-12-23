"""Logique métier partagée par les routes (sans HTTP)."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from app.config import get_settings
from app.loader import load_candidate, load_offer_rules
from app.scoring.engine import score_candidate
from app.scoring.types import Candidate, OfferRules, ScoreResult, ScoringConfig
from app.supa import Supa, SupabaseError

CONSENT_PURPOSE = "recruitment_matching"
CONSENT_POLICY_VERSION = "2026-01"
HOME = {"student": "/student/profile", "company": "/company/offers", "admin": "/offres"}
STATUS_FR = {
    "submitted": "Envoyée", "shortlisted": "Présélectionnée", "interview": "Entretien",
    "rejected": "Refusée", "accepted": "Acceptée",
}
HUMAN_DECISIONS = ("shortlisted", "interview", "rejected", "accepted")


def scoring_config() -> ScoringConfig:
    return ScoringConfig(now=datetime.now(timezone.utc), verification_enabled=get_settings().verification_enabled)


def safe_next(next_path: Optional[str], fallback: str = "/") -> str:
    """Chemin interne uniquement (évite les redirections ouvertes)."""
    if not next_path or not next_path.startswith("/") or next_path.startswith("//") or next_path.startswith("/\\"):
        return fallback
    return next_path


def skill_status(result: ScoreResult, rules: OfferRules) -> dict[str, list[str]]:
    """Compétences et tâches de l'offre : acquises (✓) ou à acquérir (✗)."""
    acquired, missing = [], []
    for b in result.breakdown:
        if b.criterion not in ("required_tool", "desired_tool", "task") or b.points_possible <= 0:
            continue
        label = rules.labels.get(b.key, b.key)
        (acquired if b.points_obtained > 0 else missing).append(label)
    return {"acquired": acquired, "missing": missing}


def load_offer(db: Supa, token: Optional[str], offer_id: str) -> Optional[dict]:
    rows = db.select("pfe_offers", token, id=f"eq.{offer_id}", status="eq.published")
    return rows[0] if rows else None


def score_for_student(db: Supa, token: str, student_id: str, offer: dict):
    rules = load_offer_rules(db, token, offer)
    candidate = load_candidate(db, token, student_id)
    cfg = scoring_config()
    return rules, candidate, cfg, score_candidate(rules, candidate, cfg)


def company_ids(db: Supa, token: str, profile_id: str) -> list[str]:
    return [m["company_id"] for m in db.select("company_members", token, profile_id=f"eq.{profile_id}")]


def has_consent(db: Supa, token: str, profile_id: str) -> bool:
    try:
        rows = db.select(
            "consents", token, select="id", profile_id=f"eq.{profile_id}", purpose=f"eq.{CONSENT_PURPOSE}",
            policy_version=f"eq.{CONSENT_POLICY_VERSION}", limit="1",
        )
    except SupabaseError:
        return False
    return bool(rows)
