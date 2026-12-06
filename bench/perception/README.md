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
