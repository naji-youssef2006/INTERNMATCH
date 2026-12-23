from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass
class ParsedCV:
    skills: list[str]
    certifications: list[str]
    raw_length: int


def parse_cv_text(text: str, skill_catalog: list[str], cert_catalog: list[str]) -> ParsedCV:
    skills = [s for s in skill_catalog if re.search(rf"\b{re.escape(s)}\b", text, re.I)]
    certs = [c for c in cert_catalog if re.search(rf"\b{re.escape(c)}\b", text, re.I)]
    return ParsedCV(skills=skills, certifications=certs, raw_length=len(text))
