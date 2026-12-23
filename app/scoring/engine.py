"""Moteur de score : fonction pure, déterministe, explicable. Aucun réseau, aucun LLM.

total = Σ W × S, avec S = min(1, obtenus / max). Le moteur classe, il n'élimine jamais.
"""
from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Callable, Optional, TypeVar

from app.scoring.types import (
    DEFAULT_TIER_POINTS,
    ENGINE_VERSION,
    BreakdownItem,
    Candidate,
    CandidateCertification,
    CategoryPoints,
    OfferRules,
    ScoreResult,
    ScoringConfig,
)

RELATED_TOOLS_PARAMS = {"unit_points": 0.5}
PROFILE_MODE_PARAMS = {"balanced_gamma": 0.12, "specialist_threshold": 0.85, "specialist_bonus_cap": 8}

CAT_ORDER = ("projects", "certifications", "experiences")
RANK = {"proven": 3, "link": 2, "declared": 1, "failed": 0}
LEGACY_STRENGTH = {"proven": 1.0, "link": 0.6, "declared": 0.3, "failed": 0.0}
EVIDENCE_FR = {
    "proven": "prouvé",
    "link": "lien fourni",
    "declared": "déclaré",
    "failed": "vérification échouée",
}

T = TypeVar("T")


class ScoringError(Exception):
    """Règles d'offre invalides."""


# ------------------------------ utilitaires ------------------------------


def _safe(n: float) -> float:
    return n if math.isfinite(n) else 0.0


def _ratio(o: float, m: float) -> float:
    return min(1.0, max(0.0, o / m)) if m > 0 else 0.0


def _fmt(n: float) -> str:
    v = math.floor(n * 100 + 0.5) / 100
    s = str(int(v)) if v == int(v) else repr(v)
    return s.replace(".", ",")


def _parse_date(iso: Optional[str]) -> Optional[datetime]:
    if not iso:
        return None
    try:
        d = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _now(cfg: ScoringConfig) -> datetime:
    return cfg.now if cfg.now.tzinfo else cfg.now.replace(tzinfo=timezone.utc)


def multiplier(level: str, cfg: ScoringConfig) -> float:
    return cfg.multipliers[level] if cfg.verification_enabled else 1.0


def _strength(i) -> float:
    return i.confidence if i.confidence is not None else LEGACY_STRENGTH[i.evidence]


def _trust_of(i) -> float:
    if i.confidence is not None:
        return i.confidence
    return 1.0 if i.evidence == "proven" else 0.0


def _item_multiplier(i, cfg: ScoringConfig) -> float:
    if not cfg.verification_enabled:
        return 1.0
    return i.confidence if i.confidence is not None else cfg.multipliers[i.evidence]


def _best_evidence(items: list[tuple[str, T]]) -> Optional[tuple[str, T]]:
    """Meilleure preuve d'un élément sur l'ensemble des projets."""
    best: Optional[tuple[str, T]] = None
    for project, item in items:
        if best is None:
            best = (project, item)
            continue
        a, b = _strength(item), _strength(best[1])
        if (
            a > b
            or (a == b and RANK[item.evidence] > RANK[best[1].evidence])
            or (a == b and RANK[item.evidence] == RANK[best[1].evidence] and project < best[0])
        ):
            best = (project, item)
    return best


# ------------------------------ validation ------------------------------


def criteria_presence(rules: OfferRules) -> dict[str, bool]:
    p, e, c = rules.projects, rules.experiences, rules.certifications
    return {
        "projects": len(p.required_tools) + len(p.desired_tools) + len(p.tasks) + len(p.reliability) > 0,
        "certifications": len(c.categories) > 0 and c.cap_points > 0,
        "experiences": bool(e.duration) or len(e.missions) + len(e.position_types) + len(e.sectors) > 0,
    }


def validate_rules(rules: OfferRules) -> None:
    w = rules.weights
    for v in (w.projects, w.certifications, w.experiences):
        if not math.isfinite(v) or v < 0 or v > 100:
            raise ScoringError("Pondération invalide (0 à 100).")
    if abs(w.projects + w.certifications + w.experiences - 100) > 1e-9:
        raise ScoringError("La somme des pondérations doit faire exactement 100.")
    has = criteria_presence(rules)
    if w.projects > 0 and not has["projects"]:
        raise ScoringError("Projets : aucun critère défini, le poids doit être 0.")
    if w.certifications > 0 and not has["certifications"]:
        raise ScoringError("Certifications : aucune catégorie choisie, le poids doit être 0.")
    if w.experiences > 0 and not has["experiences"]:
        raise ScoringError("Expériences : aucun critère défini, le poids doit être 0.")


# ------------------------------ projets ------------------------------


def _score_projects(rules: OfferRules, c: Candidate, cfg: ScoringConfig, out: list[BreakdownItem]):
    label = lambda k: rules.labels.get(k, k)  # noqa: E731
    obtained = 0.0
    maximum = 0.0

    def tool(criterion: str, what: str, rule) -> None:
        nonlocal obtained, maximum
        maximum += rule.points
        found = _best_evidence(
            [(p.name, s) for p in c.projects for s in p.skills if s.skill_id == rule.id]
        )
        got = rule.points * _item_multiplier(found[1], cfg) if found else 0.0
        obtained += got
        if found:
            detail = f" ({found[1].detail})" if found[1].detail else ""
            reason = (
                f"+{_fmt(got)} : {what} {label(rule.id)} {EVIDENCE_FR[found[1].evidence]} "
                f"dans le projet « {found[0]} »{detail}"
            )
        else:
            reason = f"0 : {what} {label(rule.id)} absent des projets"
        out.append(
            BreakdownItem(
                category="projects", criterion=criterion, key=rule.id, points_possible=rule.points,
                points_obtained=got, evidence=found[1].evidence if found else None,
                verified=_trust_of(found[1]) >= 1 if found else False,
                confidence=_trust_of(found[1]) if found else 0.0, reason=reason,
            )
        )

    for r in rules.projects.required_tools:
        tool("required_tool", "outil indispensable", r)
    for r in rules.projects.desired_tools:
        tool("desired_tool", "outil souhaitable", r)

    # Outils pertinents non listés : bonus = unité × √(Σ multiplicateurs). S_projets reste ≤ 1.
    related = set(rules.projects.related_tools)
    if related:
        listed = {r.id for r in rules.projects.required_tools + rules.projects.desired_tools}
        best: dict[str, object] = {}
        for p in c.projects:
            for s in p.skills:
                if s.skill_id not in related or s.skill_id in listed:
                    continue
                prev = best.get(s.skill_id)
                if prev is None or _strength(s) > _strength(prev):
                    best[s.skill_id] = s
        if best:
            items = sorted(best.items(), key=lambda kv: kv[0])
            k = sum(_item_multiplier(e, cfg) for _, e in items)
            got = _safe(RELATED_TOOLS_PARAMS["unit_points"] * math.sqrt(k))
            conf = sum(_trust_of(e) * _item_multiplier(e, cfg) for _, e in items) / k if k > 0 else 0.0
            obtained += got
            names = ", ".join(label(i) for i, _ in items)
            out.append(
                BreakdownItem(
                    category="projects", criterion="related_tool", key="related_tools", points_possible=0,
                    points_obtained=got, evidence="proven" if conf >= 1 else "declared",
                    verified=conf >= 1, confidence=conf,
                    reason=f"+{_fmt(got)} : {len(items)} outil(s) pertinent(s) en plus ({names})",
                )
            )

    for r in rules.projects.tasks:
        maximum += r.points
        found = _best_evidence(
            [(p.name, t) for p in c.projects for t in p.tasks if t.task_id == r.id]
        )
        got = r.points * _item_multiplier(found[1], cfg) if found else 0.0
        obtained += got
        out.append(
            BreakdownItem(
                category="projects", criterion="task", key=r.id, points_possible=r.points,
                points_obtained=got, evidence=found[1].evidence if found else None,
                verified=_trust_of(found[1]) >= 1 if found else False,
                confidence=_trust_of(found[1]) if found else 0.0,
                reason=(
                    f"+{_fmt(got)} : tâche {label(r.id)} réalisée dans « {found[0]} »"
                    if found else f"0 : tâche {label(r.id)} non réalisée"
                ),
            )
        )

    now = _now(cfg)

    def days(iso: Optional[str]) -> float:
        d = _parse_date(iso)
        return (now - d).total_seconds() / 86400 if d else math.inf

    signals = {
        "public_link": next((p for p in c.projects if p.public_repo), None),
        "active_repo": next(
            (
                p for p in c.projects
                if p.public_repo
                and days(p.pushed_at) <= cfg.active_repo.max_days_since_push
                and p.commits >= cfg.active_repo.min_commits
            ),
            None,
        ),
        "role_specified": next(
            (
                p for p in c.projects
                if p.is_team and len((p.role_text or "").strip()) >= cfg.role_min_chars
            ),
            None,
        ),
    }
    names = {"public_link": "lien public", "active_repo": "dépôt actif", "role_specified": "rôle précisé"}
    for r in rules.projects.reliability:
        maximum += r.points
        p = signals[r.signal]
        got = r.points if p else 0.0
        obtained += got
        out.append(
            BreakdownItem(
                category="projects", criterion="reliability_signal", key=r.signal,
                points_possible=r.points, points_obtained=got, evidence="proven" if p else None,
                verified=bool(p) and r.signal != "role_specified",
                reason=(
                    f"+{_fmt(got)} : {names[r.signal]} (projet « {p.name} »)"
                    if p else f"0 : signal « {names[r.signal]} » absent"
                ),
            )
        )
    return _safe(obtained), maximum


# ------------------------------ certifications ------------------------------


def resolve_tier(cert: CandidateCertification, category: str, rules: OfferRules) -> dict:
    cr = rules.certifications

    def base(t: int) -> float:
        return cr.tier_points.get(category, {}).get(t, DEFAULT_TIER_POINTS[t])

    if cert.pending:
        return {"tier": 3, "points": base(3), "source": "en attente de validation"}
    by_cert = next(
        (r for r in cr.cert_rules if cert.cert_id and r.cert_id == cert.cert_id and r.category_id == category),
        None,
    )
    if by_cert:
        return {"tier": by_cert.tier, "points": by_cert.points, "source": "règle de l'offre (certification)"}
    by_issuer = next(
        (r for r in cr.issuer_rules if cert.issuer_id and r.issuer_id == cert.issuer_id and r.category_id == category),
        None,
    )
    if by_issuer:
        return {"tier": by_issuer.tier, "points": by_issuer.points, "source": "règle de l'offre (émetteur)"}
    t = cert.default_tier or 3
    return {
        "tier": t, "points": base(t),
        "source": "niveau par défaut du catalogue" if cert.default_tier else "niveau 3 par défaut",
    }


def _score_certifications(rules: OfferRules, c: Candidate, cfg: ScoringConfig, out: list[BreakdownItem]):
    cr = rules.certifications
    maximum = cr.cap_points if cr.categories else 0.0
    obtained = 0.0
    now = _now(cfg)
    for category in sorted(cr.categories):
        scored = []
        for x in (x for x in c.certifications if x.category_id == category):
            t = resolve_tier(x, category, rules)
            v = multiplier(x.verification, cfg)
            exp = _parse_date(x.expires_at)
            expired = bool(exp and exp < now)
            factor = cr.expired_factor if expired else 1.0
            scored.append((x, t, expired, _safe(t["points"] * v * factor)))
        scored.sort(key=lambda s: (-s[3], s[0].name, s[0].id))
        for i, (x, t, expired, value) in enumerate(scored):
            counted = i < cr.max_per_category
            if counted:
                obtained += value
            reason = (
                f"+{_fmt(value)} : {x.name} (niveau {t['tier']}, {t['source']}{', expirée' if expired else ''})"
                if counted
                else f"0 : {x.name} non comptée (au plus {cr.max_per_category} par catégorie)"
            )
            out.append(
                BreakdownItem(
                    category="certifications", criterion="certification", key=x.cert_id or x.name,
                    points_possible=t["points"], points_obtained=value if counted else 0.0,
                    evidence=x.verification,
                    verified=x.verification == "proven" or (not x.pending and bool(x.cert_id)),
                    reason=reason,
                )
            )
    return _safe(obtained), maximum


# ------------------------------ expériences ------------------------------


def _score_experiences(rules: OfferRules, c: Candidate, out: list[BreakdownItem]):
    label = lambda k: rules.labels.get(k, k)  # noqa: E731
    er = rules.experiences
    missions = {m.id for m in er.missions if m.points > 0}
    types = {m.id for m in er.position_types if m.points > 0}
    sectors = {m.id for m in er.sectors if m.points > 0}
    relevant = [
        x for x in c.experiences
        if any(m in missions for m in x.missions)
        or (x.position_type is not None and x.position_type in types)
        or (x.sector is not None and x.sector in sectors)
    ]
    obtained = 0.0
    maximum = 0.0
    if er.duration:
        d = er.duration
        top = max(d.over24, d.from12to24, d.under12)
        maximum += top
        months = sum(max(0.0, _safe(x.months)) for x in relevant)
        if not relevant:
            got = 0.0
        elif months > 24:
            got = d.over24
        elif months >= 12:
            got = d.from12to24
        else:
            got = d.under12
        obtained += got
        out.append(
            BreakdownItem(
                category="experiences", criterion="duration", key="duration", points_possible=top,
                points_obtained=got, evidence="declared" if relevant else None,
                reason=(
                    f"+{_fmt(got)} : {_fmt(months)} mois d'expérience pertinente"
                    if relevant else "0 : aucune expérience pertinente"
                ),
            )
        )

    def once(criterion: str, rule_list, find: Callable[[str], Optional[str]], what: str) -> None:
        nonlocal obtained, maximum
        for r in rule_list:
            maximum += r.points
            where = find(r.id)
            got = r.points if where else 0.0
            obtained += got
            out.append(
                BreakdownItem(
                    category="experiences", criterion=criterion, key=r.id, points_possible=r.points,
                    points_obtained=got, evidence="declared" if where else None,
                    reason=(
                        f"+{_fmt(got)} : {what} {label(r.id)} ({where})" if where
                        else f"0 : {what} {label(r.id)} absent"
                    ),
                )
            )

    once("mission", er.missions, lambda k: next((x.label for x in c.experiences if k in x.missions), None), "mission")
    once("position_type", er.position_types,
         lambda k: next((x.label for x in c.experiences if x.position_type == k), None), "type de poste")
    once("sector", er.sectors, lambda k: next((x.label for x in c.experiences if x.sector == k), None), "secteur")
    return _safe(obtained), maximum


# ------------------------------ fiabilité et stratégie de profil ------------------------------


def trust_score(breakdown: list[BreakdownItem], points: dict[str, CategoryPoints], weights) -> float:
    """Indice de preuve (0 à 100). N'affecte jamais le total."""
    raw = 0.0
    verified = 0.0
    for b in breakdown:
        mx = points[b.category].max
        if mx <= 0 or b.points_obtained <= 0:
            continue
        c = weights.get(b.category) * b.points_obtained / mx
        raw += c
        conf = b.confidence if b.confidence is not None else (1.0 if b.verified else 0.0)
        verified += c * min(1.0, max(0.0, conf))
    return _safe(100 * verified / raw) if raw > 0 else 0.0


def proven_shares(breakdown: list[BreakdownItem], points: dict[str, CategoryPoints]) -> dict[str, float]:
    out = {k: 0.0 for k in CAT_ORDER}
    for b in breakdown:
        if b.verified:
            out[b.category] += b.points_obtained
    return {k: _ratio(out[k], points[k].max) for k in CAT_ORDER}


def profile_adjustment(mode: str, weights, s: dict[str, float], proven: dict[str, float], params=None) -> float:
    """Ajustement en points sur 100 : standard 0, balanced pénalise l'irrégularité, specialist plafonne un bonus."""
    p = params or PROFILE_MODE_PARAMS
    if mode == "balanced":
        total = sum(weights.get(k) / 100 * (1 - s[k]) ** 2 for k in CAT_ORDER if weights.get(k) > 0)
        return -min(100.0, max(0.0, 100 * p["balanced_gamma"] * math.sqrt(total)))
    if mode == "specialist":
        active = [k for k in CAT_ORDER if weights.get(k) > 0]
        if not active:
            return 0.0
        top = sorted(active, key=lambda k: -weights.get(k))[0]
        if proven[top] <= p["specialist_threshold"]:
            return 0.0
        return p["specialist_bonus_cap"] * min(
            1.0, (proven[top] - p["specialist_threshold"]) / (1 - p["specialist_threshold"])
        )
    return 0.0


# ------------------------------ total ------------------------------


def score_candidate(rules: OfferRules, candidate: Candidate, cfg: ScoringConfig) -> ScoreResult:
    validate_rules(rules)
    breakdown: list[BreakdownItem] = []
    p = _score_projects(rules, candidate, cfg, breakdown)
    ce = _score_certifications(rules, candidate, cfg, breakdown)
    ex = _score_experiences(rules, candidate, breakdown)
    s_p, s_c, s_e = _ratio(*p), _ratio(*ce), _ratio(*ex)
    w = rules.weights
    base = min(100.0, max(0.0, _safe(w.projects * s_p + w.certifications * s_c + w.experiences * s_e)))
    points = {
        "projects": CategoryPoints(*p),
        "certifications": CategoryPoints(*ce),
        "experiences": CategoryPoints(*ex),
    }
    mode = rules.profile_mode or "standard"
    shares = {"projects": s_p, "certifications": s_c, "experiences": s_e}
    adjustment = profile_adjustment(mode, w, shares, proven_shares(breakdown, points))
    total = min(100.0, max(0.0, _safe(base + adjustment)))
    return ScoreResult(
        engine_version=ENGINE_VERSION, total=total, s_projects=s_p, s_certifications=s_c, s_experiences=s_e,
        points=points, breakdown=breakdown, base_total=base, profile_mode=mode,
        profile_adjustment=total - base, trust_score=trust_score(breakdown, points, w),
    )


def display_score(total: float) -> str:
    return f"{math.floor(total * 10 + 0.5) / 10:.1f}"


def compatibility(total: float) -> int:
    return math.floor(total + 0.5)


def rank_candidates(items: list[dict]) -> list[dict]:
    """Classement : total, puis projets, puis certifications, puis date de candidature (la plus ancienne d'abord).

    Chaque élément : {"result": ScoreResult, "applied_at": str, ...}. Renvoie des copies avec `rank` et `tie_break`.
    """
    ordered = sorted(
        items,
        key=lambda x: (
            -x["result"].total, -x["result"].s_projects, -x["result"].s_certifications, x["applied_at"],
        ),
    )
    ranked = []
    for i, x in enumerate(ordered):
        prev = ordered[i - 1] if i > 0 else None
        tie = None
        if prev is not None:
            if prev["result"].total == x["result"].total:
                if prev["result"].s_projects != x["result"].s_projects:
                    tie = "projects"
                elif prev["result"].s_certifications != x["result"].s_certifications:
                    tie = "certifications"
                else:
                    tie = "applied_at"
            else:
                tie = "total"
        ranked.append({**x, "rank": i + 1, "tie_break": tie})
    return ranked
