# VHCU 2.0 — Phase 0 设计冻结（含 A/B 最终 Schema、错误码、工具兼容、验收、契约重算）

- 日期：2026-12-15（2026-12-17 收口更新：planMaxDurationMs 默认 30000；screenshot.region v1 不支持）
- 状态：**Phase 0 设计冻结与实现基线（rev.3；P1a/P1b/P2a 已实现，2026-12-17 作为 v1.1.4 发布前收口；本文件保留冻结契约/历史修订条款）**
- 依据：用户 2026-12-15 批准的《VHCU 2.0 架构优化蓝图》与冻结结论
- 相关文档：[官方 CUA 调研报告](./official-cua-architecture-research-20261215.md)、[VHCU 2.0 架构优化蓝图](./vhcu-2.0-architecture-blueprint.md)
- 适用范围：VHCU 2.0 的 P1a 快照 → P1b UIA 语义 → P2a 最小 `vhcu_run_plan`
- 修订记录：**rev.2** 按用户 2026-12-15 转达的网页端 AI 评审意见（8 点 + 条件通过）修订；修订要点见 §0.1。
- 版本口径（用户 2026-12-15 追加）：**这些优化内容归入 v1.1.4 的优化内容；1.1.4 仍独立收口。** 下文“VHCU 2.0”仅作内部架构代称，不再另立发布版本；Phase 0 通过后按 P1a→P1b→P2a 实施。

---

## 0. 冻结结论摘要（已定，不再重开）

| 项 | 冻结 |
|---|---|
| 计划执行形态 | **v1 = 受限声明式 JSON 计划 `vhcu_run_plan`**；不做任意 JS `vhcu_run_script`（留 P3） |
| 快照策略 | 每 target **最新 1 个可操作 snapshot** + **有限只读历史（默认 8/target，TTL 有界）**；**旧 `elementCache`/旧 `element_id` 完全不迁移、不删、不并列**；Observation Registry 是**旁路新增**（新 `observation` 字段）；旧 snapshot 只作证据、不可动作 |
| 输入租约 | plan 级输入租约复用现有 `inputQueue` slot；**`maxDurationMs` 硬上限（默认 15s，最大 60s）**、可取消、超时释放；`state.inputQueue.current` 暴露；取消/超时**不重放已 dispatched 副作用** |
| 浏览器 UIA | **延后，不做主线**；UIA 优先原生 Win32/UWP/Settings/Explorer + 已开启 accessibility 的应用；Edge 仅作可选对照，不设验收门槛 |
| 视觉/听觉快照 | 至少包装 `observation`（`snapshotId/validity`）；**不复制图片字节**（沿用附件/帧 URL）；Hear/融合接口预留、后置 |
| 工具兼容 | **34 工具全保留、不改旧行为**；新语义走新入口；新增工具后契约数字**必须重算**（见 §6） |
| 安全优先级 | 应用级授权、系统输入开关**暂不做**；优先近期活动提醒、held inputs 逆序释放、取消不重放、打扰等级说明 |
| 代码边界 | 允许拆 `host/lib/observations.js`、`host/lib/plans.js`、UIA adapter；**不重写 vision/input 核心算法**；演进式小步 |
| 落地顺序 | Phase 0 评审 → **P1a 快照 → P1b UIA 语义 → P2a 最小 plan**；每步旧 Node/Python 全套通过 |
| 1.1.4 | **按用户追加，这些优化内容归入 v1.1.4；1.1.4 仍独立收口**（Phase 门槛不变，不再单列 2.0 发布号） |

**Phase 0 产物**（本文件）：§1 A/B Schema、§2 错误码与旧码映射、§3 34 工具兼容映射、§4 测试/实机验收矩阵、§5 明确不做、§6 契约重算。

### 0.1 rev.2 修订摘要（对应网页端 AI 8 点意见）

1. **P1a 不迁移旧 `elementCache`**：旧 34 工具输出 shape/错误码/行为完全保留，旧 `elements[].element_id` 不删；Observation Registry **旁路新增**，观察类旧工具仅在顶层追加 `observation: VhcSnapshot`。**旧 `element_id` 与新 `ref` 是不同命名空间、不相等**；`vhcu_element_action` 只接受新 `ref`（不读旧缓存）；新 `VhcElement` 只用于 `observation` / plan / 新工具视图。（§1.1、§1.3、§1.4、§1.7、§3）
2. **坐标空间冻结**：v1 plan 的 UIA bounds、`act` x/y（以及已延后的 `expect.roi` 若将来实现）**一律 `screen_physical`**，不支持 image/window-relative；窗口 **move 与 resize 都触发 `E_WINDOW_CHANGED`**（`windowBounds` 四元组任一变化）。`screenshot` 用 plan target（可显式 `hwnd` 但必须等于已冻结 target）；P2a 不做 `expect.roi/changed`（schema 已删除，运行时未知断言 → `E_PROTO`）。（§1.1、§1.4、§1.5、§2.1）
3. **plan 语义冻结**：`find` 默认唯一，多匹配 → 新增 host 码 **`E_ELEMENT_AMBIGUOUS`**（不静默取第一个；P2a 不提供 allowMultiple）；`select` 仅 SelectionItem，ComboBox 必须 expand→重新 scene/find ListItem→select；`expect` 恰好一个断言键，P2a 只保留 **text/value/state**（`on` 指向/来源/allowUiaValueRead 关系见 §1.5）；`repeat` P2a 只支持 `times`，**延后 `while`**；顶层 target 省略时第一步必须 `scene`；`return` 键名/8 KiB 截断预算冻结；`act` 条件校验写死（16 = 元素 8 + 输入 8，输入只复用现有 `run_actions` 的 8 种）。（§1.5、§1.6、§4.2、§6.2）
4. **输入租约**：纯读 plan 不占；含输入 plan 在**第一个 mutating/input 步骤前**才获取租约，并在获取后重新校验 target/focus/windowBounds/snapshot；`maxDurationMs`（默认 30000，含排队等待的墙钟上限）；取消/超时释放且不重放。（§1.5）
5. **allowUiaValueRead / state**：`patterns` 永远返回；`state` 不再"设置开就全量填"——新增 plan scene `includeState`（默认 false），或按需 `get`/`uia.value`；`allowUiaValueRead=false` 时 `get`/`expect.value|state` → `E_DENIED`；T2 验收明确先开启该设置。`vhcu_element_action.verified` 自动回读范围/失败语义写死（只一次、不重试）。（§1.3、§1.5、§1.7）
6. **daemon OPS**：`uia.patterns` / `uia.perform` / `uia.value` 全部 snake_case 参数（`hwnd`, `element_id`, `pattern`, `argument`）；**删除 `allowUnprotected`**、`allowValueRead` **不作模型入参**（host `allowUiaValueRead` 设置控制）；精确请求/响应与 contract golden 在 §6.3；host 映射 `E_ACTION_UNSUPPORTED`，worker 保留 `E_UIA_*`。（§1.7、§2.1、§6.2、§6.3）
7. **动作前重验证**：`frame`/`observe` 不 supersede scene；但用 `ref` 动作前必须验证元素仍存在、`windowBounds` 未变（move/resize）；focus/epoch 按动作类型（最终方案 A：纯 UIA pattern 不强制，输入动作仍强制）；失败对应 `E_SNAPSHOT_STALE` / `E_WINDOW_CHANGED` / `E_FOCUS_LOST`（仅适用路径）。`complete` 与 `limitations` 关系（`limitations` 非空 ⇔ `complete:false`）与 `source` 最小项冻结。（§1.3、§1.4、§2.1）
8. **host 错误码统一**：新建 **`host/lib/errors.js`** 导出新增 host 级错误（10 个，含 `E_ELEMENT_AMBIGUOUS`）并测试；**不加入** contract `ERROR_CODES`（仍 39）。旧测试对 additive 字段的兼容策略写清（§4.5）；P2a 延后 `while/roi/changed` 后 §6.2 契约表/test 口径已同步（expect 7→3、act 18→16、host 错误码 9→10；plans tests 16 条按新范围重列，总测试数不变）。

### 0.2 rev.3 修订摘要（用户 2026-12-15 转达的 6 点；原则通过，P1a 可直接启动）

1. **§1.3 残留注释已删**：关于旧 `element_id` 与新 `ref` 对应关系的旧注释已移除；统一为命名空间分离、不相等、不互换；新视图不含旧 `element_id`/worker token。
2. **Observation Registry 内部映射（P1a 必做）**：registry 内部保存 `ref -> {snapshotId, hwnd, workerElementToken, bounds, patterns}`；**不向模型/工具输出暴露 workerElementToken**（新 `observation.elements[]` 只有 `ref` 与公开属性）。P1b `uia.patterns/uia.perform/uia.value` 必须经此映射取 worker token + hwnd 调用（不读旧 `elementCache`、不让模型传 worker token）。P1a 单测覆盖映射与旧/新 token 混用拒绝（见 §1.4.2/§4.2）。
3. **focusEpoch（已拍板：2026-12-16 用户回复 A，最终）**：采用 **方案 A** — 纯 UIA pattern 动作（`vhcu_element_action` 的 invoke/perform_action/set_value/select/toggle/expand/collapse/list_actions，及 plan 带 `on` 的元素 act）**不强制 focusEpoch**，仍验证 target 一致/存在、元素仍存在、windowBounds 未变（move/resize）、快照 active、隐私/接管门；坐标/键盘输入（plan act 输入 8 类及旧输入工具）**仍强制**既有 focus/foreground/focusEpoch 语义。方案 B（严格）不再采用。
4. **errors.js 口径**：**P1a 即创建 `host/lib/errors.js` 并导出全部 10 个 host-only 错误定义**（含尚未使用的 `E_PLAN_*` 等）；**P1a 仅使用 3 个**（`E_SNAPSHOT_STALE/EXPIRED/NOT_FOUND`），P1b 使用 6 个，P2a 使用 10 个。§6.2 改为“定义 10（P1a 起）/ 使用 3→6→10”；P1a 测试断言 10 码唯一、形状完整、均不在 contract `ERROR_CODES`（仍 39）。
5. **P2a `scene.mode` 冻结为 `auto` 的既有路径**：沿用现有 `vhcu_scene` 的 **UIA+OCR** 路径（默认 `max_depth=4`、`limit=40`；单次上限 `max_depth≤8`、`limit≤100`；UIA 与 OCR 都尝试），按**实际产出**填 `source`/`limitations`/`complete`；**后续再做能力感知路由**（P2a 不做按目标自动选 UIA/OCR/视觉的新逻辑）。plan `scene.maxDepth` 上限相应改为 8、`limit` 上限 100（与现有 vhcu_scene 一致）。
6. **Schema/规则补齐**：
   - `VhcSnapshotMeta.source` 加 `minItems:1`（在 JSON Schema 用 `if kind=scene then minItems 0 else minItems 1` 表达例外）；定义 **scene 双不可用例外**：UIA 与 OCR 均不可用/无内容时 `source:[]`，`limitations` 同时含 `UIA_UNAVAILABLE` 与 `OCR_PARTIAL`（可另有其它），`complete:false`；scene 只要有任一可用来源，`source` 至少一项且 `minItems:1` 规则仍适用。
   - **`VhcElement.source` 删除**（不再作为元素字段；来源由 snapshot `source` 表达）。元素公开字段保持 `ref/role/name/automationId/className/bounds/boundsSpace/enabled/offscreen/patterns/state?`。
   - **`wait` 明确非 mutating**：plan `act action:"wait"` 不触发/不占用输入租约；纯 wait/读取/expect 的 plan 不占 slot；首个真正 mutating/input 步骤前才 acquire。
   - **测试硬断言**：`complete === (limitations.length===0)`；`boundsSpace==='unknown' ⇒ bounds===null`；窗口 move 或 resize → `E_WINDOW_CHANGED`；`results` 序列化 UTF-8 ≤8192 字节且超限项省略 + warning（均进入单测断言，见 §4.2）。

---

## 1. A/B 最终 Schema（v1）

### 1.1 约定

- **旧 34 工具输入/输出/行为完全不变**：不迁移、不删除、不改写旧 `elementCache` 和旧 `elements[].element_id`；旧输出字段 shape、错误码、错误文案、默认值全部保留（旧 `elementCache` TTL/容量等也原样保留）。**Observation Registry 是旁路新增**，旧缓存与新 registry 互不引用、互不淘汰。
- **观察类旧工具只在顶层追加一个 `observation: VhcSnapshot`**（§1.3）：`snapshotId`、`source`、`complete`、`limitations`、`validity`、`limits` 等都在 `observation` 内；**不往旧 `elements[]` 里加新字段/不删除旧字段**。
- **命名空间分离（冻结）**：旧 `element_id`（旧缓存 token，形如 `el_…`）**不等于**新 `ref`；新 `VhcElement.ref` 用新的不透明 token（形如 `ref_<snapshot 后缀>_<index>`）。`vhcu_click_element` 等旧 34 工具继续只吃旧 `element_id`；`vhcu_element_action` / plan 的 `$var` **只接受新快照 `ref`**，不读旧缓存。旧 `element_id` 传给新工具 → `E_ELEMENT_NOT_FOUND`（新工具拒绝旧 token）；新 `ref` 传给旧工具 → 旧 `E_ELEMENT_NOT_FOUND`（旧缓存找不到）。**不实现 `element_id===ref` 的兼容方案。**
- 快照内容存在 host 内存；**图片字节不进 snapshot**，仍通过 `attachmentId`/`url`/`frame_url` 等原轨道传递（不复制字节）。
- 时间均为 epoch ms；**坐标空间（冻结）**：`VhcElement.bounds`、plan `act` 的 x/y（及 x1/y1/x2/y2）（以及后续若实现的 `expect.roi`）**一律为 `screen_physical`**；v1 plan 不支持 image-relative/window-relative 坐标。`boundsSpace` 仅 `screen_physical`/`unknown`。
- 新字段对客户端/旧脚本是 additive；旧脚本忽略未知字段即可；旧测试的兼容策略见 §4.5。

### 1.2 VhcTarget

`target` 只表达**已解析的具体目标**；不提供 `auto/foreground` 这个种类。工具输入若省略 `target/hwnd`，由旧行为解析当前前台，但结果里回填解析后的 `VhcTarget`（并标 `resolvedFrom:'foreground'`）。

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "vhcu:target:2.0",
  "title": "VhcTarget",
  "oneOf": [
    {
      "type": "object",
      "additionalProperties": false,
      "required": ["kind", "hwnd"],
      "properties": {
        "kind": { "const": "window" },
        "hwnd": { "type": "integer", "minimum": 1 },
        "title": { "type": ["string", "null"] },
        "pid": { "type": ["integer", "null"] },
        "windowClass": { "type": ["string", "null"] }
      }
    },
    {
      "type": "object",
      "additionalProperties": false,
      "required": ["kind"],
      "properties": { "kind": { "const": "screen" } }
    }
  ]
}
```

- 只有 `hwnd` 是地址依据；`title/pid/windowClass` 是观测时快照信息，不作匹配键；窗口销毁用现有 `E_WINDOW_GONE` / `E_CAPTURE_TARGET_GONE`。
- 输入里允许 `target` 或旧式 `hwnd`/`target_hwnd` 别名；二者同时出现且不一致 → `E_PROTO`。两者均缺省 → 解析当前前台（legacy），并在返回中记录 `resolvedFrom:'foreground'`。

### 1.3 VhcSnapshotMeta / VhcElement / VhcSnapshot

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "vhcu:snapshot-meta:2.0",
  "title": "VhcSnapshotMeta",
  "type": "object",
  "additionalProperties": false,
  "required": ["snapshotId", "kind", "target", "createdAt", "expiresAt", "source", "complete", "limitations", "validity"],
  "properties": {
    "snapshotId": { "type": "string", "pattern": "^snap_[0-9a-f]{12}$" },
    "kind": { "enum": ["scene", "uia", "frame", "events", "state"] },
    "target": { "$ref": "vhcu:target:2.0" },
    "resolvedFrom": { "enum": ["explicit", "foreground"] },
    "createdAt": { "type": "integer", "minimum": 0 },
    "expiresAt": { "type": "integer", "minimum": 0 },
    "source": {
      "type": "array", "uniqueItems": true,
      "items": { "enum": ["uia", "ocr", "screenshot", "daemon-diff", "host-state", "audio", "fusion"] }
    },
    "complete": { "type": "boolean" },
    "limitations": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["code"],
        "properties": {
          "code": { "enum": ["DEPTH_LIMIT", "NODE_BUDGET", "TRUNCATED", "UNREADABLE_ELEMENTS", "UIA_UNAVAILABLE", "OCR_PARTIAL", "SCREENSHOT_OLD"] },
          "detail": { "type": "string" },
          "retryHint": { "type": "string" }
        }
      }
    },
    "validity": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "focusEpoch": { "type": "integer", "minimum": 0 },
        "frameSeq": { "type": "integer", "minimum": 0 },
        "changeId": { "type": "integer", "minimum": 0 },
        "windowBounds": { "$ref": "vhcu:rect:2.0" },
        "focusedHwnd": { "type": "integer", "minimum": 1 }
      }
    },
    "limits": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "maxDepth": { "type": ["integer", "null"] },
        "depthReached": { "type": ["integer", "null"] },
        "limit": { "type": ["integer", "null"] },
        "nodeBudget": { "type": ["integer", "null"] },
        "visited": { "type": ["integer", "null"] },
        "returned": { "type": ["integer", "null"] }
      }
    }
  },
  "allOf": [
    {
      "if": { "properties": { "kind": { "const": "scene" } }, "required": ["kind"] },
      "then": { "properties": { "source": { "minItems": 0 } } },
      "else": { "properties": { "source": { "minItems": 1 } } }
    }
  ]
}
```

```json
{
  "$id": "vhcu:rect:2.0",
  "type": "object", "additionalProperties": false,
  "required": ["x", "y", "w", "h"],
  "properties": {
    "x": { "type": "integer" }, "y": { "type": "integer" },
    "w": { "type": "integer", "minimum": 1 }, "h": { "type": "integer", "minimum": 1 }
  }
}
```

**VhcElement**（新快照内元素；`ref` 为独立新命名空间 `ref_<12hex>_<index>`，**与旧 `element_id` 不相等、不互换、无跨快照解析**；新视图不含旧字段 `element_id`/worker token）：

```json
{
  "$id": "vhcu:element:2.0",
  "type": "object", "additionalProperties": false,
  "required": ["ref", "role", "name", "patterns", "boundsSpace"],
  "properties": {
    "ref": { "type": "string", "pattern": "^ref_[0-9a-f]{12}_[0-9]{1,6}$" },
    "role": { "type": "string" },
    "name": { "type": "string" },
    "automationId": { "type": ["string", "null"] },
    "className": { "type": ["string", "null"] },
    "bounds": { "anyOf": [{ "$ref": "vhcu:rect:2.0" }, { "type": "null" }] },
    "boundsSpace": { "enum": ["screen_physical", "unknown"] },
    "enabled": { "type": ["boolean", "null"] },
    "offscreen": { "type": ["boolean", "null"] },
    "patterns": { "type": "array", "items": { "type": "string" } },
    "state": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "value": { "type": ["string", "null"] },
        "selected": { "type": ["boolean", "null"] },
        "checked": { "enum": [true, false, "mixed", null] },
        "expanded": { "type": ["boolean", "null"] }
      }
    }
  }
}
```

> `patterns` **永远返回**（worker 既有模式探测）。`state` **不默认批量读取**：仅当 `settings.allowUiaValueRead === true` **且**观察请求 `includeState:true`（plan `scene` 新字段，默认 false；旧 34 工具无此请求，因此其 `observation.elements[].state` 恒省略——旧工具原有输出字段按旧逻辑不变）且非密码框/非隐私阻断时才填充；否则整个 `state` 省略。按需读取走 plan `get` / `expect.value|state` 或 daemon `uia.value`（受 `allowUiaValueRead` 控制）。`checked` 统一布尔或 `"mixed"`（底层 `ToggleState` On/Off/Indeterminate 映射）。`boundsSpace='unknown'` 时 `bounds` 必须为 `null`（新视图不填 0 尺寸脏数据）。**`allowUiaValueRead=false` 时 `get`/`expect.value|state` 返回 `E_DENIED`；T2 实机验收需先开启该设置（仅测试期间，结束恢复原值）。**

**返回容器（冻结）**：旧观察类工具响应 = **旧字段完全原样** + 新增顶层 `observation: VhcSnapshot`。例如 `vhcu_scene` 旧 `elements[]`（旧缓存、旧 `element_id`、旧字段）原样保留，新视图只在 `observation.elements[]`（新 `ref`）。其他旧工具同理（`vhcu_get_full_frame` 旧 `frame_url/payload_mode/frame_timestamp` 原样 + `observation`）。`observation` 内是 meta + 下表 kind 内容；**不新增顶层 `snapshotId` 等字段**（避免误解旧 shape 变了）。

**各 snapshot kind 的内容字段**（均在 meta 之上叠加，位于 `observation`）：

| kind | 生产者（P1a） | 额外字段 |
|---|---|---|
| `scene` | `vhcu_scene` | `elements: VhcElement[]`, `ocr?: {text, lines?: [{text, rect?}], note?}`, `windowTitle?: string|null`, `counts: {visited, returned}` |
| `uia` | `vhcu_find_elements` | `elements: VhcElement[]`, `windowTitle?: string|null`, `counts: {visited, returned}` |
| `frame` | `vhcu_get_frame`、`vhcu_get_full_frame`、`vhcu_capture_target` | `image: {width, height, maxWidth?, attachmentId?: string|null, path?: string|null, payloadMode?: 'attachment'|'url'|null, urlExpiresAt?: number|null}`（仅元数据，不复制字节） |
| `events` | `vhcu_get_vision_events`、`vhcu_wait_for_change`；Hear/融合后置可复用 | `events: {fromSeq?, toSeq?, changeId?, count, kinds?}`；不内嵌完整事件数组（旧 `events` 字段仍原样返回） |
| `state` | `vhcu_observe` | `state: {activeWindow, focus, inputQueue, phase, interaction?}`（摘要；旧 `observe` 返回保持不变并追加 `observation`） |

- `vhcu_find_elements` 的旧 `elements` 字段（旧缓存）保持原样；新视图 `observation.elements`（新 `ref`、`state?`）只在 `observation` 内。
- `vhcu_get_full_frame` 的 `frame_url`、`payload_mode`、`frame_timestamp` 等保持原样；新 `observation` 为 `kind:'frame'`，`validity` 含 `frameSeq/changeId/focusEpoch/windowBounds/focusedHwnd`。
- **`complete` 与 `limitations` 的关系（冻结）**：`complete === (limitations.length === 0)`；只要有任何 limitation（`DEPTH_LIMIT/NODE_BUDGET/TRUNCATED/UNREADABLE_ELEMENTS/UIA_UNAVAILABLE/OCR_PARTIAL/SCREENSHOT_OLD`）即 `complete:false`，反之 `complete:true` 时 `limitations` 必须为空数组。不把“正常但不支持的来源”混入 complete。
- **`source` 最小项（冻结）**：
- `scene`：一般至少一个 `uia`/`ocr`（`source.minItems` 对 scene 为 0 以容纳例外）；只有实际元素来自 UIA 才含 `uia`，只有实际返回 OCR 文本才含 `ocr`；`vhcu_scene` 不返回像素，故不含 `screenshot`。**双不可用例外（rev.3）**：UIA 与 OCR 均不可用/无内容 → `source:[]`、`complete:false`、`limitations` 同时含 `UIA_UNAVAILABLE` 与 `OCR_PARTIAL`（可另有其它）；其他非 scene 类型 `source` 必须 `minItems:1`，scene 只要有一路可用也必须非空。
  - `uia`：`['uia']`。
  - `frame`：`['screenshot']`（可另含来源 `daemon-diff` 若来自差分帧）。
  - `events`（`vhcu_get_vision_events`/`vhcu_wait_for_change`）：`['daemon-diff']`。
  - `state`（`vhcu_observe`）：`['host-state']`。
  - `audio`/`fusion`：后置预留，P1a 不产出。
  - `source` 是**实际进入该 observation 的来源**，不是“尝试过的来源”；尝试了但不可用/空的来源不进 `source`（记入 `limitations`）。

### 1.4 快照生命周期（冻结）

| 规则 | 定义 |
|---|---|
| 活跃 | 每个 `target` 的**最新一个可操作 scene/uia snapshot** 为 active；用于元素引用与语义动作 |
| 历史 | 每个 target 保存最近 `snapshotHistoryPerTarget=8` 个只读快照；全局 `snapshotMax=32`；仅元数据+元素/OCR 摘要进内存，**图片字节不复制** |
| TTL | `snapshotTtlMs=300000`（5 分钟，与现有元素/帧附件 TTL 同量级）；过期 → `E_SNAPSHOT_EXPIRED` |
| 失效：superseded | 同一 target 上**新的 `vhcu_scene` 或 `vhcu_find_elements` 读取**使旧 scene/uia snapshot 变为历史（只读）→ 用于动作/引用时 `E_SNAPSHOT_STALE` |
| 不互相失效 | `vhcu_observe`/`vhcu_get_vision_events`/`vhcu_wait_for_change`（state/events）、`vhcu_get_full_frame`/`get_frame`/`capture_target`（frame）、hear/fusion **不**使 UIA/scene snapshot 失效；`vhcu_find_elements` 与 `vhcu_scene` 彼此都算 scene/uia 读取（同 target 后者 supersedes 前者）。**动作前仍会重验证元素/windowBounds/focus（§1.4.1）**，不因“没 supersede”就跳过验证 |
| 帧/windowBounds | frame snapshot 的有效性由 `validity.frameSeq` + `windowBounds` 决定；**窗口 move 或 resize（`windowBounds` 的 x/y/w/h 任一变化）都使旧 snapshot 不可用于动作/坐标，返回 `E_WINDOW_CHANGED`**；新帧使旧 frame 不可用于“最新坐标/相对点击”，但旧帧按现有 `frame_id`/附件轨仍可作证据（`E_STALE_FRAME`/`E_FRAME_EVICTED` 旧语义保留） |
| 未知/过期/失效 | 未知 id → `E_SNAPSHOT_NOT_FOUND`；过期/被淘汰 → `E_SNAPSHOT_EXPIRED`；被同 target 新观察取代 → `E_SNAPSHOT_STALE` |
| 旧 `element_id` / `elementCache` | **完全不迁移**：旧 `elementCache` 原样保留、旧工具 `vhcu_click_element` 继续只吃旧 `element_id`（未知/过期仍 `E_ELEMENT_NOT_FOUND`，hint 照旧）；新 `ref` 不进旧缓存，旧 `element_id` 也不进新 registry/新工具；**不存在 `element_id===ref` 或跨快照解析旧 token** |
| `snapshot_id` 参数 | 仅新工具 `vhcu_element_action`（可选）接受；旧 34 工具不新增任何必填/新增动作参数；P1a 只在**观察类旧工具响应**追加 `observation`（新视图，独立旁路）；P2a plan 自动绑定 |
| 全局清理 | stop_vision/重启/隐私阻断/内存压力：保留现有清理；snapshot registry 一并清空；state 摘要显示数量 |
| state 暴露 | `/vhcu/state.state.observations = { activeCount, historyCount, latest: [{snapshotId, kind, target, source, complete, createdAt}], limits: {ttlMs, historyPerTarget, max} }`（只元数据） |

#### 1.4.1 元素动作前重验证（冻结）

`frame`/`observe`/`events` 不 supersede scene，但**每次用新 `ref` 做动作（`vhcu_element_action` 或 plan `act` 元素动作）前**，执行器/host 必须按顺序验证，全部通过才 dispatch：

1. **引用与快照**：`ref` 属于哪个 snapshot、该 snapshot 仍 active（非历史）且未过期；否则 `E_SNAPSHOT_STALE`（被 supersede）或 `E_SNAPSHOT_EXPIRED`。`ref` 格式不属于新命名空间 → 新工具返回 `E_ELEMENT_NOT_FOUND`。
2. **元素仍存在**：worker registry 中该元素 token 仍可解析到同一窗口/控件；元素不存在/控件树更新使其失效 → `E_SNAPSHOT_STALE`（hint 重新 `scene`/`find_elements`）。**不静默改用旧缓存坐标。**
3. **windowBounds 未变**：目标窗口当前 `GetWindowRect` 与 `snapshot.validity.windowBounds` 的 `x/y/w/h` 完全相等；**move 或 resize** 任一变化 → `E_WINDOW_CHANGED`。
4. **focus/epoch（最终：方案 A，用户 2026-12-16 拍板）**：
   - **纯 UIA pattern 动作**（`vhcu_element_action` 的 invoke/perform_action/set_value/select/toggle/expand/collapse/list_actions，及 plan 带 `on` 的元素 act）**不强制 focusEpoch**；仍必须逐项通过 1（快照 active/引用）、2（元素仍存在）、3（windowBounds 未变；move/resize → `E_WINDOW_CHANGED`）、隐私/接管/审批门（`E_PRIVACY_BLOCKED`/`E_PAUSED_BY_USER`/`E_USER_TAKEOVER` 等）与 target hwnd 一致。UIA pattern 不注入键鼠，后台窗口也可操作。**纯 UIA 路径不使用 `E_FOCUS_LOST` 拦截**；前台变化本身不使 UIA ref 失效（windowBounds 变化才算）。
   - **输入动作**：plan 输入动作（click/double_click/right_click/type/key/scroll/drag；wait 见下）与旧输入工具（type/key/click 等）**仍强制既有 focus/foreground/focusEpoch 守卫**（坐标与键盘不放松）；wait 非 mutating（不要求也不占用输入租约）。
   - **实机 T2**：无需先激活 Settings 来满足 element_action 的 UIA 路径（输入类路径仍按既有焦点规则）；方案 B 不再采用。
5. 以上验证失败**不得 dispatch**、不得自动重试或换用旧坐标；返回 failed step/ref + 最新观察建议。验证通过后才调用 UIA pattern（worker 用 `element_id` 内部 token 执行）或输入路径。

#### 1.4.2 Observation Registry 内部映射（rev.3 冻结；P1a 必做）

- 每个新 `ref` 在 registry 内部映射到：
  ```js
  {
    ref: 'ref_<12hex>_<index>',
    snapshotId: 'snap_<12hex>',
    hwnd: <target window hwnd>,
    workerElementToken: '<worker registry token，等同旧 element_id 的底层 token>',
    bounds: { x, y, w, h } | null,
    patterns: string[] // 公开 patterns 的副本；供 P1b 映射/校验
  }
  ```
- **`workerElementToken` 只在 host registry 内部使用；不写入 `observation.elements[]`，不出现在任何新工具输出/错误 detail/日志给模型的部分**（`observation.elements[].ref` 是模型唯一可见引用）。旧工具旧输出里的旧 `element_id` 属于旧缓存轨道，保持不变；两者不互相解析。
- `Observation Registry` 的 `resolveRef(ref, {snapshotId?, expectHwnd?})` 返回内部映射；P1b `uia.patterns`/`uia.perform`/`uia.value` 以 `{hwnd: entry.hwnd, element_id: entry.workerElementToken}` 调用 daemon（`element_id` 指 worker registry token，与模型看到的 `ref` 不同）；模型不能入参 worker token。`snapshot_id` 若给必须等于 `entry.snapshotId`，否则 `E_SNAPSHOT_STALE`；旧 `element_id`（格式非 `ref_…`）→ `E_ELEMENT_NOT_FOUND`；active snapshot 已 supersede → `E_SNAPSHOT_STALE`。
- Registry 的 `elements` 公开视图只含 `VhcElement` 字段（无 `workerElementToken`、无旧 `element_id`）；单元测试应序列化整个 `observation` 并断言不包含映射中的 worker token（旧工具旧字段除外）。
- P1a 新增测试必须覆盖：ref→映射字段齐全（snapshotId/hwnd/workerElementToken/bounds/patterns）；映射只读/复制防外部篡改；旧 `el_…` 与新 `ref_…` 混用拒绝；新 `observation` 不含 worker token；旧 `elementCache` 与 registry 互不影响。

新设置（`host/lib/settings.js`，默认值；UI 可二期）：

```text
snapshotTtlMs: 300000              # 1..3600000
snapshotHistoryPerTarget: 8        # 0..16
snapshotMax: 32                    # 8..128
planMaxSteps: 40                   # 1..40（executed steps 上限）
planMaxDurationMs: 30000           # 1000..60000
planMaxIterations: 20              # 1..20
planMaxSnapshots: 8                # 1..16（单个 plan 内新生成/持有的 snapshot 数）
```

### 1.5 `vhcu_run_plan` 输入 JSON Schema（v1 冻结）

> 设计原则：声明式、无任意代码、静态可校验、执行有界；只回传摘要/`return` 选定变量。**变量**：每个成功步骤自动绑定 `$<id>`（scene→snapshot 对象、find→element ref、get→值对象、expect→结果对象、screenshot→image handle、act→ActionResult）；可选 `save` 作为别名。顶层 `variables` 是初始标量参数（`{{name}}` 只在字符串中替换，最多 20 个）。引用只能指向**之前**步骤；未声明/前向引用 → `E_PROTO`。

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "vhcu:run-plan-input:2.0",
  "type": "object",
  "additionalProperties": false,
  "required": ["steps"],
  "properties": {
    "target": { "$ref": "vhcu:target:2.0" },
    "variables": {
      "type": "object", "maxProperties": 20,
      "additionalProperties": { "type": ["string", "number", "boolean"] }
    },
    "limits": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "maxSteps": { "type": "integer", "minimum": 1, "maximum": 40, "default": 40 },
        "maxDurationMs": { "type": "integer", "minimum": 1000, "maximum": 60000, "default": 30000 },
        "maxIterations": { "type": "integer", "minimum": 1, "maximum": 20, "default": 20 },
        "maxSnapshots": { "type": "integer", "minimum": 1, "maximum": 16, "default": 8 }
      }
    },
    "steps": {
      "type": "array", "minItems": 1, "maxItems": 40,
      "items": {
        "oneOf": [
          { "$ref": "#/$defs/sceneStep" },
          { "$ref": "#/$defs/findStep" },
          { "$ref": "#/$defs/actStep" },
          { "$ref": "#/$defs/getStep" },
          { "$ref": "#/$defs/expectStep" },
          { "$ref": "#/$defs/screenshotStep" },
          { "$ref": "#/$defs/repeatStep" },
          { "$ref": "#/$defs/returnStep" }
        ]
      }
    }
  },
  "$defs": {
    "id": { "type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_]{0,31}$" },
    "varRef": { "type": "string", "pattern": "^\\$[A-Za-z_][A-Za-z0-9_]{0,31}$" },
    "common": {
      "type": "object",
      "required": ["id", "op"],
      "properties": {
        "id": { "$ref": "#/$defs/id" },
        "op": { "type": "string" },
        "save": { "$ref": "#/$defs/id" }
      }
    },
    "sceneStep": {
      "allOf": [{ "$ref": "#/$defs/common" }, {
        "type": "object", "required": ["op"], "properties": {
          "op": { "const": "scene" },
          "mode": { "enum": ["auto"], "default": "auto" },
          "hwnd": { "type": "integer", "minimum": 1 },
          "maxDepth": { "type": "integer", "minimum": 1, "maximum": 8 },
          "limit": { "type": "integer", "minimum": 1, "maximum": 100 },
          "includeOffscreen": { "type": "boolean", "default": false },
          "includeState": { "type": "boolean", "default": false }
        }
      }]
    },
    "findStep": {
      "allOf": [{ "$ref": "#/$defs/common" }, {
        "type": "object", "required": ["op", "in"], "properties": {
          "op": { "const": "find" },
          "in": { "$ref": "#/$defs/varRef" },
          "role": { "type": "string" },
          "name": { "type": "string" },
          "nameContains": { "type": "string" },
          "automationId": { "type": "string" },
          "optional": { "type": "boolean", "default": false }
        }
      }]
    },
    "actStep": {
      "allOf": [{ "$ref": "#/$defs/common" }, {
        "type": "object", "required": ["op", "action"], "properties": {
          "op": { "const": "act" },
          "action": {
            "enum": ["invoke", "perform_action", "set_value", "select", "toggle", "expand", "collapse", "list_actions",
                     "click", "double_click", "right_click", "type", "key", "scroll", "drag", "wait"]
          },
          "on": { "$ref": "#/$defs/varRef" },
          "pattern": { "type": "string" },
          "argument": {},
          "value": { "type": ["string", "number", "boolean"] },
          "valueFrom": { "$ref": "#/$defs/varRef" },
          "x": { "type": "integer" }, "y": { "type": "integer" },
          "x1": { "type": "integer" }, "y1": { "type": "integer" }, "x2": { "type": "integer" }, "y2": { "type": "integer" },
          "text": { "type": "string" },
          "keys": { "type": "array", "items": { "type": "string" }, "minItems": 1, "maxItems": 4 },
          "amount": { "type": "integer", "minimum": -20, "maximum": 20 },
          "ms": { "type": "integer", "minimum": 1, "maximum": 10000 }
        }
      }]
    },
    "getStep": {
      "allOf": [{ "$ref": "#/$defs/common" }, {
        "type": "object", "required": ["op", "on"], "properties": {
          "op": { "const": "get" },
          "on": { "$ref": "#/$defs/varRef" },
          "fields": { "type": "array", "items": { "enum": ["value", "selected", "checked", "expanded", "patterns", "name"] }, "uniqueItems": true }
        }
      }]
    },
    "expectStep": {
      "allOf": [{ "$ref": "#/$defs/common" }, {
        "type": "object", "required": ["op", "expect", "on"], "properties": {
          "op": { "const": "expect" },
          "on": { "$ref": "#/$defs/varRef" },
          "expect": {
            "type": "object", "minProperties": 1, "maxProperties": 1, "additionalProperties": false,
            "properties": {
              "text": {
                "type": "object", "additionalProperties": false,
                "properties": { "contains": { "type": "string" }, "equals": { "type": "string" } },
                "anyOf": [{ "required": ["contains"] }, { "required": ["equals"] }]
              },
              "value": {
                "type": "object", "additionalProperties": false,
                "properties": { "contains": { "type": "string" }, "equals": { "type": "string" } },
                "anyOf": [{ "required": ["contains"] }, { "required": ["equals"] }]
              },
              "state": {
                "type": "object", "additionalProperties": false,
                "properties": { "selected": { "type": "boolean" }, "checked": { "enum": [true, false, "mixed"] }, "expanded": { "type": "boolean" } },
                "minProperties": 1
              }
            }
          },
          "timeoutMs": { "type": "integer", "minimum": 0, "maximum": 5000, "default": 1000 },
          "intervalMs": { "type": "integer", "minimum": 50, "maximum": 1000, "default": 100 },
          "onFail": { "enum": ["stop", "continue"], "default": "stop" }
        }
      }]
    },
    "screenshotStep": {
      "allOf": [{ "$ref": "#/$defs/common" }, {
        "type": "object", "required": ["op"], "properties": {
          "op": { "const": "screenshot" },
          "hwnd": { "type": "integer", "minimum": 1 },
          "maxWidth": { "type": "integer", "minimum": 320, "maximum": 1920 },
          "includeImage": { "type": "boolean", "default": false }
        }
      }]
    },
    "repeatStep": {
      "allOf": [{ "$ref": "#/$defs/common" }, {
        "type": "object", "required": ["op", "times", "steps"], "properties": {
          "op": { "const": "repeat" },
          "times": { "type": "integer", "minimum": 1, "maximum": 20 },
          "steps": { "type": "array", "minItems": 1, "maxItems": 20, "items": { "oneOf": [
            { "$ref": "#/$defs/sceneStep" }, { "$ref": "#/$defs/findStep" }, { "$ref": "#/$defs/actStep" },
            { "$ref": "#/$defs/getStep" }, { "$ref": "#/$defs/expectStep" }, { "$ref": "#/$defs/screenshotStep" }
          ] } }
        }
      }]
    },
    "returnStep": {
      "allOf": [{ "$ref": "#/$defs/common" }, {
        "type": "object", "required": ["op", "include"], "properties": {
          "op": { "const": "return" },
          "include": { "type": "array", "minItems": 1, "maxItems": 12, "items": { "type": "string" }, "uniqueItems": true }
        }
      }]
    }
  }
}
```

**注/静态校验规则（实现时按此执行；P2a 范围已冻结）**：

- **Schema 严格性**：各 step 子 schema 未写 `additionalProperties:false`（为兼容 `allOf`）；实现方在封装层用 `unevaluatedProperties:false` 或运行时静态校验**拒绝未知字段 → `E_PROTO`**。`expect` 对象已 `minProperties:1, maxProperties:1`，**恰好一个断言键**；`repeat` 只允许 `times`。
- **P2a 不实现（同步从 schema/契约移除）**：`repeat.while`、`expect.roi`、`expect.changed`、`expect.title`、`expect.hwnd`、`allowMultiple`、`hover/paste` 输入动作、`scene.mode` 除 `auto` 外其它值。传入这些字段/值按未知字段/非法枚举处理 → **`E_PROTO`**；不静默忽略。后续若实现必须另改 schema、契约表与测试计数。
- 顶层 `steps` 1..40；`repeat.steps` 不允许嵌套 `repeat/return`；所有步骤 `id` **全局唯一**（含 repeat 内层）；`return` 必须为顶层最后一步且仅一个；`steps[0]` 若顶层 `target` 省略则**必须是 `scene`**（`scene` 可用 `hwnd` 固定显式目标，或用当前前台并记录 `resolvedFrom:'foreground'`）；违反 → `E_PROTO`。
- **target 冻结**：`sceneStep.hwnd` 若给定：顶层有 target 时必须一致，否则 `E_TARGET_CHANGED`；顶层无 target 时第一 scene 的 hwnd 作为 plan target。顶层 target 或第一 scene 解析后即冻结 plan target（`target` 记录于返回）；之后任何步骤/引用与它不一致 → `E_TARGET_CHANGED`；plan 不接受中途换目标（需新 plan）。**`scene.mode:'auto'`（P2a 冻结）沿用现有 `vhcu_scene` 的 UIA+OCR 路径**：默认 `maxDepth=4`、`limit=40`，单次 `maxDepth≤8`、`limit≤100`（plan schema 与现有 vhcu_scene 一致；`vhcu_find_elements` 旧上限 10/200 保持不变）；UIA 与 OCR 都尝试，按实际产出填 `source`/`limitations`/`complete`；**P2a 不做按目标选择 UIA/OCR/视觉的能力感知路由**（后续另立）。`scene.includeState`（默认 false）仅在 `settings.allowUiaValueRead===true` 时生效填充 `observation.elements[].state`；否则忽略/不读（不会报错，仍不读值）。
- **`find` 唯一性（冻结）**：`in` 必须指向 scene/uia snapshot 变量；匹配 0：`optional:false` → step 失败 `E_ELEMENT_NOT_FOUND`（stop）；`optional:true` → 返回 `{found:false}` 并非错误（后续引用它 → `E_PROTO`/step fail）。匹配 **>1 → `E_ELEMENT_AMBIGUOUS`（不静默取第一个；P2a 不提供 allowMultiple）**。恰好 1 → 该步 primary output 为对应 `VhcElement` 对象（含 `ref`）；`act.on`/`get.on`/`expect.value|state` 的 `on` 必须是此类元素变量。`find` 仅按 role/name/nameContains/automationId 精确/子串匹配（name 与 nameContains 互斥或同时给定时为 AND？**两者只能选一**，同时给 → `E_PROTO`；role 字符串为 VHCU 规范 role 名；automationId 精确匹配）。
- **`act` 条件校验（写死）**：
  - **带 `on`：只能选 8 个元素动作** `invoke, perform_action, set_value, select, toggle, expand, collapse, list_actions`；`on` 必须是元素变量；`list_actions` 不发动作、返回 `{actions:[...]}`；`perform_action` 必须给 `pattern`（`Pattern.Action`，如 `Value.SetValue`）+可选 `argument`；`set_value` 必须给 `value` 或 `valueFrom`（二选一，不能同时）；`select` 不接受 `value`/`pattern`/`argument`（只对选中的 SelectionItem 元素调用 `SelectionItem.Select()`，不按 value 选子项）；`invoke/toggle/expand/collapse/list_actions` 不接受上述额外字段。任何 x/y/x1/y1/x2/y2/text/keys/amount/ms 出现在带 `on` 的步骤 → `E_PROTO`。`select` **仅允许**元素 `patterns` 含 `SelectionItem` 的控件；否则 `E_ACTION_UNSUPPORTED`；**ComboBox 不做隐式按 value 选子项**——必须 `expand` → 新的 `scene`（或再读一次 scene）→ `find` `ListItem` → `select`；旧的 `ref` 在重新 `scene` 后会因 supersede 变 `E_SNAPSHOT_STALE`。
  - **不带 `on`：只能选 8 个输入动作**（与现有 `vhcu_run_actions` 的 step ops 完全一致）：`click, double_click, right_click, type, key, scroll, drag, wait`。字段/必填：`click|double_click|right_click` → 必填整数 `x,y`（**screen_physical**），不接受其它字段；`type` → 必填 `text`；`key` → 必填 `keys`（1..4 个字符串）；`scroll` → 必填 `amount`（整数，−20..20 且≠0）；`drag` → 必填整数 `x1,y1,x2,y2`（screen_physical）；`wait` → 必填 `ms`（1..10000）。以上动作其他字段一律禁止 → `E_PROTO`。输入目标是冻结的 plan target；坐标绝不做 image/window-relative 换算；沿用现有输入 gate（焦点/前台/接管/隐私/敏感键审批；`E_FOCUS_LOST` 等）。无 `hover/paste`。
- **`screenshot`（目标/坐标冻结）**：只截 **plan target**（`hwnd` 可选：必须等于已冻结 target 的 hwnd，否则 `E_TARGET_CHANGED`；顶层 target 省略时首步必须 scene，因此到 screenshot 时 target 已存在）。target 为 window 时走现有 `vhcu_capture_target` 路径，target 为 screen 时走全屏帧；**v1 不支持 `region`（schema 已删除；传入 → `E_PROTO`，不做“仅校验但返回整窗图”）**；`maxWidth` 320..1920；`includeImage` 默认 false；返回 `observation`（kind `frame`，source `['screenshot']`，图片元数据）+ 旧式图片引用；**仅 `includeImage:true` 才把图片附件引用放进 `images`**（不内嵌 base64、不复制字节）。沿用 vision running 依赖（capture 路径需视觉守护运行），不引入 vision-diff 依赖。
- **`get`（按需值/状态）**：`on` 必须是元素变量；调用 `uia.value`（fresh read）；`fields` 省略时返回 `value,selected,checked,expanded`（可得字段）；`patterns/name` 直接取元素元数据，不需要 value read。只有 **`settings.allowUiaValueRead !== true`** 且请求 value/state 类字段（value/selected/checked/expanded）→ `E_DENIED`（hint 提示开启设置）；只取 patterns/name 不需要该设置。
- **`expect`（恰好一个断言键；`on` 必填）**：
  - `text`：`on` 必须指向 **scene snapshot 变量**；只匹配该快照的 **OCR 文本**（`observation.ocr.text`）的 `contains`/`equals`；**与 UIA/allowUiaValueRead 无关**（allow=false 也工作）。它是**静态快照断言，不重新截图/不轮询**：`timeoutMs` 必须省略或为 0（>0 → `E_PROTO`）；若该 scene 没有 OCR 来源/文本 → `E_ACTION_UNSUPPORTED`（hint 改用 `value` 或重新 scene）。不自动重试/重拍。
  - `value`：`on` 必须是元素变量；**要求 `allowUiaValueRead===true`**（false → `E_DENIED`）；轮询实时 `uia.value` 的 `value`（`contains`/`equals`）直到 `timeoutMs`（默认 1000，每 `intervalMs` 默认 100ms）；写操作后稍后生效的验证靠这个轮询。
  - `state`：`on` 必须是元素变量；**要求 `allowUiaValueRead===true`**（false → `E_DENIED`）；轮询实时 `uia.value` 的 `selected/checked/expanded`（给的字段全部精确相等）直到 timeout。`checked` 接受 true/false/"mixed"。
  - `onFail:'stop'`（默认）→ 停在该步，返回 `failedStep/failedOp` + 最新 snapshot 摘要 + hint "re-observe"；`onFail:'continue'` → 记录失败结果继续。`expect` 只读，不派发；不重试已 dispatch 的写动作。
- **输入租约（冻结；rev.3 明确 wait 非 mutating）**：**纯读/纯 wait/纯 expect/scene/find/screenshot plan 不占输入 slot**。含 mutating/input 步骤的 plan（mutating = input act 中除 **`wait`（非 mutating）** 外的 click/double_click/right_click/type/key/scroll/drag，或元素动作 invoke/perform_action/set_value/select/toggle/expand/collapse；`list_actions`/wait/get/expect/scene/find/screenshot 不算）**在第一个 mutating/input 步骤前**才请求现有 `acquireInputToken()` 的 plan 级租约（`state.inputQueue.current = {kind:'plan', planId, stepId, action, detail?, at}`；`inputQueue.depth` 计入此 1 个 slot；队列满按现有 `E_BUSY` 立即拒绝）。**拿到租约后、派发该步前**重新校验：target 存在且 hwnd 一致、`windowBounds` 未变（move/resize）、元素/快照仍 active；focusEpoch 校验按 §1.4.1 最终方案 A（仅对坐标/键盘等输入动作强制；纯 UIA pattern 元素动作不强制）→ 失败释放租约并按 `E_TARGET_CHANGED/E_WINDOW_CHANGED/E_FOCUS_LOST/E_SNAPSHOT_STALE` 返回、不派发。租约持有到 plan 结束（成功/失败/取消/超时）；内部 input 步骤走不重复入队的路径（`runInputActionNow` 或可重入 token）；纯读/wait 步骤可先于租约/不占。`state.inputQueue.current` 与 `/vhcu/state` 实时反映。
- **`maxDurationMs`（冻结为墙钟，含排队等待）**：从 plan 进入执行器开始计时，**包括等待输入租约/队列**、repeat 与 expect 轮询，直到结束。默认 30000（2026-12-16 P2a 收口修订：Settings 实测 find_elements≈1.1s、scene 冷 15.3s/热 10.9–11.1s，非一次性冷启动；T2 plan 实测 21.0s，原默认 15000 会超时），范围 1000..60000。等待租约期间若剩余时间耗尽：停止等待（标记 abandon；若租约稍后可用则立即释放、不执行任何步骤），返回 `E_PLAN_TIMEOUT`、`stepsExecuted`、`failedStep`；不派发未执行步骤、不重放已 dispatch 动作。**其它 limits**：`maxSteps` 统计实际执行步骤数（含 repeat 展开；expect 轮询不单独计步），默认 40（上限 40）；`maxIterations` 为全 plan 所有 repeat 的**累计迭代次数**上限（默认 20，上限 20）；`maxSnapshots` 为单 plan 内新建/持有的 snapshot 数上限（默认 8，上限 16）。超出 → `E_PLAN_LIMIT`（steps/iterations/snapshots）或 `E_PLAN_TIMEOUT`（duration）；立即停止后续步骤、释放租约、不重放。
- **取消**：MCP 工具取消信号/Abort → 当前步骤 settle 后立即停（正在派发的输入等待其返回）；返回 `E_PLAN_CANCELLED`、`stepsExecuted`、已产生快照摘要；不自动重放；释放租约。队列等待中收到取消同样立即放弃（不占 slot）。
- **读回守卫**：plan 内部自动满足既有 `pendingVerify` 语义：每个 mutating 步骤后做轻量 readback（active window/hwnd/title/焦点纪元 + 至少一次状态/事件读取）；显式 `expect` 通过可代替该步 readback；plan 结束前必须至少有一次成功 readback（expect/get/scene/screenshot/observe 均可）；旧原子工具 E_STATE 行为/文案完全不变。plan 不使用 `skipReadback` 绕过。
- **不自动重试副作用**：已 dispatch 的步骤（`perform_action/set_value/select/toggle/expand/collapse/invoke`、input 8 类中的写输入）不因失败/expect 失败自动重发；`expect` 轮询只是读；只有无副作用的读取可内部重试。`vhcu_element_action` 的自动 verified 只做一次，同样不自动重试（§1.7）。
- **副作用与安全**：沿用所有现有 gate：隐私 blocked（`E_PRIVACY_BLOCKED`）、用户接管（`E_PAUSED_BY_USER`/`E_USER_TAKEOVER`）、焦点门（`E_FOCUS_LOST`）、破坏性热键拒绝（`E_CONFIRM_REQUIRED`/`E_DENIED`）、破坏性 UIA 元素审批、`autoApproveDestructive` 语义不改；plan 任一步触发即停、不派发该步输入；无 `evaluate`/脚本。
- **`return` 格式与截断预算（冻结）**：`include` 每项必须是 `$<var>` 或 `$<var>.<field>`（`<var>` = 步骤 id 或 save 别名；**只允许一层属性**，不支持数组下标/更深路径）；`$s1.meta` 表示该 snapshot 的 `VhcSnapshotMeta`（不含 elements/ocr 内容），`$s1.<field>` 取快照/元素/结果对象的直接字段。**`results` 的键 = include 项去掉开头 `$` 后的字符串**（如 `$x1`→`x1`，`$s1.meta`→`s1.meta`）。执行器按 include 顺序构造 `results`，并计算整个 `results` 对象 JSON 的 UTF-8 字节数：**硬上限 8192 字节**；加入某项会超限时**不加入该项**（其位置缺省），并在 `warnings` 追加 `RESULTS_BUDGET: <include> omitted`；继续尝试后续项（仍按预算）。未写 return 时只回 `{ok, planId, stepsExecuted, elapsedMs}`（+失败字段）。详细逐步日志进内存 ring/state（不进模型）。`images` 只在 `screenshot` 步 `includeImage:true` 时包含附件 refs（不内嵌 base64）。

### 1.6 `vhcu_run_plan` 输出 schema

```json
{
  "$id": "vhcu:run-plan-output:2.0",
  "type": "object", "additionalProperties": false,
  "required": ["ok", "planId", "stepsExecuted", "elapsedMs"],
  "properties": {
    "ok": { "type": "boolean" },
    "code": { "type": "string" },
    "error": { "type": "string" },
    "hint": { "type": "string" },
    "planId": { "type": "string", "pattern": "^plan_[0-9a-f]{12}$" },
    "target": { "$ref": "vhcu:target:2.0" },
    "stepsExecuted": { "type": "integer", "minimum": 0 },
    "elapsedMs": { "type": "integer", "minimum": 0 },
    "failedStep": { "type": ["string", "null"] },
    "failedOp": { "type": ["string", "null"] },
    "inputQueue": { "type": "object", "properties": { "waitedMs": { "type": "integer" }, "slot": { "type": "boolean" } } },
    "snapshots": { "type": "array", "items": { "$ref": "vhcu:snapshot-meta:2.0" } },
    "results": { "type": "object", "description": "由 return.include 选择；键为变量名/步骤 id 下的选择路径" },
    "images": { "type": "array", "items": { "type": "object" } },
    "warnings": { "type": "array", "items": { "type": "string" } }
  }
}
```

### 1.7 `vhcu_element_action`（P1b 新工具）Schema

> **只接受新快照 `ref`**：输入来自旧观察工具响应里的 `observation.elements[].ref`（形如 `ref_<12hex>_<n>`）。**不接受旧 `element_id`、不读旧 `elementCache`**。旧 `vhcu_click_element` 继续只接受旧 `element_id`，两个工具互不混用。

```json
{
  "$id": "vhcu:element-action-input:2.0",
  "type": "object", "additionalProperties": false,
  "required": ["ref", "action"],
  "properties": {
    "ref": { "type": "string", "pattern": "^ref_[0-9a-f]{12}_[0-9]{1,6}$", "description": "observation.elements[].ref（新快照引用）；不接受旧 element_id" },
    "snapshot_id": { "type": "string", "pattern": "^snap_[0-9a-f]{12}$", "description": "可选；若给必须等于 ref 所属快照 id（不一致 → E_SNAPSHOT_STALE）；省略时由 registry 定位 ref 所属快照" },
    "action": { "enum": ["list_actions", "invoke", "perform_action", "set_value", "select", "toggle", "expand", "collapse"] },
    "pattern": { "type": "string", "description": "仅 perform_action：Pattern.Action，如 Value.SetValue / SelectionItem.Select / Toggle.Toggle / ExpandCollapse.Expand" },
    "argument": {},
    "value": { "type": ["string", "number", "boolean"], "description": "set_value 的值（仅 set_value 必填；select 不接受 value，只对 SelectionItem 执行无参 Select）" }
  }
}
```

**条件校验**：`list_actions` 不接受 `pattern/argument/value`；`perform_action` 必填 `pattern`、可选 `argument`；`set_value` 必填 `value`（不接受 `pattern/argument`）；`select` 不接受 `value/pattern/argument`（只调用 `SelectionItem.Select()`，无参数）；`invoke/toggle/expand/collapse` 不接受额外字段；违反 → `E_PROTO`。`select` 仅在元素 `patterns` 含 `SelectionItem` 时可用，否则 `E_ACTION_UNSUPPORTED`（**不隐式按 value 选 ComboBox 子项**；ComboBox 必须 `expand` → 新 scene/find ListItem → `select`）。

**返回/verified 语义（写死）**：
- `list_actions`：不 dispatch；返回 `{ok:true, dispatched:false, actions:[{pattern, name, supported}]}`（至少列出该元素可用 patterns；不读 value）。
- 其余动作：先按 §1.4.1 重验证（快照 active、元素存在、windowBounds 未变；最终方案 A：纯 UIA pattern 不强制 focusEpoch）→ 调 worker `uia.perform` → 成功则 `{ok:true, dispatched:true, method:'uia.pattern', action, pattern?, target, snapshotId}`。若 worker 返回 UIA 不支持该 pattern/动作 → host 映射 `E_ACTION_UNSUPPORTED`（worker 保留 `E_UIA_*`；其它 UIA 失败按原码）。
- **自动回读（verified，一次、不重试）**：仅对 dispatch 成功的动作，若 `settings.allowUiaValueRead === true`，立即调用 **一次** `uia.value`（同 ref）并把结果放 `verified: {attempted:true, ok:true, value?, selected?, checked?, expanded?, readable:boolean}`；若 read 失败：`verified:{attempted:true, ok:false, code?, error?}`，**不改变本次已 dispatch 的 `ok:true`**（调用方应看 verified 或重新观察/plan expect）；**绝不自动重试 dispatch，也不重试 value**。若 `allowUiaValueRead === false`：`verified:{attempted:false, reason:'allowUiaValueRead=false'}`（不读值、不报错；`list_actions` 无 verified 字段）。
- `get_value` 不在此工具 action 枚举：通过 plan 的 `get`/`expect.value|state`（内部 `uia.value`）或 plan scene `includeState:true` + `allowUiaValueRead=true` 的 `observation.elements[].state` 读取；`allowUiaValueRead=false` → `get`/`expect.value|state` 返回 `E_DENIED`。
- **实现补充（P1b rev.3，已落地并实机验证）**：
  - 只接受蛇形 `ref`/`snapshot_id`；未知字段、`element_id`、驼峰 `snapshotId`、把 `value` 传给 `select` 等 → `E_PROTO`。`select` 无参数（仅 `SelectionItem.Select()`）；`set_value` 才收 `value`；`perform_action` 传 `pattern`+可选 `argument`（`Value.SetValue` 的 argument 必须为 string/number/boolean）。
  - 每次 mutating 动作前：`uia.patterns {hwnd, element_id: entry.workerElementToken}` 证明 worker token 仍解析到控件（失败→E_SNAPSHOT_STALE）；再用**既有** `uia.find` 最小探测（`max_depth:1, limit:1, node_budget:20`，只读）取当前 `window_rect` 与 `snapshot.validity.windowBounds` 比较（move/resize 或取不到/快照无 bounds → `E_WINDOW_CHANGED`，fail closed）；不新增第四条 OPS。`list_actions` 不要求 readback、不审批、不探测 bounds、不派发。`allowUiaValueRead` 只由 host 控制是否调用 `uia.value`；新 OPS 无 `allowUnprotected`/`allowValueRead` 入参，daemon 拒绝任何未知参数（`E_PROTO`）。
  - mutating 动作沿用“先看后动”：`requireReadback()` 在派发前检查 `pendingVerify`；成功后 `markActionPending('element_action')`（即便 verified 成功也仍需回读确认）；`list_actions` 不清也不置 pending。`verified` 只读一次、不重试：`readable:false` → `{attempted:true, ok:false, readable:false, error}`；worker 读失败 → `{attempted:true, ok:false, code, error}`；`allowUiaValueRead=false` → `{attempted:false, reason}`。
  - `uia.patterns` ack `result` = `{element_id, actions:[{pattern, pattern_name, supported}]}`；`uia.perform` = `{performed:true, pattern, method:"uia.pattern"}`；`uia.value` = `{readable, value, selected, checked, expanded}`（无 `elapsed_ms`）。daemon 以 `element_id` 查 `ElementRegistry`，检查 `hwnd` 归属，然后把 `record.element`/`record.options` 交 `UiaWorker` 的 `patterns/perform/value`（COM owner thread，控件消失→`E_ELEMENT_STALE`，host 对有效 ref 映射 `E_SNAPSHOT_STALE`）。

---

## 2. 错误码表与旧 `E_*` 兼容映射

### 2.1 新增 host 级错误码（**定义 10 个（P1a 起全部导出）/ 使用：P1a 3 → P1b 6 → P2a 10**；统一由 `host/lib/errors.js` 导出并测试；**不进 daemon 线协议**；contract `ERROR_CODES` 仍 39）

| code | 层 | retryable | 触发 | 提示/恢复要点 | 旧行为关系 |
|---|---|---|---|---|---|
| `E_SNAPSHOT_STALE` | host 2.0 路径 | 否 | 引用的 snapshot 已被同 target 新 scene/uia 取代（仍在只读历史），或动作前重验证发现元素已不存在/元素 token 失效（§1.4.1） | 重新观察（`vhcu_scene`/`vhcu_find_elements`）拿新 `observation`/新 `ref`；不要再用旧引用 | 旧工具无此码；旧 `element_id` 过期仍走 `E_ELEMENT_NOT_FOUND`（不改行为） |
| `E_SNAPSHOT_EXPIRED` | host 2.0 | 否 | 快照 TTL 到期或被 LRU/TTL 淘汰 | 重新观察；不要 hold 旧引用跨长等待 | 旧 `E_FRAME_EVICTED`/`E_STALE_FRAME` 仍按旧帧/URL 语义保留 |
| `E_SNAPSHOT_NOT_FOUND` | host 2.0 | 否 | snapshotId 未知/从未存在/本 plan 外已清理 | 检查 id；重新观察 | 全新 |
| `E_TARGET_CHANGED` | host 2.0 | 否 | 同一次 plan/带 snapshot_id 的调用里，显式 target/hwnd 与已绑定 target 不一致，或 plan 解析到的窗口与已绑定 target 不同 | 开新 plan/重新定向；不要混用两个窗口的引用 | 旧工具缺省前台路径不抛此码；旧 `E_FOCUS_LOST` 保留为输入队列排队期间前台变化 |
| `E_WINDOW_CHANGED` | host 2.0 | 否 | snapshot `validity.windowBounds` 与当前窗口 geometry 不符——**窗口 move 或 resize（x/y/w/h 任一变化）都算**；或依赖 frameSeq/前台坐标已失效（切换帧/前台等） | 重新截图/重新观察后重试；不要复用旧坐标/旧引用 | 旧 `E_COORDINATES`/`E_COORDINATE_MISMATCH`/`E_STALE_FRAME` 仍保留在旧路径；新路径统一用本码（可带旧码于 detail） |
| `E_PLAN_CANCELLED` | host plan | 否（可重新发起新 plan） | 调用方取消/Abort；当前步骤完成后停止 | 不重放已 dispatched 副作用；检查 target 当前状态后决定恢复步骤 | 全新 |
| `E_PLAN_LIMIT` | host plan | 否 | `maxSteps` / `maxIterations` / `maxSnapshots` 超限（含 repeat 展开） | 拆小计划；先读取失败步骤与已执行步数 | 全新 |
| `E_PLAN_TIMEOUT` | host plan | 否（先检查状态） | `maxDurationMs` 硬上限到达 | 释放租约；不重放；查已完成步骤/状态后重规划 | 与旧 `E_TIMEOUT`（单条 daemon 命令超时）区分 |
| `E_ACTION_UNSUPPORTED` | host 2.0 / UIA | 否 | 请求的元素动作/pattern 不在该元素可用 patterns 中，或 plan v1 不支持的 op/mode | 用 `list_actions`/`patterns` 查可用动作，或退回 click/键盘/视觉 | 旧 UIA 不支持点击仍走现有 `E_UIA_FAILED`/降级；新工具语义动作使用本码 |
| `E_ELEMENT_AMBIGUOUS` | host plan | 否 | plan `find` 匹配到 **>1** 个元素（默认唯一；P2a 不提供 allowMultiple，不静默取第一个） | 收紧 role/name/automationId 或改用更具体的查询；不要猜第一个 | 全新（仅 plan；旧 `vhcu_find_elements` 的返回语义不变） |

### 2.2 沿用/受影响的旧错误码映射（新路径 vs 旧路径）

| 旧码 | 现有来源 | 新 2.0 路径的处理 | 兼容声明 |
|---|---|---|---|
| `E_ELEMENT_NOT_FOUND` | contract（UIA token 不存在/过期；old `elementCache` miss） | plan `find` 无匹配（`optional:false`）→ 本码；`vhcu_element_action` 的 `ref` 格式不属于新命名空间（如传了旧 `element_id`）或未知 ref → 本码；单个 active 快照内元素消失按 §1.4.1 → `E_SNAPSHOT_STALE` | 旧 `vhcu_click_element` 找不到 token 仍返回本码及旧 hint（不改文案）；旧缓存不迁移 |
| `E_STALE_FRAME` | host（`get_frame`/坐标/旧帧） | frame snapshot `frameSeq/windowBounds` 失效 → 新路径 `E_WINDOW_CHANGED`（旧路径仍 `E_STALE_FRAME`） | 旧 `frame_id` 接口行为不变 |
| `E_FRAME_EVICTED` / `E_FRAME_GONE` | host（`/vhcu/frame` att URL） | 不变（URL/附件轨） | 旧 URL 轨不变 |
| `E_COORDINATES` / `E_COORDINATE_MISMATCH` | host（坐标/DPI） | 新 snapshot 绑定路径：window bounds/frameSeq 不符 → `E_WINDOW_CHANGED`；仍有 DPI 不一致时保留旧码 | 旧 `is_relative_to_image` 逻辑不改 |
| `E_TARGET_NOT_FOUND` | host（`target_hwnd` 解析失败） | 解析失败仍本码；解析到但**与已绑定 target 不同** → `E_TARGET_CHANGED` | 旧工具不变 |
| `E_WINDOW_GONE` / `E_CAPTURE_TARGET_GONE` | contract/host | 不变（窗口销毁） | 不变 |
| `E_FOCUS_LOST` | host（队列排队期间前台变化） | 不变（输入队列/前台门）；**最终方案 A**：纯 UIA pattern 元素动作不强制 focusEpoch，不以此码拦截；输入动作/旧门始终保留并强制 focus/foreground/focusEpoch | 旧行为不变；plan 遇到时停并返回 failedStep；不自动重取快照/重试 |
| `E_FOCUS_MISMATCH` | host（焦点令牌/键盘目标不符） | 不变（旧输入安全门）；plan 内输入步骤仍受 | 不变 |
| `E_STATE` | contract/host | 旧工具回读/状态门保留；**plan 内部回读不抛 E_STATE**（由执行器自动 readback） | 旧 34 工具行为不变 |
| `E_PRIVACY_BLOCKED` | contract/host | 不变；plan 任一步触发则停，不派发该步输入、不后续；已 dispatched 不重放 | 不变 |
| `E_PAUSED_BY_USER` / `E_USER_TAKEOVER` | host | 不变；plan 内触发即停并回报 failedStep | 不变 |
| `E_CONFIRM_REQUIRED` / `E_DENIED`（敏感动作/审批拒绝） | contract/host | 不变；plan 内触发即停（不自动批准/重试） | 不变 |
| `E_DENIED` + allow_value_read=false | 新增用法（旧无） | `get`/`expect.value|state` 在 `allowUiaValueRead=false` 时返回本码 + hint（旧工具不读值） | 新增语义，不改旧码含义 |
| `E_PROTO` | contract/host | plan/元素动作/快照 schema 校验失败（未知 op、前向/重名变量、缺必填参数、return 位置错等）→ 仍 `E_PROTO` | 不变（沿用） |
| `E_TIMEOUT` | contract | 单条 daemon/`uia.*` 命令超时；plan 总时长→ `E_PLAN_TIMEOUT`；旧路径不变 | 区分 |
| `E_BUSY` | contract/host | 输入队列满（含 plan 占 slot）、动作频控；不变 | 不变 |
| `E_UIA_UNAVAILABLE` / `E_UIA_TIMEOUT` / `E_UIA_FAILED` | contract | `uia.patterns/perform/value` 的底层失败继续用这些（不新增 daemon 错误码）；host 把“无该 action/pattern”映射 `E_ACTION_UNSUPPORTED` | contract `ERROR_CODES` 39 不变 |
| `E_UIA_*` / `E_MEMORY*` / `E_ATTACHMENT*` / 其它旧 host 码 | host | 本轮不改；旧工具原样；记录在各自旧路径 | 不动 |

### 2.3 关键兼容规则

- **旧 34 工具**：所有旧码/旧 hint/旧文案不改（测试防回归）；新字段 additive（观察类旧工具只追加顶层 `observation`；旧 `elements[]`/旧 `element_id`/旧 `elementCache` 原样保留不迁移）。
- **新路径**（`vhcu_element_action`、`vhcu_run_plan`、带 `snapshot_id` 的操作）：使用 §2.1 新码；旧错误若语义相同保留原名（`E_PRIVACY_BLOCKED` 等）。
- **新 host 错误码统一导出（rev.3）**：**P1a 即新建 `host/lib/errors.js`，一次性导出全部 10 个 host-only 错误定义**（至少 `{code, retryable, error/message, hint}` 与 `HOST_ERROR_CODES` 集合，含 P1b/P2a 才会使用的 `E_PLAN_*`/`E_ELEMENT_AMBIGUOUS` 等）；**P1a 仅使用 3 个**（`E_SNAPSHOT_STALE/EXPIRED/NOT_FOUND`），P1b 使用 6 个，P2a 使用 10 个。P1a 单测断言 10 个码唯一、形状完整、均不在 contract `ERROR_CODES` 中（避免误入线协议）。旧 host-only 码（`E_FOCUS_MISMATCH` 等）本轮不改/不搬家。
- **daemon 线协议**：`contract/lib/contract.js` 的 `ERROR_CODES` 保持 39；新增的 3 个 OPS 的失败只使用已有 `E_UIA_*`/`E_ELEMENT_NOT_FOUND`/`E_INTERNAL`/`E_DENIED`/`E_PROTO` 等；若实现时确需新 daemon 码，必须单独评审并同步 `protocol.py`/contract 测试，不静默加。
- 错误返回统一既有形状：`{ok:false, code, error, hint?}`，新增可选 `details?:{snapshotId?, target?, stepId?, ...}`（additive）。

---

## 3. 34 个现有工具 + 新工具的兼容映射表

图例：
- **目标**：显式 `hwnd` / `target_hwnd` / `from element`（来自缓存元素）；`—` 表示无窗口参数（全屏/全局事件/控制）；“前台”表示依赖当前前台/焦点。
- **前台**：该工具主路径是否依赖当前前台窗口（读或输入）。
- **附件**：该工具是否可能写附件/返回图片帧（payload_mode 等既有语义）。
- **守卫**：`P`=隐私门（读屏/输入路径）；`T`=用户接管/键鼠活动守卫；`R需`=动作前要求已回读（E_STATE）；`R清`=成功可作为回读清除 pending；`审批`=敏感按键/元素审批；`—`=无额外守卫（仍受全局状态约束如视觉 running）。
- **2.0 快照兼容**：P1a/P1b/P2a 分别做什么；**旧行为全部不变**。

| # | 工具 | 作用（简） | 目标参数 | 依赖前台 | 写附件 | 守卫 | 2.0 snapshot 兼容 / 变更 |
|---:|---|---|---|---|---|---|---|
| 1 | `vhcu_get_active_window` | 读当前活动窗口身份 | —（读前台） | 是（读） | 否 | — | 无 snapshot；保留为 target 解析来源 |
| 2 | `vhcu_get_recommended_macros` | 推荐宏 | — | 否 | 否 | — | 无 snapshot |
| 3 | `vhcu_start_vision` | 启动视觉 | — | 否 | 否 | — | 无 snapshot（清空旧观察 registry？保持 stop/start 现有清理，并清 observations） |
| 4 | `vhcu_stop_vision` | 停视觉 | — | 否 | 否 | — | 无 snapshot；清理 observations |
| 5 | `vhcu_get_vision_events` | 读视觉事件 | — | 否 | 是（既有：首 ROI 可附图） | `R清` | **P1a 追加 `observation`（kind events，source `['daemon-diff']`，validity）**；旧 events 响应字段原样保留 |
| 6 | `vhcu_observe` | 读轻量状态/最近事件 | — | 否（读 activeWindow） | 否 | `R清` | **P1a 追加 `observation`（kind state，source `['host-state']`）**，含 validity 摘要 |
| 7 | `vhcu_activate_window` | 激活窗口 | `hwnd` 必填 | 改前台（本身） | 否 | P；`R清` | 不变；可作为 plan 外前台操作（plan 内不提供 activate op） |
| 8 | `vhcu_scene` | UIA+OCR 场景（当前前台或 hwnd） | `hwnd` 可选（缺省前台） | 默认是，可传 hwnd | 否 | P（findElements）；`R清` | **P1a 追加 `observation`（kind scene，source/complete/limitations/validity；新 elements=ref/role/…/patterns；state 仅当 includeState+allowUiaValueRead，旧工具无 includeState → 新视图无 state）**；旧 `elements[]`/旧字段/旧默认不变（旧 max_depth≤8/limit≤100 保留） |
| 9 | `vhcu_get_frame` | 按 frame_id 取历史帧 | 无（frame_id） | 否 | 是 | `R清`；daemon 隐私策略不变 | **P1a 追加 `observation`（kind frame，source `['screenshot']`，validity）**；旧 `frame_url` 等不变 |
| 10 | `vhcu_wait_for_change` | 等 ROI 变化/超时 | — | 否 | 否 | `R清` | **P1a 追加 `observation`（kind events，source `['daemon-diff']`）**；幂等只读 |
| 11 | `vhcu_get_full_frame` | 全屏截图 | — | 否 | 是 | P；`R清` | **P1a 追加 `observation`（kind frame + validity：frameSeq/changeId/focusEpoch/windowBounds）**，图片仍走附件轨不复制字节 |
| 12 | `vhcu_find_elements` | UIA 元素发现 | `hwnd` 可选（缺省前台） | 默认是，可传 hwnd | 否 | P；不自动清回读（现行为） | **P1a 追加 `observation`（kind uia + limits/limitations；新 elements=ref/patterns 等；state 仅 includeState+allowUiaValueRead，旧工具不请求 → 无 state）**；旧字段/旧 `elementCache` 完全不变；深度默认 6/上限 10 不改；P1b 新工具只吃新 `ref` |
| 13 | `vhcu_capture_target` | 抓目标窗口图（PrintWindow/GDI/WM_PRINT） | `hwnd` 可选（缺省前台） | 默认是，可传 hwnd | 是 | P；`R清` | **P1a 追加 `observation`（kind frame + validity + target）**；图像仍附件轨 |
| 14 | `vhcu_click_element` | 按 element_id 做 UIA Invoke/降级坐标点击 | `from element`（旧缓存带 hwnd） | 否（按元素所属窗） | 否 | P/T/`R需`（skip_readback 仅 turbo 设置生效）；敏感元素审批 | **旧行为完全不变**；旧 `element_id` 仍只走旧缓存；新 `ref` 会被旧缓存拒绝（`E_ELEMENT_NOT_FOUND`）；P1b 语义动作走新 `vhcu_element_action`（新工具，不合并） |
| 15 | `vhcu_mouse_click` | 屏幕/图片相对坐标点击（virtual/UIA/physical 链） | `target_hwnd` 可选；`is_relative_to_image` 帧比例 | 是（坐标基于最近全屏帧/当前前台） | 否 | P/T/`R需`（skip→turbo）；`expect_*` | 旧行为完全不变；无新 snapshot 入参/不改旧坐标空间 |
| 16 | `vhcu_type_text` | 向当前焦点输文本（Unicode/剪贴板兜底） | —（当前焦点） | 是 | 否（可能用系统剪贴板） | P/T/`R需` | 旧行为不变；不进 P1a 改动 |
| 17 | `vhcu_key_press` | 按键/组合键 | —（当前焦点） | 是 | 否 | P/T/`R需`；敏感键 `confirm_destructive` 审批 | 旧行为不变 |
| 18 | `vhcu_mouse_scroll` | 滚轮（当前指针位置） | `target_hwnd` 可选 | 是（指针/前台） | 否 | P/T/`R需` | 旧行为不变 |
| 19 | `vhcu_mouse_drag` | 左键拖拽（屏幕物理坐标） | — | 是 | 否 | P/T/`R需` | 旧行为不变 |
| 20 | `vhcu_mouse_middle_drag` | 中键拖拽（可相对图） | —（`is_relative_to_image`） | 是 | 否 | P/T/`R需` | 旧行为不变 |
| 21 | `vhcu_draw_shape` | line/parabola/sine/cosine 轨迹绘制 | `target_hwnd` 可选 | 是 | 否 | P/T/`R需` | 旧行为不变 |
| 22 | `vhcu_macro_open_notepad_and_type` | 内置宏：启动 Notepad+输入 | —（宏步骤解析） | 按宏步骤；宏执行器内 `runInputAction` | 否（自动校验走短 URL，不新增附件） | P/T/`R需`；宏自动校验 `R清`；敏感宏审批 | 旧行为不变 |
| 23 | `vhcu_macro_save_file` | 内置宏：Ctrl+S | — | 同上 | 否 | 同上 | 旧行为不变 |
| 24 | `vhcu_start_recording` | 开始录制 | — | 否 | 否 | — | 无 snapshot |
| 25 | `vhcu_stop_recording` | 停止录制 | — | 否 | 否 | — | 无 snapshot |
| 26 | `vhcu_set_memory_clipboard` | 写 VHCU 私有内存剪贴板 | — | 否 | 否 | — | 无 snapshot |
| 27 | `vhcu_get_memory_clipboard` | 读私有内存剪贴板 | — | 否 | 否 | — | 无 snapshot |
| 28 | `vhcu_save_macro` | 保存宏到设置 | — | 否 | 否（写设置文件） | 生成开关等旧检查 | 无 snapshot；不变 |
| 29 | `vhcu_run_macro` | 回放宏（可队列/恢复） | —（宏步骤） | 按宏步骤 | 否（校验图短 URL；个别步骤可能截图由步骤语义决定，归宏步骤既有行为） | P/T/`R需`；宏自动校验 `R清`；敏感宏审批、恢复 | 旧行为不变；后续可让 plan 调用宏（非 P2a 必须） |
| 30 | `vhcu_run_actions` | 1–20 步批处理 + expect | `expected_hwnd` 可选/step `target_hwnd` | 按步骤（坐标/键盘依赖前台） | 否 | P/T（内部）/`R需`（入口）；批内 expect；结束 `R清`/`markActionPending` 视 skip | **旧行为不变**；P2a 只新增 `vhcu_run_plan`，不把 plan 语义塞进旧 batch；旧 batch 的 expect/ops 保持 8 种；后续如扩展另行评审 |
| 31 | `vhcu_start_hear` | 启动 Hear | — | 否 | 否 | — | 无 snapshot |
| 32 | `vhcu_stop_hear` | 停止 Hear | — | 否 | 否 | — | 无 snapshot |
| 33 | `vhcu_get_hear_events` | 读 Hear 事件 | — | 否 | 否 | — | **后置**：接口预留 `observation`（kind events/audio），P1a 不包装 |
| 34 | `vhcu_get_multimodal_events` | 读融合事件 | — | 否 | 否 | — | **后置**：接口预留 observation（audio/fusion），P1a 不包装 |
| 35* | `vhcu_element_action`（新 P1b） | UIA 语义动作/list_actions | 新 `ref`+`snapshot_id?`（只接受 observation.elements[].ref） | 否（按 ref 所属窗） | 否 | P/T/旧 `R需`（先看后动）；敏感元素审批；动作前 §1.4.1 重验证；一次 verified 不重试 | **全新**；旧 34 工具不合并；不读旧 element_id/旧缓存；见 §1.7 |
| 36* | `vhcu_run_plan`（新 P2a） | 声明式计划执行器 | 顶层 `target` 或首 scene `hwnd`（之后冻结）；screenshot.hwnd 必须一致 | plan 冻结 target；内部输入按现有门 | 是（仅 screenshot 且 includeImage:true 走附件轨，图片元数据 only） | plan 级 P/T/审批；读回内部化；输入租约+重验证；取消/超时不重放 | **全新**；见 §1.5–1.6；P2a 范围=text/value/state、repeat.times、16 act |

> 计数：**旧 34 + 新 2 = 36**（`*` 为新增工具）。旧 34 的输入参数、错误码与主路径行为不得变；观察类旧工具**只追加顶层 `observation`**（旧字段/旧 `elements[]`/旧 `element_id` 保留；不迁移旧缓存）。`vhcu_element_action` 只吃新 `ref`；旧 `element_id` 与新 `ref` 永不相等。

---

## 4. 测试与实机验收矩阵

### 4.1 基线与命令

| 套件 | 命令 | 当前基线（2026-12-15 复核） |
|---|---|---|
| Node 全套（contract+host） | `node --test "contract/test/*.test.mjs" "host/test/*.test.mjs"`（或 `npm test`） | **309 tests / 309 pass / 0 fail**（约 49 s，当场复跑确认） |
| Python 全套 | `py -3 -m unittest discover -s vision/tests -t vision -v` | **291 tests / OK**（最近一次；整套时已知前序物理注入刷新 GetLastInputInfo 导致个别 takeover 用例抖动：建议 `VHCU_TAKEOVER_INPUT_IDLE_MS=0` 跑全套 291 OK；相关用例单跑亦 OK） |

### 4.2 新增测试文件与目标用例数（Phase 1a/1b/2a 合计 +44）

| 阶段 | 新测试文件 | 目标数 | 覆盖要点 |
|---|---|---:|---|
| P1a | `host/test/observations.test.mjs` | 12 | 旧 34 工具输出 shape/旧 `elements[].element_id`/旧 `elementCache` 不变，只追加 `observation`；**内部映射 `ref -> {snapshotId,hwnd,workerElementToken,bounds,patterns}` 齐全、只读/复制、公开 observation 不含 worker token**；新 `ref` 与旧 `element_id` 命名空间分离（旧工具拒新 ref、新 registry 拒旧 `el_`、旧缓存拒新 ref）；active/history/TTL/容量；同 target 新 scene 使旧 ref `E_SNAPSHOT_STALE`；过期/淘汰/未知；observe/events/frame 不 supersede；**断言 `complete ⇔ limitations 空`、`boundsSpace==='unknown' ⇒ bounds===null`、source 最小项（scene 双不可用例外）**；validity/windowBounds（move/resize）与 focusEpoch；state 不默认批量读（含 allow false/true 且 includeState 关/开）；`/vhcu/state` observations 摘要；**`host/lib/errors.js` 导出 10 码（P1a 使用 3 个），10 码唯一/形状完整/均不在 contract `ERROR_CODES`** |
| P1b | `host/test/uia-semantics.test.mjs` | 8 | 纯规则与接线单测：8 动作参数矩阵/额外字段拒绝（含 select 不接受 value、必须 SelectionItem 无参 Select）；固定 action→Pattern.Action 映射；worker 错误映射（E_ELEMENT_NOT_FOUND/E_ELEMENT_STALE→E_SNAPSHOT_STALE；unsupported→E_ACTION_UNSUPPORTED；E_UIA_* 保留）；`verified` 一次数据（allow 关→attempted:false；开→成功/失败不翻转 dispatched）；插件注册 35 工具 + 旧 `element_id`/坏参数在 daemon 前被拒；方案 A 重验证（windowBounds move/resize→E_WINDOW_CHANGED；默认不强制 focusEpoch；显式 focusRequired 才 E_FOCUS_LOST）；Registry 映射/旧新 token 隔离。真实 daemon 的 list_actions/未知 pattern/toggle/verified/旧 ref stale 由 P1b 实机冒烟覆盖（见 §4.3） |
| P1b | `vision/tests/test_uia_actions.py` | 6 | worker `uia.patterns`/`uia.perform`/`uia.value` **snake_case** 参数校验与 mock COM；Invoke/Value/Selection/Toggle/ExpandCollapse 映射；未知 pattern 失败；无 `allowUnprotected`/`allowValueRead` 入参（host 控制 allow_value_read）+密码不读；无残留 COM 状态 |
| P1b | `contract/test/contract.test.mjs`（追加 2 条） | 2 | OPS 36 与 cmd.json enum 同步；新 3 个 OPS 的 cmd/ack/error 契约 golden 校验（snake_case 参数） |
| P2a | `host/test/plans.test.mjs` | 16 | schema 校验（未知 op/字段、前向引用、重名、return 位置、嵌套 repeat 禁、`while`/`roi`/`changed`/`title`/`hwnd` 被拒 `E_PROTO`、target 省略首步非 scene 被拒；scene.maxDepth≤8/limit≤100；scene mode 非 auto 拒）；scene（**mode auto=现有 vhcu_scene UIA+OCR 路径**，source/limitations 按实际；双不可用 source=[]+两 limitation）→find→act→get→expect(text/value/state)→screenshot→repeat(times)→return 正常流；**find 多匹配→`E_ELEMENT_AMBIGUOUS`**、0→`E_ELEMENT_NOT_FOUND`/optional；act 条件校验（元素 8/输入 8，错误字段→E_PROTO；select 仅 SelectionItem）；**wait 非 mutating、纯 wait/读 plan 不占租约**；get/expect.value|state 在 allowUiaValueRead 关→`E_DENIED`、开→轮询实时 `uia.value`；expect.text 只读 scene OCR 快照且 timeout>0→E_PROTO；expect 失败 stop（`failedStep`+最新 observation 摘要）/onFail continue；limits（maxSteps/累计 maxIterations/maxSnapshots/`maxDurationMs`含排队）→`E_PLAN_LIMIT`/`E_PLAN_TIMEOUT`；取消 `E_PLAN_CANCELLED` 与租约释放；纯读 plan 不占 slot、含输入 plan 首个 mutating 步前才 acquire 并在 acquire 后重验证、`inputQueue.current.kind='plan'`/队满 E_BUSY；privacy/takeover/destructive 拒绝且不 dispatch；不重放副作用；return 键名/**断言 results 序列化 UTF-8 ≤8192 字节、超限项省略+`RESULTS_BUDGET` warning**；**断言 move/resize→`E_WINDOW_CHANGED`、`boundsSpace:'unknown'⇒bounds:null`、`complete⇔limitations`**；旧 run_actions 回归无行为变化；messages 只提旧 `E_*` 兼容不变 |
| 合计 | **4 个新文件 + 1 个旧文件追加** | **+44** | — |

### 4.3 分阶段验收门槛（必须全过才进入下一阶段）

| 阶段 | 自动测试门槛 | 实机/功能验收入口 | 通过标准 | 明确非门槛 |
|---|---|---|---|---|
| **P1a 快照** | Node ≥ **321**（309+12；旧 309 全过）；Python ≥ 291（应不变，跑全套）；contract 仍通过（OPS 33） | ① 启动视觉→`vhcu_scene`/`vhcu_find_elements` 响应**旧字段 shape 完全不变 + 顶层追加 `observation`（snapshotId/source/complete/limitations/validity/limits/新 elements/ref）**；② 旧工具 `element_id` 仍只用于旧工具，新 `ref` 只用于新工具（旧/新 token 混用被拒）；同一窗口重新 scene 后旧 `ref` 走新路径报 `E_SNAPSHOT_STALE`（单测；实机看字段）；③ `vhcu_get_full_frame`/`get_frame`/`capture_target` observation=frame（source screenshot，validity）；`get_vision_events`/`observe`/`wait_for_change` observation=events/state；④ `/vhcu/state` observations 摘要；⑤ 旧 T2/T3 流程仍能跑（旧路径） | 旧 34 工具输出/错误/行为逐项不变（旧 `elements[]`/旧 `element_id`/旧 `elementCache` 保留，无迁移）；新 `observation` additive；图片不复制字节；旧 element_id 旧工具调用仍成功；新 ref 不能用于旧工具 | Edge 页面 UIA；Hear/融合包装（后置）；无新工具；不实现 `includeState` 之外的读值默认行为 |
| **P1b UIA 语义** | Node ≥ **331**（+8 新文件 +2 contract）；Python ≥ **297**（+6）；contract OPS **36** 且 cmd enum 同步 | ① **T2 设置原生控件（已实跑通过）**：全新 `ms-settings:clipboard` 窗口（`ApplicationFrameHost` top-level hwnd）→ `vhcu_scene(max_depth=8, limit=100)` 拿 `observation.elements[].ref`（Toggle aid `SystemSettings_Clipboard_IsSaveClipboardItemsEnabled_ToggleSwitch`）→ `vhcu_element_action list_actions` 得 `Toggle.Toggle` → `toggle`；注册表 `EnableClipboardHistory` 1→0→1；测试期间开启 `allowUiaValueRead=true`，verified 分别 checked=false / checked=true，结束注册表恢复 1、关闭 Settings；② **Win32 表单（已实跑通过）**：临时 WinForms TextBox（`vhcuEdit`）→ scene → list_actions `Value.SetValue` → `set_value "P1B-OK"` → verified.value=`P1B-OK`；③ 旧 34 工具回归（Node 全套）通过；`allowUiaValueRead=false` 时 `get`/`expect.value|state` 返回 `E_DENIED`（P2a；P1b 只做 verified.attempted:false 单测）；④ T1 无 UIA/自绘场景旧视觉路线回归由旧测试覆盖（P2a 实机再跑） | 新语义动作真实改状态；`verified` 仅一次且失败不翻转 dispatched；旧 `element_id` 被新工具拒绝；未知 pattern `E_ACTION_UNSUPPORTED` 不派发；旧 ref 在新 scene 后 `E_SNAPSHOT_STALE`；无坐标降级/自动重试；**方案 A**：纯 UIA pattern 不强制 focusEpoch；重验证（windowBounds move/resize、stale）失败不派发；隐私/接管拦截不改 | Edge 默认/无障碍页面 UIA 不作为门槛；应用授权；系统输入开关；`allowUiaValueRead=false` 的 E_DENIED/P2a plan 项不在 P1b |
| **P2a 最小 `vhcu_run_plan`** | Node ≥ **347**（+16）；Python ≥ 297；contract OPS 36 | ① **T2 Settings**（“剪贴板历史记录”开关；测试前 `allowUiaValueRead=true`、`EnableClipboardHistory=1`）：用两次 `vhcu_run_plan(scene→find(唯一)→act(toggle)→expect(state)→return)` 完成 开→关→开（每次 plan 只做一次 toggle + 对应 expect；`expect.state` 走 live `uia.value` 轮询）；返回 `{ok:true, results:{...}}`；结束注册表恢复 1、设置恢复；② **原生表单**（Win32/UWP）若可用：set_value+act+expect.value 通过（若时间允许）；③ 实机观察 `/vhcu/state` 在 plan 执行期间 `state.inputQueue.current.kind==='plan'`（plan 内含 wait 或并发读 state 验证）；队列满/取消/超时/租约 acquire 后重验证用单测；④ T1（默认 Edge 视觉旧路线）按原方式成功（不倒退）；⑤ cleanup：关闭 app、stop vision、回收 fixture、无残留 | 一次 plan 完成真实开关并精确回读；`inputQueue.current` 暴露 plan；纯读 plan 不占 slot；租约获取后才重验证；`maxDurationMs` 含排队；取消/超时不重放；旧 309+291 全过 | Edge 一次 plan 不设门槛；不做浏览器 UIA/任意 JS；**不做 repeat.while / expect.roi/changed/title/hwnd / allowMultiple / hover/paste / 非 auto 的 scene.mode**（未知字段→E_PROTO）；不做 T2 以外复杂 plan |
| **全程回归** | 每阶段：Node ≥ 前阶段 + 新增；Python ≥ 291；contract 校验通过；旧测试零失败（309/291 基线用例必须全部保留通过） | 清理/残留检查（沿用既有流程：stop_vision、关 app、fixture 回收、无 msedge/python 残留；测试期间改动的 VHCU 设置/注册表恢复） | `git status` 只有预期代码/文档改动；无未预期用户文件修改；test 数量/契约表与代码一致（§6.2） | 版本口径：按用户追加，优化内容归入 v1.1.4；1.1.4 仍独立收口 |

### 4.4 实机用例清单（最小集）

1. **T2-S（Settings 原生表单，主验收）**：`HKCU:\Software\Microsoft\Clipboard\EnableClipboardHistory` 初值 1（开）；通过 VHCU 新语义/plan 关→开，最后恢复 1；每次验证 UI 状态+注册表；结束后关闭 Settings。
2. **Win32 表单（P1b）**：Run 对话框 Edit 的 `Value.SetValue`（或某个 Win32 可编辑控件）→ 读回；Button invoke；失败路径（只读/无 pattern）明确 `E_ACTION_UNSUPPORTED`。若临时找不到合适控件，可先用同页 UWP 其它具备 Toggle/SelectionItem 的控件；验收记录具体控件。
3. **无 UIA 不回退（T1-V）**：默认 Edge 本地会议室夹具（无 accessibility 参数）用旧视觉路线（scene/截图/坐标/键盘/expect）完成预订（MT-7319）。本项不要求 UIA；只证新增代码没破坏视觉/输入主路径。上一次已经通；本轮再做一次 P2a 后回归即可（如时间紧可只做关键路径+旧测试）。
4. **可选对照**：带 `--force-renderer-accessibility` 的 Edge 上试 `vhcu_find_elements`/`vhcu_element_action`；成功加分，失败/超时记“已知可选、不影响验收”，**不得**因此扩范围或硬改。
5. **隐私/接管/取消**：通过单测 + 至少一次实机隐私窗口（如打开登录/敏感页）确认工具仍返回 `E_PRIVACY_BLOCKED` 且未输入；plan 取消/超时由单测 + 并发 state 检查。

### 4.5 旧测试对 additive 字段的兼容策略（冻结）

- **目标**：旧 309 Node + 291 Python 基线用例全部保留通过；旧工具旧字段的值、错误码、错误文案、默认行为不得改变。
- 观察类旧工具现在会在旧响应上**追加顶层 `observation`**（以及既有响应可能已有其它 additive 字段）；若旧测试用 `deepEqual(整个对象)` 断言，**只允许**把断言改为“旧字段仍 deepEqual/包含 + 允许额外 `observation` 键（可用 `assert.deepEqual(pick(...oldKeys...), expected)` 或 `assert.deepEqual(Object.keys(...).filter(k=>k!=='observation'), oldKeys)`）”；**不得**为过测试去删/改旧字段或改旧行为。
- 旧 `elements[]`/`element_id`/`elementCache`、旧 snake_case 字段、旧错误 hint 断言保持不变；新字段 assertions 用新测试文件覆盖。
- 任何旧测试的非 additive 断言改动必须逐个评审并在 PR 说明原因；若为实现需要改变旧行为 → 该实现方案不通过，退回设计。
- 新增契约/HOST 错误码、settings、OPS、测试文件：按 §6.2 更新；测试数量/契约表不得静默漂移；`contract/test/contract.test.mjs` 的 OPS↔cmd enum 相等断言必须保持（36）。

---

## 5. 明确不做清单（v2.0 P1a–P2a）

- **浏览器页面 UIA 支线**：不做默认 Edge/Chromium/Electron 页面 UIA 适配、不要求/不自动加 `--force-renderer-accessibility`、不做 CDP/Playwright/浏览器自动化；Edge 只保留可选 T1 对照（不设门槛、不投入排期）。
- **任意 JS 脚本**：不做 `vhcu_run_script`、eval、Node/Python 代码执行、shell 调用；plan 只有白名单声明式 op；`vhcu_run_script` 只在 P3 讨论。
- **应用级授权 / consent / 权限面板**：不做应用 allow/deny 持久化、子代理授权模型；保留现有隐私/接管/审批即可。
- **系统输入开关 / 用户在场打扰等级权限化**：不做这类权限开关；打扰等级只做动作结果/文档说明（P2 可轻量标注）。
- **跨平台**：不做 macOS/Linux provider；Windows 专用。
- **把 VHCU 变 Agent**：不做自主目标循环/LLM 规划/自动反思决策；VHCU 仍是工具集（计划是模型提交的声明式步骤）。
- **不改旧 34 工具行为/参数/错误文案**；不删除旧工具；不新增旧工具必填参数；不把 plan 语义硬塞进 `vhcu_run_actions` 旧行为。
- **不重写 vision/input 核心算法**：不重写 mss/diff/ROI/帧环/输入注入策略/点击账本/用户接管/焦点令牌；只加包装/元数据/新路径。
- **不做新 HTTP 路由**（P1a–P2a）；不新增 Python daemon 错误码；不改附件/URL 轨的核心协议（只在 frame snapshot meta 引用它们）。
- **不包装 Hear/融合** 到可操作快照（仅预留接口，后置）；不新增语音/听觉工具。
- **不做 UIA 深度/预算/浏览器的通用大改**：P1a 仅透明上报现状（默认 6/上限10/budget500/不标记 depth 截断等沿用；后续调参另行评审）。
- **P2a 不做的 plan 能力（schema 已删，传入 → `E_PROTO`，不静默忽略）**：`repeat.while`；`expect.roi`、`expect.changed`、`expect.title`、`expect.hwnd`；`allowMultiple`；`hover`、`paste` 输入动作；`scene.mode` 非 `auto`；**`screenshot.region` v1 不支持（schema 已删除，传入 → `E_PROTO`）**，plan 内不做窗口/图片相对坐标。**P2a 的能力感知观察路由不做**：`scene.mode:'auto'` 固定沿用现有 `vhcu_scene` 的 UIA+OCR 路径（`maxDepth≤8/limit≤100`，默认 4/40），按实际来源填 source/limitations；后续再议路由。后续若实现延后能力须另改 schema/契约表/测试计数。
- **版本口径**：按用户 2026-12-15 追加，这些优化内容归入 v1.1.4 的优化内容；1.1.4 仍独立收口（不再单列 2.0 发布号）。Phase 0 通过后按 P1a→P1b→P2a 实施；各阶段合计为 1.1.4 优化范围的组成部分，不夹带未评审/未完成阶段进发布物。
- **Phase 0 不改产品代码**（本文件+蓝图/调研文档除外）。

---

## 6. 契约重算表（基线 → P1a → P1b → P2a）

### 6.1 当前基线（2026-12-15 实测/清点）

| 契约项 | 当前值 | 来源/核对方式 |
|---|---:|---|
| MCP 工具数 | **34** | `lib/index.js` 中 `name: 'vhcu_*'` 工具定义；本次提取 34（清单见 §3） |
| HTTP 路由数 | **11** | `lib/index.js` `routes` 数组：`/vhcu/{state,recovery,settings,recording,macros,attachments,approval,events,control,emergency-stop,frame}` |
| daemon OPS 数 | **33** | `contract/lib/contract.js` `OPS`（与 `contract/schema/v1/cmd.json` enum 同步，contract 测试断言） |
| contract ERROR_CODES | **39** | `contract/lib/contract.js` `ERROR_CODES`（与 `vision/vhcu_daemon/protocol.py` 同步） |
| `vhcu_run_actions` step ops | **8** | `click, double_click, right_click, type, key, scroll, drag, wait` |
| `vhcu_run_actions` expect 种类 | **5** | `expect_hwnd, expect_title_contains, expect_text, expect_region, expect_roi` |
| Node 测试 | **309 pass** | 本次 `node --test "contract/test/*.test.mjs" "host/test/*.test.mjs"`：tests 309/pass 309/fail 0（49.0s） |
| Python 测试 | **291 OK** | 最近全套（`VHCU_TAKEOVER_INPUT_IDLE_MS=0` 时 291 OK；默认环境整套有个别 takeover 抖动，单跑 OK） |
| 测试总计 | **600** | 309 + 291 |

### 6.2 目标契约（评审冻结；各阶段完成后必须与代码/测试一致）

| 契约项 | 基线 v1.1.4 | P1a 快照 | P1b UIA 语义 | P2a 最小 plan | 累计变化 |
|---|---:|---:|---:|---:|---:|
| MCP 工具数 | 34 | 34 | **35**（+`vhcu_element_action`） | **36**（+`vhcu_run_plan`） | +2 |
| HTTP 路由数 | 11 | 11 | 11 | 11 | +0（不新增路由） |
| daemon OPS 数 | 33 | 33 | **36**（+`uia.patterns`, `uia.perform`, `uia.value`） | 36 | +3 |
| contract ERROR_CODES | 39 | 39 | 39 | 39 | +0（新错误码为 host-only 10 个，不进线协议） |
| `host/lib/errors.js` **定义数** | 0 | **10**（P1a 一次性导出全部定义） | 10 | 10 | **+10** |
| 新 host 错误码**已使用**（P1a 只用 3） | 0 | 3（`E_SNAPSHOT_STALE/EXPIRED/NOT_FOUND`） | 6（+`E_TARGET_CHANGED`, `E_WINDOW_CHANGED`, `E_ACTION_UNSUPPORTED`） | **10**（+`E_PLAN_CANCELLED`, `E_PLAN_LIMIT`, `E_PLAN_TIMEOUT`, **`E_ELEMENT_AMBIGUOUS`**） | **+10**（§2.1） |
| `vhcu_element_action` 动作数 | — | — | **8**（list_actions, invoke, perform_action, set_value, select, toggle, expand, collapse） | 8 | +8 |
| `vhcu_run_plan` step op 数 | — | — | — | **8**（scene, find, act, get, expect, screenshot, repeat, return） | +8 |
| `vhcu_run_plan` act 动作数 | — | — | — | **16** = 元素 8 + 输入 **8**（click, double_click, right_click, type, key, scroll, drag, wait；无 hover/paste） | +16 |
| `vhcu_run_plan` expect 种类 | — | — | — | **3**（text, value, state；roi/changed/title/hwnd **延后不在 P2a**） | +3 |
| `vhcu_run_plan` repeat | — | — | — | 只支持 `times` 1..20（**while 延后**，传入即 `E_PROTO`） | — |
| `vhcu_run_actions` step ops / expect | 8 / 5 | 8 / 5 | 8 / 5 | 8 / 5（**不变**） | 0 |
| 新增设置项 | — | 3（snapshotTtlMs, snapshotHistoryPerTarget, snapshotMax） | 0 | 4（planMaxSteps, planMaxDurationMs, planMaxIterations, planMaxSnapshots） | +7 |
| Node 测试 | 309 | **321**（+12） | **331**（+8 新文件 +2 contract） | **347**（+16） | +38 |
| Python 测试 | 291 | 291 | **297**（+6） | 297 | +6 |
| 测试总计 | 600 | 612 | 628 | 644 | +44 |
| 新增测试文件 | — | `host/test/observations.test.mjs` | +`host/test/uia-semantics.test.mjs`, +`vision/tests/test_uia_actions.py` | +`host/test/plans.test.mjs` | +4（另有 contract 文件 +2 条） |

**OPS 增加明细（3 个，已冻结命名；rev.2 统一 snake_case、无 allowUnprotected/allowValueRead 模型入参）**：

- `uia.patterns`：请求 `args={hwnd: int>0, element_id: string}`（worker registry 的 element token；**不是**旧 host `el_…`/新 `ref_…`）→ 返回 ack `result={element_id, actions:[{pattern:"Pattern.Action", pattern_name:"Toggle", supported:boolean}, …]}`。`patterns` 永远可查（不依赖 allowUiaValueRead）；host `list_actions` 原样暴露 `actions`。未知 token → worker `E_ELEMENT_NOT_FOUND`；worker 未就绪/COM 失败按既有 `E_UIA_UNAVAILABLE/E_UIA_TIMEOUT/E_UIA_FAILED`。
- `uia.perform`：请求 `args={hwnd:int>0, element_id:string, pattern:string, argument?: JSON}` → 通过 UIA pattern 执行；成功 ack `result={performed:true, pattern, method:"uia.pattern"}`。失败只用既有错误码（`E_UIA_TIMEOUT/E_UIA_FAILED/E_UIA_UNAVAILABLE/E_ELEMENT_NOT_FOUND/E_ELEMENT_STALE/E_PROTO`），**不自动降级到物理点击、不重试**。**无 `allowUnprotected`**（隐私/接管门全在 host；worker 只接受 host 已放行的请求）。host 将“worker 明确 pattern unsupported/不在可用 patterns”映射为 `E_ACTION_UNSUPPORTED`；其余 `E_UIA_*` 原样保留；竞态下 worker 的 `E_ELEMENT_NOT_FOUND/E_ELEMENT_STALE` host 对有效 ref 可映射 `E_SNAPSHOT_STALE`（detail 保留原码）。
- `uia.value`：请求 `args={hwnd:int>0, element_id:string}`（**无 allowValueRead 入参**；仅当 host `settings.allowUiaValueRead===true` 时才向 daemon 发本 OPS；否则 host 直接 `E_DENIED` 或 `verified.attempted:false`）→ 成功 ack `result={readable:boolean, value:string|null, selected:boolean|null, checked:true|false|"mixed"|null, expanded:boolean|null}`。`readable:false` 表示该元素无可用值/状态模式（含密码框，密码**永不读**：value 永远 null 且不读取底层 Value）。worker 不自行检查 allow 设置（host 已控制，settings 默认 false）；不缓存结果、不重试。

**Contract golden（新增）**：`contract/golden/` 增补三个新 OPS 的 golden 样例：`uia.patterns`（cmd + ok ack）、`uia.perform`（ok + error e.g. E_UIA_FAILED）、`uia.value`（ok）；全部 **snake_case** 参数（`hwnd`, `element_id`, `pattern`, `argument`），由 `contract/test/contract.test.mjs` 的追加 2 条测试验证帧 schema（cmd/ack/error）与 golden 一致。

**契约同步清单（实现时必做）**：
1. `lib/index.js`：注册 `vhcu_element_action`（P1b）与 `vhcu_run_plan`（P2a）；工具数从 34→35→36；**不改旧 34 工具名/参数/必填/默认行为**。
2. `contract/lib/contract.js` `OPS` 加 3 项；`contract/schema/v1/cmd.json` 的 op enum 同步加 3 项；`contract/test/contract.test.mjs` 的枚举相等断言自动变 36，并加新 op 契约测试；`vision/vhcu_daemon/cli.py` `_dispatch` 加 `uia.patterns/uia.perform/uia.value` 分支；`uia_worker.py` 加对应方法/AUTO 映射；`protocol.py` 错误码表不改。
3. **新建 `host/lib/errors.js`**：统一导出 §2.1 全部 **10** 个 host-only 错误定义（`code/retryable/message|error/hint`）与集合，`lib/index.js`/`host/lib/plans.js` 从它取用；新增测试验证 10 码唯一/形状完整/不在 contract `ERROR_CODES`（仍 39）中。**不要**把新码加入 contract `ERROR_CODES`（否则 39→49 且 daemon 无此码，违反冻结）。
4. `host/lib/settings.js` 增加 7 个默认项与边界校验（3 个 P1a + 4 个 P2a）；测试计数同步更新。
5. 路由：`routes` 数组保持 11 项不新增；`/vhcu/state` 的 `state.observations`/`inputQueue.current.kind='plan'` 仅为既有响应新增字段。观察类旧工具响应追加顶层 `observation`；旧 `elements[]`/旧 `element_id`/旧 `elementCache` 原样保留。旧测试只允许 §4.5 的 additive 断言兼容调整。
6. 任何偏离（多一个工具/OPS/路由/错误码、测试数量不足）→ 必须更新本表并经评审；**禁止静默漂移**。

---

## 7. 二次评审检查点（rev.2，请评审者确认）

1. **旧缓存/命名空间**：同意 P1a 不迁移旧 `elementCache`、旧 `element_id` 不删；`ref` 为独立新 token；旧观察工具仅顶层追加 `observation`；旧/新 token 混用被拒；没有 `element_id===ref` 方案（§1.1/§1.3/§1.4/§1.7/§3）。
2. **坐标/窗口**：v1 plan 全部 `screen_physical`、不支持 image/window-relative；`windowBounds` 的 x/y/w/h 任一变化（move 或 resize）→ `E_WINDOW_CHANGED`；`screenshot` 用 plan target（可显式 hwnd 但必须一致）；`roi/changed` 延后（schema 已删，传入 E_PROTO）（§1.1/§1.4/§1.5/§2.1）。
3. **plan 语义**：find 多匹配→`E_ELEMENT_AMBIGUOUS`（无 allowMultiple）；select 仅 SelectionItem、ComboBox 显式 expand→重新 scene/find→select；expect 仅 text/value/state 且 `on` 规则明确；`repeat.while` 延后只留 `times`；target 省略首步必须 scene；return 键名/8KiB 预算；act 16 个（元素 8 + 输入 8 与现有 batch 对齐）条件校验写死（§1.5、§4.2、§6.2）。
4. **输入租约/时长**：纯读 plan 不占 slot；含输入 plan 在第一个 mutating/input 步骤前才 acquire + 重新验证；`maxDurationMs` **含排队等待**的墙钟硬上限（默认 30000，2026-12-16 收口修订）；取消/超时释放且不重放；租约等待期间超时须弃权不执行（§1.5）。
5. **allowUiaValueRead/verified**：`patterns` 永远返回；`state` 不默认批量读（`includeState` 默认 false + `allowUiaValueRead` 才填；否则按需 `get`/`uia.value`）；`allowUiaValueRead=false` 时 `get`/`expect.value|state` → `E_DENIED`；T2 验收先开启该设置；`vhcu_element_action.verified` 仅 dispatch 成功且 setting 开时调用一次 `uia.value`，失败不翻转 dispatched、不重试（§1.3/§1.5/§1.7/§4.3）。
6. **daemon OPS/contract**：三 OPS 全 snake_case（`hwnd`, `element_id`, `pattern`, `argument`）；无 `allowUnprotected`，无 `allowValueRead`/`allow_value_read` 模型入参（host 设置控制）；请求/响应/golden 见 §6.2；host 映射 `E_ACTION_UNSUPPORTED`，worker 保留 `E_UIA_*`。
7. **动作前重验证/完整性**：frame/observe 不 supersede scene 但仍须每次用 ref 动作前验证（元素存在、windowBounds move/resize；最终方案 A：纯 UIA pattern 不强制 focusEpoch，输入动作仍强制；失败 `E_SNAPSHOT_STALE`/`E_WINDOW_CHANGED`/`E_FOCUS_LOST` 仅按适用路径）；`complete ⇔ limitations 为空`、`source` 最小项已冻结（§1.3/§1.4/§1.4.1）。
8. **host 错误码/测试口径**：`host/lib/errors.js` **P1a 即导出全部 10 个定义**（含 **`E_ELEMENT_AMBIGUOUS`**；P1a 仅使用 3 个、P1b 6、P2a 10）并测试 10 码唯一/不进 contract `ERROR_CODES`（仍 39）；旧测试 additive 兼容策略 §4.5；延后项已同步 §6.2（expect 7→3、act 18→16、host 错使用 3→6→10、定义 10；Node 347 / Python 297 / 合计 644；plans 16 条按新范围重列）。**focusEpoch 已由用户 2026-12-16 拍板方案 A（最终，§1.4.1）**；P1b 已按此实施并验收。
9. **rev.3 的 6 点**：命名空间残留注释已删；Observation Registry 内部映射（ref→snapshotId/hwnd/workerElementToken/bounds/patterns，不暴露 worker token）已定义；errors.js 定义 10/使用 3→6→10；P2a scene.mode auto=现有 `vhcu_scene` UIA+OCR 路径；`source.minItems`（scene 双不可用例外）、`VhcElement.source` 已删、wait 非 mutating、complete⇔limitations、unknown⇒bounds null、move/resize、8KiB budget 均列为测试硬断言。若还有调整请指出编号。

**二次评审通过后**：按 **P1a 快照 → P1b UIA 语义 → P2a 最小 `vhcu_run_plan`** 实施。按用户追加，优化内容归入 v1.1.4 的优化内容，1.1.4 仍独立收口。
