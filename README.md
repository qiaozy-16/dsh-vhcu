<p align="center">
  <img src="assets/icon.png" width="96" alt="VHCU icon">
</p>

<h1 align="center">dsh-vhcu</h1>

<p align="center">
  <strong>Local-first computer use for DeepSeek Harness on Windows.</strong><br>
  UIA + virtual + physical input, with post-action verification.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.1.3-4d6bfe" alt="Version 1.1.3">
  <img src="https://img.shields.io/badge/Windows-10%2F11%20x64-0078D4" alt="Windows 10/11 x64">
  <img src="https://img.shields.io/badge/DSH-0.2.2--rc.5-4d6bfe" alt="DSH 0.2.2-rc.5">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT">
</p>

> Most agents can click. VHCU is built to prove whether the click worked.

VHCU is a DSH Desktop plugin that gives a DeepSeek Harness agent eyes and hands
on a real Windows desktop: screenshots, UIA elements, OCR, mouse/keyboard input,
batch actions, and verification.

It is an **execution layer**, not a model and not a cloud agent. DSH decides what
to do; VHCU does it and reports what happened.

```text
resolution: uia
injection: invoke
chain: uia
effect: confirmed
```

If it cannot prove the result, it says so:

```text
effect: unverifiable
```

No silent “done”.

---

## Features

- **Real Windows input** — UIA Invoke, virtual `PostMessage`, physical `SendInput`.
- **Verified actions** — window, title, OCR text, and ROI pixel expectations.
- **Batch execution** — 1–20 steps, stop at the first failed expectation.
- **Bounded retry** — opt-in, same method up to 3 times, then physical.
- **UIA + OCR + vision** — native controls, web surfaces, and small regions.
- **Macros and recovery** — parameterized macros, recording, checkpoints.
- **Hear** — WASAPI loopback + local faster-whisper transcription.
- **Local privacy** — screenshots and input stay on the machine.
- **Panel UI** — Vision / Action / Hear / fusion tabs in DSH’s sidebar.

---

## Requirements

| Item | Requirement |
|---|---|
| OS | Windows 10/11 x64 |
| Host | DSH Desktop **0.2.2-rc.5** |
| Runtime | Node.js **20+** |
| Disk | ~400 MB for the engine |
| Panel | **dsh-better-sidebar** in the same DSH profile |

### Important: Better Sidebar

The VHCU panel is a **`dsh-better-sidebar` tab**.

Install and enable it in the **same DSH profile**:

1. Open the DSH Plugins page.
2. Enable `dsh-better-sidebar`.
3. Enable `dsh-vhcu`.
4. Restart DSH Desktop.

Without Better Sidebar, the 34 tools still work, but there is **no VHCU tab**
and no visual queue/settings/recording UI.

---

## Quick start

### npm (recommended)

```bash
npm install -g dsh-vhcu
dsh-vhcu
```

The installer downloads the pinned engine, verifies its SHA-256, unpacks the
daemon, links the plugin into the DSH desktop profile, and adds the bundle entry.

Restart DSH Desktop afterwards.

Quick trial without a global install:

```bash
npx dsh-vhcu@1.1.3
```

> `npx` runs from npm’s cache. Use `npm install -g` for a permanent setup.

### Full package (offline)

Download `dsh-vhcu-v1.1.3.zip`, extract it, then run:

```powershell
node scripts/install.mjs
```

The full package already contains `dist/vhcu-daemon` and the runtime
`node_modules` (including `uiohook-napi`), so it does not download the 91 MB
engine and does not require `npm install`. Best for offline or restricted
networks.

### From source

```powershell
git clone https://github.com/qiaozy-16/dsh-vhcu.git
cd dsh-vhcu
npm install

py -3 -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt

pyinstaller --clean --noconfirm vision/vhcu_daemon.spec
node scripts/install.mjs
```

Fast loop without PyInstaller:

```powershell
$env:VHCU_PYTHON = (Resolve-Path .venv\Scripts\python.exe).Path
node scripts/install.mjs --skip-engine
```

---

## Verify

1. Restart DSH Desktop.
2. Open the **VHCU** sidebar tab.
3. Click **开启视觉**.
4. Call:

```json
{"tool":"vhcu_get_active_window","arguments":{}}
```

Expected:

```text
当前活动窗口：*notes.txt - Notepad (hwnd 123456, class Notepad)
```

Then request a frame:

```json
{"tool":"vhcu_get_full_frame","arguments":{"max_width":1280}}
```

If you see a frame id and a signed image, the install is live.

---

## What it does

| Capability | Detail |
|---|---|
| Screen | Full screen, target window, 1 fps ROI diff |
| UIA | Find by name/id/type/class; Invoke or coordinate |
| Input | Keyboard, hotkeys, click, scroll, drag, middle-drag, curves |
| OCR | Region OCR with text expectations |
| ROI | 16×16 grayscale change signature |
| Batch | 1–20 steps, per-step expect, bounded retry |
| Macros | Parameterized, recordable, recoverable |
| Hear | Loopback capture + local transcription |
| Panel | Vision / Action / Hear / fusion |

### Three outcomes

| Effect | Meaning |
|---|---|
| `confirmed` | Expectation was observed |
| `unverifiable` | Action sent, result cannot be observed |
| `suspected_noop` | Result readable but did not change |

---

## How it works

```text
DSH model
  │  34 tools
  ▼
Node host (lib/index.js, host/lib)
  │  queue / focus epoch / privacy / signed frames
  ├── host HTTP + SSE panel (11 exact routes)
  └── NDJSON control ──► Python daemon (vision/vhcu_daemon)
                           ├─ capture (PrintWindow/BitBlt/mss)
                           ├─ UIA (isolated COM thread)
                           ├─ SendInput / PostMessage
                           └─ OCR / Hear / overlay
```

- Control plane: NDJSON over stdin/stdout, sequence checks, absolute deadlines.
- Image plane: PNG never crosses stdio; short-lived HMAC URLs through Node.
- Panel plane: exact `/vhcu/*` routes through DSH host HTTP.
- No cloud screenshots; the Python image server is loopback-only.

---

## Safety

- Privacy blacklist is fail-closed; sensitive titles block capture/UIA/input.
- Focus epoch: queued actions are dropped if the foreground changes.
- Frame age: stale frames cannot be used for clicks.
- User takeover: physical mouse/keyboard activity blocks AI input.
- Destructive hotkeys and unapproved destructive UIA elements are gated.
- Batch stops at the first failed expectation.
- Daemon is on-demand; dispose and watchdog clean up Python.

---

## Compatibility

| DSH Desktop | Status |
|---|---|
| 0.2.2-rc.5 | **Tested** |
| 0.2.1-rc.3 | Best-effort; API-level inference only |
| 0.2.1-rc.2 | Best-effort; API-level inference only |
| 0.2.0-rc.2 | Declared, not verified |

Only rc.5 has been installed and exercised on this machine. Older entries are
theoretical compatibility targets, not test results.

---

## Limitations

- Windows only.
- Not a planner; DSH’s model decides what to do.
- No public OSWorld/WindowsAgentArena benchmark.
- OCR can misread small or stylized text.
- ROI proves “something changed”, not “the right thing changed”.
- Batch has no conditionals; 1–20 steps.
- Engine is ~394 MB unpacked.
- Panel requires Better Sidebar.
- rc.2/rc.3 are not tested.

---

## Documentation

- [Architecture](docs/host-0.2.2-rc5/01-宿主半侧架构.md)
- [Python daemon](docs/host-0.2.2-rc5/03-Python守护进程架构.md)
- [Input queue and click strategy](docs/host-0.2.2-rc5/09-输入队列与点击策略.md)
- [Compatibility boundaries](docs/host-0.2.2-rc5/10-兼容性理论推导与支持边界.md)
- [Release notes](RELEASE_NOTES.md)

---

## Development

```bash
npm test           # contract + Node host
npm run test:py    # Python daemon
```

Current baselines: **Node 289/289, Python 290/290**.

Package a release:

```bash
npm pack
pyinstaller --clean --noconfirm vision/vhcu_daemon.spec
# zip dist/ as vhcu-engine-<version>.zip, then update scripts/engine-install.mjs
```

## License

MIT. See [LICENSE](LICENSE).

---

<details>
<summary><strong>Tool surface (34 tools)</strong></summary>

| Group | Tools |
|---|---|
| Vision | `vhcu_start_vision`, `vhcu_stop_vision`, `vhcu_get_full_frame`, `vhcu_get_frame`, `vhcu_get_vision_events`, `vhcu_observe`, `vhcu_scene`, `vhcu_capture_target`, `vhcu_wait_for_change` |
| UIA / click | `vhcu_find_elements`, `vhcu_click_element`, `vhcu_mouse_click` |
| Keyboard / mouse | `vhcu_type_text`, `vhcu_key_press`, `vhcu_mouse_scroll`, `vhcu_mouse_drag`, `vhcu_mouse_middle_drag`, `vhcu_draw_shape` |
| Batch | `vhcu_run_actions` |
| Window | `vhcu_activate_window`, `vhcu_get_active_window` |
| Macros | `vhcu_run_macro`, `vhcu_save_macro`, `vhcu_get_recommended_macros`, `vhcu_macro_open_notepad_and_type`, `vhcu_macro_save_file` |
| Recording | `vhcu_start_recording`, `vhcu_stop_recording` |
| Clipboard | `vhcu_get_memory_clipboard`, `vhcu_set_memory_clipboard` |
| Hearing | `vhcu_start_hear`, `vhcu_stop_hear`, `vhcu_get_hear_events` |
| Fusion | `vhcu_get_multimodal_events` |

</details>

<details>
<summary><strong>Background: how VHCU got here</strong></summary>

VHCU was built in layers:

1. **Screenshot + click prototype** — prove a DSH agent can see the desktop and
   send input.
2. **UIA and hybrid input** — native controls via Invoke; browser/Electron via
   virtual `PostMessage`; physical as fallback.
3. **Vision runtime** — 1 fps ROI diff, target-window capture, UIA scene, OCR,
   signed frame URLs.
4. **Macros and recovery** — parameterized sequences, recording, checkpoints.
5. **Verification** — `expect_hwnd`, `expect_title_contains`, `expect_text`,
   `expect_roi`, plus the three-state effect model.
6. **1.1.3** — batch text/ROI verification, target re-resolution, input queue,
   structured click results, compatibility boundaries.

The through-line is simple: “sent” is not “done”.

</details>

<details>
<summary><strong>Self-assessment (engineering judgment, not a benchmark)</strong></summary>

| Dimension | Score |
|---|---:|
| Execution reliability | 8.0 |
| Verification | 8.0 |
| Safety and control | 8.5 |
| Perception / grounding | 7.5 |
| Deployment | 7.0 |
| Coverage | 5.0 |
| Public evidence | 4.0 |

**Overall: 7.0 / 10 as a local Windows execution layer.**

Useful today for local Windows tasks with visible verification. Not a complete
autonomous CUA, not cross-platform, and not a public benchmark result.

</details>
