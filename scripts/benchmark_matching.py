from __future__ import annotations

import time

from app.matching.ranker import rank_candidate


def run_benchmark(iterations: int = 5000) -> float:
    req = {"python", "sql", "fastapi", "docker"}
    cand = {"python", "fastapi", "git"}
    start = time.perf_counter()
    acc = 0.0
    for _ in range(iterations):
        acc += rank_candidate(req, cand, cert_points=12.0, same_region=True).total
    elapsed_ms = (time.perf_counter() - start) * 1000.0
    return round(elapsed_ms + (acc * 0.0), 3)


if __name__ == "__main__":
    print(f"benchmark_ms={run_benchmark()}")
