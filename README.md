# dsh-vhcu

**Local-first computer use for DeepSeek Harness on Windows.**

VHCU gives a DSH agent eyes and hands on the real desktop: screenshots, UIA
elements, OCR, mouse/keyboard input, batch actions, and post-action verification.
It is an **execution and perception layer**, not a cloud agent and not a model.

- 34 model-visible tools
- Native UIA + virtual `PostMessage` + physical `SendInput`
- Batch actions with per-step `expect` and bounded retry
- OCR text and ROI pixel verification
- Privacy blackout and focus/frame guards
- Windows 10/11 x64, DSH Desktop 0.2.2-rc.5

---

## Why VHCU

Most desktop agents can click, but cannot prove the click did anything.
VHCU focuses on the part after “click”:

| Signal | Meaning |
|---|---|
| `confirmed` | The expected window/title/text/ROI was observed |
| `unverifiable` | The action was sent, but the result cannot be observed |
| `suspected_noop` | The target was observable, but did not change as expected |

Clicks expose `resolution`, `injection`, `chain`, `effect`, and `roi_change`.
Batch actions stop at the failed step instead of silently continuing.

---

## Install (one command)

Requirements:

- Windows 10/11 x64
- DSH Desktop **0.2.2-rc.5**
- Node.js **20+**
- ~400 MB free disk for the daemon engine

### Compatibility

| DSH Desktop | Status |
|---|---|
| 0.2.2-rc.5 | **Tested** |
| 0.2.1-rc.3 | Best-effort; API-level inference only |
| 0.2.1-rc.2 | Best-effort; API-level inference only |
| 0.2.0-rc.2 | Declared, not verified |

Only 0.2.2-rc.5 has been installed and exercised on this machine. The older
entries are theoretical compatibility targets, not test results. See
[docs/host-0.2.2-rc5/10-兼容性理论推导与支持边界.md](docs/host-0.2.2-rc5/10-兼容性理论推导与支持边界.md).

### npm / npx

```bash
npm install -g dsh-vhcu
dsh-vhcu
```

or without a global install:

```bash
npx dsh-vhcu@1.1.3
```

> `npx` is for a quick trial. It runs from npm's cache directory and the profile
> link can become stale when npm clears that cache. For a permanent install use
> `npm install -g dsh-vhcu`.

`dsh-vhcu` is the one-click installer. It:

1. downloads `vhcu-engine-1.1.3.zip` (~91 MB),
2. verifies its pinned SHA-256,
3. unpacks the PyInstaller onedir daemon,
4. links `dsh-vhcu` into the DSH **desktop** profile,
5. adds the bundle entry.

Restart DSH Desktop after it finishes.

Useful flags:

```bash
dsh-vhcu --dry-run                 # print the plan, write nothing
dsh-vhcu --profile <name>          # non-default DSH profile
dsh-vhcu --uninstall               # reverse the link/bundle entry
dsh-vhcu --engine-url <url>        # mirror or local file:// zip
dsh-vhcu --engine-sha256 <hex>     # verify a custom mirror
```

If your network blocks GitHub, set a mirror:

```powershell
$env:VHCU_ENGINE_URL="https://ghfast.top/https://github.com/qiaozy-16/dsh-vhcu/releases/download/v1.1.3/vhcu-engine-1.1.3.zip"
$env:VHCU_ENGINE_SHA256="ab898f10bff61a51717a63b62f6fa62a553ede99cc7c05cf71643a4a1e7afc3a"
dsh-vhcu
```

Offline: download `vhcu-engine-1.1.3.zip` next to the package, then run
`dsh-vhcu --engine-url "file:///D:/path/vhcu-engine-1.1.3.zip"`.

### From this repository

```bash
npm install
node scripts/install.mjs
```

The checkout is linked into the profile and prefers the live `vision/vhcu_daemon`
tree, so PyInstaller is not required while developing.

Full developer build:

```bash
py -3 -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
pyinstaller --clean --noconfirm vision/vhcu_daemon.spec
node scripts/install.mjs
```

---

## Verify the installation

1. Restart DSH Desktop.
2. Open the **VHCU** sidebar tab.
3. Click **开启视觉**.
4. Ask the model to read the current window title, or call:

```json
{"tool":"vhcu_get_full_frame","arguments":{"max_width":1280}}
```

If the panel shows the daemon running and a frame id, the install is live.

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
  physical is the final fallback.
- **Text/ROI verification**: `expect_text` (OCR, small-text tolerant) and
  `expect_roi` (16×16 grayscale signature before/after, cursor hidden).
- **Input queue UI**: Action tab shows `输入队列 n/4`, the current action, and the
  last rejection reason.
- **Tests**: Node 289/289, Python 290/290.

See [RELEASE_NOTES.md](RELEASE_NOTES.md) for the full history.

---

## Architecture

```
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

- **Control plane**: NDJSON over stdin/stdout, absolute deadlines, sequence checks.
- **Image plane**: PNG never crosses stdio; the daemon serves short-lived HMAC
  frame URLs through Node.
- **No cloud screenshots**: capture and input stay on the machine.

---

## Safety model

- Privacy blacklist is fail-closed: sensitive titles block capture/UIA/input.
- Focus epoch: queued actions are dropped if the foreground changed while waiting.
- Frame age: a click bound to a stale frame is refused.
- Destructive hotkeys and unapproved destructive UIA elements are blocked.
- Batch stops at the first failed expectation; no silent continuation.
- The daemon is started on demand and can be stopped from the panel.
- No native CUA plugin is required or bundled.

---

## Limitations

- **Windows only.** No macOS/Linux agent.
- **Not a planner.** VHCU executes and verifies; DSH’s model decides what to do.
- **No public OSWorld/WindowsAgentArena score.** The 100-task matrix is not fully
  scored; current evidence is focused real-app regression, not a benchmark claim.
- **OCR is not perfect.** `expect_text` tolerates one edit for text ≥5 chars, but
  small or stylized text can still misread.
- **ROI only proves “something changed”**, not “the right thing changed”. Pair it
  with `target_*`, title, or text expectations.
- **Batch is 1–20 steps, no conditionals.** It is not a workflow language.
- **Engine is large** (~394 MB unpacked). The npm package is code-only; the
  engine is downloaded separately.

---

## Development

```bash
npm test           # contract + Node host
npm run test:py    # Python daemon
```

Current baselines: **Node 289/289, Python 290/290**.

Package a new release:

```bash
npm pack           # code-only tarball
pyinstaller --clean --noconfirm vision/vhcu_daemon.spec
# zip dist/ as vhcu-engine-<version>.zip, then update scripts/engine-install.mjs
```

---

## Versioning

- `1.1.3` is the final **1.1.x** release.
- The next line is **v1.2** (System 1 / System 2 work), not 1.1.4.

## License

MIT. See [LICENSE](LICENSE).
