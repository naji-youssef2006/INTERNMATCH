"""Conversion des lignes Supabase en entrées du moteur de score (lecture seule)."""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any, Optional

from app.scoring.types import (
    Candidate, CandidateCertification, CandidateExperience, CandidateProject, CertificationRules, CertRule,
    DurationRule, ExperienceRules, IssuerRule, OfferRules, PointRule, ProjectRules, ReliabilityRule,
    SkillEvidence, TaskEvidence, Weights, PROFILE_MODES,
)
from app.supa import Supa, SupabaseError

VERIF = {"declared": "declared", "link_provided": "link", "auto_verified": "proven", "failed": "failed"}


def _n(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def _in(ids: list[str]) -> str:
    return "in.(" + ",".join(ids) + ")"


def proof(p: dict) -> tuple[int, float, str]:
    """Niveau de preuve d'un projet (1 vérifié ... 4 déclaratif) et confiance associée."""
    has = lambda k, m=1: len((p.get(k) or "").strip()) >= m  # noqa: E731
    if p.get("repo_status") == "ok":
        return 1, 1.0, "dépôt GitHub public vérifié"
    if has("demo_url") or has("attestation_ref", 10):
        return 1, 1.0, "démo ou attestation"
    if has("video_url") and has("architecture", 80):
        return 2, 0.75, "vidéo et architecture"
    if has("source_url") or has("video_url") or has("architecture", 80):
        return 3, 0.45, "lien ou description sans preuve complète"
    return 4, 0.2, "texte déclaratif"


def load_rules_bulk(db: Supa, token: Optional[str], offers: list[dict]) -> dict[str, OfferRules]:
    """Règles de plusieurs offres en 6 requêtes (au lieu de 6 par offre)."""
    if not offers:
        return {}
    flt = {"offer_id": _in([o["id"] for o in offers])}
    rows: dict[str, dict[str, list[dict]]] = {}
    for table in ("offer_weights", "offer_project_rules", "offer_cert_rules", "offer_cert_settings", "offer_experience_rules"):
        grouped: dict[str, list[dict]] = {}
        for r in db.select(table, token, **flt):
            grouped.setdefault(r["offer_id"], []).append(r)
        rows[table] = grouped

    labels: dict[str, str] = {}
    skill_ids = sorted({r["skill_id"] for rs in rows["offer_project_rules"].values() for r in rs if r.get("skill_id")})
    if skill_ids:
        for s in db.select("skills", token, select="skill_id,label", skill_id=_in(skill_ids)):
            labels[s["skill_id"]] = s["label"]
    for table, idc in (("task_taxonomy", "task_id"), ("mission_taxonomy", "mission_id")):
        try:
            for x in db.select(table, token):
                labels[x[idc]] = f"« {x['label_fr']} »"
        except SupabaseError:
            pass

    out = {}
    for offer in offers:
        oid = offer["id"]
        out[oid] = _build_rules(
            offer, labels, rows["offer_weights"].get(oid, []), rows["offer_project_rules"].get(oid, []),
            rows["offer_cert_rules"].get(oid, []), rows["offer_cert_settings"].get(oid, []),
            rows["offer_experience_rules"].get(oid, []),
        )
    return out


def load_offer_rules(db: Supa, token: Optional[str], offer: dict) -> OfferRules:
    return load_rules_bulk(db, token, [offer])[offer["id"]]


def _build_rules(offer, labels, w, pr, cr, cs, er) -> OfferRules:
    base = [c for c in cr if not c.get("issuer_id") and not c.get("cert_id")]
    tier_points: dict[str, dict[int, float]] = {}
    for c in base:
        tier_points.setdefault(c["category_id"], {})[int(c["tier"])] = _n(c["points"])
    dur = {e["value"]: _n(e["points"]) for e in er if e["criterion"] == "duration"}
    mode = offer.get("profile_mode") or "standard"
    wr = w[0] if w else {}
    return OfferRules(
        labels=dict(labels),
        profile_mode=mode if mode in PROFILE_MODES else "standard",
        weights=Weights(_n(wr.get("w_projects")), _n(wr.get("w_certifications")), _n(wr.get("w_experiences"))),
        projects=ProjectRules(
            required_tools=[PointRule(r["skill_id"], _n(r["points"])) for r in pr if r["criterion"] == "required_tool" and r.get("skill_id")],
            desired_tools=[PointRule(r["skill_id"], _n(r["points"])) for r in pr if r["criterion"] == "desired_tool" and r.get("skill_id")],
            tasks=[PointRule(r["value"], _n(r["points"])) for r in pr if r["criterion"] == "task" and r.get("value")],
            reliability=[ReliabilityRule(r["value"], _n(r["points"])) for r in pr if r["criterion"] == "reliability_signal" and r.get("value")],
        ),
        certifications=CertificationRules(
            categories=sorted({c["category_id"] for c in base}),
            tier_points=tier_points,
            cert_rules=[CertRule(c["cert_id"], c["category_id"], int(c["tier"]), _n(c["points"])) for c in cr if c.get("cert_id")],
            issuer_rules=[IssuerRule(c["issuer_id"], c["category_id"], int(c["tier"]), _n(c["points"])) for c in cr if c.get("issuer_id") and not c.get("cert_id")],
            cap_points=_n(cs[0]["cap_points"]) if cs else 10,
            max_per_category=int(_n(cs[0]["max_certs_per_category"])) if cs else 2,
            expired_factor=_n(cs[0]["expired_factor"]) if cs else 0.5,
        ),
        experiences=ExperienceRules(
            duration=DurationRule(dur.get("over_24m", 0), dur.get("12_24m", 0), dur.get("under_12m", 0)) if dur else None,
            missions=[PointRule(e["value"], _n(e["points"])) for e in er if e["criterion"] == "mission"],
            position_types=[PointRule(e["value"], _n(e["points"])) for e in er if e["criterion"] == "position_type"],
            sectors=[PointRule(e["value"], _n(e["points"])) for e in er if e["criterion"] == "sector"],
        ),
    )

def _months(start: Optional[str], end: Optional[str], now: datetime) -> float:
    try:
        s = date.fromisoformat((start or "")[:10])
    except ValueError:
        return 0.0
    try:
        e = date.fromisoformat((end or "")[:10]) if end else now.date()
    except ValueError:
        e = now.date()
    return max(0.0, round((e - s).days / 30.44))


def load_candidate(db: Supa, token: str, student_id: str, now: Optional[datetime] = None) -> Candidate:
    now = now or datetime.now(timezone.utc)
    sid = f"eq.{student_id}"
    projects = []
    for x in db.select("student_projects", token, select="*,project_evidence(skill_id,signal_detail)", student_id=sid):
        tier, conf, why = proof(x)
        level = "proven" if tier == 1 else "link" if tier == 2 or x.get("source_url") else "declared"
        verified = {e["skill_id"]: e.get("signal_detail") for e in x.get("project_evidence") or []}
        skills = [SkillEvidence(k, "proven", d) for k, d in verified.items()]
        skills += [
            SkillEvidence(s, level, f"niveau de preuve {tier} : {why}", conf)
            for s in x.get("declared_skills") or [] if s not in verified
        ]
        meta = x.get("repo_meta") or {}
        projects.append(CandidateProject(
            id=x["id"], name=x["name"], skills=skills,
            tasks=[TaskEvidence(t, level, conf) for t in x.get("declared_tasks") or []],
            proof_tier=tier, public_repo=x.get("repo_status") == "ok", pushed_at=meta.get("pushed_at"),
            commits=int(_n(meta.get("commits_count"))), is_team=bool(x.get("is_team_project")), role_text=x.get("role_text"),
        ))
    certs = []
    sel = ("id,raw_name,review_status,proposed_category_id,verification_status,expires_at,"
           "certification_catalog(cert_id,name,issuer_id,category_id,default_tier)")
    for x in db.select("student_certifications", token, select=sel, student_id=sid):
        cat = x.get("certification_catalog")
        certs.append(CandidateCertification(
            id=x["id"], name=(cat or {}).get("name") or x["raw_name"], cert_id=(cat or {}).get("cert_id"),
            issuer_id=(cat or {}).get("issuer_id"), category_id=(cat or {}).get("category_id") or x.get("proposed_category_id"),
            default_tier=(cat or {}).get("default_tier"), pending=x.get("review_status") == "pending_review" or not cat,
            verification=VERIF.get(x.get("verification_status"), "declared"), expires_at=x.get("expires_at"),
        ))
    exps = [
        CandidateExperience(
            id=x["id"], label=f"{x.get('position') or 'Poste'} · {x.get('company_name') or ''}".strip(" ·"),
            months=_months(x.get("start_date"), x.get("end_date"), now), missions=list(x.get("missions") or []),
            position_type=x.get("position_type"), sector=x.get("sector"),
        )
        for x in db.select("student_experiences", token, student_id=sid)
    ]
    return Candidate(projects, certs, exps)

