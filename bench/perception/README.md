# VHCU Perception Benchmarks

This directory holds repeatable measurements for the v1.1.3 perception runtime.
It is deliberately **not** part of `npm test` / `unittest`: OCR invokes Windows
PowerShell and is slow and environment-dependent.

## OCR UI-text benchmark (`bench_ocr.py`)

Generates 100 deterministic UI-like text images (Chinese, English, mixed;
12–28 px; light/dark) and scores the Windows OCR bridge against the known
strings.

```bash
# Pillow is only needed for this benchmark, not for the VHCU runtime.
py -3 -m pip install pillow

# Quick sample
py -3 bench/perception/bench_ocr.py --limit 5

# Full 100 cases
py -3 bench/perception/bench_ocr.py --out bench/perception/out/ocr.json
```

Options:

- `--limit N` — 1..100 cases
- `--scale 2.0` — upscale before OCR (default 2x; LANCZOS)
- `--keep-images` — keep generated PNGs under `out/images/` for inspection
- `--out` — JSON report path

Metrics:

- `pass_rate` — per-case similarity ≥ 0.9
- `mean_similarity` — normalized edit similarity
- `elapsed_s` — wall time
- per-case `expected`, `actual`, `similarity`, `ocr_ms`

A case fails when the OCR output omits a line, substitutes a character, or
returns empty. This is intentionally strict: it is a component regression gate,
not a marketing score.

### Current finding (2026-12-06)

With RapidOCR installed (the default backend when available), the 100-case
run reached **93/100 passed, mean similarity 0.9745** in ~223 s. The Windows
OCR fallback is materially weaker on small/dense text (57/100, 0.848 at 2x);
RapidOCR is therefore included in the release requirements and PyInstaller
spec. The report still records every expected/actual pair so regressions are
measurable.

## What this does not measure

- UI element grounding (UIA vs OCR) on real apps;
- click accuracy / task success;
- token cost or latency of the full agent loop.

Those need a real-app matrix and a recorded task set; that is the next benchmark.

## Real-UI matrix (`ui_tasks.jsonl`)

`make_ui_tasks.py` generates the stable **5 apps × 20 tasks = 100** matrix:
DSH, Edge, Explorer, Notepad, Settings. Modes: `locate`, `read`, `click`;
tags include `dense_ocr` and `small_control`.

```bash
py -3 bench/perception/make_ui_tasks.py

# Copy the template, mark each run, then score:
cp bench/perception/ui_results.template.json bench/perception/out/ui_results.json
py -3 bench/perception/score_ui.py \
  --results bench/perception/out/ui_results.json \
  --out bench/perception/out/ui_report.json --strict
```

Result fields per task:

- `grounding` — target element/label found (locate/click)
- `ocr` — target text read correctly (read/dense_ocr)
- `click` — expected post-click state observed (click)
- `tokens` / `baseline_tokens` — optional per-task token comparison
- `notes` — failure detail

Thresholds: grounding ≥ 0.90, dense OCR ≥ 0.90, small controls ≥ 0.85,
token reduction ≥ 0.40. Unset fields are never counted as passes.

This matrix is a **task protocol**, not an automated app driver: the operator
(or agent) focuses the named app, runs the task with VHCU, and records the
observed outcome. That keeps OS/app version differences explicit and avoids
scripted clicks on the user's live desktop.

Notepad tasks target the Windows 11 24H2 Notepad build actually installed:
toolbar `清除格式设置`, `查看` → `自动换行`, `文件` → `新建标签页`,
`编辑` → `撤消` (Win11 spelling). If the matrix is run on a classic Win10
Notepad, record those four as environment mismatches rather than perception
failures.

Icon-only targets (e.g. DSH send/stop) carry a `visual` tag. For those, the
operator may set `grounding=true` only after visually confirming the icon in
`vhcu_get_full_frame`; OCR/UIA text is not required. Record the visual evidence
in `notes` so an icon hit is distinguishable from a text hit.

Edge `edge-09` carries both a tight `region` and `ocr_max_width: 2880`:
at 1920 the 12 px tab title is read as `示例顶面`, at 2880 as `示例页面`.
Edge also needs its window fully on-screen for the back/forward/refresh
buttons to be hittable; record the window position with the result.
