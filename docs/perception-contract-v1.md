# VHCU Perception Contract v1

> 当前实现说明（2026-12-17）：本文是 v1.1.3 perception-contract 的历史工作稿。1.1.4 已实现 P1a 快照（observation）、P1b UIA 语义动作、P2a 声明式 plan；当前计数/接口以 README、RELEASE_NOTES 与《VHCU插件能力与机制-20261216.txt》为准（36 tools/11 routes/36 OPS/39 contract errors/10 host-only errors；attachment URL ~5min、daemon URL ~5s）。

Status: v1.1.3 work in progress. This document freezes the *shape* of the
runtime-facing perception API; implementation is allowed to add fields and
adapters, but must not break the v1 fields below.

## Why this contract exists

VHCU is the sensory/action layer for a DSH agent. The agent should not have to
take a fresh screenshot before every action. The daemon watches continuously,
keeps a bounded recent frame window, and exposes:

- a cheap textual **observation** of the current scene;
- a blocking **wait** for the next meaningful change;
- an explicit **frame fetch** only when pixels are actually needed.

The model is not given a video stream. It receives state, events, and (on
demand) an attachment image.

## Tools

### `vhcu_observe`

Reads the latest runtime snapshot. Does not capture a new frame and does not
return pixels.

Core fields:

| Field | Meaning |
|---|---|
| `state` / `running` | daemon vision state |
| `available` | at least one frame has been captured |
| `frame_id` | monotonically increasing id of the latest frame |
| `width` / `height` | latest frame dimensions |
| `captured_at` | Unix ms when the latest frame was published |
| `change_id` | monotonically increasing id of the last meaningful diff |
| `last_change` | `{change_id, frame_id, at, screen, rois, foreground}` or null |
| `foreground` | best-effort foreground identity |
| `privacy` | `{blocked, title}` |
| `stats` | capture/diff/dropped/fps counters |

`last_change.rois[]` uses the existing ROI shape (`id, x, y, w, h, score,
hash`). It is metadata only; pixels are fetched separately.

### `vhcu_wait_for_change`

Blocks until a meaningful diff, timeout, stop, or privacy block.

Parameters:

| Name | Type | Meaning |
|---|---|---|
| `timeout_ms` | int, 100..15000 | maximum wait; default 3000 |
| `since_change_id` | int >= 0, optional | last observed `change_id`; omit to wait for the next change |

Result adds:

| Field | Meaning |
|---|---|
| `changed` | a newer change exists |
| `reason` | `change` / `timeout` / `stopped` / `privacy` |
| `since_change_id` | resolved baseline |
| `elapsed_ms` | actual wait |

A timeout is a successful observation, not an error. The caller decides whether
to fetch a frame.

### `vhcu_scene`

Returns the foreground window's structured scene without a screenshot:

- pinned `frame_id` / `change_id`;
- UIA elements (`element_id`, name, control type, bounds);
- Windows OCR text and lines over the same frame;
- OCR failure is reported as `ocr_error` but does not discard the UIA scene;
- `ocr_region` (optional `{x,y,w,h}` in screen physical coordinates) limits OCR to a crop and upscales it;
- `ocr_max_width` controls OCR input size (1920 default/reliable, 2880/3840 optional for accuracy);
  this affects latency, never the coordinate space (coordinates are scaled back).

UIA is sparse in Electron/Chromium windows; OCR is the text fallback. OCR is
on-demand only and never runs in the capture loop.

### `vhcu_get_frame`

Returns a bounded attachment for one `frame_id` (the current slice supports the
full cached frame; region cropping is additive):

```text
frame_id + optional max_width
```

Rules:

- only explicit calls create attachments;
- at most one attachment per tool result;
- a full frame is preferred for coordinate work; a crop is an additive field;
- an evicted/unknown `frame_id` fails explicitly; it must not silently return a
  different frame;
- this tool does **not** update the click-coordinate mapping: a historical frame
  is not the current screen.

## Change semantics

- A change id is allocated only when the differ reports meaningful ROIs.
- Identical frames do not advance `change_id`.
- A privacy block clears pixel caches and wakes waiters; it must not serve a
  pre-block frame.
- A stop clears pixel caches and wakes waiters with `reason=stopped`.
- `observe` pins the returned frame for the next `get_frame`; the bounded ring
  evicts the oldest unpinned frame, never the observed one.

## Token and storage rules

- Observation and wait return text/JSON only.
- Attachments are created on demand, never on every diff.
- The frame window is bounded and encoded; raw BGRA frames are not retained
  beyond the capture thread.
- Per-session frame/attachment budgets are enforced by the host; the daemon
  evicts oldest frames first.
- Content hashes are used to avoid duplicate storage where possible, but the
  model context budget is the hard limit.

## Compatibility

- Existing `vision.status`, `vision.capture`, and `vhcu_get_vision_events`
  remain unchanged.
- New fields are additive.
- Breaking changes require a v2 contract and an adapter; they must not be
  smuggled into v1.
