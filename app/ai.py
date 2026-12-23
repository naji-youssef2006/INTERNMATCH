"""Fonctions IA à sortie structurée. Le LLM extrait ou propose, il ne note jamais.

Chaque fonction : schéma Pydantic strict, cache, une nouvelle tentative, repli local avec motif lisible.
Aucune donnée personnelle n'est envoyée (nom de certification, texte d'offre publié uniquement).
"""
from __future__ import annotations

import re
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from app.llm.cascade import LlmCascade
from app.llm.run import LlmCache, LlmRunResult, run_llm_function

CATEGORY_IDS = (
    "data", "ai_ml", "cloud", "devops_platform", "software_development", "systems_infrastructure",
    "networks_telecom", "cybersecurity", "it_management_governance", "business_systems",
    "finance_audit_risk", "languages",
)
CategoryId = Literal[
    "data", "ai_ml", "cloud", "devops_platform", "software_development", "systems_infrastructure",
    "networks_telecom", "cybersecurity", "it_management_governance", "business_systems",
    "finance_audit_risk", "languages",
]


class CertClassification(BaseModel):
    model_config = ConfigDict(extra="forbid")
    category_id: Optional[CategoryId] = None  # None = à classer par un humain
    confidence: float = Field(ge=0, le=1, default=0)
    rationale: str = Field(max_length=300, default="")


class OfferSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")
    summary: str = Field(min_length=1, max_length=500)
    keywords: list[str] = Field(default_factory=list, max_length=8)


_KEYWORDS: list[tuple[str, str]] = [
    (r"aws|azure|gcp|google cloud|cloud", "cloud"),
    (r"kubernetes|docker|terraform|devops|ansible|jenkins|cka", "devops_platform"),
    (r"machine learning|deep learning|tensorflow|pytorch|\bai\b|\bia\b|nlp", "ai_ml"),
    (r"security|securit|cissp|\bceh\b|pentest|soc analyst", "cybersecurity"),
    (r"ccna|ccnp|network|reseau|telecom", "networks_telecom"),
    (r"itil|pmp|prince2|scrum|cobit|togaf", "it_management_governance"),
    (r"\bsap\b|salesforce|odoo|\berp\b|\bcrm\b|dynamics", "business_systems"),
    (r"toeic|toefl|delf|ielts", "languages"),
    (r"sql|power ?bi|tableau|data|spark|databricks|snowflake", "data"),
    (r"linux|rhcsa|rhce|windows server|vmware|lpic", "systems_infrastructure"),
    (r"java|python|oracle certified|developer|developpeur|\.net", "software_development"),
]


def local_classification(name: str, issuer: str = "") -> CertClassification:
    text = f"{name} {issuer}".lower()
    for pattern, cat in _KEYWORDS:
        if re.search(pattern, text):
            return CertClassification(category_id=cat, confidence=0.4, rationale="mots-clés du nom (règle locale)")
    return CertClassification(category_id=None, confidence=0, rationale="aucune règle locale ne correspond")


def classify_certification(name: str, issuer: str, cascade: Optional[LlmCascade], cache: LlmCache) -> LlmRunResult:
    system = (
        "Tu classes une certification informatique dans UNE catégorie. Tu ne notes rien. "
        f"Catégories autorisées : {', '.join(CATEGORY_IDS)}. "
        'Réponds en JSON : {"category_id": "<id ou null>", "confidence": 0 à 1, "rationale": "une phrase"}. '
        "Si tu hésites, category_id vaut null."
    )
    user = f"Certification : {name}\nÉmetteur : {issuer or 'inconnu'}"
    return run_llm_function(
        function_name="classify_certification", input_data={"name": name, "issuer": issuer}, system=system,
        user=user, schema=CertClassification, cascade=cascade, cache=cache,
        fallback=lambda: local_classification(name, issuer),
    )


def local_summary(title: str, description: str) -> OfferSummary:
    text = re.sub(r"\s+", " ", description or "").strip()
    cut = text[:300].rsplit(" ", 1)[0] + "…" if len(text) > 300 else text
    return OfferSummary(summary=cut or title[:300] or "Offre PFE", keywords=[])


def summarize_offer(title: str, description: str, cascade: Optional[LlmCascade], cache: LlmCache) -> LlmRunResult:
    system = (
        "Tu résumes une offre de PFE en 2 phrases maximum, en français, sans rien inventer. "
        'Réponds en JSON : {"summary": "...", "keywords": ["mot", ...]} (8 mots-clés maximum).'
    )
    user = f"Titre : {title}\nDescription : {(description or '')[:4000]}"
    return run_llm_function(
        function_name="summarize_offer", input_data={"title": title, "description": description or ""},
        system=system, user=user, schema=OfferSummary, cascade=cascade if description else None, cache=cache,
        fallback=lambda: local_summary(title, description or ""),
    )
