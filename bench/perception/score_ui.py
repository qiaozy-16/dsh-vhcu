"""Score a recorded 100-task real-UI run.

Results input is JSON: either a list of records or an object keyed by task id.
Each record:

    {
      "id": "dsh-01",
      "grounding": true,      # correct element/label located (locate/click)
      "ocr": true,            # target text read correctly (read/dense_ocr)
      "click": true,          # expected post-click state observed (click only)
      "tokens": 1234,         # optional tokens for this task
      "baseline_tokens": 3456,# optional v1.1.2 comparison
      "notes": ""
    }

Unset fields count as not-run, never as pass.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any


def _load(path: Path) -> dict[str, dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, list):
        rows = {str(row.get("id")): row for row in data if isinstance(row, dict) and row.get("id")}
    elif isinstance(data, dict):
        rows = {str(key): value for key, value in data.items() if isinstance(value, dict)}
    else:
        raise SystemExit("results must be a list or an id-keyed object")
    return rows


def _rate(values: list[bool]) -> dict[str, Any]:
    if not values:
        return {"n": 0, "passed": 0, "rate": None}
    passed = sum(1 for value in values if value is True)
    return {"n": len(values), "passed": passed, "rate": round(passed / len(values), 4)}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tasks", type=Path, default=Path(__file__).with_name("ui_tasks.jsonl"))
    parser.add_argument("--results", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=Path(__file__).with_name("out") / "ui_report.json")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()
    tasks = [json.loads(line) for line in args.tasks.read_text(encoding="utf-8").splitlines() if line.strip()]
    results = _load(args.results)
    grounding, ocr, click, small = [], [], [], []
    token_rows, baseline_rows = [], []
    missing = []
    by_app: dict[str, dict[str, list[bool]]] = {}
    for task in tasks:
        task_id = str(task["id"])
        row = results.get(task_id)
        if not row:
            missing.append(task_id)
            continue
        app = str(task.get("app") or "unknown")
        bucket = by_app.setdefault(app, {"grounding": [], "ocr": [], "click": []})
        mode = task.get("mode")
        tags = task.get("tags") or []
        if mode in ("locate", "click"):
            value = row.get("grounding") is True
            grounding.append(value)
            bucket["grounding"].append(value)
            if "small_control" in tags:
                small.append(value)
        if mode == "read" or "dense_ocr" in tags:
            value = row.get("ocr") is True
            ocr.append(value)
            bucket["ocr"].append(value)
        if mode == "click":
            value = row.get("click") is True
            click.append(value)
            bucket["click"].append(value)
        if isinstance(row.get("tokens"), (int, float)):
            token_rows.append(float(row["tokens"]))
        if isinstance(row.get("baseline_tokens"), (int, float)):
            baseline_rows.append(float(row["baseline_tokens"]))
    report = {
        "benchmark": "real-ui-matrix-v1",
        "tasks": len(tasks),
        "recorded": len(tasks) - len(missing),
        "missing": missing,
        "grounding": _rate(grounding),
        "dense_ocr": _rate(ocr),
        "small_control": _rate(small),
        "click": _rate(click),
        "by_app": {
            app: {key: _rate(value) for key, value in bucket.items()}
            for app, bucket in sorted(by_app.items())
        },
        "tokens": {
            "n": len(token_rows),
            "mean": round(sum(token_rows) / len(token_rows), 1) if token_rows else None,
            "baseline_n": len(baseline_rows),
            "baseline_mean": round(sum(baseline_rows) / len(baseline_rows), 1) if baseline_rows else None,
            "reduction": (
                round(1 - (sum(token_rows) / len(token_rows)) / (sum(baseline_rows) / len(baseline_rows)), 4)
                if token_rows and baseline_rows and sum(baseline_rows) > 0
                else None
            ),
        },
        "thresholds": {
            "grounding": 0.90,
            "dense_ocr": 0.90,
            "small_control": 0.85,
            "token_reduction": 0.40,
        },
    }
    checks = {
        "grounding": (report["grounding"]["rate"] or 0) >= 0.90,
        "dense_ocr": (report["dense_ocr"]["rate"] or 0) >= 0.90,
        "small_control": (report["small_control"]["rate"] or 0) >= 0.85,
        "token_reduction": (report["tokens"]["reduction"] or 0) >= 0.40,
    }
    report["checks"] = checks
    report["passed"] = all(checks.values())
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: report[key] for key in ("tasks", "recorded", "grounding", "dense_ocr", "small_control", "click", "tokens", "checks", "passed")}, ensure_ascii=False, indent=2))
    print(f"report: {args.out}")
    if args.strict and not report["passed"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
