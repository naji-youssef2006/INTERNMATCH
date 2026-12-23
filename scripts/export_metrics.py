from __future__ import annotations

import json
from pathlib import Path


def write_metrics_report(output_path: Path, counts: dict[str, int]) -> Path:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(counts, indent=2), encoding="utf-8")
    return output_path
