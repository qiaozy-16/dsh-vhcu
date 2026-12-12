# 浏览器/Electron UIA 可行性调研（2026-12-12）

## 目的

在实现 `浏览器/Electron UIA fail-fast` 前，先判断页面级 UIA 是否真的可用：

- 默认 Edge / Chromium 是否暴露页面控件；
- 强制开启 Chromium accessibility 后是否暴露；
- DSH 这个 Electron 应用是否暴露页面控件；
- 现有 VHCU UIA 深度上限是否把页面控件截掉。

## 环境

- Windows 11
- Microsoft Edge `158.0.4370.61`
- `uiautomation` `2.0.29`
- 测试页：`C:\Users\mate\AppData\Local\Temp\vhcu-uia-test.html`
  - `Email address` 输入框
  - `I agree` 复选框
  - `Run Test` 按钮
  - `Example link` 链接
  - `Body text` 文本域

## 结果

### 1. 默认 Edge：页面控件不可见

- `/vhcu/find_elements` 在默认 Edge 窗口查找
  `Run Test` / `Email address`：0 个匹配。
- 直接遍历 UIA 树（`uiautomation`）也只看到浏览器外壳：
  - 地址栏、标签栏、收藏夹、最小化/最大化/关闭
  - `DocumentControl` 名字是页面标题，但子树只有空 `Pane`。
- 结论：默认 Chromium/Edge 不向 UIA 暴露页面控件。

### 2. 强制 accessibility 的 Edge：页面控件可见

用独立 profile 启动：

```text
msedge.exe --force-renderer-accessibility \
  --user-data-dir=...\vhcu-edge-uia-profile \
  file:///.../vhcu-uia-test.html
```

同一个测试页：

- `Run Test` 在**深度 12** 出现，是 `ButtonControl`；
- `Email address` 在深度 12/13 出现，是 `EditControl` / `TextControl`；
- `I agree`、`Example link`、`Body text` 也可遍历；
- `EditControl.GetValuePattern().SetValue(...)` 成功；
- `ButtonControl.GetInvokePattern().Invoke()` 成功。

结论：**技术上 UIA 能读写 Chromium 页面，但前提是 accessibility 被打开**。
默认浏览器不打开；VHCU 不能替用户启动浏览器或强制加 flag。

### 3. Electron（DSH）：页面控件不可见

- DSH 主窗口 `hwnd=722292`：
  - UIA 树约 18 个节点；
  - `DocumentControl` 的 `RootWebArea` 没有子节点；
  - 查找 `新会话` / `发送`：0 个匹配。
- 结论：默认 Electron 只暴露外壳，页面内容不可依赖 UIA。

### 4. 现有深度上限是次要问题，不是根因

- VHCU 的 `max_depth` 上限当时是 10；
- accessibility 打开时，页面控件在深度 12，确实会被截掉；
- 但默认 Edge 即使把深度放到 14 也找不到页面控件。
- 因此不能只靠“加大深度”解决默认浏览器问题。

## 结论

**页面级 UIA 在默认 Edge/Chromium/Electron 上不可行，跳过通用页面 UIA 适配。**

不做：

- 不把浏览器/Electron 页面控件当作可靠 UIA 契约；
- 不为了页面 UIA 强制用户浏览器加 `--force-renderer-accessibility`；
- 不基于“UIA 空结果”推断页面没有控件。

保留：

- 浏览器外壳 UIA（地址栏、标签页、前进/后退、窗口按钮）仍可用；
- 页面内容优先走 OCR / 坐标 / 键盘；
- 对 accessibility 已打开的环境，未来可选支持更深 UIA，但不作为 v1.1.3 主线。

## 对 backlog 的影响

`浏览器/Electron UIA fail-fast` 的“页面 UIA 适配”部分暂缓；真正要做的只是
**在工具提示中明确：页面内容 UIA 不可依赖，优先 OCR/键盘**，不再投入页面 UIA 探测。

## 2026-12-12 follow-up: model-facing hint

Per user guidance, do not hard-lock UIA. `vhcu_find_elements` and `vhcu_scene`
now say in their tool descriptions that browsers/Electron normally expose only
the shell; when page controls are missing, use OCR (`vhcu_scene` with
`ocr_region`), full-frame coordinates, or keyboard input instead of widening
depth or retrying UIA.
