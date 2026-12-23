from __future__ import annotations


def deduplicate_catalog(entries: list[dict[str, str]]) -> list[dict[str, str]]:
    seen: set[str] = set()
    output: list[dict[str, str]] = []
    for item in entries:
        key = (item.get("code") or item.get("name") or "").strip().lower()
        if not key or key in seen:
            continue
        seen.add(key)
        output.append(item)
    return output
