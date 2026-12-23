from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class RepoSyncSummary:
    repository: str
    branch: str
    python_modules: int


def build_sync_summary(repo: str, branch: str, count: int) -> dict[str, object]:
    summary = RepoSyncSummary(repository=repo, branch=branch, python_modules=count)
    return {
        "repository": summary.repository,
        "branch": summary.branch,
        "python_modules": summary.python_modules,
    }
