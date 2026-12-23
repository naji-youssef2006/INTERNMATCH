from __future__ import annotations

from typing import Iterable


def reconcile_sources(
    primary_offers: Iterable[dict[str, str]],
    secondary_offers: Iterable[dict[str, str]],
) -> list[dict[str, str]]:
    merged: dict[str, dict[str, str]] = {}
    for source in (secondary_offers, primary_offers):
        for offer in source:
            offer_id = (offer.get("id") or offer.get("title") or "").strip().lower()
            if not offer_id:
                continue
            merged[offer_id] = dict(offer)
    return list(merged.values())
