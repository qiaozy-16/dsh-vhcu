# Token measurement via dsh-island

`dsh-island` already reads DSH's provider-side `tokenUsage` projection and exposes
it at its loopback `GET /state` as `cost.parts`:

- `uncachedInput`
- `cacheRead`
- `cacheWrite`
- `output`

`token_snapshot.py` reads `~/.dsh/island/endpoint.json`, queries `/state`, and
writes the four buckets. It never prints or stores the bearer token.

## Why this is the right source

The four buckets come from DSH's `sessionProjections` snapshot, not from a
tokenizer guess. The VHCU benchmark can therefore snapshot before/after a task
and compare provider-accounted tokens.

## Protocol

A valid comparison needs two **isolated DSH sessions** per task:

1. baseline session: old path (`vhcu_get_vision_events` / full-frame image);
2. new session: new path (`vhcu_observe` / `vhcu_scene` / OCR / state readback).

For each session:

```bash
py -3 bench/perception/token_snapshot.py --label baseline-before --out out/base-before.json
# run the task in that session
py -3 bench/perception/token_snapshot.py --label baseline-after --out out/base-after.json
py -3 bench/perception/token_snapshot.py --diff out/base-before.json out/base-after.json
```

Do the same for the new path, then compare the two `delta_total` values.

## Constraints

- A session's system prompt and previous context are part of the delta; both
  sessions must start from an equivalent fresh state.
- Current active session must be the one being measured; dsh-island follows the
  active top-level session.
- Do not run baseline and new paths in the same session: accumulated context
  contaminates the comparison.
- The island endpoint token is a live credential; keep `endpoint.json` private.

## Current state

The snapshot source is verified live (four buckets present). A first controlled
pilot was run in two fresh sessions with the same read-only task (read the
foreground window title three times):

| path | model steps | total provider tokens |
|---|---:|---:|
| pilot baseline: `vhcu_get_full_frame` + active-window checks | 9 | 2,579,876 |
| pilot new: `vhcu_observe` only | 5 | 1,422,838 |
| point-2 baseline: `vhcu_get_full_frame` x3 | 9 | 2,580,634 |
| point-2 new: `vhcu_observe` x3 | 5 | 1,424,395 |

Pilot reduction = **44.85%**; second point = **44.80%**. Both above 40%.
Evidence: `runs/2026-12-12/token-pilot.json` and `token-point-2.json`.

Caveat: this is one pilot, not the full 100-task matrix. The baseline naturally
needs more model steps, so the reduction includes step-count and image cost; it
is still provider-accounted tokenUsage, not a tokenizer estimate.

Per-session aggregation:

```bash
node bench/perception/token_session.mjs --session-id session-...
```

