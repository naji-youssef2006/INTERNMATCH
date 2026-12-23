from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class FunnelMetrics:
    views: int
    applications: int
    shortlisted: int
    interviews: int

    @property
    def conversion_rate(self) -> float:
        if self.views <= 0:
            return 0.0
        return round((self.applications / self.views) * 100.0, 2)


def compute_funnel(events: list[dict[str, str]]) -> FunnelMetrics:
    counts = {"view": 0, "apply": 0, "shortlist": 0, "interview": 0}
    for event in events:
        kind = (event.get("type") or "").strip().lower()
        if kind in counts:
            counts[kind] += 1
    return FunnelMetrics(
        views=counts["view"],
        applications=counts["apply"],
        shortlisted=counts["shortlist"],
        interviews=counts["interview"],
    )
