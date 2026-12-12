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

If you have ever watched an agent click the wrong thing and confidently move on,
VHCU is for you. Every click can report what happened:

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

## Why VHCU

Most desktop agents stop at “the input was sent”. VHCU separates three outcomes:

| Signal | Meaning |
|---|---|
| `confirmed` | The expected window, title, text, or ROI was observed |
| `unverifiable` | The action was sent, but the result cannot be observed |
| `suspected_noop` | The target was observable, but did not change as expected |

Clicks expose `resolution`, `injection`, `chain`, `effect`, and `roi_change`.
Batch actions stop at the failed step instead of continuing blindly.

The design goals are simple:

- **Local by default** — capture and input stay on the machine.
- **Verifiable** — “sent” is not “done”.
- **Recoverable** — stop at the failure, keep the scene, re-observe.
- **Auditable** — focus, privacy, frame age, and action chains are visible.

---

## Install

Requirements:

- Windows 10/11 x64
- DSH Desktop **0.2.2-rc.5**
- Node.js **20+**
- ~400 MB free disk for the daemon engine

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

Quick trial without a global install:

```bash
npx dsh-vhcu@1.1.3
```

> `npx` runs from npm’s cache directory. Use `npm install -g` for a permanent
> install; the cache can be cleared later.

Useful flags:

```bash
dsh-vhcu --dry-run                 # print the plan, write nothing
dsh-vhcu --profile <name>          # non-default DSH profile
dsh-vhcu --uninstall               # reverse the link/bundle entry
dsh-vhcu --engine-url <url>        # mirror or local file:// zip
dsh-vhcu --engine-sha256 <hex>     # verify a custom mirror
```

If GitHub is slow or blocked:

```powershell
$env:VHCU_ENGINE_URL="https://ghfast.top/https://github.com/qiaozy-16/dsh-vhcu/releases/download/v1.1.3/vhcu-engine-1.1.3.zip"
$env:VHCU_ENGINE_SHA256="ab898f10bff61a51717a63b62f6fa62a553ede99cc7c05cf71643a4a1e7afc3a"
dsh-vhcu
```

Offline: download `vhcu-engine-1.1.3.zip`, then run:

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

The full package already contains the PyInstaller onedir daemon
(`dist/vhcu-daemon`), so it does **not** download the 91 MB engine. This is the
best option for offline machines or restricted networks.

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

For a fast development loop, skip PyInstaller and use the live Python tree:

```powershell
$env:VHCU_PYTHON = (Resolve-Path .venv\Scripts\python.exe).Path
node scripts/install.mjs --skip-engine
```

---

## Compatibility

| DSH Desktop | Status |
|---|---|
| 0.2.2-rc.5 | **Tested** |
| 0.2.1-rc.3 | Best-effort; API-level inference only |
| 0.2.1-rc.2 | Best-effort; API-level inference only |
| 0.2.0-rc.2 | Declared, not verified |

Only 0.2.2-rc.5 has been installed and exercised on this machine. Older entries
are theoretical compatibility targets, not test results. See
[docs/host-0.2.2-rc5/10-兼容性理论推导与支持边界.md](docs/host-0.2.2-rc5/10-兼容性理论推导与支持边界.md).

---

## Verify

1. Restart DSH Desktop.
2. Open the **VHCU** sidebar tab.
3. Click **开启视觉**.
4. Ask the model to read the current window, or call:

```json
{"tool":"vhcu_get_full_frame","arguments":{"max_width":1280}}
```

If the panel shows the daemon running and a frame id, the install is live.

A useful first test:

```json
{"tool":"vhcu_get_active_window","arguments":{}}
```

It should return a real `hwnd` and `window_class`, not just a title.

---

## What’s new in 1.1.3

- **Batch actions**: `vhcu_run_actions` accepts 1–20 steps, each with optional
  `expect_hwnd`, `expect_title_contains`, `expect_text`, `expect_region`, or
  `expect_roi`.
- **Bounded retry**: `retry_unverified` (per call) or the panel setting
  “批量 expect 失败自动重试” retries the failed step up to 3 times per method,
  then switches to physical. Retried attempts are deduplicated in `step_states`.
- **Target re-resolution**: click steps can carry `target_name`,
  `target_automation_id`, or `target_control_type`; UIA bounds are re-read before
  every attempt.
- **Window-aware first method**: native/shell → UIA; browser/Electron → virtual;
  physical is the final fallback. UIA and virtual have no global priority; the
  target decides.
- **Text/ROI verification**: `expect_text` (OCR, small-text tolerant) and
  `expect_roi` (16×16 grayscale signature before/after, cursor hidden).
- **Input queue UI**: Action tab shows `输入队列 n/4`, the current action, and the
  last rejection reason.
- **Tests**: Node 289/289, Python 290/290.

See [RELEASE_NOTES.md](RELEASE_NOTES.md) for the full history.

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
- **No cloud screenshots**: capture and input stay on the machine.
- **On-demand daemon**: mounting the plugin does not start Python.

---

## Safety model

- Privacy blacklist is fail-closed: sensitive titles block capture/UIA/input.
- Focus epoch: queued actions are dropped if the foreground changed while waiting.
- Frame age: a click bound to a stale frame is refused.
- Destructive hotkeys and unapproved destructive UIA elements are blocked.
- Batch stops at the first failed expectation; no silent continuation.
- The daemon is started on demand and can be stopped from the panel.
- No native CUA plugin is required or bundled.
- The Python image server is loopback-only and HMAC-signed; it is not a public
  service.

---

## Self-assessment

Engineering judgment, **not** an OSWorld/WindowsAgentArena score. Ten-point
scale, reviewed against the 1.1.3 evidence.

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
As a complete autonomous CUA it would be lower: VHCU does not plan, and v1.2 is
where System 1 / System 2 work belongs.

What this score is trying to say:

- If you need a local Windows action layer with visible verification, it is
  already useful.
- If you need a cross-platform autonomous agent, it is not that yet.
- If you need published benchmark numbers, there are none.

---

## Limitations

- **Windows only.** No macOS/Linux agent.
- **Not a planner.** VHCU executes and verifies; DSH’s model decides what to do.
- **No public OSWorld/WindowsAgentArena score.** The 100-task matrix is not a
  public benchmark claim.
- **OCR is not perfect.** `expect_text` tolerates one edit for text ≥5 chars, but
  small or stylized text can still misread.
- **ROI only proves “something changed”**, not “the right thing changed”. Pair it
  with `target_*`, title, or text expectations.
- **Batch is 1–20 steps, no conditionals.** It is not a workflow language.
- **Engine is large** (~394 MB unpacked). The npm package is code-only; the
  engine is downloaded separately.
- **Older DSH releases are not tested.** rc.2/rc.3 are best-effort only.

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
