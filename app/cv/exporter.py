from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ExportPayload:
    filename: str
    mime_type: str
    content: str


def build_markdown_export(candidate_name: str, sections: dict[str, list[str]]) -> ExportPayload:
    lines = [f"# CV - {candidate_name}", ""]
    for heading, items in sections.items():
        lines.append(f"## {heading}")
        if items:
            lines.extend(f"- {item}" for item in items)
        else:
            lines.append("- None listed")
        lines.append("")
    safe_slug = "".join(c.lower() if c.isalnum() else "_" for c in candidate_name).strip("_") or "candidate"
    return ExportPayload(
        filename=f"{safe_slug}_cv.md",
        mime_type="text/markdown; charset=utf-8",
        content="\n".join(lines),
    )
