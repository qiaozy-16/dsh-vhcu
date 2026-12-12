<p align="center">
  <img src="assets/icon.png" width="96" alt="VHCU icon">
</p>

<h1 align="center">dsh-vhcu</h1>

<p align="center">
  <strong>Local-first computer use for DeepSeek Harness on Windows.</strong><br>
  Most agents can click. VHCU is built to prove the click worked.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.1.3-4d6bfe" alt="Version 1.1.3">
  <img src="https://img.shields.io/badge/Windows-10%2F11%20x64-0078D4" alt="Windows 10/11 x64">
  <img src="https://img.shields.io/badge/DSH-0.2.2--rc.5-4d6bfe" alt="DSH 0.2.2-rc.5">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT">
</p>

VHCU gives a DeepSeek Harness agent eyes and hands on a real Windows desktop:
screenshots, UIA elements, OCR, mouse/keyboard input, batch actions, and
post-action verification. It is an **execution and perception layer**, not a
cloud agent and not a model.

If you have watched an agent click the wrong thing and confidently move on,
VHCU is for you. Every click can report what actually happened:

```text
resolution: uia
injection: invoke
chain: uia
effect: confirmed
```

Or, when it cannot prove the result:

```text
effect: unverifiable
```

No silent “done”.

---

## Contents

- [What VHCU is](#what-vhcu-is)
- [Prerequisite: Better Sidebar](#prerequisite-better-sidebar)
- [How it evolved](#how-it-evolved)
- [What you get](#what-you-get)
- [Install](#install)
- [First run](#first-run)
- [How a session works](#how-a-session-works)
- [Batch actions and verification](#batch-actions-and-verification)
- [Tool surface](#tool-surface)
- [Architecture](#architecture)
- [Safety model](#safety-model)
- [Compatibility](#compatibility)
- [Self-assessment](#self-assessment)
- [Limitations](#limitations)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

---

## What VHCU is

VHCU is a DSH Desktop plugin for Windows. It connects a DSH model to the actual
desktop through a local Python daemon.

It provides:

- **Eyes**: full screen, target window, 1 fps ROI diff, UIA tree, OCR.
- **Hands**: physical `SendInput`, virtual `PostMessage`, UIA Invoke/coordinate.
- **Memory**: macros, recordings, queues, recovery checkpoints.
- **Ears**: WASAPI loopback + local faster-whisper transcription.
- **Proof**: window/title/text/ROI expectations after an action.
- **A panel**: Vision / Action / Hear / fusion tabs inside DSH’s sidebar.

It does **not** provide:

- a planner or a model
- a cloud desktop
- a macOS/Linux agent
- a public benchmark score

The division of labour is:

```text
DSH model  ->  decides what to do
VHCU       ->  does it and verifies what happened
User       ->  can stop, take over, or change the scene at any time
```

### At a glance

| Item | Value |
|---|---|
| Platform | Windows 10/11 x64 |
| Harness | DSH Desktop 0.2.2-rc.5 |
| Model-visible tools | 34 |
| Host HTTP routes | 11 exact |
| Python whitelist ops | 33 |
| Batch size | 1–20 steps |
| Input queue | 4 |
| Engine | PyInstaller onedir, ~394 MB unpacked |
| Tests | Node 289/289, Python 290/290 |
| Current release | 1.1.3 |

---

## Prerequisite: Better Sidebar

**The VHCU panel is a `dsh-better-sidebar` tab.**

Install and enable **Better Sidebar (`dsh-better-sidebar`)** in the **same DSH
profile** before using the panel.

If Better Sidebar is missing or disabled:

- all 34 VHCU tools still work
- there is **no VHCU tab**
- there is no visual queue/settings/recording UI

Check in DSH:

1. Open the Plugins page.
2. Confirm `dsh-better-sidebar` is installed and enabled.
3. Confirm `dsh-vhcu` is enabled in the same profile.
4. Restart DSH Desktop.

This prerequisite is easy to miss because the tools can be called without the
panel. The panel is the user-facing half, not the engine.

---

## How it evolved

VHCU did not start as a complete computer-use stack. It grew in layers:

### 1. Prototype: screenshot and click

The first version answered a simple question: can a DSH agent look at the
Windows desktop and send a click? It captured frames, injected input, and
returned text.

That was useful but fragile. “Input sent” did not mean “the app reacted”.

### 2. UIA and hybrid input

Native Win32 controls needed more than coordinates. VHCU added a UIA worker:
find elements by name/control type, invoke them, and fall back to coordinates.
Later it added virtual `PostMessage` for browser/Electron surfaces, because
background clicks avoid stealing the physical cursor.

The result is three injection paths:

```text
UIA       semantic, no cursor movement
virtual   PostMessage, no physical cursor
physical  SendInput, final fallback
```

### 3. Vision runtime

Full-screen capture became a runtime: 1 fps diff ROIs, target-window capture,
UIA scene snapshots, OCR, and short-lived HMAC frame URLs. Models can request a
full frame or a small region instead of decoding the whole desktop every step.

### 4. Macros and recovery

Repeated sequences became parameterized macros with variables, categories,
recording, enable/disable, and checkpoint recovery. A failed long task can be
resumed instead of replayed from the beginning.

### 5. Verification

The 1.1 line added expectations:

- `expect_hwnd`
- `expect_title_contains`
- `expect_text`
- `expect_roi`

And three outcomes:

| Outcome | Meaning |
|---|---|
| `confirmed` | The expectation was observed |
| `unverifiable` | The action was sent, but the result cannot be observed |
| `suspected_noop` | The target was observable but did not change |

Batch actions stop at the first failed expectation. Retries are opt-in and
bounded. This is the core difference from a “click and hope” wrapper.

### 6. 1.1.3

1.1.3 is the current release. It closes the 1.1 line with:

- batch `expect_text` / `expect_region` / `expect_roi`
- target re-resolution before retries
- window-aware UIA/virtual/physical selection
- input queue with current action and rejection reason
- structured `resolution/injection/chain/effect` on element clicks
- compatibility boundaries documented separately from tested claims

---

## What you get

### Vision

- Full screen with `max_width` scaling
- Target-window capture
- 1 fps ROI diff events
- UIA element discovery
- OCR with region selection
- Short-lived signed frame URLs

### Input

- Physical `SendInput`
- Virtual `PostMessage` for browser/Electron
- UIA `InvokePattern` / coordinate click
- Keyboard, hotkeys, scroll, drag, middle-drag, shape drawing
- Humanized trajectories (optional)

### Orchestration

- Parameterized macros, up to 100 steps
- Recording and replay
- Batch actions, 1–20 steps
- Checkpoint recovery
- Recommended macros for the active window

### Hearing

- WASAPI loopback capture
- Local faster-whisper transcription
- Hear events and audio levels
- Visual/audio fusion timeline

### Safety

- Privacy blacklist, fail-closed
- Focus epoch / input queue
- Frame age checks
- Destructive action gates
- User takeover detection
- Emergency stop

---

## Install

### Requirements

- Windows 10/11 x64
- DSH Desktop **0.2.2-rc.5**
- **dsh-better-sidebar** installed and enabled in the same profile
- Node.js **20+**
- ~400 MB free disk for the engine

### Option 1 — npm (recommended)

```bash
npm install -g dsh-vhcu
dsh-vhcu
```

`dsh-vhcu` is the one-command installer. It:

1. downloads `vhcu-engine-1.1.3.zip` (~91 MB),
2. verifies its pinned SHA-256,
3. unpacks the PyInstaller onedir daemon,
4. links `dsh-vhcu` into the DSH **desktop** profile,
5. adds the bundle entry.

Restart DSH Desktop after it finishes.

Quick trial:

```bash
npx dsh-vhcu@1.1.3
```

> `npx` runs from npm’s cache. Use `npm install -g` for a permanent install.

Useful flags:

```bash
dsh-vhcu --dry-run                 # print the plan, write nothing
dsh-vhcu --profile <name>          # non-default DSH profile
dsh-vhcu --uninstall               # reverse the link/bundle entry
dsh-vhcu --engine-url <url>        # mirror or local file:// zip
dsh-vhcu --engine-sha256 <hex>     # verify a custom mirror
```

Mirror:

```powershell
$env:VHCU_ENGINE_URL="https://ghfast.top/https://github.com/qiaozy-16/dsh-vhcu/releases/download/v1.1.3/vhcu-engine-1.1.3.zip"
$env:VHCU_ENGINE_SHA256="ab898f10bff61a51717a63b62f6fa62a553ede99cc7c05cf71643a4a1e7afc3a"
dsh-vhcu
```

Offline:

```powershell
dsh-vhcu --engine-url "file:///D:/path/vhcu-engine-1.1.3.zip"
```

### Option 2 — Full release package

Download:

```text
dsh-vhcu-v1.1.3.zip
```

Extract it to a permanent folder, then run:

```powershell
node scripts/install.mjs
```

The full package already contains `dist/vhcu-daemon`, so it does **not**
download the 91 MB engine. This is the best option for offline machines or
restricted networks.

Then restart DSH Desktop.

> Hear models remain a separate on-demand download. The full package includes
> the vision/input engine, not the speech model.

### Option 3 — From source (developers)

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

Fast development loop, without PyInstaller:

```powershell
$env:VHCU_PYTHON = (Resolve-Path .venv\Scripts\python.exe).Path
node scripts/install.mjs --skip-engine
```

---

## First run

1. Confirm `dsh-better-sidebar` is enabled.
2. Restart DSH Desktop.
3. Open the **VHCU** sidebar tab.
4. Click **开启视觉**.
5. Ask the model to read the active window, or call:

```json
{"tool":"vhcu_get_active_window","arguments":{}}
```

Expected result:

```text
当前活动窗口：*notes.txt - Notepad (hwnd 123456, class Notepad)
```

Then try a frame:

```json
{"tool":"vhcu_get_full_frame","arguments":{"max_width":1280}}
```

If the panel shows the daemon running and a frame id, the install is live.

---

## How a session works

A typical desktop task:

```text
1. vhcu_start_vision
2. vhcu_get_full_frame / vhcu_scene
3. vhcu_find_elements
4. vhcu_click_element  (or vhcu_mouse_click with preferred_method)
5. vhcu_get_vision_events / vhcu_get_full_frame   (readback)
6. repeat, or switch to vhcu_run_actions for a batch
```

A batch step can carry its own proof:

```json
{
  "op": "click",
  "target_name": "保存",
  "target_control_type": "Button",
  "expect_title_contains": "已保存",
  "expect_roi": {"x": 600, "y": 300, "w": 400, "h": 200, "min_change": 0.01}
}
```

If the expectation fails:

- the batch stops at that step
- returns `step_index`, `effect`, `reobserve`, `roi_change`
- does not blindly replay every later action

This is why batch is not a macro: batches verify each step. Macros are for
longer, repeatable sequences and can be resumed from checkpoints.

---

## Batch actions and verification

### Per-step expectations

`vhcu_run_actions` supports:

| Field | What it checks |
|---|---|
| `expect_hwnd` | Foreground window handle |
| `expect_title_contains` | Foreground title substring |
| `expect_text` | OCR text in a region |
| `expect_region` | Region used by `expect_text` |
| `expect_roi` | Pixel change ratio in a region |

### Retry

`retry_unverified` is **off by default**.

When enabled (per call, or the panel setting “批量 expect 失败自动重试”):

- retry the failed step up to 3 times per method
- switch method after 3 strikes
- physical is terminal
- `step_states` is deduplicated by step index

Default off is intentional: blind replay can double-click menus or submit a
form twice.

### Effect

| Effect | Meaning |
|---|---|
| `confirmed` | Expectation satisfied, or no expectation |
| `unverifiable` | Action sent, result not readable |
| `suspected_noop` | Result readable but did not satisfy |

Only `suspected_noop` increments a strike. `unverifiable` asks for re-observation
instead of escalating.

---

## Tool surface

34 model-visible tools:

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

UIA and virtual do **not** have a global priority. Use:

- UIA for stable native/system controls
- virtual for browser/Electron pages
- physical for the final fallback or when explicitly requested

`hybrid` only gives a context-based candidate; the model can override with
`preferred_method`.

---

## Architecture

```text
DSH model
  │  34 tools
  ▼
Node host (lib/index.js, host/lib)
  │  queue / focus epoch / privacy / signature
  ├── HTTP + SSE panel (11 exact routes)
  └── NDJSON control ──► Python daemon (vision/vhcu_daemon)
                           ├─ capture (PrintWindow/BitBlt/mss)
                           ├─ UIA (isolated COM thread)
                           ├─ SendInput / PostMessage
                           └─ OCR / Hear / overlay
```

- **Control plane**: NDJSON over stdin/stdout, sequence checks, absolute deadlines.
- **Image plane**: PNG never crosses stdio; the daemon serves short-lived HMAC
  frame URLs through Node.
- **Panel plane**: 11 exact `/vhcu/*` routes through DSH host HTTP, with
  admission/Origin checks.
- **No cloud screenshots**: capture and input stay on the machine.
- **On-demand daemon**: mounting the plugin does not start Python.

The Python image server is loopback-only and HMAC-signed. It is not a public
service and should not be exposed.

---

## Safety model

- **Privacy fail-closed**: sensitive titles block capture/UIA/input; blocked
  frame routes return 403.
- **Focus epoch**: queued actions are dropped if the foreground changes while
  waiting.
- **Frame age**: a click bound to a stale frame is refused.
- **User takeover**: physical mouse/keyboard activity blocks AI input.
- **Destructive gates**: destructive hotkeys and unapproved UIA elements are
  blocked or require approval.
- **Batch stop**: first failed expectation stops the batch.
- **Daemon cleanup**: dispose closes Python; pidfile + watchdog handle orphans.
- **Untrusted text**: screen/UIA/transcript text is wrapped as untrusted data.

---

## Compatibility

| DSH Desktop | Status |
|---|---|
| 0.2.2-rc.5 | **Tested** |
| 0.2.1-rc.3 | Best-effort; API-level inference only |
| 0.2.1-rc.2 | Best-effort; API-level inference only |
| 0.2.0-rc.2 | Declared, not verified |

Only 0.2.2-rc.5 has been installed and exercised on this machine. Older entries
are theoretical compatibility targets, not test results.

Prerequisite:

- `dsh-better-sidebar` in the same profile, enabled.

---

## Self-assessment

Engineering judgment, **not** an OSWorld/WindowsAgentArena score.

| Dimension | Score | Why |
|---|---:|---|
| Execution reliability | **8.0** | UIA / virtual / physical paths, focus guards, bounded retry |
| Verification | **8.0** | window/title/text/ROI expectations; three-state effect |
| Safety and control | **8.5** | fail-closed privacy, frame age, focus epoch, destructive gates |
| Perception / grounding | **7.5** | UIA + OCR + ROI, but OCR still weak on small text |
| Deployment | **7.0** | npm one-command and full package; engine is large |
| Coverage | **5.0** | Windows only; no macOS/Linux; no cloud VM |
| Public evidence | **4.0** | focused real-app tests; no full public benchmark |

**Overall: 7.0 / 10 as a local Windows execution layer.**

What the score means:

- useful today for local Windows tasks with visible verification
- not a complete autonomous CUA
- no public benchmark claim
- no cross-platform story yet

---

## Limitations

- **Windows only.** No macOS/Linux agent.
- **Not a planner.** VHCU executes and verifies; DSH’s model decides what to do.
- **No public OSWorld/WindowsAgentArena score.** The internal 100-task matrix is
  not a public benchmark claim.
- **OCR is not perfect.** `expect_text` tolerates one edit for text ≥5 chars, but
  small or stylized text can still misread.
- **ROI only proves “something changed”**, not “the right thing changed”. Pair it
  with `target_*`, title, or text expectations.
- **Batch is 1–20 steps, no conditionals.** It is not a workflow language.
- **Engine is large** (~394 MB unpacked). The npm package is code-only.
- **Older DSH releases are not tested.** rc.2/rc.3 are best-effort only.
- **Panel needs Better Sidebar.** Without it, tools work but the UI is absent.

---

## Troubleshooting

### The VHCU tab is missing

1. Is `dsh-better-sidebar` installed and enabled?
2. Is `dsh-vhcu` enabled in the **same** DSH profile?
3. Restart DSH Desktop.
4. Check the profile bundle entry.

### `dsh-vhcu` returns E404 for the engine

The GitHub Release asset is missing or misnamed. It must be:

```text
vhcu-engine-1.1.3.zip
```

at tag `v1.1.3`.

### Checksum mismatch

The uploaded engine bytes do not match the pinned SHA-256. Do not edit the
checksum to match a different build; upload the correct engine.

### `/vhcu/state` returns 401

This is expected outside a DSH browser session. The panel uses the DSH session;
a bare `curl` is rejected by admission.

### Privacy block

A sensitive window title is in the blacklist. Switch away, then retry. Do not
bypass privacy by using an external screenshot tool.

### Clicks do not land where expected

- Check the frame scale (`is_relative_to_image`)
- Check DPI scaling
- Prefer UIA when a stable element exists
- For browser/Electron, prefer virtual
- Use `expect_hwnd` / `expect_text` / `expect_roi` to prove the result

---

## Development

```bash
npm test           # contract + Node host
npm run test:py    # Python daemon
```

Current baselines: **Node 289/289, Python 290/290**.

Package a release:

```bash
npm pack           # code-only tarball
pyinstaller --clean --noconfirm vision/vhcu_daemon.spec
# zip dist/ as vhcu-engine-<version>.zip, then update scripts/engine-install.mjs
```

## License

MIT. See [LICENSE](LICENSE).
