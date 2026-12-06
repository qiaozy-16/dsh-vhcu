"""VHCU OCR benchmark: 100 generated UI-like text cases.

This is a component benchmark, not a full computer-use score. It measures the
Windows OCR bridge against known strings across the sizes/contrasts/scripts that
VHCU meets on a desktop. UI element grounding is measured separately once a
real app matrix is recorded.

Usage:
    py -3 bench/perception/bench_ocr.py --limit 10
    py -3 bench/perception/bench_ocr.py --out bench/perception/out/ocr.json
"""

from __future__ import annotations

import argparse
import io
import json
import random
import sys
import time
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path
from typing import List

try:
    from PIL import Image, ImageDraw, ImageFont
except Exception as error:  # noqa: BLE001
    raise SystemExit("Pillow is required for the benchmark: py -3 -m pip install pillow") from error

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "vision"))

from vhcu_daemon.ocr import normalize_text, ocr_png  # noqa: E402

FONTS = [
    Path("C:/Windows/Fonts/msyh.ttc"),
    Path("C:/Windows/Fonts/simhei.ttf"),
    Path("C:/Windows/Fonts/segoeui.ttf"),
]

TEXTS = [
    "导出完成",
    "保存更改",
    "取消",
    "文件已存在，是否覆盖",
    "正在上传 3 个文件",
    "设置 > 外观 > 主题",
    "用户名",
    "密码",
    "登录",
    "搜索项目",
    "Save As",
    "Export complete",
    "Delete 3 items?",
    "Connection failed",
    "Retry",
    "Version 1.1.3",
    "Show in folder",
    "Copy link",
    "Rename",
    "Properties",
    "下载完成 100%",
    "更新可用",
    "重启以应用更改",
    "网络连接已断开",
    "选择文件夹",
    "未保存的更改",
    "确认删除",
    "打开方式",
    "最近使用",
    "回收站",
]


@dataclass
class Case:
    case_id: str
    category: str
    text: str
    path: Path


def _font(size: int) -> ImageFont.FreeTypeFont:
    for path in FONTS:
        if path.exists():
            return ImageFont.truetype(str(path), size=size)
    return ImageFont.load_default()


def _make_cases(out_dir: Path, limit: int) -> List[Case]:
    out_dir.mkdir(parents=True, exist_ok=True)
    cases: List[Case] = []
    rng = random.Random(20261206)
    for index in range(100):
        text = TEXTS[index % len(TEXTS)]
        size = (12, 14, 16, 18, 20, 24, 28)[index % 7]
        dark = index % 3 == 0
        width = rng.choice((720, 900, 1100))
        height = rng.choice((120, 160, 200))
        image = Image.new("RGB", (width, height), (24, 24, 28) if dark else (250, 250, 250))
        draw = ImageDraw.Draw(image)
        font = _font(size)
        color = (240, 240, 240) if dark else (20, 20, 20)
        # A short secondary line makes the image closer to a real panel.
        second = TEXTS[(index + 7) % len(TEXTS)]
        draw.text((24, 24), text, font=font, fill=color)
        draw.text((24, 24 + size + 10), second, font=_font(max(10, size - 4)), fill=color)
        name = f"case-{index:03d}.png"
        path = out_dir / name
        image.save(path)
        cases.append(Case(f"ocr-{index:03d}", "ui-text", f"{text}\n{second}", path))
        if len(cases) >= limit:
            break
    return cases


def _score(expected: str, actual: str) -> float:
    a = normalize_text(expected).replace("\n", " ")
    b = normalize_text(actual).replace("\n", " ")
    if not a and not b:
        return 1.0
    return SequenceMatcher(None, a, b).ratio()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=100)
    parser.add_argument("--out", type=Path, default=ROOT / "bench" / "perception" / "out" / "ocr.json")
    parser.add_argument("--keep-images", action="store_true")
    parser.add_argument("--scale", type=float, default=2.0, help="upscale before OCR; default 2x")
    args = parser.parse_args()
    limit = max(1, min(100, int(args.limit)))
    image_dir = args.out.parent / "images"
    cases = _make_cases(image_dir, limit)
    results = []
    started = time.perf_counter()
    for case in cases:
        try:
            image = Image.open(case.path)
            scale = max(1.0, min(4.0, float(args.scale)))
            if scale > 1.0:
                image = image.resize(
                    (max(1, int(image.width * scale)), max(1, int(image.height * scale))),
                    Image.Resampling.LANCZOS,
                )
            buffer = io.BytesIO()
            image.save(buffer, format="PNG")
            payload = ocr_png(
                buffer.getvalue(), timeout_ms=15000,
                scale_x=1.0 / scale, scale_y=1.0 / scale,
            )
            actual = payload.get("text") or ""
            similarity = _score(case.text, actual)
            results.append({
                "case_id": case.case_id,
                "category": case.category,
                "expected": case.text,
                "actual": actual,
                "similarity": round(similarity, 4),
                "pass": similarity >= 0.9,
                "ocr_ms": payload.get("ocr_ms") if isinstance(payload, dict) else None,
            })
        except Exception as error:  # noqa: BLE001
            results.append({
                "case_id": case.case_id,
                "category": case.category,
                "expected": case.text,
                "actual": "",
                "similarity": 0.0,
                "pass": False,
                "error": str(error),
            })
    elapsed = time.perf_counter() - started
    passed = sum(1 for item in results if item["pass"])
    mean = sum(float(item["similarity"]) for item in results) / max(1, len(results))
    report = {
        "benchmark": "ocr-ui-text-v1",
        "cases": len(results),
        "passed": passed,
        "pass_rate": round(passed / max(1, len(results)), 4),
        "mean_similarity": round(mean, 4),
        "elapsed_s": round(elapsed, 2),
        "results": results,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if not args.keep_images:
        for case in cases:
            case.path.unlink(missing_ok=True)
        try:
            image_dir.rmdir()
        except OSError:
            pass
    print(json.dumps({key: report[key] for key in ("benchmark", "cases", "passed", "pass_rate", "mean_similarity", "elapsed_s")}, ensure_ascii=False))
    print(f"report: {args.out}")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
