from __future__ import annotations

from typing import Iterable


def normalize_offers(rows: Iterable[dict[str, str]]) -> list[dict[str, str]]:
    cleaned: list[dict[str, str]] = []
    for row in rows:
        title = (row.get("title") or "").strip()
        if not title:
            continue
        cleaned.append({
            "title": title,
            "city": (row.get("city") or "Remote").strip(),
            "status": "published",
        })
    return cleaned
