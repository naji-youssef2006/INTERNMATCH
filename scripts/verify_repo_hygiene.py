from __future__ import annotations

from pathlib import Path

FORBIDDEN_PARTS = ("__pycache__", ".venv", "node_modules")


def find_stray_artifacts(root: Path) -> list[str]:
    hits: list[str] = []
    for path in root.rglob("*"):
        if any(part in path.parts for part in FORBIDDEN_PARTS):
            hits.append(str(path.relative_to(root)))
    return hits
