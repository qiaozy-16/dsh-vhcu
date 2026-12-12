"""Snapshot DSH token usage from the running dsh-island bridge.

dsh-island already exposes DSH's provider-side tokenUsage projection at
GET /state (cost.parts). VHCU's benchmark can snapshot before/after a task and
compare the four buckets without inventing a tokenizer.

The endpoint file contains a live bearer token. This script reads it locally and
never prints it.

Usage:
    py -3 bench/perception/token_snapshot.py --label baseline --out out/token-baseline.json
    py -3 bench/perception/token_snapshot.py --label new --out out/token-new.json
    py -3 bench/perception/token_snapshot.py --diff out/token-baseline.json out/token-new.json
"""

from __future__ import annotations

import argparse
import json
import os
import time
import urllib.request
from pathlib import Path

ENDPOINT = Path(os.path.expanduser("~/.dsh/island/endpoint.json"))
BUCKETS = ("uncachedInput", "cacheRead", "cacheWrite", "output")


def _read_endpoint() -> tuple[str, str]:
    data = json.loads(ENDPOINT.read_text(encoding="utf-8"))
    url = str(data.get("url") or f"http://127.0.0.1:{data.get('port')}")
    token = str(data.get("token") or "")
    if not token:
        raise SystemExit("island endpoint has no token")
    return url.rstrip("/"), token


def _get_state() -> dict:
    url, token = _read_endpoint()
    request = urllib.request.Request(
        f"{url}/state",
        headers={"authorization": f"Bearer {token}"},
    )
    with urllib.request.urlopen(request, timeout=3) as response:
        return json.load(response)


def snapshot(label: str) -> dict:
    state = _get_state()
    cost = state.get("cost") if isinstance(state.get("cost"), dict) else {}
    parts = cost.get("parts") if isinstance(cost.get("parts"), dict) else {}
    session = state.get("session") if isinstance(state.get("session"), dict) else {}
    return {
        "label": label,
        "ts": int(time.time() * 1000),
        "session_id": session.get("id"),
        "session_title": session.get("title"),
        "seq": state.get("seq"),
        "parts": {name: int(parts.get(name) or 0) for name in BUCKETS},
        "tokens_total": int(cost.get("tokensTotal") or 0),
    }


def diff(before: dict, after: dict) -> dict:
    b = before.get("parts") or {}
    a = after.get("parts") or {}
    delta = {name: int(a.get(name) or 0) - int(b.get(name) or 0) for name in BUCKETS}
    return {
        "before": before,
        "after": after,
        "delta": delta,
        "delta_total": sum(delta.values()),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--label", default="snapshot")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--diff", nargs=2, metavar=("BEFORE", "AFTER"))
    args = parser.parse_args()

    if args.diff:
        before = json.loads(Path(args.diff[0]).read_text(encoding="utf-8"))
        after = json.loads(Path(args.diff[1]).read_text(encoding="utf-8"))
        print(json.dumps(diff(before, after), ensure_ascii=False, indent=2))
        return 0

    result = snapshot(args.label)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
