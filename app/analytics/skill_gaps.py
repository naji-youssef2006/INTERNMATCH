from __future__ import annotations


def top_missing_skills(
    candidate_skills: set[str],
    offer_skill_sets: list[set[str]],
    limit: int = 5,
) -> list[tuple[str, int]]:
    normalized_candidate = {s.strip().lower() for s in candidate_skills}
    demand: dict[str, int] = {}
    for req_set in offer_skill_sets:
        for skill in req_set:
            key = skill.strip().lower()
            if key and key not in normalized_candidate:
                demand[key] = demand.get(key, 0) + 1
    ranked = sorted(demand.items(), key=lambda pair: (-pair[1], pair[0]))
    return ranked[:limit]
