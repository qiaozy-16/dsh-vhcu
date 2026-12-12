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

After adapting the matrix to this Edge build (visual icon targets + a tight
`edge-09` region at `ocr_max_width=2880`):

- grounding 15/15 = 1.0
- dense OCR 5/5 = 1.0
- small controls 9/9 = 1.0
- click 4/4 = 1.0
- tokens: null

The 12 px tab title requires the tight region **and 2880**; at 1920 the same
region reads `示例顶面`. The Edge window also had to be fully on-screen for
back/forward/refresh to be hittable.

The Edge run also exposed two product issues:

1. empty-title browser flyouts were treated as unknown privacy state and blocked
   all input; a source fix (`window_privacy_title`, owner fallback) is included
   with this evidence but requires a daemon restart to take effect;
2. `刷新` and `前进` can share identical UIA bounds; element_id actions are
   reliable, raw coordinate actions are not.

## Explorer (20/20 recorded)

- grounding 14/14 = 1.0
- dense OCR 6/6 = 1.0
- small controls 7/7 = 1.0
- click 4/4 = 1.0
- tokens: null

zh-CN Win11 25H2 navigation labels carry a ` (已固定)` suffix; the pinned
`桌面` row also has a mangled UIA name. Properties lives in the `…` menu, not a
dedicated toolbar button, and copy/paste were disabled in the observed states.
Search was typed but not submitted.

## Settings (20/20 recorded)

- grounding 14/14 = 1.0
- dense OCR 6/6 = 1.0
- small controls 4/4 = 1.0
- click 4/4 = 1.0
- tokens: null

zh-CN 26200 adaptations: `更新和安全` → `Windows 更新`, `显示` page entry is
`屏幕`, and `关于` was reached via Settings search because the page would not
scroll to it. No setting was toggled and Settings was closed after the run.

## Token pilot

A controlled read-only task (read the foreground window title three times) was
run in two fresh sessions and measured from DSH provider `tokenUsage`:

- baseline (`vhcu_get_full_frame` + active-window checks): 2,579,876 tokens
- new (`vhcu_observe` only): 1,422,838 tokens
- reduction: **44.85%** (threshold 40%)

Evidence: `token-pilot.json`. This is a pilot, not the full 100-task token
matrix; the baseline also needed more model steps.

## Verdict

All five app slices are 20/20 with recorded perception metrics at 1.0. The token
**pilot** passes 44.85%, but the full 100-task token matrix is still not measured,
so the aggregate `score_ui.py` `passed` flag remains false. Do not present the
pilot as full acceptance.
