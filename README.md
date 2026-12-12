<p align="center"><img src="assets/icon.png" width="128" height="128" alt="VHCU logo"></p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.1.3-4d6bfe" alt="Version 1.1.3">
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D6" alt="Platform: Windows 10/11 x64">
  <img src="https://img.shields.io/badge/node-%3E%3D20-339933" alt="Node >= 20">
  <img src="https://img.shields.io/badge/engine-onedir-4d6bfe" alt="PyInstaller onedir engine">
</p>

# DSH-VHCU

**Local-first desktop agency for DeepSeek Harness.** VHCU captures the screen,
reasons over UI Automation elements and pixels, and injects real input — without
ever pretending a human isn't there.

Windows 10/11 x64 · DSH Desktop App only · 28 model-callable tools · one sidebar
panel · screenshots, audio, macros, and coordinates stay on the machine.

## Introduction & Features

Most computer-use demos are fast until a human touches the mouse. VHCU is built
around the opposite assumption: **the human always wins**. Four systems enforce
that, and they are the reason this project exists.

### Security & Human-in-the-loop

- **Click before type.** `type_text` and `key_press` only run when the window
  the model just clicked still owns the foreground (60 s window). Otherwise the
  call fails with `E_FOCUS_MISMATCH` instead of typing into the wrong window.
- **Idle guard.** A human keystroke or mouse move within 250 ms blocks keyboard
  injection and every click path — physical, hybrid fallback, and virtual
  background clicks. The guard discounts VHCU's own SendInput, so legitimate
  consecutive actions stay fast. Pure UIA InvokePattern calls inject no input and
  remain outside this guard.
- **No blind physical injection.** Before a physical click, the host samples the
  cursor twice, 100 ms apart; a moving pointer returns `E_USER_TAKEOVER`. During
  the SendInput batch a `uiohook` listener exists only for that batch and treats
  a press away from the planned target as a grab.
- **Fail-closed privacy.** A blacklist match blocks capture and injection in the
  daemon; the host also refuses frame and input routes while privacy is blocked.
- **See-then-act and destructive confirmation.** An action without a recent
  readback is rejected; stale frames are refused; `alt+f4`, `ctrl+s`, and
  `delete` require `confirm_destructive`; VHCU-owned files go to the recycle
  bin, never `unlink`.

Zero resident input hooks. The guards are per action, visible in state, and
boring on purpose.

### Intelligent Capture

- **Window-level capture** via `PrintWindow` / `WM_PRINT` / `BitBlt`, including
  windows that are not in the foreground.
- **ROI event stream** at ~1 fps: changed regions with screen coordinates, so a
  model can poll cheaply instead of re-reading full frames.
- **Precision frames** at 100% physical pixels for dense text and small
  controls, with explicit scale mapping back to click coordinates.
- **UIA hybrid targeting**: coordinate clicks choose the first method by surface:
  native/shell controls use UIA, browser/Electron pages use virtual, and both
  fall back to physical `SendInput`. Semantic `element_id` clicks remain the
  most reliable path when UIA exposes the control. Browser/Electron page
  controls are often not exposed by UIA; the tool says so and falls back rather
  than locking UIA out.

### Hybrid Input

VHCU does not pretend one injection method fits every app.

| Mode | Mechanism | Best for | Tradeoff |
|---|---|---|---|
| `physical` | Win32 `SendInput` | UWP, games, stubborn apps | Moves the real pointer; guarded |
| `virtual` | `PostMessage` background cursor | Web/CEF windows without stealing focus | Some surfaces reject posted input |
| `uia` | UI Automation `InvokePattern` / coordinates | Semantic controls, menus | Does not move the pointer, but may activate the target window |

`hybrid` chooses per surface and falls back deliberately. A coordinate click
tries UIA, then virtual, then physical. If `expect_hwnd` /
`expect_title_contains` is supplied, a click that does not reach the expected
foreground earns one strike; only three consecutive invalid clicks switch the
method. Pre-send failures switch immediately (nothing was injected); physical is
terminal and is never followed by another UIA/virtual attempt. Focus ownership,
frame timestamps, and readback are checked on every path.

### Resilient Macro

- **Pipeline queues** of 1–20 named macros with variables and per-step reads.
- **Breakpoint recovery**: a dead daemon or interrupted run resumes from the
  last completed step instead of replaying side effects.
- **Fast sequences**: a three-step click/type/key macro runs in ~105 ms
  (~35 ms/step); slow macros are slow only because they contain explicit
  `wait` steps.
- **Recording and self-growth** are opt-in; inline `steps` are rejected on
  purpose so every executable macro is saved, auditable, and reusable.

## Installation

| Channel | Version | Artifact |
|---|---|---|
| npm / dsh-market | **1.1.3** | `dsh-vhcu-1.1.3.tgz` + `vhcu-engine-1.1.3.zip` |
| GitHub Releases (full) | 1.1.1 | `dsh-vhcu-v1.1.1.zip` |

V1.1.3 is an npm/dsh-market release for the 1.1.x line. The GitHub full zip
remains v1.1.1; use the npm channel for the current runtime and installer.

### Option A — npm / dsh-market (recommended)

```bash
npm install dsh-vhcu
node scripts/install.mjs
```

`npm install` ships **code only** (`dist/` and `models/` are excluded). Its
`postinstall` is a no-op safety check: it never links, downloads, or fails npm
install. Running `scripts/install.mjs` is the explicit step that downloads
`vhcu-engine-1.1.3.zip` (~91 MB; ~239 MB unpacked), verifies its pinned SHA-256,
unpacks it with a pure-Node ZIP reader, checks
`dist/vhcu-daemon/vhcu-daemon.exe`, and only then registers the profile. Any
download, checksum, or extraction failure aborts without a half-installed
profile.

**Offline Engine Setup:** If `node scripts/install.mjs` is extremely slow or
fails while downloading the 91MB engine, download `vhcu-engine-1.1.3.zip` from
GitHub Releases manually, extract it to the plugin root directory (ensure the
`dist/` folder exists), and run the install script again. It will automatically
detect the existing engine and skip downloading.

**Mirror Support:** For users with restricted network access to GitHub, set the
`VHCU_ENGINE_URL` environment variable before running the install script:

```powershell
$env:VHCU_ENGINE_URL="https://ghfast.top/https://github.com/qiaozy-16/dsh-vhcu/releases/download/v1.1.3/vhcu-engine-1.1.3.zip"
node scripts/install.mjs
```

When using a mirror, also set `VHCU_ENGINE_SHA256` to the official digest so the
downloaded bytes are verified. A local zip works too:
`node scripts/install.mjs --engine-url "file:///D:/path/vhcu-engine-1.1.3.zip"`.

The downloader honors `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`. If Node reports
`UNABLE_TO_VERIFY_LEAF_SIGNATURE` (corporate TLS inspection), run
`node --use-system-ca scripts/install.mjs`, or point `VHCU_ENGINE_CA` /
`NODE_EXTRA_CA_CERTS` at your root CA PEM. Timeouts and resets print mirror
guidance instead of a raw stack trace.

### Option B — full release zip (v1.1.1)

1. Download `dsh-vhcu-v1.1.1.zip` from GitHub Releases.
2. Extract it to a permanent folder.
3. Run `node scripts/install.mjs` from that folder.
4. Restart DSH Desktop.

The full zip already contains the PyInstaller onedir daemon
(`dist/vhcu-daemon`), so the installer skips the engine download. It does **not**
include the 1.1.2 npm packaging work or the post-1.1.1 runtime hardening.
Hear models remain a separate, on-demand download.

### Option C — build from source (developers)

The complete toolchain lives in [Development](#development): it produces
`dist/vhcu-daemon/vhcu-daemon.exe` and then runs `scripts/install.mjs`.
Use this path when you want the daemon compiled locally instead of downloaded.

## Development

Requirements: Windows 10/11 x64, Node.js ≥ 20, Python 3.11–3.13, and a working
MSVC build environment for optional native modules.

```bash
git clone https://github.com/qiaozy-16/dsh-vhcu.git
cd dsh-vhcu
npm install

py -3 -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt

pyinstaller --clean --noconfirm vision/vhcu_daemon.spec
node scripts/install.mjs
```

Step by step:

1. `npm install` installs the Node host/client dependencies and the optional
   `uiohook-napi` native module.
2. The venv holds the Python daemon's capture/input/whisper dependencies.
3. `pyinstaller --clean --noconfirm vision/vhcu_daemon.spec` produces the
   onedir engine at `dist/vhcu-daemon/vhcu-daemon.exe`.
4. `node scripts/install.mjs` detects that engine, verifies the executable, and
   registers the plugin in the DSH profile.

For a fast development loop, skip PyInstaller and run the daemon from source:

```powershell
$env:VHCU_PYTHON = (Resolve-Path .venv\Scripts\python.exe).Path
node scripts/install.mjs --skip-engine
```

A Git checkout always prefers the live `vision/vhcu_daemon` tree, so no
`dist/` is required while iterating. Run the suites before shipping:

```bash
npm test          # contract + Node host
npm run test:py   # Python daemon
```

Current baselines: **Node 289/289, Python 290/290**. `npm pack` builds the
code-only npm tarball; `pyinstaller --clean` rebuilds the engine asset.

## Architecture & Safety

Three halves, two independent planes, one rule: the daemon knows nothing about
DSH, and the host never touches a pixel.

**Node host** (`lib/index.js`, `host/lib/*`)

- registers 34 tools, 11 same-origin `/vhcu/*` routes, and SSE status;
- owns settings, macros, session breakpoints, readback/privacy guards, the
  Python supervisor, and prompt-level tool contracts;
- never captures pixels and never injects input itself.

**Python daemon** (`vision/vhcu_daemon`)

- capture, ROI diffing, SendInput/PostMessage/UIA, WASAPI + faster-whisper,
  virtual cursor overlay, and the loopback image server;
- owns the privacy blacklist and the low-level input guards;
- knows nothing about DSH tools or sessions.

**Client** (`lib/client.js`)

- one hand-written CJS module registering a single `betterSidebar` tab
  (Vision / Action / Hear / Fused + settings overlay);
- no `@deepseek-ai/*` client imports, no host slot/theme/locale API.

**Control plane:** NDJSON over stdin/stdout with monotonic `seq` and absolute
deadlines. The daemon duplicates fd 1 to stderr at startup so stray `print`
output cannot corrupt the frame stream.

**Image plane:** PNG never travels on stdio. The daemon serves it on `127.0.0.1`
with a process token; the host signs a five-minute HMAC URL
(`x|y|w|h|exp[|seq]`) and proxies `/vhcu/frame`. Models and `<img>` tags only see
the signed URL. Screen text, UIA names, and transcripts are wrapped in
`<untrusted_screen_data>`.

**Safety invariants:** fail-closed privacy, readback before action, click-before-
type focus binding, idle guards on all click paths, per-action takeover checks,
destructive confirmation, and recycle-bin deletion. New features are expected
to pass through the same envelope, not around it.

## Engineering Self-Assessment

Measured against **v1.1.3** (Node 289/289, Python 290/290). This is an internal
engineering review, not a third-party benchmark; no OSWorld/WindowsAgentArena
number is claimed.

| Dimension | Score | Note |
|---|---:|---|
| Input Safety | **9.0 / 10** | Fail-closed guards, click-before-type, zero resident hooks |
| Action Space | **8.5 / 10** | Physical / Virtual / UIA injection, window-level capture |
| Engineering | **8.0 / 10** | Contract tests, strict error codes, crash recovery |
| Perception | **3.0 / 10** | Pure pixel + UIA (OCR/Local Vision coming in V1.2) |
| Ecosystem | **2.0 / 10** | DSH exclusive, Windows only |

The scores are deliberately lopsided. VHCU is strong exactly where generic
computer-use stacks are weak today: refusing unsafe actions, surviving a dead
daemon, and driving real Windows surfaces. It is weak where model-centric CUA
products are strong: semantic perception, token efficiency, and portability.

## Limitations & License

Known boundaries, stated plainly:

- **Windows 10/11 x64 only.** No macOS or Linux engine.
- **DSH Desktop only.** The host is a DSH plugin, not a standalone agent
  framework; the ecosystem score reflects that.
- **Perception is still pixel-first.** No OCR/local vision yet; dense text and
  small controls may need precision frames. V1.2 targets this directly.
- **UWP/CEF surfaces may reject PostMessage injection.** Use `physical` or
  `hybrid`; some menus and protected surfaces require foreground activation.
- **Multi-monitor and complex DPI layouts are not fully validated.**
- **UIA is semantic, not invisible.** `InvokePattern` does not move the pointer
  but may activate the target window; VHCU records this in `state.lastUiaFocus`
  and deliberately does not restore focus.
- **The bundled Hear model (`base`) degrades under strong background noise.**
- **Virtual injection never moves the physical pointer**, so the emergency-stop
  gesture cannot interrupt it.
- **Macro recording needs a real desktop session**; headless launches are not
  supported.
- **The `url` image transport is a fallback.** `attachment` is the supported
  default on DSH 0.2.2-rc.5.
- **The GitHub full zip remains v1.1.1.** Current runtime and installer changes
  ship through npm/dsh-market.

MIT. See [LICENSE](LICENSE).
