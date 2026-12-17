# 官方 Computer Use 机制调研与 VHCU 架构“蒸馏”建议


> **历史规划/调研说明（2026-12-17）**：本文写于 P1a/P1b/P2a 实施前，文中“34 个工具 / 37 或 39 错误 / 待实现计划”等是当时调研或规划口径，不是当前运行态。当前基线：**36 工具、11 路由、36 OPS、39 contract 错误、10 host-only 错误**；planMaxDurationMs 默认 30000；screenshot.region v1 不支持；以 README、RELEASE_NOTES 与《VHCU插件能力与机制-20261216.txt》为准。

- 日期：2026-12-15
- 调研对象：DSH Desktop **0.3.0-rc.2** 自带的官方 Computer Use（`cua_run_code` / `cua` 对象），以及 VHCU v1.1.4（commit `536786d`，本地）
- 性质：只读调研，**未改任何产品代码**
- 证据来源：
  - 安装包 `D:\deepseek-harness\resources\app.asar` 内 `dsh/node_modules/@deepseek-ai/`：
    `dsh-computer-use`、`dsh-cua`、`dsh-cua-windows`、`dsh-cua-mcp`（均 0.3.0-rc.2）的 README.zh / src / assets；
  - 解包目录 `resources\app.asar.unpacked\dsh\node_modules\@deepseek-ai\dsh-cua-windows\native\bin\win-x64\dsh-cua-windows.exe`（.NET helper，0.8 MB，带 `CuaProtocol.dll` 等）；
  - VHCU 当前源码与文档：`lib/index.js`、`vision/vhcu_daemon/uia_worker.py`、`docs/browser-uia-research-20261212.md`、`RELEASE_NOTES.md`、`进度-主线开发.md`；
  - 2026-12-15 同一 T1 夹具的实测对比（VHCU 截图路线 vs 官方 CUA；VHCU UIA 路径碰壁；深度探针）。

---

## 0. 结论摘要（先看这十条）

1. **官方不是“更好的截图工具”，而是一套“先语义、后视觉、带授权和治理”的完整平台架构**：视窗对象 + 可访问性树优先 + 原生 helper + 持久程序化执行。
2. 官方 CUA 在 Windows 读取的是 **UI Automation（UIA）**；默认窗口树上限 **2000 节点 / 深度 25**，单次可到 **10000 / 100**。VHCU 是 **默认 6 层、上限 10、node budget 500、只读发现**。
3. 官方把 **应用（CuaApp）与窗口（CuaWindow）做成保留对象**；截图/指针只在 Window 上，**目标永远显式**。VHCU 多数工具依赖“当前前台窗口”，被 DSH island 抢前台时我就踩到。
4. 官方的模型接口是 **`cua_run_code` 的持久 Node 程序**：一个程序里可以循环“读树→操作→再读”，只有 `inspect()` 的东西进上下文；VHCU 是 34 个扁平的 MCP 工具 + 每次动作后强制一次回读，回合数天然高。
5. 官方 UIA **不是只读发现**：`invoke`（默认动作）、`performAction(Pattern.Action)`、`setValue`、`selectText`、`listActions`/`getActionSchema`，并有 `Value/Selection/Toggle/ExpandCollapse` 等状态与值。VHCU 只有“找元素 + Invoke/坐标点击”。
6. 官方有**快照模型**：`snapshotId` 绑定当前 appHandle 的最新树；元素 ID 用 UIA RuntimeId；新读取令旧快照失效；`STALE_SNAPSHOT` 等错误明确；`showDiff` 用 UIA 通知读增量（超阈值退回全树）。
7. 官方把“观测不完整”显式化：`truncated`、`hasUnreadableElements`、`[One child could not be read.]` / `[Child list incomplete.]`。VHCU 到深度上限时**不标记 depth 截断**，这是我误判“Edge 只有壳”的直接原因之一。
8. 官方输入模型分层：后台 PostMessage（不动前台） vs `useSystemInput:true`（SendInput，需授权、需前台、有 quiet-gap 检查）；VHCU 是 hybrid 尝试（UIA/virtual/physical）+ 用户接管守卫。两者都有安全策略，但官方把**打扰等级/何时问用户/系统输入授权**做成了模型可见的规则。
9. 官方有**近似“平台级”治理**：按应用会话/持久授权、撤销即断连、子代理继承/禁止、recent-activity 提醒（“有人动过这些窗口，重新看”）、held inputs 追踪与释放、原生 helper 的 Job/超时/清理确认、`cua/operation-submit|prepare` 事件。VHCU 已有隐私窗口、接管、焦点纪元、回读守卫等同类“好机制”，但缺后半套。
10. **不要也不能照抄**：官方也有限制（后台键盘不支持 UWP、WPF/WinUI 鼠标不支持、滚动只能系统输入、树可能巨大、默认系统输入是关的、依赖 2000 节点树/大量工程）。VHCU 的差异化长板是：**连续视觉/音频时间轴、截图/OCR 兜底、多策略注入、宏、跨应用视觉认知**。蒸馏 = 学它的架构不变式，不是复刻功能清单。

---

## 0.1 用户澄清后的定位（优先读这一节）

用户明确：**Edge 测试不是目的，它只是让我们看出“官方 CUA 与 VHCU 的整体架构差距很大”的信号；重点不是“谁把 Edge 做得更好”，而是“怎么在 VHCU 现有插件上借鉴官方架构做全面优化”。** 因此本报告后续 Phase 0 里把“官方 Edge 可访问性来源 spike”排第一是偏题的——它降级为可选支线（仅在任何方案依赖浏览器 UIA 时才需要）；浏览器页面 UIA 不再作为 VHCU 的主攻方向。

**以 VHCU 现有插件为主线的重排：**

| 序号 | 优化主线（与 Edge 无关） | 借鉴自官方的哪个架构不变式 | VHCU 现有落点 |
|---|---|---|---|
| A | **观察对象化 / 快照模型**：每次观察产出带 id/目标/来源/时间/完整性/限制的 snapshot；元素/坐标/帧/ROI 都绑定 snapshot；新观察可失效旧引用，错误区分 `STALE`/`TRUNCATED`/`UNREADABLE` | `getAccessibilityTree` 快照、`snapshotId`、RuntimeId 绑定、`truncated/hasUnreadableElements`、`STALE_SNAPSHOT` | `state.frameSeq/_pinned_seq`、`frameUrl/url_attachment_id`、`element_id` token cache、`vhcu_observe`/`scene`/`find_elements` 的各自返回格式 → 统一 |
| B | **一次调用内的“感知→动作→校验”循环**：host 端计划/脚本执行器（batch V2 → `vhcu_run_plan`），内部完成 readback/expect/有限分支；只把选中的证据回给模型 | 每 Agent 持久程序 `cua_run_code`、对象保留、仅 `inspect` 入上下文 | `vhcu_run_actions`（1–20 步 + expect）、读回守卫 E_STATE、输入队列、宏执行器 → 扩展；读回守卫从“工具之间”下沉到“计划内部” |
| C | **能力感知的观察路由**：不是 UIA 优先也不是视觉优先；按目标/查询选择 UIA 值状态、OCR、截图 ROI，并告诉模型“用了哪种来源/为何不完整/下一步怎么换路”。视觉/听觉时间轴仍是第一等公民 | 官方“AX 优先，失败可截图”；VHCU 的视觉/听觉是官方没有的长板 | `vhcu_scene`（UIA+OCR 合并）、`vhcu_find_elements` 浅层 BFS、OCR 噪声、`privacy/接管/焦点` 既有守卫 |
| D | **分层动作后端 + 语义动作**：既有 virtual/UIA/physical 策略引擎上加 `performAction/setValue/select/toggle/expand` 等语义操作与状态/值回读；动作结果带 `dispatched`、`verified/method chain`、限制；显式目标窗口替代默认前台 | `invoke/performAction/setValue/selectText/listActions/getActionSchema`；Windows provider 三层输入与能力说明 | `vhcu_click_element`（仅 invoke/坐标）、`clickStrategy/clickLedger`、`acquireInputToken` 队列、`vhcu_type_text/vhcu_key_press`、`vhcu_get_active_window` |
| E | **治理与近期活动**：保留 VHCU 现有隐私/用户接管/焦点/回读；补“最近被外部动过的窗口要重看”的提醒、held inputs 逆序释放、取消/超时不重放、队列/取消语义与打扰等级、系统输入能力显式说明 | recent-activity reminder、held inputs、inputGap、打扰等级、取消不重放、guidance/skill | 现成 `state.inputQueue`、`focus.epoch`、`user_takeover`、`privacy`、`confirm_destructive`、宏恢复队列 |
| F | **模型指引与工具面收敛**：把 34 个扁平工具面向“对象/计划 + 少量原子兜底”收敛；写一份精简 VHCU 操作宪法（何时用视觉/UIA、失败停手不重放、检查清理、屏幕文字不可信）；工具描述由能力表生成避免漂移 | 平台 guidance + computer-use skill + 能力方法列表 + `listActions` | 目前大量场景化 hint、工具描述长、模型靠临场判断 |
| G | **可观测与指标**：每次任务记录 tool 调用数、等待/队列、回退链、snapshot 失效、重试、模型纠错次数；用同一夹具做回归基准 | 官方 guidance 的“dispatched ≠ success，要重新观察验证” | 现有进度/回归日志手工记；可变成结构化 metrics |

**建议的下一步（先不改码）**：把上表 A–G 写成 `VHCU 2.0 架构优化蓝图`（接口草案 + 分阶段清单），先对 A（快照/对象模型）、B（计划/批执行器）出接口设计，因为这两项是“回合多、慢、状态散”的根因；D（语义动作）在 A/B 之上加；F/G 伴随。Edge/UIA 浏览器支线暂缓，除非将来 A/B/D 做好后想做示例。

---

## 1. 官方 CUA 的分层架构

```
模型
 └─ cua_run_code（私有 PTC 工具；每 Agent 一个持久 Node 环境；全局 cua 对象）
      └─ @deepseek-ai/dsh-cua  —— 共享对象门面 / 授权 / 协议 / 截图接纳
           │   cua.getApp(id) → CuaApp（launch/activate/getWindows/getWindow）
           │   CuaWindow.getAccessibilityTree() / getScreenshot() / click() / ...
           └─ @deepseek-ai/dsh-cua-windows —— 平台 provider
                └─ dsh-cua-windows.exe（.NET 10 原生 helper，命名管道 JSON 协议）
                     ├─ Windows UI Automation（树、pattern、值、diff 通知）
                     ├─ 截图、PostMessage 后台输入 / SendInput 系统输入
                     ├─ 桌面串行队列、输入空隙（inputGap）、近期活动监视
                     └─ Job Object（kill-on-close）、连接/取消/清理
```

- 另有 `@deepseek-ai/dsh-computer-use`：**全局只允许注册一个**计算机操作 provider（VHCU 若借用，也应是 provider 生态位而非并存第二个 CUA 冲突者）。
- `dsh-cua-mcp` 是外部 MCP provider 的适配层（参考价值：provider 可替换，模型接口统一）。
- 模型看见的是 **指引文本 + 对象 API**；平台细节由 provider 负责。

**借鉴点**：VHCU 目前是“host 插件 + Python daemon”两层，没有清晰的 provider/能力声明层。建议把“对象/能力/快照/动作”在 VHCU 内部先抽象出来（即使不重构文件），让视觉轨、UIA 轨、输入轨共享同一套标识/状态/错误语义。

---

## 2. 模型接口与上下文经济学（最容易被忽略、但差距最大）

官方：

- `cua_run_code` 执行 TypeScript（持久 REPL；每 Agent 独立 Node 进程；`cua` 全局注入；顶层 await；`inspect(...)` 决定什么回给模型）。程序内可循环/条件分支/批处理，**只在 inspect 时把文本或图片追加到历史**。
- 保留对象（app/window）不进上下文；读取到的整棵树也可以先在程序里过滤再展示。
- 有 `cua.getState()`（原始全量，含 apps/browsers）与可选的 `getAccessibilityTree({showDiff})`。
- 截图返回 `Image`（path/width/height），宿主已完成归一化/缩放，坐标以“最终截图”像素为准。
- 有 `listActions`、`getActionSchema` 让模型按当前控件能力行动，不靠猜。

VHCU：

- 34 个扁平 MCP 工具；一次调用通常一个动作/一次观测；`vhcu_run_actions` 可批 1–20 步但只有基础 op + expect（无分支、无读取后决策）。
- 每个 click/type/key 后强制一次回读（E_STATE），焦点令牌（E_FOCUS_MISMATCH）要求先 click 目标；好处是安全，代价是回合数多（T1 几十次调用）。
- 视觉轨的 `vhcu_get_full_frame`/`get_vision_events` 会把截图/OCR 文本直接给模型；`vhcu_scene` OCR 文本序乱、无用信息多。

**蒸馏**：
1. **做“程序化执行”层**：对 VHCU 暴露一个 `vhcu_run_script`（或 `vhcu_run_plan`）——在 host 内存里持有 `frame/scene/snapshot` 对象，提供 `observe()/snap()/find()/act()/expect()/wait()` 等，模型只 `return/inspect` 选中的证据。即使第一版只支持线性计划+有限循环，也能把“回读→决策→下一步”循环搬进一次工具调用。
2. 若不做到完整脚本：**先做 Batch V2**——`vhcu_run_actions` 支持 UIA 语义动作、基于 AX 文本/值的 expect、步骤级取得上一步结果供简单条件；并允许批内“动作→校验→继续”，不再每步一回读。
3. 回读守卫保留（防乱操作），但从“工具调度层强制”下沉为“脚本/批的内建语义”；对外仍可保留 E_STATE 默认，给高级模式一个明确的“已在校验”通道。

---

## 3. 观察模型：UIA 树、快照、增量、完整性

官方（Windows）：

- 默认 `maxElements 2000 / maxDepth 25`；单次可 1–10000 / 1–100。参数：`maxElements/maxDepth/includeMenus/details/showDiff`。
- **快照**：每次 `getAccessibilityTree()` 使旧快照失效；`snapshotId` 由 appHandle 维护（同 app 的多窗口共享一份当前）；元素操作需要最新 snapshot 的 elementId（Windows：UIA RuntimeId 字符串如 `42/198578/4/5/8/25`）；旧 ID 可能被复用到别的控件。
- **完整性标记**：`truncated`（节点/深度上限）、`hasUnreadableElements`（树中有读不到的节点）；未读到元素显示缩进占位行，不可继续枚举的兄弟以 `[Child list incomplete.]` 结尾；仅根消失才 `STALE_SNAPSHOT`。
- **showDiff**：连续读同一窗口时可只读 UIA 结构/属性/文本通知（默认最多 50 条；同类型+RuntimeId 去重）；超限或通知体太大则自动退回全树并提示 `Diff too large. Showing the current tree instead.`。首次/换窗口/截断/有不可读元素时返回全树。
- 状态/值：由 UIA patterns 提供（Value/SelectionItem/Toggle/ExpandCollapse/Invoke…）；`details` 决定是否带标识/全局 bounds/完整 action names；控件可能漏报变化、只报容器。
- 读失败仍可截图（截图不替换树）。

VHCU：

- `vhcu_find_elements`：Python `uiautomation` 的 `auto.ControlFromHandle(hwnd)` + `GetChildren()` 手工 BFS；默认 depth 6（settings `uiaDefaultDepth`），单次最大 10；worker 默认 budget 500（host 不传）；**不报告 depth 截断**；只读发现（不调用 pattern、默认不读 Value）。
- `vhcu_scene` 默认 depth 4，UIA+OCR 合并；`vhcu_scene`/`find_elements` 无显式窗口时依赖当前前台（可被 DSH island 抢走；`find_elements` 支持显式 `hwnd`，不是所有工具都支持）。
- 视觉轨：mss 1 fps 差分 ROI、帧环 4、`_pinned_seq`、`observe/wait`；OCR 文本序乱；`vhcu_get_full_frame` 附件 URL 5 分钟 vs daemon URL 5 秒；`vhcu_get_vision_events` clone 后只改被附图事件首 ROI。
- 2026-12-12 调研（docs/browser-uia-research-20261212.md）：默认 Edge/Chromium 不向 python-uiautomation 暴露页面控件；仅 `--force-renderer-accessibility` 时页面控件在深度 12/13 出现（当时 VHCU 上限 10）。

**为什么官方 T1 能读到 Edge 页面？**（证据到目前的范围）
- 官方 helper 是 .NET 原生 UIA 客户端；树输出是标准 UIA RuntimeId/patterns。它从 `cua.getApp('MSEdge')` 启动 Edge 后即可读到完整 DOM（同一机器、同一默认 Edge）；**其二进制中未搜到 `force-renderer-accessibility` 字样**，具体是启动参数还是其 UIA 查询方式让 Chromium 启用可访问性尚未坐实。
- VHCU 在默认 Edge 上按 12-12 结论不可见页面控件；本次把 depth 提到 10 仍只见一个**无名、0 尺寸 Edit**、无 ComboBox/姓名（visited=326）→ 不是单纯把默认 6 调大就能解决；还叠加 python-uiautomation 遍历路径、深度上限 10、以及 Chromium 是否启用可访问性。
- 结论：**先做可行性 spike**（见路线图 P0-1），不要直接假设“加深度/换 depth 就行”。

**蒸馏**：
- `truncated` 拆成 `depth_truncated` / `node_budget_truncated`；`hasUnreadableElements`；提示“可增加 max_depth/换更窄查询”。
- 快照 ID：VHCU 已有 element_id token/registry，但没有对外一致性 semantics/失效错误；可引入 `snapshotId` 绑定 + `STALE_SNAPSHOT` 等价码。
- `showDiff` 等价物：VHCU 有像素 diff 事件（`vhcu_get_vision_events`），但 UIA 无 diff；若能读 UIA 通知可做“UI 结构增量”，在树很大时省 token/时间。
- 文档文本读取：官方树的 Document `Value` 直接可读（T2/T1 精确回读）；VHCU 需要时可从 Edit `ValuePattern`/`TextPattern` 取，受 `allow_value_read`/隐私门控制。
- 查询参数能力（includeMenus/details/control_type/name 等）VHCU 已有部分；缺 depth/budget 的透明反馈与自动适配。

---

## 4. 动作模型：语义 pattern、坐标、输入分层

官方 `cua` 对象暴露的动作（来自 protocol.ts / api.ts）：

- 选择/生命周期：`getCapabilities/listApps/findApps/getApp`、`app.launch/activate/show/getWindows/getWindow`、`window.getScreenshot`。
- 观察：`getAccessibilityTree`（app 级 API 存在但 Windows 不支持 app-level；必须 window）。
- 元素语义：`invoke(elementId)`（provider 按已知 pattern 选默认动作，失败不降级重试）、`performAction(elementId, "Pattern.Action", arg)`、`setValue(elementId, value)`、`selectText(elementId, text, {prefix,suffix,selectionType})`、`listActions(elementId)`、`getActionSchema(action)`。
- 指针：`click(element | [x,y], {mouseButton, clickCount 仅左键双击, modifiers ctrl/alt/shift/win(仅click/drag), holdMs})`、`mouseMove(target)`（含 `hoverRoute`/`systemPointerMoved` 结果）、`toggleMouse(button, down/up)`、`scroll({x,y,deltaLinesX/Y ±10})`（只能系统指针）、`drag(from, to, {mouseButton, modifiers})`。
- 键盘：`typeText(text)`（逐 UTF-16 code unit，可能不支持 emoji/换行控制符）、`paste(text, {format:'text'|'html'})`（写系统剪贴板，不恢复）、`pressKey(key, modifiers)`、`sendKeyEvent(key, direction)`。
- 坐标系统：绝对坐标 = **最近返回给该窗口的截图像素**（窗口内原点），或 `relative:true` 千分比 0–999（需要在近期 AX 或截图观察之后）；窗口 resize 使映射失效（`SCREENSHOT_REQUIRED`/`WINDOW_CHANGED`）；移动窗口不改变窗口内坐标。
- 后台 vs 系统：默认窗口消息 PostMessage（不改变前台）；`useSystemInput:true` 通过 SendInput（要求前台、检查 quiet gap；可在会话/配置里禁用，禁用时模型参数都不出现）。后台限制：UWP 键盘不支持、EnableMouseInPointer 的 WPF/UWP/WinUI 鼠标不支持、修饰键组合可能不可靠；Chromium 后台可用。
- `dispatched` 只是分派，不等于成功；要继续观察结果。动作失败不盲目重放/切窗口。
- 三级打扰：`invoke`（UIA 默认动作通常不动前台）< 后台窗口消息/`show` < `app.activate()` < `useSystemInput:true`。

VHCU：

- `vhcu_click_element`：找到元素后只有 invoke / 坐标物理点击；无 Value/Selection/Toggle/Expand；`vhcu_type_text` 有 Unicode/剪贴板兜底，`vhcu_key_press` 有组合键白名单与敏感键确认；`vhcu_mouse_click` 支持 relative-to-image 比例/坐标（基于最近全屏帧），但坐标映射与“窗口截图”不同；没有 `holdMs`/`toggleMouse`/`sendKeyEvent` 公开面。
- 输入策略：`vhcu_mouse_click` 有 virtual/UIA/physical 降级链/点按账本/焦点纪元；宿主有 `acquireInputToken` 串行输入队列（上限 4）、点击后回读、用户接管 idle 守卫；有隐私 blocked 拦截。
- 无 UIA 值/状态回读、无 Document 文本、无 AX 变化通知、无 UIA `setValue`；对 UWP 等后台输入限制未像官方那样在模型指引中说明（但有踩坑）。

**蒸馏**：
- 优先加：`vhcu_uia_set_value`、`vhcu_uia_select_item/perform_action`、`vhcu_uia_toggle/expand`、`vhcu_uia_get_value`（或统一 `vhcu_act_on_element(element_id, action, arg)` + `vhcu_read_elements`）。可先支持常见模式：Value.SetValue、SelectionItem.Select/AddToSelection、Toggle.Toggle、ExpandCollapse.Expand/Collapse、Invoke.Invoke、Window.SetWindowVisualState/Transform.Resize。
- 与 `vhcu_run_actions` 结合：步骤类型加 `uia:{element, action, argument}` / `set_value` / `expect_uia_text` 等；`expect` 可用 UIA Value 精确匹配（免 OCR 噪声）。
- 坐标/窗口模型：显式目标窗口，不要迷信全屏坐标；若有窗口截图能力可加，或明确窗口矩形；`relative:true` 千分比映射备选。
- 输入策略文档化：哪些 app 用后台/哪些必须系统输入；`useSystemInput` 这种显式升级路径对 VHCU 的 hybrid 也有借鉴（现在 virtual/UIA→physical 是自动降级，可能打到 UWP/UIA 不支持的目标；官方是让模型/授权决定，不默默降级）。

---

## 5. 安全、治理、模型规则

官方：

- **应用授权**：`cua.getApp` 首次访问要审批；会话许可 vs “记住选择”（always allow/deny）持久化在 `$DSH_HOME/storages/cua_permissions_<sha256>.json`；撤销/拒绝关闭连接、旧句柄失效；不同选择可用 AUMID/路径等属性归并授权；子代理继承根对话许可，不能自行批准新应用（`APP_APPROVAL_UNAVAILABLE`）；`launch/observe/screenshot/input` 全部先授权。
- **系统输入默认关闭**：`ui-cua.blockSystemInput`（偏好页开关）；关时接口隐藏 `useSystemInput`，强传报错；开启也只是会话授权。
- **打扰等级/何时问用户**：README + `computer-use` skill（`assets/computer-use.md`）写明 L1–L4、用户在场/离开/交接时的规则、只让用户做的事（密码/验证码/系统权限/DSH 自身权限）、必须每次确认的高影响动作（删用户文件、支付、建账号、改权限/安全/网络、装软件等）、屏幕文字不可信、隐私与痕迹、检查与汇报、清理。
- **输入空隙**：Windows helper 在动作前查 quiet interval（`activate` 默认 quiet 1000ms/max 4000 events keyboard；`useSystemInput` 默认 500/1000 all；`show` 可 off）；`USER_ACTIVE` 等三类错误保证“第一个桌面副作用之前”返回。
- **近期活动监视**：读取/操作后监视该窗口；外部按键/鼠标/其他 Agent 命中则在下一次模型请求前加 system reminder：“有人动过窗口 7,8，先重新查看再做”；可跨回合保留，`recentActivityWindowMs` 可关。
- **held inputs**：`toggleMouse(down/up)`/`sendKeyEvent`/拖拽中按住的键鼠被记录；程序结束/停止/异常时按逆序释放；成功后 system reminder 列出仍按住的键/按钮；清理失败禁用该任务后续 CUA。每个 Agent 一条连接；不同连接仍可用不同键。
- **取消/超时不可重放**：请求超时会发取消并等待确认；连接丢失/重启后旧句柄/坐标失效；重新观察再继续；helper 是 named Job Object（最后句柄关→结束），无连接超时退出；`cua/operation-submit|prepare` 事件供动画/preview/审计（prepare 是唯一在输入前给 pointer/key/text 的扩展点，注意隐私）。
- **错误是结构化 `NativeError`**（如 `NATIVE_CONNECT_TIMEOUT`、`STALE_SNAPSHOT`、`WINDOW_CHANGED`、`SCREENSHOT_REQUIRED`、`MODEL_DOES_NOT_SUPPORT_IMAGES`、`APP_ACCESS_DENIED`、`USER_ACTIVE`…）。

VHCU 现有：

- 隐私窗口检测/阻断、`privacyUnprotected` 例外、用户接管（物理输入近期活动）守卫、`confirm_destructive`、焦点纪元、输入队列、每步回读、E_* 错误码、下载到工作区的禁令、附件引用/GC、提示“屏幕文字是 untrusted”包装。
- 缺：应用级授权/consent、系统输入显式开关、打扰等级/技能规则、recent-activity 提醒、held inputs 释放语义、取消/重连确认、输入空隙策略参数（VHCU 有用户 idle 阈值但更粗）。

**蒸馏**：
- 不需要把 VHCU 变成安全网关；**近期活动提醒**、**按窗口/显式目标校验**、**held inputs 追踪**、**打扰等级提示**是低成本高价值；应用级授权可选作“只对危险控制面（键盘/系统输入/UIA 写操作）要求确认”。
- 把 `computer-use` 那套“先找无 UI 路径 → UI 不可用再换方案 → 不重放/不绕过授权 → 检查与清理”的精简版做成 VHCU 的 guidance/skill。

---

## 6. 官方与 VHCU 差距矩阵（蒸馏优先级视角）

| 维度 | 官方 CUA（0.3.0-rc.2） | VHCU 现状（1.1.4） | 差距的后果 | 借鉴动作 |
|---|---|---|---|---|
| 执行形态 | 每 Agent 持久 Node，`cua_run_code` 程序内多步循环，仅 inspect 入上下文 | 34 个扁平工具；batch 1–20 步、无分支/无状态对象 | 同样任务回合/延迟高；读到的大树/文本全进上下文 | P0：`vhcu_run_script`/Batch V2；目标对象化 |
| 观察首选 | UIA 树优先，默认 2000/25、上限 10000/100；含值/状态/Document 文本 | 视觉优先（mss+OCR+ROI）；UIA 默认 6/500 只读发现 | 网页/原生表单慢且靠 OCR 噪声；UIA 可用时浪费 | P0：UIA 能力对齐（先 spike）；P1：视觉仍保留作 fallback |
| 观察完整性 | snapshotId、RuntimeId、truncated、hasUnreadableElements、未读到占位、showDiff | 无 snapshot 公开语义；不报深度截断；无可读值；无 diff | 误判“只有壳”；陈旧元素风险；大场景效率低 | P0：快照/截断/不可读；P1：showDiff、状态值读取 |
| 动作 | invoke/performAction/setValue/selectText/click/type/pressKey/sendKeyEvent/toggleMouse/drag/scroll… | click_element 仅 invoke/坐标；click/type/key/drag/scroll；无 setValue/selection/toggle/expand；无 holdMs/toggleMouse | UIA 控件要绕键盘/坐标，慢且易错 | P0：常见 pattern 动作 + 回读状态；P1：批内组合 |
| 坐标/目标 | 显式 App/Window 对象；窗口截图坐标/千分比；resize 失效校验；移动不失效 | 多数依赖当前前台；全屏/图片相对坐标；可传 hwnd 只部分工具 | 前台被抢即查错窗（实测 island）；多窗口混乱 | P0：统一显式 hwnd/窗口对象参数与错误 |
| 输入分层 | 后台（PostMessage）默认 / 系统输入需授权且前台；inputGap；能力在拒绝前就告知 | virtual/UIA→physical 自动混合；焦点令牌；用户 idle 阈值；无显式开关/输入空隙 | 可能在 UWP/受限目标上自动打空；模型不知道为何失败；安全语义不透明 | P1：显式输入方式/能力提示；采用输入空隙/近期活动想法 |
| 安全/治理 | 应用授权（会话/持久）、撤销断连、子代理、系统输入开关、打扰等级、skill 规则、recent-activity、held inputs、cancel/清理 | 隐私窗口、用户接管、confirm_destructive、焦点/回读守卫、附件 GC、隐私文档 | 已有较强安全；缺应用级、提醒与系统输入治理；但有自身强项 | P1：近期活动提醒+held inputs+guidance；P2：应用授权（可选） |
| 错误/健壮 | 结构化错误码、取消确认、超时、STALE/WINDOW_CHANGED 等 | 有 E_*、focus epoch、回读守卫、supervisor/daemon 重启；错误语义分散 | 可诊断性/自动恢复差异 | P1：统一错误/快照失效语义；部分已可映射 |
| 模型指引 | 极详细 README + 平台 guidance + 可选 skill（13k 字符规则） | README + 工具描述 + 分场景提示/宏提示；无独立 skill | 模型在“先 UIA 还是视觉、何时问、失败怎么办”上靠临场判断 | P1：写一份 VHCU 的“操作宪法”skill/guidance（精简） |

---

## 7. “先做哪些”路线图（建议，待用户确认再改代码）

### Phase 0 — 先验证，不动产品（1–2 天）
1. **官方 Edge 可访问性来源 spike**：用官方 `cua.getApp('MSEdge')` 启动后立刻 `Get-CimInstance Win32_Process` 看 Edge 命令行是否带 accessibility 参数；并试不带参数的手动启动 Edge，再看官方 `getAccessibilityTree` 是否仍有 DOM（区分“官方启动方式” vs “官方 helper 查询触发”）。这决定 VHCU 是否值得做浏览器 UIA。
2. **VHCU raw UIA spike**：不改 worker，写一个 Python/COM 小脚本对同一 Edge（手动启动 vs `--force-renderer-accessibility`）分别用原生 `IUIAutomation::FindAll(TreeScope_Descendants)`/RAW 遍历，对照 python-uiautomation `GetChildren()` 的结果/深度/耗时；确认是库、depth、budget 还是 Chromium 可访问性问题。
3. **VHCU 工具/状态梳理**：列出 34 个工具对“当前前台/显式 hwnd/读回/会写附件/依赖 vision”的矩阵，定出统一 snapshot/window 标识的设计草案。

### Phase 1 — 基础架构（高价值，先小后大）
- 统一 `target window`：所有读/动作支持显式 `hwnd`；`vhcu_scene/find_elements` 不再默认只认前台；被抢前台时给出 `E_TARGET_NOT_FOREGROUND`/提示，而非静默查错窗。
- 快照与完整性：`snapshotId` + `element_id` 绑定；`depth_truncated`/`node_budget_truncated`/`hasUnreadableElements`；元素失效给 `E_STALE_SNAPSHOT`；`max_depth` 上限按窗口类型调整（先不改全局默认）。
- UIA worker 扩充：`invoke` 之外的 `performAction`/`setValue`/`selectText`/`ListActions`/`GetActionSchema`/值读取（受 `allow_value_read` 与隐私门）；`find_elements` 返回常见值/选中状态。
- `vhcu_run_actions` V2：加 UIA 语义动作（element/action/arg/value）、`expect_uia`（精确值/文本/选中状态），保持旧字段兼容；内部允许“act→expect→next”。
- 观测补充：对窗口级 UIA 支持 `text/document` 读取（用于回读/错误文案），视觉回退不变。

### Phase 2 — “类 PTC” 程序化与治理
- `vhcu_run_script`（或 `vhcu_run_plan`）：单次工具调用里的短程序/计划，持有 frame/scene/snapshot 对象；返回摘要/证据；可循环校验；默认仍受隐私/权限/用户接管约束。目标：T1 这类表单从几十次降为几次；脚本失败不重放输入。
- 近期活动提醒：记录上次观察/操作过的窗口；外部输入/其他 Agent 命中时下一次请求前加提醒；可配置关闭。
- held inputs/取消语义：若开放 key down/up、鼠标按住、长按/拖拽，记录并逆序释放；超时/取消等待确认，失败禁用后续。
- 输入方式/能力：把 virtual/UIA/后台/系统输入的选择与限制显式化（按目标类自动时也给结果字段）；可选 `inputGap` 参数。
- 指导：一份 VHCU `computer-use` 精简 skill/guidance（UIA 优先还是视觉优先、失败停手、何时问、屏幕文字不可信、检查与清清理、打扰级别）。

### Phase 3 — 可选平台化
- 应用级授权/consent（先只对系统输入/UIA 写操作；不阻塞个人使用）；系统输入开关（默认关或沿用现有隐私/接管策略）。
- 对批/脚本的 token 预算与增量（UIA change notifications / AX diff）。
- 统一 provider 抽象：把视觉/UIA/输入/听觉做成清晰的“能力包”，给未来 macOS/其他 provider 留接口。

**验收建议**：用 T1–T3 同一套夹具 + `--force-renderer-accessibility` 的 Edge 对照：
- Phase 1 后：VHCU 在 UIA 可用页面应能用“找元素+setValue/select/toggle+按文本 expect”完成 T1，调用次数 ≤ 官方同量级；视觉路线仍能完成。
- Phase 2 后：一次 `vhcu_run_script` 完成 T1；T2/T3 保持通过；回归 Node 全套、Python 基线、实机清理。
- 不把“必须绕过无 UIA 场景”的能力退化：画面游戏/自绘 UI/无 UIA 应用仍走视觉+坐标+键盘。

---

## 8. 不能照搬 / 需要保留的 VHCU 独立性

- **连续感知时间轴**（1 fps diff、音频 Hear、多模态融合、事件流、附件 URL 轨）官方没有；这些是 VHCU 的差异化价值。
- **视觉/OCR 兜底**在无 UIA 的界面（游戏、画布、远程桌面、部分自绘应用）上是官方 CUA 无法覆盖的。
- **多策略注入账本 + 点击可信度确认 + 用户接管守卫**是官方没有完全对等物的。
- **宏**（录制/回放/参数化/断点恢复/推荐）是 VHCU 特色；可借鉴官方的“对象+程序”模型来做更可靠的宏。
- 官方文档本身也列了限制：UWP 后台键盘不支持、WPF/WinUI 鼠标不支持、scroll 仅系统、后台修饰键不可靠、树可能巨大/有不可读节点、系统输入默认关。这些告诉我们不要把重心全压在 UIA 上。

---

## 9. 一句话给决策

官方强在**“语义优先 + 对象/快照/程序化 + 完整的授权与失效治理”**；VHCU 强在**“视觉/听觉连续感知 + 多策略注入 + 宏”**。蒸馏的核心不是加几个 UIA 工具，而是把 VHCU 从“单次调用的工具集”升级成**带对象与快照、有完整性与失效语义、支持批内/脚本内闭环验证、带近期活动/输入治理的可组合架构**；先用两个 spike 验证“官方如何让 Edge 可访问”和“VHCU 原生 UIA 到底能做到哪”，再按 Phase 1→2 小步落地，避免大重构翻车。
