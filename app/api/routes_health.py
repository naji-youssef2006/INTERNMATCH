from __future__ import annotations


def health_payload(service: str = "internmatch-api", version: str = "0.1.0") -> dict[str, str]:
    return {"status": "ok", "service": service, "version": version}
