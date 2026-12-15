# URL 轨 B+C 修复设计（已实施代码，待实机验证）

- 日期：2026-12-14 设计 / 2026-12-15 实施完成并验证
- 前提：用户已同意方向 B（签名 URL 指向宿主附件副本）+ C（诚实短 TTL / 明确错误码）
- 状态：**已实施并验证（2026-12-15）**——新单测 14/14、Node 全套 308/308；0.3.0-rc.2 实机
  （attachment 与 url override、stop_vision 后附件 URL 仍 200）与 0.2.2-rc.5 影子（401/200/403）通过
  （详见 `进度-主线开发.md` 与 `RELEASE_NOTES.md` v1.1.4）
- 目标：让 URL 轨尽量可靠可用；不改变"模型直接看图仍走 attachment"这一事实
  （DSH 0.3.0-rc.2 仍不支持 URL 图片输入）

## 现状要点（已核对）

- `frameUrl()`（lib/index.js ~666）生成 `/vhcu/frame?x&y&w&h&maxw&exp&seq&sig`，
  `exp = Date.now() + FRAME_TTL_MS`（5 分钟），HMAC 覆盖 `x|y|w|h|exp[|seq]`。
- `/vhcu/frame` handler（~2160）要求 vision 正在运行 + 未隐私拉闸，再 `fetchFrame()` 向
  daemon 查帧；daemon 在 `seq>0` 时只查 `frame_by_seq(seq)`，帧被 `MAX_RECENT_FRAMES=4`
  淘汰后回 404 `no frame captured yet`，Node 透传 502 `frame request failed: HTTP 404 ...`。
- `frameSecret = randomBytes(32)`（~648）每进程随机：宿主重启后旧 URL 自然失效。
- 已保存的附件对象在 `<attachmentsRoot>/objects/<2>/<id>`（`attachmentObjectPath()`，
  host/lib/attachment-registry.js），VHCU 自己的 ledger 在
  `%LOCALAPPDATA%/dsh-vhcu/attachments_registry.json`。
- `attachmentPayloadFields()`（~786）当前在 `accepts===false` 时**不** saveImage，
  直接返回 URL 模式；attachment 模式下已 saveImage 并 `rememberAttachment()`。
- 清理路由（~1964-2035）先 `collectReferencedAttachmentIdsAsync()`，把 `references.ids`
  传给 `cleanupAttachments({ referencedIds })`；被引用 id 走 `protectedItems` 不删除
  （host/lib/attachment-gc.js）。既有单测 host/test/attachments.test.mjs:476/544 已覆盖
  `referencedIds` 保护与 `protectedCount`。

## B：附件兜底的签名 URL

### URL 形态（新增，旧形态保留作降级）

- 附件形态：`/vhcu/frame?att=<64位hex>&exp=<ms>&sig=<hex>`
  - `sig = HMAC-SHA256(frameSecret, "att|<exp>")`（timingSafeEqual 比较，同旧校验）。
  - `exp = Date.now() + FRAME_TTL_MS`（5 分钟；`FRAME_TTL_MS` 不变）。
  - 路径不带 x/y/w/h/seq：附件里的 PNG 已是当次渲染好的 ROI/尺寸（attachFrame 渲染的
    就是交付尺寸），无需再裁。
- `frameTokenValid(url)` 分支：有 `att` 走新校验；否则保持旧 `x|y|w|h|exp[|seq]`。
- 新增 helper：`attachmentFrameUrl(id)`（拼 URL + HMAC + 登记 pin，见下）。

### `/vhcu/frame` handler 分支

- 先做 token 校验（不变：失败 403 `invalid or expired frame link`）。
- 若 `att` 存在：
  - 隐私闸门保持：`state.privacy?.blocked` → 403（同现有语义）。
  - **不再要求** vision 正在运行 / daemon ready（附件是快照，停视觉后 TTL 内仍可取）。
  - `const path = attachmentObjectPath(attachmentsRoot, att)`（64hex 校验，不逃逸），
    `readFileSync(path)`；`isPng(buf)` 校验；返回 200：
    `content-type: image/png`、`content-length`、`cache-control: no-store`、
    `x-vhcu-frame-storage: attachment`。不 `markVhcuPng`（对象在附件库，不在工作区）。
  - 文件不存在/读失败 → 410 `{ ok:false, code:'E_FRAME_GONE', error:'附件快照已不存在或已清理' }`。
  - 需要把 `attachmentObjectPath` 从 host/lib/attachment-registry.js 引入
    （index.js 顶部 import 增补）并 `readFileSync`（node:fs import 增补）。
- 否则走旧 daemon 分支（见 C 的错误映射）。

### URL 发放点点位（受影响的调用点）

| 位置 | 现状 | 改动 |
|---|---|---|
| `attachmentPayloadFields()` ~786 | `accepts===false` 不存附件直接返 URL；attachment 模式存附件但 URL 仍是 seq 形态 | 总是先尝试 `attachFrame()`：成功则 `rememberAttachment()` 并返回 `url_attachment_id`（并在 attachment 模式照旧返回 `attachment` / `attachment_meta`）；`accepts===false` 时仍 `payload_mode:'url'` + downgraded（模型还是看不到图），但 URL 指向附件副本；`attachFrame` 失败 → `url_attachment_id:null`（走旧 URL 短 TTL + `ATTACH_UNAVAILABLE_HINT`） |
| `vhcu_get_full_frame` ~3532-3545 | 先 `const url = frameUrl(...)`，再 `attachmentPayloadFields` | 先算 attachment 字段，再定 URL：有 `url_attachment_id` → `attachmentFrameUrl(id)`；否则 `frameUrl(..., {seq, ttlMs: DAEMON_FRAME_URL_TTL_MS})`。`frame_url` 字段和文本里的 markdown 用同一个 url |
| `vhcu_get_frame` ~3813-3823 | 同上 | 同上 |
| `capture_target` ~5478-5490 | 同上 | 同上 |
| `latest_full_frame_url` / 错误回退 ~3668-3669 | 用 `frameUrl` | 若刚有 attachment id 用之，否则旧 URL + 短 TTL |
| `vhcu_get_vision_events`：`attachEventImages()` ~820 + 调用 ~5218 | 最多 3 个事件首 ROI 被 attach，但事件里 `frame_url` 仍是 seq 形态 | attach 成功后把 `event.frame_url`（及 `event.rois[0].frame_url`）改写为 `attachmentFrameUrl(event.attachment.attachmentId)`；未附图的其余事件/ROI 保持 daemon URL（短 TTL） |
| `sup.on('event')` ~1173、`recentDiffEvents` ~2525/2536 | 面板/事件 ring 里的 `frame_url` 是 daemon seq URL | 不改形态；TTL 变短（C）；面板缩略图在刚产生时立刻取仍可用 |

不改：`lib/client.js`（URL 只作为 `<img src>`）；不新增 Python daemon 能力。

### 清理保护（URL 引用期）

- `lib/index.js` 内存里维护 `urlPins: Map<attachmentId, expiresAt>`（即可，因
  `frameSecret` 每进程随机——重启后旧 URL 必失效，pin 无需持久化）。
- 每次 `attachmentFrameUrl(id)` 时 `urlPins.set(id, exp)`；`pruneUrlPins(now)` 清理过期项。
- cleanup 路由（~2016-2022）把 `referencedIds` 改为
  `new Set([...references.ids, ...unexpired urlPins.keys()])`——URL 还有效的附件不会被清。
- 不需要改 `attachment-gc.js`（它已按 `referencedIds` 保护）。

## C：诚实的短 TTL 与明确错误

- 新常量 `DAEMON_FRAME_URL_TTL_MS = 5000`：仅 daemon 内存 URL 用。原因：1fps 下
  `MAX_RECENT_FRAMES=4` 约 3-4 秒即淘汰；按需抓帧（capture_now / get_frame）也会
  `_remember_frame_locked` 推进 seq，非钉住帧可能更快被淘汰。附件 URL 仍用 5 分钟。
- `frameUrl()` 增可选 `ttlMs`（默认 `DAEMON_FRAME_URL_TTL_MS`）；`attachmentFrameUrl` 用
  `FRAME_TTL_MS`。
- 文案（仅两处出现"5 分钟签名 URL"：~3611、~3866）按实际形态分别说明：
  - 附件 URL："签名 URL 指向宿主附件快照（约 5 分钟内有效）"；
  - daemon URL："守护进程内存帧，仅数秒内有效（受 4 帧环淘汰影响）；需要时重新
    vhcu_observe → vhcu_get_frame"。
- `/vhcu/frame` daemon 分支错误映射：若 `fetchFrame` 失败且 `seq` 存在且是 daemon 404
  （帧被淘汰）→ 返回 HTTP **410** `{ ok:false, code:'E_FRAME_EVICTED', error:'帧已从内存环淘汰
  （daemon 仅保留最近 4 帧），请重新调用 vhcu_observe / vhcu_get_frame 获取新链接' }`；
  其它失败保持 502 `E_CAPTURE`。实现时先核对 `fetchFrame()` 抛错结构里是否带 HTTP 状态
  （host/lib/frames.js），必要时在 fetchFrame 错误上补 `status`。

## 测试点（实施时补）

1. 附件 URL 无 cookie 取图 200 `image/png`（构造签名可经 mock 附件 + 工具调用拿 URL）；
   错签 403；过期 403；缺对象 410 `E_FRAME_GONE`；隐私 blocked 403。
2. `accepts===false` 时仍 `attachFrame()` 且返回的 URL 为 `att=` 形态、`payload_mode:'url'`；
   附件服务不可用 → 回旧 `x&y...&seq` URL 且 TTL ≤ `DAEMON_FRAME_URL_TTL_MS`。
3. daemon 帧淘汰（mock fetchFrame 抛 404）→ 410 `E_FRAME_EVICTED`；其它错误仍 502。
4. `vhcu_get_vision_events` 中被 attach 的事件 `frame_url` 改为 att URL，未 attach 的保持原样。
5. cleanup：unexpired `urlPins` 的 id 计入 `referencedIds`（protectedCount），过期后不计。
6. 既有全套：Node 294 + 新增，Python 291 不变（不改 Python）；串行。
7. 实机：0.3.0-rc.2 上 `vhcu_get_full_frame`（attachment 模式）→ 用返回 URL 无 cookie
   curl 200（即使隔 30 秒/视觉得以继续跑几帧）；`payload_mode_override:'url'` 同样 200；
   `vhcu_stop_vision` 后 TTL 内再取仍 200；0.2.2-rc.5 影子复测 state/frame 403/200。

## 边界与不做

- 不解决"模型用 URL 看图"：DSH 0.3.0-rc.2 仍不支持 URL 图片输入（见 00-风险调研/上轮结论）。
- URL 模式会多落一份附件（若此前未存）→ 进台账，由既有清理机制管理；TTL 只有 5 分钟，
  清理保护按 pin 处理，过期后按正常引用规则回收。
- 面板/事件缩略图的 `frame_url` 仍是 daemon 内存 URL（短 TTL）；属"真实可用窗口"，
  不再承诺 5 分钟。

## 实施与验证（2026-12-15）

- 实现与设计一致；一处加强：附件签名载荷为 `att|<attachmentId>|<exp>`（域前缀之外绑定 id 与
  exp，防参数替换；只签 `att|<exp>` 不绑定 id 不安全）。
- 测试：`host/test/url-track-bc.test.mjs` 14/14；Node 全套 308/308；Python 未改（291 条基线；
  其中 2 条 input-guard 测试对"刚有物理注入/近 250ms 有真实输入"敏感，单跑通过；空闲或
  `VHCU_TAKEOVER_INPUT_IDLE_MS=0` 时全套 291 OK——既有测试设计问题，与本次改动无关）。
- 0.3.0-rc.2 实机（2026-12-15）：attachment 模式 → `att=` URL，无 cookie curl 200 image/png
  （90,397 B，`x-vhcu-frame-storage: attachment`），15 秒后仍 200，`vhcu_stop_vision` 后仍 200；
  `payload_mode_override:"url"` → `payload_mode:'url'` + `att=` URL（200，87,597 B，有 URL 说明
  文案）；`vhcu_get_vision_events` 被附图事件首 ROI 改为 `att=` URL，其余 ROI 仍是约 5 秒 TTL
  的 daemon URL；`/vhcu/state` 无 cookie 401。daemon 404→410 仅单测覆盖（实机路径已被 att URL 取代）。
- 0.2.2-rc.5 影子（2026-12-15，独立 `shadowhome2`）：新版代码加载；`/vhcu/state` 无 cookie
  401 `connection admission rejected`；token 登录后 200 ok:true idle；`/vhcu/frame` 坏签名 403。

### 补验（2026-12-15 晚 22:1x）

- **410 实机补验**：`vhcu_macro_open_notepad_and_type` 的内部校验截图返回 seq=40 的 daemon URL
  （`exp=1797343911926`）。同一助手消息并行启动轮询脚本，从当前会话日志中找到该仍有效的 URL，
  在签名剩余 **925 ms** 时该 seq 已被 daemon 帧环淘汰 → `/vhcu/frame` 返回 **410**
  `{"ok":false,"code":"E_FRAME_EVICTED","error":"该帧已不在守护进程内存中；请重新调用 vhcu_observe，再用 vhcu_get_frame 获取新链接","hint":"daemon 内存帧 URL 仅数秒内有效，会被后续帧淘汰"}`；
  等 exp 过后同一 URL → **403 invalid or expired frame link**。测试后已杀 Notepad、停视觉、删探针脚本。
  502 其它错误路径仍由单测覆盖（实机未制造 daemon 500）。
- **面板缩略图占位（②）**：`lib/client.js` 新增 `FrameThumb`（useState/onError → `vhcu-thumb-expired`
  span "已过期"，title 说明内存帧仅数秒、重新取帧；src 变化 reset），`VisionRow` 与
  `MultimodalRow` 都改用它；新增 `.vhcu-thumb-expired` 虚线样式。未改事件轮询/附件写入行为。
  `host/test/client.test.mjs` 增加 1 条静态断言（309 条全套通过）。**注意：client 是窗口加载模块，
  已运行的 DSH 面板需刷新/重启后才会看到新占位；本次未重启验证。**
- 最终：Node **309/309**；Python 本次空闲运行 **291/291 OK**（未改）。
