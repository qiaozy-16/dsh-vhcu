"""Generate the 100-task real-UI matrix (5 apps x 20).

The matrix is intentionally stable JSONL so a run can be recorded and rescored
without depending on the app versions. Tasks are low-risk UI actions; a task
with mode=click must be verified by observing the expected result, not by
assuming the click landed.

Usage:
    py -3 bench/perception/make_ui_tasks.py
"""

from __future__ import annotations

import json
from pathlib import Path

APPS = {
    "DSH": [
        ("locate", "新会话", "在 DSH 侧栏找到“新会话”入口", "目标元素可见且可点击", []),
        ("locate", "插件市场", "在 DSH 侧栏找到“插件市场”", "目标元素可见且可点击", []),
        ("read", "修复附件清理导致 API 断连", "读取当前会话标题", "标题文本出现在 OCR/场景中", []),
        ("locate", "正在调用工具", "找到当前会话的“正在调用工具”区块", "区块可见（折叠时可不显示工具名）", []),
        ("click", "新会话", "点击“新会话”", "出现新会话空状态", []),
        ("locate", "上下文", "找到“上下文”标签", "标签可见", ["small_control"]),
        ("read", "正在分析请求", "读取助手当前状态文本", "状态文本出现在 OCR 中", ["dense_ocr"]),
        ("locate", "发送按钮（向上箭头）", "用视觉找到消息发送按钮（蓝色圆形向上箭头）", "按钮可见且可点击", ["small_control", "visual"]),
        ("locate", "设置", "打开 DSH 设置入口", "设置面板或菜单可见", []),
        ("read", "3 个子智能体", "读取当前子智能体统计", "统计文本出现在 OCR 中", ["dense_ocr"]),
        ("click", "插件市场", "点击“插件市场”", "打开插件市场页面", []),
        ("locate", "停止按钮（白色圆角方块）", "用视觉找到当前运行的停止按钮（白色圆角方块）", "按钮可见", ["small_control", "visual"]),
        ("read", "DeepSeek-V4.1-Flash", "读取当前模型名", "模型名出现在 OCR 中", ["dense_ocr"]),
        ("locate", "工作区", "找到“工作区”入口", "入口可见", []),
        ("click", "上下文", "点击“上下文”标签", "上下文面板切换到前台", ["small_control"]),
        ("read", "1 个后台任务", "读取后台任务计数", "计数文本出现在 OCR 中", []),
        ("locate", "完全权限", "在底部状态栏找到“完全权限”入口", "入口可见", ["small_control"]),
        ("click", "发送按钮（向上箭头）", "在输入框输入“测试”并点击蓝色向上箭头发送", "消息出现在会话中", ["visual"]),
        ("read", "当前会话", "读取侧栏当前选中项", "选中项文本出现在 OCR 中", []),
        ("locate", "Remote", "在底部状态栏找到“Remote”状态", "状态可见", ["small_control"]),
    ],
    "Edge": [
        ("locate", "搜索或输入 Web 地址", "找到 Edge 地址栏", "地址栏可见", ["small_control"]),
        ("locate", "新建标签页", "找到新建标签页按钮", "按钮可见", ["small_control"]),
        ("locate", "收藏夹按钮（星形图标）", "用视觉找到工具栏收藏夹图标（无文字）", "图标可见", ["small_control", "visual"]),
        ("locate", "历史记录", "打开历史记录菜单", "菜单可见", []),
        ("click", "新建标签页", "点击新建标签页", "出现新的标签页", []),
        ("read", "下载", "打开主菜单读取“下载”菜单项", "文字出现在 OCR 中", ["small_control"]),
        ("locate", "扩展", "打开扩展菜单", "扩展菜单可见", []),
        ("locate", "设置及其他 (Alt+F)", "打开浏览器主菜单", "菜单可见", ["small_control"]),
        ("read", "示例页面", "用区域 OCR 读取活动标签标题（12px 小字）", "标题出现在 OCR 中", ["dense_ocr"]),
        ("locate", "刷新", "找到刷新按钮", "按钮可见", ["small_control"]),
        ("click", "历史记录", "点击历史记录", "历史面板出现", []),
        ("locate", "返回", "找到返回按钮（可能禁用）", "按钮可见", ["small_control"]),
        ("read", "搜索", "读取页面内搜索框提示", "提示文字出现在 OCR 中", []),
        ("locate", "前进", "找到前进按钮（可能禁用）", "按钮可见", ["small_control"]),
        ("click", "设置及更多", "点击主菜单", "主菜单展开", []),
        ("read", "收藏夹栏", "打开收藏夹/收藏夹栏读取“收藏夹栏”文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("locate", "标签页关闭按钮（悬停图标）", "用视觉找到活动标签页关闭按钮（仅悬停显示）", "图标可见", ["small_control", "visual"]),
        ("click", "收藏夹", "点击收藏夹", "收藏夹面板出现", []),
        ("read", "登录", "读取页面登录入口文本", "登录文本出现在 OCR 中", []),
        ("locate", "翻译", "找到页面翻译入口", "翻译入口可见", ["small_control"]),
    ],
    "Explorer": [
        ("locate", "此电脑", "在导航窗格找到“此电脑”", "目标可见", []),
        ("locate", "下载", "找到“下载”文件夹", "目标可见", ["small_control"]),
        ("read", "文档", "读取导航窗格“文档”文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("locate", "桌面", "找到“桌面”文件夹", "目标可见", ["small_control"]),
        ("click", "此电脑", "点击“此电脑”", "右侧显示磁盘列表", []),
        ("read", "图片", "读取“图片”文件夹文本", "文本出现在 OCR 中", []),
        ("locate", "搜索", "找到文件搜索框", "搜索框可见", ["small_control"]),
        ("locate", "查看", "打开“查看”菜单", "菜单可见", []),
        ("read", "音乐", "读取“音乐”文件夹文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("click", "下载", "点击“下载”文件夹", "右侧显示下载目录内容", []),
        ("locate", "排序", "打开排序菜单", "菜单可见", ["small_control"]),
        ("read", "视频", "读取“视频”文件夹文本", "文本出现在 OCR 中", []),
        ("locate", "新建", "找到新建按钮", "按钮可见", ["small_control"]),
        ("locate", "复制", "找到复制按钮", "按钮可见", ["small_control"]),
        ("click", "搜索", "在搜索框输入“readme”", "搜索结果出现", []),
        ("read", "地址栏", "读取当前路径文本", "路径出现在 OCR 中", ["dense_ocr"]),
        ("locate", "粘贴", "找到粘贴按钮", "按钮可见", ["small_control"]),
        ("click", "查看", "点击“查看”菜单", "菜单展开", []),
        ("read", "修改日期", "读取文件列表表头", "表头出现在 OCR 中", ["dense_ocr"]),
        ("locate", "属性", "找到属性入口", "入口可见", []),
    ],
    "Notepad": [
        ("locate", "文件", "找到记事本“文件”菜单", "菜单可见", []),
        ("locate", "编辑", "找到“编辑”菜单", "菜单可见", []),
        ("read", "清除格式设置", "读取工具栏“清除格式设置”文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("locate", "查看", "找到“查看”菜单", "菜单可见", []),
        ("click", "文件", "点击“文件”菜单", "下拉菜单展开", []),
        ("read", "自动换行", "打开“查看”菜单读取“自动换行”文本", "文本出现在 OCR 中", []),
        ("locate", "新建标签页", "在“文件”菜单找到“新建标签页”菜单项", "菜单项可见", ["small_control"]),
        ("locate", "打开", "找到“打开”菜单项", "菜单项可见", ["small_control"]),
        ("read", "保存", "读取“保存”菜单项文本", "文本出现在 OCR 中", []),
        ("click", "编辑", "点击“编辑”菜单", "下拉菜单展开", []),
        ("locate", "另存为", "找到“另存为”菜单项", "菜单项可见", []),
        ("read", "页面设置", "读取“页面设置”文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("locate", "打印", "找到“打印”菜单项", "菜单项可见", ["small_control"]),
        ("locate", "撤消", "在“编辑”菜单找到“撤消”菜单项（Win11 拼写）", "菜单项可见", ["small_control"]),
        ("click", "查看", "点击“查看”菜单", "下拉菜单展开", []),
        ("read", "剪切", "读取“剪切”菜单项文本", "文本出现在 OCR 中", []),
        ("locate", "复制", "找到“复制”菜单项", "菜单项可见", ["small_control"]),
        ("read", "查找", "读取“查找”菜单项文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("click", "文件", "点击“文件”后按 Esc 关闭", "菜单可打开和关闭", []),
        ("locate", "全选", "找到“全选”菜单项", "菜单项可见", ["small_control"]),
    ],
    "Settings": [
        ("locate", "系统", "在设置首页找到“系统”", "目标可见", []),
        ("locate", "蓝牙和其他设备", "找到“蓝牙和其他设备”", "目标可见", []),
        ("read", "网络和 Internet", "读取“网络和 Internet”文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("locate", "个性化", "找到“个性化”", "目标可见", []),
        ("click", "系统", "点击“系统”", "进入系统设置页", []),
        ("read", "应用", "读取“应用”文本", "文本出现在 OCR 中", []),
        ("locate", "账户", "找到“账户”", "目标可见", ["small_control"]),
        ("locate", "时间和语言", "找到“时间和语言”", "目标可见", []),
        ("read", "游戏", "读取“游戏”文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("click", "蓝牙和其他设备", "点击“蓝牙和其他设备”", "进入蓝牙设置页", []),
        ("locate", "辅助功能", "找到“辅助功能”", "目标可见", []),
        ("read", "隐私和安全性", "读取“隐私和安全性”文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("locate", "更新和安全", "找到“更新和安全”", "目标可见", ["small_control"]),
        ("locate", "搜索设置", "找到设置搜索框", "搜索框可见", ["small_control"]),
        ("click", "个性化", "点击“个性化”", "进入个性化设置页", []),
        ("read", "显示", "读取“显示”设置文本", "文本出现在 OCR 中", []),
        ("locate", "声音", "找到“声音”设置", "目标可见", ["small_control"]),
        ("read", "通知", "读取“通知”设置文本", "文本出现在 OCR 中", ["dense_ocr"]),
        ("click", "账户", "点击“账户”", "进入账户设置页", []),
        ("locate", "关于", "找到“关于”入口", "入口可见", []),
    ],
}


def main() -> None:
    out = Path(__file__).with_name("ui_tasks.jsonl")
    rows = []
    for app, tasks in APPS.items():
        for index, (mode, target, instruction, expected, tags) in enumerate(tasks, 1):
            tags = list(tags)
            if mode == "read" and "dense_ocr" not in tags:
                tags.append("dense_ocr")
            row = {
                "id": f"{app.lower()}-{index:02d}",
                "app": app,
                "mode": mode,
                "instruction": instruction,
                "target": target,
                "expected": expected,
                "tags": tags,
                "risk": "low",
            }
            if app == "Edge" and target == "示例页面":
                # The 12 px tab title is unreadable in a full-screen OCR pass;
                # a tight crop is the intended VHCU workflow for this task.
                row["region"] = {"x": 900, "y": 50, "w": 170, "h": 30}
                # 1920 reads 示例顶面; 2880 is required for this 12px tab title.
                row["ocr_max_width"] = 2880
            rows.append(row)
    out.write_text("\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n", encoding="utf-8")
    print(f"wrote {len(rows)} tasks to {out}")


if __name__ == "__main__":
    main()
