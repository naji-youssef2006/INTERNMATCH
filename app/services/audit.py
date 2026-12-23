from __future__ import annotations

from datetime import datetime, timezone


def build_audit_event(actor_id: str, action: str, target: str) -> dict[str, str]:
    return {
        "actor_id": actor_id,
        "action": action,
        "target": target,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
