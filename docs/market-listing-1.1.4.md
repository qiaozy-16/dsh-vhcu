# DSH Market listing copy — dsh-vhcu 1.1.4

Status: release-candidate copy for the 1.1.4 release closure (do not publish / email until owner confirms).
Updated: 2026-12-17.

## Listing fields (target state)

| Field | Value |
|---|---|
| Repository | `qiaozy-16/dsh-vhcu` |
| npmPackage | `dsh-vhcu` |
| npm version | `1.1.4` |
| installKind | `npm` |
| Category | `tools` (Windows Computer Use / desktop automation; not vision-only) |
| Tags | `computer-use`, `windows`, `uia`, `desktop-automation`, `hearing`, `accessibility` |
| Install command | `dsh plugin --profile desktop add dsh-vhcu@1.1.4` |
| First-run command (engine provisioning) | `dsh-vhcu` (or quick trial `npx dsh-vhcu@1.1.4`) |
| Release page | `https://github.com/qiaozy-16/dsh-vhcu/releases/tag/v1.1.4` |
| npm page | `https://www.npmjs.com/package/dsh-vhcu` |
| Platform | Windows 10/11 x64, DSH Desktop |
| DSH compatibility | `engines.dsh`: `>=0.1.5-rc.1 <0.3.0-0 || >=0.3.0-rc.2 <0.4.0-0`; tested DSH Desktop 0.3.0-rc.2 and 0.2.2-rc.5 (host compatibility) |
| Engine asset | `vhcu-engine-1.1.4.zip` — `165,201,351` bytes, SHA-256 `20d2210e87cdfff8f4eaa034315cc92cf233975bb5c64e277a931247332a4858` |
| Full offline package | `dsh-vhcu-v1.1.4.zip` — `299,447,733` bytes, SHA-256 `f0a2196dfc3c5b935bc67c672aefa42a40b1502217814d3734e2f0c7a63af0bb` |
| Panel optional dependency | `dsh-better-sidebar` 0.34.0+ on DSH 0.3.x (0.35.1 tested) |

## Short summary (English)

Windows Computer Use plugin for DSH: local screen + UIA/OCR, UIA semantic
actions on fresh snapshot refs, bounded declarative plans, verified input,
recoverable macros, and local audio transcription. 36 tools, 11 routes, 36
daemon OPS. Windows 10/11 only.

## Full description (English)

VHCU is a local-first perception and execution layer for DSH on Windows. The
model reads text-first observations (runtime state, UIA elements + OCR scenes,
change events, snapshots) and requests pixels only when needed; images stay
local via signed attachment/frame URLs.

Version 1.1.4 adds P1a observation snapshots (`observation` on the 8 old
observation tools, new `ref` namespace isolated from legacy `element_id`), P1b
UIA semantic actions (`vhcu_element_action`: list_actions, invoke,
perform_action, set_value, select, toggle, expand, collapse) and P2a bounded
declarative plans (`vhcu_run_plan`: scene, find, act, get, expect, screenshot,
repeat(times), return) — no arbitrary JS, no while. The old 34 tools keep their
behavior. Existing capabilities include real UIA/virtual/physical input,
verification, macros, recording/recovery, Hear (WASAPI loopback +
faster-whisper) and multimodal events.

Safety: privacy blacklist is fail-closed, user takeover blocks injection,
focus/frame/readback guards remain, destructive hotkeys and sensitive elements
require confirmation/approval, and dispatched side effects are never
automatically replayed. `dispatched:true` is not proof of success; verify with
get/expect/readback.

Requirements: Windows 10/11 x64, DSH Desktop, Node 20+, ~400 MB engine. npm /
Market packages are code-only; the pinned `vhcu-engine-1.1.4.zip` is downloaded
and SHA-256 verified by `dsh-vhcu` / `npx dsh-vhcu@1.1.4`. The old 1.1.3 engine
is not compatible with the new `uia.*` OPS; reinstall the 1.1.4 engine.
`--doctor` checks the install read-only.

Limits: OCR is slow and can misread; Settings UWP scenes measured OCR ~10–14 s
per call (warm ~11 s), and UWP may report `UNREADABLE_ELEMENTS` with
`complete:false`. Edge old-route OCR can overlap UI text. Plan v1 does not
support `screenshot.region`, `while`, `expect.roi/changed/title/hwnd`,
`allowMultiple`, `hover`, `paste`, or non-auto `scene.mode`. Windows only; not a
planner; no public CUA benchmark claimed.

## 中文简介（给 Market / 中文目录）

VHCU 是 DSH 的本地 Windows 电脑操作插件：文本优先的观察（状态/事件/UIA+OCR
场景/快照）、UIA 语义动作、声明式有界计划、真实键鼠输入与读回验证、可恢复宏、
本地音频转写。**36 个工具、11 条路由、36 个 daemon OPS**，旧 34 工具行为保留；
1.1.4 新增 `vhcu_element_action` 与 `vhcu_run_plan`，新旧元素引用严格隔离。
仅支持 Windows 10/11 x64；npm/Market 为代码包，首次运行 `dsh-vhcu`（或
`npx dsh-vhcu@1.1.4`）下载并校验 `vhcu-engine-1.1.4.zip`。旧 1.1.3 引擎不含
新 `uia.*`，需要 1.1.4 引擎；可用 `dsh-vhcu --doctor` 自检。
已知限制：OCR 约 10–14 秒/次（Settings UWP 场景实测）、UWP
`UNREADABLE_ELEMENTS`、Edge 旧路线 OCR 差异、Ctrl+A 在本次输入冒烟中为追加、
plan v1 不支持 `screenshot.region` 等（详见 README）。

## Market update message (for release owner; not sent yet)

Subject: Update listing qiaozy-16/dsh-vhcu to npm source (dsh-vhcu@1.1.4)

Hi DSH Marketplace team,

Please update the listing for qiaozy-16/dsh-vhcu to the 1.1.4 release:

- package: `dsh-vhcu`; version: `1.1.4`; installKind: `npm`; npmPackage: `dsh-vhcu`
- install: `dsh plugin --profile desktop add dsh-vhcu@1.1.4`
- first run / engine provisioning: `dsh-vhcu` or `npx dsh-vhcu@1.1.4`
- release: https://github.com/qiaozy-16/dsh-vhcu/releases/tag/v1.1.4
- npm: https://www.npmjs.com/package/dsh-vhcu

Please refresh the summary/tags/category to Windows Computer Use (`tools`), not
vision-only. 1.1.4 now has **36 tools / 11 routes / 36 daemon OPS / 39 contract
errors / 10 host-only errors**, with P1a observation snapshots, P1b UIA semantic
actions (`vhcu_element_action`) and P2a bounded declarative plans
(`vhcu_run_plan`). The old 34 tools keep their behavior; old `element_id` and
new `ref` are separate namespaces.

Engine: runtime-provisioned `vhcu-engine-1.1.4.zip` (`165,201,351` bytes,
SHA-256 `20d2210e87cdfff8f4eaa034315cc92cf233975bb5c64e277a931247332a4858`). The old 1.1.3 engine lacks the new `uia.patterns`,
`uia.perform`, `uia.value` OPS and is not compatible; `dsh-vhcu --doctor`
checks engine presence/marker and reports the upgrade path. npm/Market installs
are code-only until the first-run provisioning command downloads/verifies the
engine.

Compatibility: DSH Desktop 0.3.0-rc.2 tested; 0.2.2-rc.5 host-compat tested;
Windows 10/11 x64; Node 20+. Panel requires dsh-better-sidebar 0.34.0+ on 0.3.x
(0.35.1 tested). Known limits: OCR ~10–14 s/call on Settings UWP, UWP
`UNREADABLE_ELEMENTS`, Edge OCR overlap difference, v1 plan excludes
`screenshot.region`/`while`/`expect.roi|changed|title|hwnd`/`allowMultiple`/
`hover|paste`/non-auto `scene.mode`.

Thanks.
