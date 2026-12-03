<p align="center"><img src="assets/icon.png" width="128" height="128" alt="VHCU logo"></p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.1.2-4d6bfe" alt="Version 1.1.2">
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D6" alt="Platform: Windows 10/11 x64">
  <img src="https://img.shields.io/badge/node-%3E%3D20-339933" alt="Node >= 20">
  <img src="https://img.shields.io/badge/engine-onedir-4d6bfe" alt="PyInstaller onedir engine">
</p>

# DSH-VHCU

Local-first vision, input, and audio for DeepSeek Harness. VHCU exposes 28
model-callable tools and one sidebar panel; screenshots, audio, macros, and
coordinates stay on the machine.

**Scope:** Windows 10/11 x64, DSH Desktop App only.

## Releases

| Channel | Version | Artifact |
|---|---|---|
| npm / dsh-market | **1.1.2** | `dsh-vhcu-1.1.2.tgz` + `vhcu-engine-1.1.2.zip` |
| GitHub Releases (full) | 1.1.1 | `dsh-vhcu-v1.1.1.zip` |

V1.1.2 is an **npm/dsh-market packaging release**. The GitHub full zip remains
v1.1.1 and is not rebuilt for this version; use the npm channel for the current
runtime and the new installer.

## What's new in v1.1.2

- **Code-only npm package.** `dist/` and `models/` are excluded; the tarball is
  about 456 KB, and the engine is fetched separately (~91 MB compressed).
- **No blocking postinstall.** `postinstall` is a no-op safety check: it never
  links, downloads, or fails `npm install`. Run `node scripts/install.mjs`
  yourself to fetch the engine and register the bundle.
- **One explicit engine step.** Running `node scripts/install.mjs` downloads
  `vhcu-engine-1.1.2.zip` (~91 MB; ~239 MB unpacked), verifies its pinned
  SHA-256, and unpacks it with a pure-Node ZIP32 reader before registration.
  Any download, checksum, or extraction failure aborts without a half-installed
  profile.
- **Runtime hardening carried in the npm source.** The 1.1.2 package includes
  the post-1.1.1 work: click-before-type focus binding, per-action takeover
  guards, keyboard/click idle guards for physical, UIA and virtual clicks, the
  `state.lastUiaFocus` diagnostic, explicit rejection of inline macro steps, and
  the macro-editor close fix.

## What it does

- captures the desktop (PrintWindow / WM_PRINT / BitBlt) and turns 1 fps changes
  into ROI events;
- finds UI Automation elements and clicks them by semantic token, with a
  coordinate fallback;
- injects keyboard and mouse input (physical SendInput, PostMessage virtual
  cursor, or UIA), behind readback, rate, privacy, and takeover guards;
- records system playback with WASAPI loopback and transcribes it locally with
  faster-whisper, fusing audio and visual changes on one timeline;
- runs parameterized macros with queues, breakpoints, and recording.

## Install

### Option A — npm / dsh-market (v1.1.2, current)

`npm install dsh-vhcu` (or installing from dsh-market) ships **code only**: the
npm package deliberately excludes `dist/` and `models/`. Its `postinstall` is a
no-op safety check and never fails npm install. Run once from the package
directory to download the engine and register the bundle:

```bash
node scripts/install.mjs
```

The installer downloads `vhcu-engine-1.1.2.zip` from GitHub Releases, verifies
its pinned SHA-256, unpacks it with a pure-Node ZIP reader, checks
`dist/vhcu-daemon/vhcu-daemon.exe`, and only then writes the profile
registration. The downloader honors `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`.

**Offline Engine Setup:** If `node scripts/install.mjs` is extremely slow or
fails while downloading the 91MB engine, download `vhcu-engine-1.1.2.zip` from
GitHub Releases manually, extract it to the plugin root directory (ensure the
`dist/` folder exists), and run the install script again. It will automatically
detect the existing engine and skip downloading.

**Mirror Support:** For users with restricted network access to GitHub, set
the `VHCU_ENGINE_URL` environment variable before running the install script:

```powershell
$env:VHCU_ENGINE_URL="https://ghfast.top/https://github.com/qiaozy-16/dsh-vhcu/releases/download/v1.1.2/vhcu-engine-1.1.2.zip"
node scripts/install.mjs
```

When using a mirror, also set `VHCU_ENGINE_SHA256` to the official digest so
the downloaded bytes are verified. A local zip works too:
`node scripts/install.mjs --engine-url "file:///D:/path/vhcu-engine-1.1.2.zip"`.

If Node reports `UNABLE_TO_VERIFY_LEAF_SIGNATURE` (corporate TLS inspection),
run `node --use-system-ca scripts/install.mjs`, or point `VHCU_ENGINE_CA` /
`NODE_EXTRA_CA_CERTS` at your root CA PEM. A timeout or reset prints the same
mirror guidance instead of a raw stack trace.

Hear models remain a separate, on-demand download.

### Option B — full zip (v1.1.1)

1. Download `dsh-vhcu-v1.1.1.zip` and extract it to a permanent folder.
2. From that folder run `node scripts/install.mjs`.
3. Restart DSH Desktop.

The full zip already contains the PyInstaller onedir daemon
(`dist/vhcu-daemon`), so the installer skips the engine download. It does **not**
include the npm packaging work or the post-1.1.1 runtime hardening; use
Option A for the current build.

DSH upgrades can reset a custom profile's bundle list. If the plugin appears
disabled afterwards, re-enable `dsh-vhcu` and `dsh-better-sidebar` on the Plugins
page and restart.

## Compatibility

| DSH Desktop line | Status | Notes |
|---|---|---|
| **0.2.2.x** | **Verified** | Smoke-tested on `0.2.2-rc.5` |
| 0.2.1.x | Verified | Smoke-tested on `0.2.1-rc.3` |
| 0.2.0.x | Declared | Manifest allows it; no current end-to-end run |
| Other / older | Unsupported | Host API drift is outside the support window |

DSH 0.2.2 splits the tool executor into `dsh-tool-executor-native` (default) and
`dsh-tool-executor-ptc` (disabled). VHCU requires the native executor.

## Architecture

Three halves, two independent planes.

**Node host half** (`lib/index.js`, `host/lib/*`)

- registers 28 tools, 11 same-origin `/vhcu/*` routes, and SSE status;
- owns settings, macros, session breakpoints, readback/privacy guards, the
  Python supervisor, and prompt-level tool contracts;
- never captures pixels and never injects input itself.

**Python daemon** (`vision/vhcu_daemon`)

- capture, diffing, SendInput/PostMessage/UIA, WASAPI + whisper, virtual cursor
  overlay, and the loopback image server;
- knows nothing about DSH tools or session semantics.

**Client half** (`lib/client.js`)

- one hand-written CJS module registering a single `betterSidebar` tab
  (Vision / Action / Hear / Fused + a settings overlay);
- imports no `@deepseek-ai/*` client package and uses no host slot, theme, or
  locale API.

**Control plane:** NDJSON over stdin/stdout with monotonic `seq` and absolute
deadlines. The daemon dups fd 1 to stderr at startup, so stray `print` output
cannot corrupt the frame stream.

**Image plane:** PNG never travels on stdio. The daemon serves it on
127.0.0.1 with a process token; the host signs a five-minute HMAC URL
(`x|y|w|h|exp[|seq]`) and proxies `/vhcu/frame`. Models and `<img>` tags only see
the signed URL.

## Input safety

- **Fail-closed privacy.** A blacklist match blocks capture and injection in the
  daemon; the host also refuses frame and input routes while privacy is blocked.
- **See-then-act.** A capture or event read arms the next action; an action
  without a readback is rejected (`E_STATE`), and stale frame timestamps are
  refused (`E_STALE_FRAME`).
- **Click before type.** `type_text` and `key_press` only run when the window the
  model just clicked still owns the foreground (60 s window, `E_FOCUS_MISMATCH`
  otherwise), and the daemon refuses keyboard injection and physical clicks
  while a human typed/moved within 250 ms (`E_USER_TAKEOVER`,
  `VHCU_TAKEOVER_INPUT_IDLE_MS`). The guard covers every click path — physical,
  hybrid fallback, and virtual background clicks — so a human typing never gets
  an AI click on a Send button; background automation simply pauses while the
  user is active. Pure UIA InvokePattern actions inject no input and stay outside
  this guard. The idle check discounts VHCU's own SendInput, so consecutive
  actions stay fast.
- **Per-action takeover guard (no resident hook).** Before a physical injection
  the host samples the cursor twice, 100 ms apart; a moving pointer returns
  `E_USER_TAKEOVER`. During the SendInput batch a `uiohook` listener exists only
  for that batch and treats a mouse press away from the planned target as a grab
  (it interrupts the action). Virtual and UIA injection never trigger it.
  Knobs: `VHCU_TAKEOVER_PRE_CHECK_MS`, `VHCU_TAKEOVER_MOVE_PX`,
  `VHCU_TAKEOVER_PRESS_PX`, `VHCU_DISABLE_USER_TAKEOVER`.
- **Destructive hotkeys** (`alt+f4`, `ctrl+s`, `delete`) need
  `confirm_destructive`.
- **UIA is semantic, not invisible.** `InvokePattern` does not move the pointer,
  but Windows or the target app may pull the foreground to it (menus require
  activation). VHCU records the before/after foreground in
  `state.lastUiaFocus` and deliberately does not restore focus, which would
  fight the user and collapse menus.
- **Untrusted data.** Screen text, UIA names, and transcripts are wrapped in
  `<untrusted_screen_data>`; lifecycle SSE carries names and outcomes only.
- **Recycle bin, never unlink.** Files VHCU owns move to the OS recycle bin, in
  batches of at most 50 per helper process with a 3 s batch deadline.

## Attachments

Screenshots are stored in the host attachment service and returned as `image`
content blocks. There is **no ledger quota**: the store is shared with other
components, and the panel reports activity instead of a cap.

- the panel shows how many attachments this run created and the total ledger;
- `attachment` is the default transport; `url` remains an explicit fallback
  (marked unsupported on DSH 0.2.2-rc.5 in the settings panel);
- the model may switch per call with `payload_mode_override`, and VHCU falls back
  to the signed URL when the attachment service or the model route cannot take
  an image;
- cleanup removes **orphans only**: session logs are scanned (worker thread,
  cached) for referenced attachment ids, referenced screenshots are kept, and an
  unverifiable scan refuses with `E_ATTACHMENT_REFS_UNVERIFIED`. The scanned root
  is exposed as `attachments.root` on `GET /vhcu/state`.

The store itself is shared and append-only. To keep `C:` small, point it at
another volume, for example
`mklink /J %USERPROFILE%\.dsh\attachments D:\dsh-attachments`.

## Tool surface

28 tools across six groups:

| Group | Tools |
|---|---|
| Session / vision | `start_vision`, `stop_vision`, `get_vision_events`, `get_full_frame`, `capture_target`, `get_active_window`, `get_recommended_macros` |
| UIA | `find_elements`, `click_element` |
| Input | `mouse_click`, `mouse_drag`, `mouse_middle_drag`, `mouse_scroll`, `key_press`, `type_text`, `draw_shape` |
| Macros | `save_macro`, `run_macro`, `start_recording`, `stop_recording`, `macro_open_notepad_and_type`, `macro_save_file` |
| Clipboard | `set_memory_clipboard`, `get_memory_clipboard` |
| Audio | `start_hear`, `stop_hear`, `get_hear_events`, `get_multimodal_events` |

Tool descriptions are deliberately small: core purpose plus at most two
critical warnings. After more than five consecutive successful clicks the result
carries a hint suggesting `save_macro`.

## State on disk

Resolved by `host/lib/paths.js` (profile hashing via `DSH_PROFILE*`, falling back
to the shared user data directory):

| File | Purpose |
|---|---|
| `settings.json` | UI switches; atomic replace, directory watch for cross-window refresh |
| `macros.json` | Built-in + user macros and categories |
| `session_state.json` | Macro queue breakpoint |
| `attachments_registry.json` | Ids VHCU wrote (bytes/time); cleanup candidates |

## Configuration highlights

- `cursorInjectionMode`: `hybrid` (default), `physical`, `virtual`, `uia`.
- `visionPayloadMode`: `attachment` (default) or `url`.
- `turboMode`, `humanizeProfile`, `allowHighPrecisionVision`,
  `enableMacroAutoGeneration`, `allowUiaValueRead`, `uiaDefaultDepth`,
  `privacyBlacklist`, `privacyBlockMode`, `retryMaxAttempts`.

## Development

```bash
npm test                 # Node: contract + host
npm run test:py          # Python: daemon
node scripts/install.mjs # register the plugin in the current profile
```

Current baselines: Node 282/282, Python 273/273.

## Limitations

- Windows 10/11 x64 only; no macOS or Linux engine.
- UWP/CEF surfaces may reject PostMessage injection; use `physical` or `hybrid`.
- Multi-monitor and complex DPI layouts are not fully validated.
- The bundled Hear model (`base`) degrades under strong background noise.
- The emergency stop gesture targets the physical pointer; `virtual` injection
  does not move it.
- Macro recording needs a real desktop session (no headless launches).
- `url` transport is a fallback; the attachment track is the supported default.

## License

MIT. See `LICENSE`.
