<p align="center">
  <img src="assets/icon.png" width="96" alt="VHCU icon">
</p>

<h1 align="center">DSH-VHCU:Vision/Hear/Computer-Use</h1>

<p align="center">
  <strong>Local-first computer use for DeepSeek Harness on Windows.</strong><br>
  UIA + virtual + physical input, with post-action verification.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.1.3-4d6bfe" alt="Version 1.1.3">
  <img src="https://img.shields.io/badge/Windows-10%2F11%20x64-0078D4" alt="Windows 10/11 x64">
  <img src="https://img.shields.io/badge/DSH-0.3.0--rc.2-4d6bfe" alt="DSH 0.3.0-rc.2">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT">
</p>

> Most agents can click. VHCU is built to prove whether the click worked.

VHCU is a DSH Desktop plugin that gives a DeepSeek Harness agent eyes and hands
on a real Windows desktop: screenshots, UIA elements, OCR, mouse/keyboard input,
batch actions, and verification.

It is a **perception and execution layer**, not a model and not a cloud agent.
DSH decides what to do; VHCU observes the desktop, acts on it, and reports what
happened.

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

- **Perception contract** — cheap `observe`, blocking `wait_for_change`, unified
  `scene` (UIA + OCR), and explicit `get_frame` only when pixels are needed.
- **Text-first context** — no continuous video stream; the model reads state and
  events, and fetches an image only for the current decision.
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

## Perception contract

v1.1.3 is organized around one loop:

```text
observe  →  wait_for_change  →  scene  →  get_frame (only if needed)  →  act
```

| Tool | Purpose |
|---|---|
| `vhcu_observe` | Latest runtime state without capturing a new frame |
| `vhcu_wait_for_change` | Block until the next meaningful ROI change or timeout |
| `vhcu_scene` | UIA elements + OCR text for the current foreground window, no screenshot |
| `vhcu_get_frame` | Fetch a specific frame/region only when pixels matter |
| `vhcu_get_full_frame` | Full-screen fallback when a scene is not enough |

This is also the token-efficiency design: the model gets compact text first and
does not receive a video stream or a full screenshot before every action. Pixels
are requested only when the task needs them.

No fixed percentage saving is claimed publicly; the release is judged by the
perception-to-action flow, not by a marketing token number.

---

## Requirements

| Item | Requirement |
|---|---|
| OS | Windows 10/11 x64 |
| Host | DSH Desktop **0.3.0-rc.2** (0.2.2-rc.5 also supported) |
| Runtime | Node.js **20+** |
| Disk | ~400 MB for the engine |
| Panel | **dsh-better-sidebar** in the same DSH profile |

### Important: Better Sidebar

The VHCU panel is a **`dsh-better-sidebar` tab**.

DSH 0.3.x requires Better Sidebar **0.34.0 or newer** (0.35.1 tested); DSH 0.2.2-rc.5 uses 0.33.0.

Install and enable it in the **same DSH profile**:

1. Open the DSH Plugins page.
2. Enable `dsh-better-sidebar`.
3. Enable `dsh-vhcu`.
4. Restart DSH Desktop.

Without Better Sidebar, the 34 tools still work, but there is **no VHCU tab**
and no visual queue/settings/recording UI.

---

## Installation completeness

VHCU has three separate parts:

| Part | Required for | Included in npm/Market? |
|---|---|---|
| Plugin code | All tools and the panel | Yes |
| Engine (`dist/`) | Vision, UIA, input, OCR, batch | **No** |
| Hear model | Hearing only | **No** |

A core install is complete only when all of these are true:

1. `dsh-vhcu` is registered in the DSH profile.
2. This file exists:

   ```text
   <plugin-root>\dist\vhcu-daemon\vhcu-daemon.exe
   ```

3. DSH Desktop has been fully restarted.

The Hear model is optional for vision/UIA/input, but **required for Hear**:

```text
<plugin-root>\models\faster-whisper-base\model.bin
```

`npm install` and a DSH Market install only provide the plugin code. They do
**not** download the engine. That is why they are not one-click solutions.

| Install method | Engine in place after install? | Action still needed |
|---|---|---|
| `npm install -g dsh-vhcu` | No | Run `dsh-vhcu` |
| `npx dsh-vhcu@1.1.3` | Yes | None |
| Full `.zip` | Yes | Extract, then `node scripts/install.mjs` |
| DSH Market | No | Run `dsh-vhcu` once |

Do not report VHCU as fully installed just because the panel appears or the
plugin is listed. Check `dist` first.

---

## For AI agents: diagnose an incomplete install

If a user says VHCU does not work, check these paths before suggesting a
reinstall:

```text
<plugin-root>\dist\vhcu-daemon\vhcu-daemon.exe
<plugin-root>\models\faster-whisper-base\model.bin
```

`<plugin-root>` is normally:

```text
%USERPROFILE%\.dsh\profiles\<profile>\node_modules\dsh-vhcu
```

Interpretation:

- **Missing `dist`** → the engine is missing. The user installed the npm or
  Market package only.
  - Ask them to run:

    ```powershell
    dsh-vhcu --dry-run
    dsh-vhcu
    ```

  - For an offline install, ask them to extract the full `.zip` and run:

    ```powershell
    node scripts/install.mjs
    ```

  - Typical error: `VHCU engine is missing` or `E_UNAVAILABLE`.

- **Missing `models\faster-whisper-base\model.bin`** → the Hear model is
  missing. Vision, UIA, and input can still work.
  - Tell the user to download `faster-whisper-base` from the GitHub Release and
    extract it to that directory, or set `VHCU_MODEL_PATH` to the model
    directory.
  - Do **not** treat this as a broken engine or ask for a full reinstall.
  - Typical error: `E_MODEL_MISSING`.

- **Both present, but no panel** → check that `dsh-better-sidebar` is installed
  and enabled in the same profile, then restart DSH.

- **Both present, but clicks fail** → do not reinstall first. Re-read the
  foreground window, use UIA/scene, and verify focus and frame age.

After repairing, ask the user to fully restart DSH Desktop.

---

## Quick start

### npm (recommended)

```bash
npm install -g dsh-vhcu
dsh-vhcu
```

`npm install` alone installs code only; it does **not** download the engine.
The second command is required.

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

It does not include the optional Hear model. Download `faster-whisper-base`
separately if hearing is needed.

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

Before using the panel, confirm the engine exists:

```powershell
$pkg = "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-vhcu"
Test-Path "$pkg\dist\vhcu-daemon\vhcu-daemon.exe"
```

It must print `True`. If it prints `False`, the install is incomplete; see
[Installation completeness](#installation-completeness).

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

Then read the scene without capturing a new image:

```json
{"tool":"vhcu_observe","arguments":{}}
```

```json
{"tool":"vhcu_scene","arguments":{"limit":8}}
```

Only request pixels when they are actually needed:

```json
{"tool":"vhcu_get_full_frame","arguments":{"max_width":1280}}
```

If you see a frame id and a signed image, the install is live.

For a blocking change wait:

```json
{"tool":"vhcu_wait_for_change","arguments":{"timeout_ms":3000}}
```

For hearing, also check:

```powershell
Test-Path "$pkg\models\faster-whisper-base\model.bin"
```

`False` is expected unless the optional Hear model was downloaded.

---

## What it does

| Capability | Detail |
|---|---|
| Observation | `observe` state + `wait_for_change` blocking diff |
| Scene | UIA elements + OCR text, no screenshot |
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
  │  text-first: observe / wait_for_change / scene
  │  pixels only: get_frame / get_full_frame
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

- **Perception plane**: state, change events, and UIA/OCR scenes stay textual.
- **Image plane**: PNG never crosses stdio; short-lived HMAC URLs through Node.
- **Action plane**: UIA / virtual / physical input with post-action verification.
- **No cloud screenshots**; the Python image server is loopback-only.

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
| 0.3.0-rc.2 | **Tested** (v1.1.4; bundled Node 24.22.3 runtime, new model) |
| 0.2.2-rc.5 | **Tested** (v1.1.3 desktop; v1.1.4 web-profile CLI shadow) |
| 0.2.1-rc.3 | Best-effort; API-level inference only |
| 0.2.1-rc.2 | Best-effort; API-level inference only |
| 0.2.0-rc.2 | Declared, not verified |

v1.1.4 declares `engines.dsh = ">=0.1.5-rc.1 <0.3.0-0 || >=0.3.0-rc.2 <0.4.0-0"`.
DSH 0.3.0-rc.2 is the tested 0.3 host; 0.3.0-rc.1 and the 0.2.3 pre-releases are
deliberately not claimed. Older entries than 0.2.2-rc.5 are theoretical
compatibility targets, not test results.

---

## Limitations

- Windows only.
- Not a planner; DSH’s model decides what to do.
- No public OSWorld/WindowsAgentArena benchmark.
- Token efficiency is a design goal, not a published percentage claim.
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
6. **1.1.3** — perception contract (`observe` / `wait_for_change` / `scene` /
   `get_frame`), text-first context, batch text/ROI verification, target
   re-resolution, input queue, and structured click results.

The through-line is simple: observe cheaply, act deliberately, and verify the
result. “Sent” is not “done”.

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

**Overall: 7.0 / 10 as a local Windows perception-to-action layer.**

Useful today for local Windows tasks with visible verification. Not a complete
autonomous CUA, not cross-platform, and not a public benchmark result.

</details>
