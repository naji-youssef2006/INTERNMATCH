from __future__ import annotations


def build_cv_summary(full_name: str, headline: str, skills: list[str]) -> str:
    bullets = "\n".join(f"- {skill}" for skill in skills) or "- General engineering"
    return f"# {full_name}\n**{headline}**\n\n## Core Skills\n{bullets}\n"
