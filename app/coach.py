"""Conseils pour le candidat : le LLM formule, il ne note jamais. Repli local systématique."""
from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field

from app.llm.cascade import LlmCascade
from app.llm.run import LlmCache, LlmRunResult, run_llm_function
from app.scoring.types import ScoreResult


class Advice(BaseModel):
    tips: list[str] = Field(min_length=1, max_length=5)


def missing_criteria(result: ScoreResult) -> list[str]:
    return [b.reason for b in result.breakdown if b.points_possible > 0 and b.points_obtained < b.points_possible]


def local_advice(result: ScoreResult) -> Advice:
    gaps = missing_criteria(result)[:5]
    tips = [g.replace("0 : ", "À travailler : ", 1) for g in gaps]
    return Advice(tips=tips or ["Aucun écart majeur : votre profil couvre les critères de cette offre."])


def advise(result: ScoreResult, title: str, cascade: Optional[LlmCascade], cache: LlmCache) -> LlmRunResult:
    gaps = missing_criteria(result)[:8]
    system = (
        "Tu aides un étudiant à progresser. Tu ne calcules ni ne modifies aucun score. "
        'Réponds uniquement en JSON : {"tips": ["conseil court", ...]} avec 1 à 5 conseils en français.'
    )
    user = f"Offre : {title}\nCritères non satisfaits :\n- " + "\n- ".join(gaps)
    return run_llm_function(
        function_name="candidate_advice", input_data={"title": title, "gaps": gaps}, system=system, user=user,
        schema=Advice, cascade=cascade if gaps else None, cache=cache, fallback=lambda: local_advice(result),
    )
