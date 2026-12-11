# 2026-12-12 real-UI benchmark evidence

These files are recorded runs of `bench/perception/ui_tasks.jsonl` / `score_ui.py`.
They are evidence, not source fixtures; `bench/perception/out/` remains ignored.

## Notepad (20/20 recorded)

- grounding 14/14 = 1.0
- dense OCR 6/6 = 1.0
- small controls 6/6 = 1.0
- click 4/4 = 1.0

The first run failed on 4 classic-Win10 labels; the matrix was adapted to this
machine's Windows 11 Notepad (`清除格式设置`, `自动换行`, `新建标签页`, `撤消`)
and the slice was rerun. That adaptation is recorded in
`bench/perception/README.md`.

## DSH (20/20 recorded)

After adapting DSH-specific stale labels and icon targets:

- grounding 14/14 = 1.0
- dense OCR 6/6 = 1.0
- small controls 6/6 = 1.0
- click 4/4 = 1.0
- tokens: null (not measured)

Click evidence: new empty session, plugin market, context panel, and a test
message sent in the new session. The user's original conversation received
nothing. One extra session named "Test"/"Benchmark test" remains as a side
effect.

## Edge (20/20 recorded, still below OCR target)

- grounding 13/14 = 0.9286
- dense OCR 4/6 = 0.6667 (below 0.90)
- small controls 7/8 = 0.875
- click 4/4 = 1.0
- tokens: null

Failures are real:

- `edge-03`: favorites is an icon-only toolbar button (no text)
- `edge-09`: the 12 px tab title is OCR'd as "示例顶面" instead of "示例页面"
- `edge-17`: the tab close button appears only on hover; no UIA/OCR text

The Edge run also exposed two product issues:

1. empty-title browser flyouts were treated as unknown privacy state and blocked
   all input; a source fix (`window_privacy_title`, owner fallback) is included
   with this evidence but requires a daemon restart to take effect;
2. `刷新` and `前进` can share identical UIA bounds; element_id actions are
   reliable, raw coordinate actions are not.

## Explorer / Settings

- Explorer: **not run** (stopped on request; 20 rows are null placeholders, not
  observed failures).
- Settings: **not run**.

## Verdict

v1.1.3 acceptance is **not complete**. Missing: Explorer, Settings, token
measurement, and Edge dense-OCR improvement. Do not read Explorer zeros as a
quality regression.
