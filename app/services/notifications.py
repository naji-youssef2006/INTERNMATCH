from __future__ import annotations

import logging

logger = logging.getLogger(__name__)


def send_onboarding_notice(recipient: str, template_key: str) -> bool:
    if not recipient or "@" not in recipient:
        return False
    logger.info("Queued notice %s for %s", template_key, recipient)
    return True
