# v1.1.4 - Release Closure: Observations, UIA Semantics, Declarative Plan

**Release date:** 2026-12-17 (release candidate; publish after final confirmation)
**Platform:** Windows 10/11 x64, DSH Desktop App
**Plugin version:** 1.1.4
**Engine asset:** `vhcu-engine-1.1.4.zip` (165,201,351 bytes)
**Engine SHA-256:** `20d2210e87cdfff8f4eaa034315cc92cf233975bb5c64e277a931247332a4858`
**npm package:** `dsh-vhcu@1.1.4` (code-only; provisions the pinned engine at install/first run)
**Full offline zip:** `dsh-vhcu-v1.1.4.zip` (Windows x64 offline bundle; exact size and SHA-256 in `release/SHA256SUMS-v1.1.4.txt` / GitHub Release asset)
**Engine marker:** `dist/vhcu-daemon/engine-version.txt` = `1.1.4`; daemon `sys.info.daemon` = `1.1.4`

V1.1.4 is the release closure for the P1a/P1b/P2a optimization line (kept under
the v1.1.4 version per the Phase 0 decision) plus the earlier DSH Desktop
0.3.0-rc.2 host compatibility work. It adds 2 tools and 3 daemon OPS without
changing the old 34-tool behavior or any contract numbers:

| Surface | Count |
|---|---:|
| Tools registered | **36** (old 34 + `vhcu_element_action` + `vhcu_run_plan`) |
| HTTP routes | **11** (unchanged) |
| Daemon OPS | **36** (adds `uia.patterns`, `uia.perform`, `uia.value`) |
| Contract error codes | **39** (unchanged) |
| Host-only error definitions | **10** (not added to contract) |
| Daemon event kinds | **13** |
| Settings top-level keys | **26** |
| Tests | **Node 347/347 pass; Python 297 OK** |

## P1a — observation snapshots and reference isolation

- The 8 old observation tools (`vhcu_get_vision_events`, `vhcu_observe`,
  `vhcu_scene`, `vhcu_get_frame`, `vhcu_wait_for_change`, `vhcu_get_full_frame`,
  `vhcu_find_elements`, `vhcu_capture_target`) keep their old fields and append a
  top-level `observation` (`VhcSnapshot`): `snapshotId`, kind
  (`scene`/`uia`/`frame`/`events`/`state`), target, validity, source, limitations,
  `complete`, and elements where applicable.
- New `ref_<12hex>_<index>` references are a separate namespace from the legacy
  `element_id`; they never mix. Old element cache/element_id is neither migrated
  nor removed. Worker tokens never appear in model-facing output.
- TTL default 300000 ms, history 8/target, max 32 snapshots; stale/expired refs
  fail explicitly (`E_SNAPSHOT_STALE` / `E_SNAPSHOT_EXPIRED`).
- New host-only errors (10 definitions; not contract codes): `E_SNAPSHOT_STALE`,
  `E_SNAPSHOT_EXPIRED`, `E_SNAPSHOT_NOT_FOUND`, `E_TARGET_CHANGED`,
  `E_WINDOW_CHANGED`, `E_ACTION_UNSUPPORTED`, `E_PLAN_CANCELLED`,
  `E_PLAN_LIMIT`, `E_PLAN_TIMEOUT`, `E_ELEMENT_AMBIGUOUS`.

## P1b — UIA semantic actions

- New tool `vhcu_element_action` and daemon OPS `uia.patterns`, `uia.perform`,
  `uia.value` (all snake_case; explicit unknown-argument rejection).
- Model-facing output of `vhcu_scene` and `vhcu_find_elements` now includes the
  current `snapshotId=...` and each new `ref=...` alongside the legacy
  `element_id=...`, so the model can pass the new ref to `vhcu_element_action`
  without guessing internal registry state; legacy fields remain unchanged.
- 8 actions: `list_actions`, `invoke`, `perform_action`, `set_value`, `select`,
  `toggle`, `expand`, `collapse`; fixed pattern mapping.
- `select` is only SelectionItem and takes no arguments; ComboBox must
  `expand` → new scene/find ListItem → `select`; no implicit value selection.
- Scheme A: pure UIA pattern actions do not require foreground focus epoch;
  target/window bounds, active snapshot, element existence, privacy, takeover,
  approval and readback remain enforced. Coordinate/key actions still enforce
  focusEpoch.
- No automatic coordinate fallback or retry; sensitive elements approval is
  preserved. `verified` is a one-shot read when `allowUiaValueRead=true`;
  a failed readback never flips `dispatched:true` into success.

## P2a — bounded declarative plan (`vhcu_run_plan`)

- Steps: `scene`, `find`, `act` (8 element actions + 8 input actions), `get`,
  `expect`, `screenshot`, `repeat(times 1..20)`, `return`; top-level
  `target`/`variables`/`limits`/`steps`. No arbitrary JS.
- Static schema rejects with `E_PROTO`: `while`, `expect.roi/changed/title/hwnd`,
  `allowMultiple`, `hover`, `paste`, non-`auto` `scene.mode`, nested
  `repeat`/`return`, unknown/forward fields, **and `screenshot.region`** (v1 does
  not support region; no "validate but return whole window" fallback).
- Top-level target omitted → first step must be `scene`; target then freezes.
  All coordinates are `screen_physical`; any `windowBounds` change →
  `E_WINDOW_CHANGED`. `find` is unique by default: 0 → `E_ELEMENT_NOT_FOUND` or
  `optional`; >1 → `E_ELEMENT_AMBIGUOUS`.
- `expect` has exactly one key: `text` is static scene OCR (timeoutMs only
  0/omitted); `value`/`state` require `allowUiaValueRead=true` and poll live
  `uia.value`. `onFail` stop/continue; failed stop returns `failedStep`,
  `failedOp`, latest snapshots and re-observe hint.
- Input lease: pure read/wait plans never take a slot; first mutating/input step
  acquires one plan-level slot and revalidates target/window/snapshot/focus;
  wall-clock `maxDurationMs` includes queue wait; cancel/timeout release and
  never replay dispatched side effects; state exposes
  `inputQueue.current.kind='plan'`.
- Every mutating step does automatic lightweight readback; at least one
  successful readback before the plan ends. Old atomic tool E_STATE/readback
  behavior is unchanged.
- `return` accepts only `$var` / `$var.field` (one level), strips `$` from keys;
  results JSON has a hard **8192-byte UTF-8 budget** (over-budget item omitted +
  `RESULTS_BUDGET` warning). `screenshot.includeImage` defaults false; only true
  adds images refs.
- **`planMaxDurationMs` default revised from 15000 to 30000 ms** (range
  1000..60000) on 2026-12-16 after measuring Settings UWP: `find_elements`
  ~0.7–1.1 s, `scene` UIA+OCR cold 15.3 s / warm 10.9–11.1 s (OCR ~10–14 s per
  scene, warm still ~11 s, not a one-time cold start); T2 plan took ~17–21 s.
  Synchronized in settings, plan defaults, tool schema, tests and the frozen
  design doc. It is not 60000 by default.

## Install / packaging / compatibility

- npm package is code-only and provisions `vhcu-engine-1.1.4.zip` at install or
  first run; full offline zip includes `dist/`/`models/`/`node_modules`.
- **Full offline zip contents:** `dsh-vhcu-v1.1.4.zip` includes top-level
  `lib/index.js` and `lib/client.js` (plugin entry + panel), `host/lib/`,
  `dist/`, `models/`, `node_modules/`, `scripts/`, `vision/`, `assets/`,
  `contract/` and the 9 root config/README/RELEASE files. Exact final size and
  SHA-256 are recorded outside the archive in `SHA256SUMS-v1.1.4.txt` /
  `release/SHA256SUMS-v1.1.4.txt`.
- **Old `vhcu-engine-1.1.3.zip` is not compatible with 1.1.4 `uia.*`** (no
  `uia.patterns`/`uia.perform`/`uia.value`). Installed old/unmarked engines are
  detected by the installer/`--doctor`; messages are blocking Chinese guidance
  with repair commands (remove `dist` and reinstall 1.1.4). Checksum mismatch
  stops before replacing `dist` and reports expected/actual digests.
- New `--doctor` (read-only) reports Node, profile, package, engine path/marker,
  engine `--help` probe, Hear model presence and npm global bin PATH status.
  Installer/README document `npm prefix -g`, absolute `& "<prefix>\dsh-vhcu.cmd"`,
  and adding `%APPDATA%
pm` (or custom prefix) to user PATH; the installer does
  not auto-edit PATH.
- `package.json`, `package-lock.json`, `dsh.plugin.json` are version 1.1.4 and
  describe **36 tools**; README/Release/Market copy updated to 36 tools, 11
  routes, 36 OPS, 39 contract errors, 10 host-only errors and new/Old reference
  isolation. Market entry target: npm package `dsh-vhcu`, version `1.1.4`, npm
  source, Windows Computer Use. See `docs/market-listing-1.1.4.md`.
- DSH compatibility from the 1.1.4 line: `engines.dsh` covers 0.2.x and
  0.3.0-rc.2+; DSH Desktop **0.3.0-rc.2 tested** (bundled Node 24.22.3, new
  model) and **0.2.2-rc.5 tested** (web-profile CLI shadow; old admission path).
  Route admission: browser/panel routes require platform admission on 0.3.x;
  `/vhcu/frame` stays an anonymous HMAC signed capability URL. URL-track frames
  use the host attachment snapshot with 5-minute TTL (`att=` URL), daemon-memory
  URLs ~5 s; URL is a link only (ImageBlock needs attachment). Panel requires
  Better Sidebar 0.34.0+ on 0.3.x (0.35.1 tested).

## Verification (2026-12-17 closure)

- Automated: Node 347/347 pass, Python 297 OK; contract counts checked
  (OPS 36, tools 36, routes 11, contract ERROR_CODES 39, host-only errors 10).
- Real smoke: Settings UWP plan (default `planMaxDurationMs=30000`, no override)
  ok, elapsed 17194 ms, 7 steps, live `expect.state` true/false/true,
  clipboard registry restored to 1; WinForms plan `set_value` + `expect.value`
  with default 30000 (details in progress file); safe WinForms real plan input
  click/type/key/scroll/drag/wait, lease/kind=plan, cancel/timeout/queue-full
  E_BUSY; old tool E_STATE/readback compatibility; old 34-tool real
  click/type/key/readback smoke on a temporary safe window; T1 Edge old visual
  route smoke; no leftover processes, registry/settings restored.
- Known/accepted limitations: Settings UWP OCR 10–14 s and
  `UNREADABLE_ELEMENTS`/`complete:false`; Edge old-route OCR overlap/full-phrase
  miss (not a P2 route regression); in the WinForms input smoke Ctrl+A did not
  replace text (it appended; key action was ok); screenshot.region unsupported
  in v1; plan scope excludes while/roi/changed/title/hwnd/allowMultiple/hover/
  paste/non-auto scene.mode; old engine 1.1.3 incompatible.


---

# v1.1.3 - Perception-to-Action Optimization

**Release date:** 2026-12-13  
**Platform:** Windows 10/11 x64, DSH Desktop App  
**Plugin version:** 1.1.3  
**Engine asset:** `vhcu-engine-1.1.3.zip` (96,186,491 bytes)  
**Engine SHA-256:** `826639d168a531975b3339dcd8e6d2af74cfe4359d40ecd43fbac380f1cc74da`

V1.1.3 is a full pass over how VHCU observes the desktop, decides when to fetch
pixels, acts, and verifies the result. It is not only a batch-action release.

- **Perception contract**: `vhcu_observe` returns state without a new capture;
  `vhcu_wait_for_change` blocks on the next meaningful ROI change;
  `vhcu_scene` returns UIA elements and OCR text without a screenshot; pixels are
  fetched only through `vhcu_get_frame` / `vhcu_get_full_frame` when needed.
- **Text-first context**: the model receives compact state, events, and scene
  text first. There is no continuous video stream and no mandatory screenshot
  before every action. Internal A/B data exists, but this release makes no public
  percentage-saving claim.
- **Batch actions** now support per-step `expect_hwnd`,
  `expect_title_contains`, `expect_text`, `expect_region`, and `expect_roi`; a
  failed expectation stops the batch at that step and returns `step_index` /
  `effect` / `roi_change`.
- **Opt-in retry** (`retry_unverified`, default off, also a settings checkbox):
  retries the failed step up to 3 times per method, then switches to physical.
  Retried attempts are deduplicated in `step_states`.
- **Target re-resolution**: click steps can carry
  `target_name` / `target_automation_id` / `target_control_type`; coordinates are
  re-resolved through UIA before every attempt, including retries.
- **Window-aware first method**: native/shell windows use UIA first; browser /
  Electron windows use virtual (`post_message`) first, then physical.
- **Verification split**: clicks expose `resolution`, `injection`, `chain`,
  `effect` (`confirmed` / `unverifiable` / `suspected_noop`), and OCR
  `expect_text` with one-edit tolerance for small-text OCR noise.
- **ROI pixel verification**: `expect_roi` compares a 16×16 grayscale signature
  before/after the click; cursor overlay is hidden during capture.
- **Input queue UI**: Action tab shows `输入队列 n/4`, the current action, and the
  last rejection reason; queue depth is exposed in `/vhcu/state.inputQueue`.
- **Tests:** Node 289/289, Python 290/290.

---

# v1.1.2 - npm / dsh-market Packaging

**Release date:** 2026-12-02  
**Platform:** Windows 10/11 x64, DSH Desktop App  
**Plugin version:** 1.1.2  
**Engine asset:** `vhcu-engine-1.1.2.zip` (95,765,049 bytes)  
**Engine SHA-256:** `17500826295633677ff7bc978d23ee199a1cd48753bfe0722cad07af2852388f`

V1.1.2 makes the plugin installable as a code-only npm package:

- `npm install dsh-vhcu` / dsh-market installs code only; `postinstall` registers
  the bundle with `--skip-engine` so npm never blocks on a 225 MB download.
- Running `node scripts/install.mjs` downloads `vhcu-engine-1.1.2.zip`, verifies
  its SHA-256, and unpacks it with a pure-Node ZIP32 reader (store/deflate,
  Zip64/encrypted/symlink/path-traversal rejected) before registering.
- Input safety now covers physical, UIA and virtual clicks: click-before-type,
  per-action takeover, keyboard/click idle guards, and UIA foreground diagnostics
  (`state.lastUiaFocus`).
- Macro contract: `vhcu_run_macro` explicitly rejects inline `steps`; the macro
  editor closes from every subview.
- Tests: Node 282/282, Python 273/273.

---

# v1.1.1 - DSH 0.2.2-rc.5 Compatibility

**Release date:** 2026-11-22  
**Platform:** Windows 10/11 x64, DSH Desktop App  
**Engine:** `dist/vhcu-daemon/vhcu-daemon.exe` (PyInstaller onedir)  
**Plugin version:** 1.1.1  
**Tested DSH:** 0.2.2-rc.5

V1.1.1 makes VHCU fully compatible with DSH Desktop **0.2.2-rc.5** and fixes a
tool-input guard that had been inert since an earlier host API change.

## Compatibility

| DSH Desktop | Status |
|---|---|
| 0.2.2-rc.5 | **Tested / supported** |
| 0.2.1-rc.3 | Supported |
| 0.2.1-rc.2 | Declared compatible, not re-tested |
| 0.2.0-rc.2 | Declared compatible, legacy |
| Other / older | Not supported |

DSH 0.2.2 splits tools into `dsh-tool-executor-native` (enabled by default) and
`dsh-tool-executor-ptc` (disabled by default). VHCU requires the native
executor. The legacy `tools.mode` configuration no longer exists.

**Upgrade note:** upgrading DSH can reset a custom profile's bundle list. If all
plugins appear disabled after the upgrade, re-enable `dsh-vhcu` and
`dsh-better-sidebar` in the Plugins page (or restore
`dsh.profile.bundles`), then restart DSH.

## Fixes

- **Tool-input guard.** The `exec.args` read has been replaced with the real
  host field, `exec.arguments`. The guard that blocks VHCU from running its own
  screenshot helper as a model shell command now actually sees the requested
  script. Regression tests were added for allow/deny paths and the legacy
  `args` fallback.
- **Stale client test.** The README assertion was updated to the current
  "DSH Desktop App only" wording; the full Node suite is green again.
- **Manifest.** `dsh.plugin.json` declares `0.2.2-rc.5` as compatible.
- **Documentation.** Compatibility matrix, install requirements, packaging
  layout, and known limitations were corrected.

## Verified on a real DSH 0.2.2-rc.5 host

- All **28 tools** are visible to the model and executable.
- Vision: start, capture, diff, full frame, target-window PrintWindow, UIA
  discovery, signed frame URLs.
- Macro recording on the real desktop: 4 events captured, 2 steps produced.
- Edge opened Douyin and scrolled through multiple videos.
- Visual Studio opened, `hello.c` written and saved, compiled with MSVC, and
  `hello.exe` printed `Hello, World!`.
- Node: **206/206** tests pass. Python: **258/258** tests pass.

## Packaging

- PyInstaller **onedir** engine, no onefile extraction into `%TEMP%`.
- `node_modules/uiohook-napi` is included, so macro recording works without a
  separate `npm install`.
- The Hear model is **not** bundled; download it on first use or set
  `VHCU_MODEL_PATH`.
- The zip is a DSH plugin bundle, not a standalone app. Running
  `node scripts/install.mjs` registers the plugin in a DSH profile; DSH must be
  installed and running for the panel and tools to work.

## Installation

1. Extract the zip to a stable folder.
2. Install and enable `dsh-better-sidebar` in the same DSH profile.
3. Run `node scripts/install.mjs` from the extracted folder.
4. Restart DSH and open the VHCU sidebar panel.

## Known Limitations

- Edge/Chromium web content is not exposed through the current UIA tree; use
  visual coordinates for page controls.
- The four-corner emergency stop applies to the physical pointer; virtual
  injection does not move the cursor, so use `physical`/`hybrid` when the stop
  gesture matters.
- Macro recording requires a real desktop host; headless launches do not receive
  global `uiohook` events.
- Windows 10/11 x64 only.

---

# v1.1.0 - Multimodal CUA & Background Capture

**Release date:** 2026-11-22  
**Platform:** Windows 10/11 x64, DSH Desktop App  
**Engine:** `dist/vhcu-daemon/vhcu-daemon.exe` (PyInstaller onedir)  
**Plugin version:** 1.1.0

V1.1.0 turns VHCU into a guarded multimodal computer-use layer: precision
background capture, semantic UIA control, a non-intrusive virtual cursor,
system-audio transcription, and macro recovery behind one contract. The public
surface remains 28 tools, 10 routes, and one sidebar panel.

## Features

- **Intelligent Background Capture.** `precision_mode` on
  `vhcu_get_full_frame` / `vhcu_capture_target` returns native physical pixels
  when the global precision switch is enabled. The panel exposes a live
  high-precision indicator; denied requests return `precision_denied: true`
  rather than silently downscaling.
- **Multimodal CUA timeline.** Vision diffs and loopback-audio transcripts are
  fused into a 1.5-second event stream. `vhcu_get_multimodal_events` returns
  `vision`, `hear`, `both`, or `hear`-only records with stable IDs.
- **UIA semantic control.** Opaque `element_id` tokens, InvokePattern-first
  clicks, configurable `uiaDefaultDepth` (1-10, default 6), stale fingerprints,
  and an isolated COM worker. Password fields are redacted from model output.
- **Virtual cursor over PostMessage.** `virtual` mode posts mouse messages
  without moving the physical pointer. `hybrid` selects physical, virtual, or
  UIA input per call and falls back to physical input on blocked surfaces.
- **Macro engine with breakpoint recovery.** `session_state.json` records queue
  progress; Resume/Discard survives restarts. Image-relative queues are discarded
  across restarts instead of being replayed blindly.
- **Macro governance.** Model-side self-generation is opt-in. Until enabled,
  `vhcu_save_macro` returns `E_MACRO_GENERATION_DISABLED`. When enabled, the
  model can persist parameterized macros and portable semantic metadata without
  per-application adapters.
- **Onedir release engine.** PyInstaller onedir output, no onefile extraction
  into `%TEMP%`. The Hear model remains an optional external asset.

### Phase 1-11 consolidation

- **Phase 1-2:** contract-first NDJSON, monotonic sequence numbers, absolute
  `deadlineMs`, signed frame URLs, and fail-closed frame handling.
- **Phase 3-4:** isolated UIA worker, element registry, stale-bounds checks,
  privacy gates on discovery and invocation, explicit `E_PRIVACY_BLOCKED`
  taxonomy.
- **Phase 5:** in-flight injection counter, modifier/button force-release, and
  the PostMessage blocklist with Chromium support.
- **Phase 6:** coordinate transforms and image-origin mapping, readback gate,
  stale-frame refusal, DPI-aware UIA bounds.
- **Phase 7-8:** atomic macro store, opt-in self-generation, reusable-action
  validation, 100-step cap, 20-macro queue cap, and destructive-action approval.
- **Phase 9:** memory watermark, frame retention limits, cache cleanup, PID
  reclamation, and orphan-daemon detection.
- **Phase 10:** layered virtual-cursor overlay, glow/ripple rendering, and
  click-through behavior.
- **Phase 11:** shared settings watcher, field-level settings merge, clipboard
  renderer, configurable UIA depth, extended navigation keys, and semantic macro
  metadata.

## Bug Fixes

- `vhcu_get_memory_clipboard` now returns the stored text to the model instead
  of only a character count.
- Settings are refreshed from disk and merged field-by-field; stale sidebar
  windows can no longer overwrite privacy or managed-mode changes.
- `alt+left` works in Explorer: arrow and navigation keys carry
  `KEYEVENTF_EXTENDEDKEY` and no longer look like numeric-keypad input.
- The virtual cursor glow no longer draws an outer white outline; the stray
  white line under the pointer is gone.
- UIA `value` is rendered for non-password fields when `allowUiaValueRead` is
  enabled; password fields remain redacted even when the switch is on.
- UIA depth is no longer hard-coded. `uiaDefaultDepth` defaults to 6 and accepts
  1-10; per-call `max_depth` still wins.
- Input privacy violations use `E_PRIVACY_BLOCKED` consistently across capture,
  UIA, and keyboard/mouse tools.
- Expired commands are dropped before dispatch; orphaned daemons are reclaimed
  through process identity checks rather than broad process-name kills.
- The virtual-cursor overlay is excluded from model-facing captures and restored
  afterward, so the overlay is never mistaken for application content.

## Security

- **Privacy hard block.** A blacklisted foreground title returns
  `E_PRIVACY_BLOCKED`; capture, UIA discovery, UIA invocation, and input all fail
  closed. The developer bypass is explicit and leaves a permanent warning.
- **Password redaction.** UIA never calls `ValuePattern` for password fields; the
  model-facing renderer applies a second redaction guard.
- **Forced readback.** Click, type, scroll, and drag require visual confirmation
  before the next action. Turbo mode relaxes only explicitly supported tools.
- **Coordinate and focus guards.** Out-of-bounds points are rejected; the
  foreground window is asserted before injection; the four screen corners act as
  an operator emergency stop.
- **Macro approval.** Destructive macros require user approval unless managed
  approval is enabled, which keeps a persistent red warning.
- **Untrusted data.** Screen text, UIA names, and audio transcripts are wrapped
  as `<untrusted_screen_data>` and treated as data.
- **Local-only data.** No telemetry, remote capture service, or cloud audio path.
  The optional Hear model download is the only expected network access.

## Known Issues

- **Edge/Chromium web content is not exposed through the current UIA tree.**
  Page controls must use visual coordinates; browser web-content UIA is deferred
  to V1.2.
- **UWP/CEF PostMessage injection is limited.** Use `physical` or `hybrid`
  fallback; some surfaces reject posted messages by design.
- **Multi-monitor and complex DPI layouts are not fully validated in V1.1.**
- **The bundled Hear model (`base`) has limited accuracy under strong background
  noise.**
- Windows 10/11 x64 only; no macOS or Linux engine in V1.1.

## Upgrade Notes

1. Replace the plugin folder or junction target with the V1.1.0 build.
2. Replace `dist/vhcu-daemon/` as a whole; do not mix `_internal/` files from an
   older engine.
3. Ensure `dsh-better-sidebar` is enabled in the same DSH profile.
4. Restart DSH so the host plugin and sidebar bundle reload.
5. New settings default to `uiaDefaultDepth: 6`,
   `allowHighPrecisionVision: true`, and `enableMacroAutoGeneration: false`.
6. Contract consumers should use `E_PRIVACY_BLOCKED` for privacy refusals and
   `E_MACRO_GENERATION_DISABLED` for disabled self-growth.

## Release Artifact

```text
dist/
  vhcu-daemon/
    vhcu-daemon.exe
    _internal/...
```

The engine is a PyInstaller onedir build. The Hear model is not bundled; use the
offline model pack or allow the one-time download.

## License

MIT. See `LICENSE`.
