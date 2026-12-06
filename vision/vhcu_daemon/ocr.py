"""OCR bridge (v1.1.3).

Preferred backend: RapidOCR (onnxruntime, bundled models), which handles small
Chinese/English UI text better than the OS engine. Fallback backend: Windows
WinRT OCR through a narrowly scoped PowerShell adapter.

    PNG (temp) -> RapidOCR -> text/lines/words (screen coordinates)
                or PowerShell WinRT OCR -> JSON -> normalized text

OCR is intentionally on-demand: it is only called by a model-facing scene/text
tool, never by the 1 fps capture loop. The adapter writes only under the system
temp directory and always removes its files. RapidOCR coordinates are scaled
and offset back to the source frame by the caller-supplied factors.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Optional

POWERSHELL = "powershell.exe"

# Keep this script ASCII-only so Windows PowerShell 5.1 (which reads scripts in
# the system codepage by default) never mis-parses it. All non-ASCII text comes
# from OCR results, which are JSON-encoded as UTF-8.
_PS_SCRIPT = r"""
param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
}
[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { throw 'Windows OCR engine unavailable (no recognizer language)' }
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = @()
foreach ($line in $result.Lines) {
    $words = @()
    foreach ($word in $line.Words) {
        $r = $word.BoundingRect
        $words += @{ text = $word.Text; x = [double]$r.X; y = [double]$r.Y; w = [double]$r.Width; h = [double]$r.Height }
    }
    $lines += @{ text = $line.Text; words = $words }
}
[pscustomobject]@{ text = $result.Text; lines = $lines } | ConvertTo-Json -Depth 8 -Compress
"""

_CJK = r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff"
_CJK_SPACE = re.compile(rf"(?<=[{_CJK}])[ \t]+(?=[{_CJK}])")
_EDGE_SPACE = re.compile(rf"[ \t]+([{_CJK}])|([{_CJK}])[ \t]+")


def normalize_text(text: object) -> str:
    """Collapse the CJK inter-character spaces Windows OCR emits."""
    value = str(text or "")
    value = _CJK_SPACE.sub("", value)
    value = _EDGE_SPACE.sub(lambda match: match.group(1) or match.group(2) or "", value)
    return value.strip()


def _normalize_payload(payload: dict, scale_x: float, scale_y: float,
                       offset_x: float = 0.0, offset_y: float = 0.0) -> dict:
    lines = []
    for raw_line in payload.get("lines") or []:
        if not isinstance(raw_line, dict):
            continue
        words = []
        for raw_word in raw_line.get("words") or []:
            if not isinstance(raw_word, dict):
                continue
            words.append({
                "text": str(raw_word.get("text") or ""),
                "x": round(offset_x + float(raw_word.get("x") or 0) * scale_x, 1),
                "y": round(offset_y + float(raw_word.get("y") or 0) * scale_y, 1),
                "w": round(float(raw_word.get("w") or 0) * scale_x, 1),
                "h": round(float(raw_word.get("h") or 0) * scale_y, 1),
            })
        lines.append({"text": normalize_text(raw_line.get("text")), "words": words})
    return {
        "text": normalize_text(payload.get("text")),
        "lines": lines,
    }


_RAPID_ENGINE = None
_RAPID_LOCK = threading.Lock()
_RAPID_DISABLED = False


def _rapidocr_available() -> bool:
    if os.name != "nt" or _RAPID_DISABLED:
        return False
    return importlib.util.find_spec("rapidocr_onnxruntime") is not None


def _rapidocr(png_path: Path, scale_x: float, scale_y: float,
              offset_x: float, offset_y: float) -> Optional[dict]:
    """Use RapidOCR when installed; it has a stronger small-text detector than
    Windows.Media.Ocr. Returns None when the optional backend is unavailable."""
    global _RAPID_ENGINE, _RAPID_DISABLED
    if not _rapidocr_available():
        return None
    try:
        with _RAPID_LOCK:
            if _RAPID_ENGINE is None:
                from rapidocr_onnxruntime import RapidOCR  # type: ignore
                _RAPID_ENGINE = RapidOCR()
            image_input = str(png_path)
            try:
                import cv2  # type: ignore
                image_input = cv2.imread(str(png_path))
                if image_input is not None and float(image_input.mean()) < 110:
                    # Dark-mode UI: RapidOCR's detector is trained mostly on
                    # light backgrounds; invert only for the OCR input.
                    image_input = cv2.bitwise_not(image_input)
            except Exception:  # noqa: BLE001 - optional preprocessing
                image_input = str(png_path)
            result = _RAPID_ENGINE(image_input)
    except Exception:  # noqa: BLE001 - fall back to the OS engine
        _RAPID_DISABLED = True
        return None
    raw = result[0] if isinstance(result, tuple) else result
    if not raw:
        return {"text": "", "lines": [], "backend": "rapidocr"}
    boxes = []
    for item in raw:
        try:
            points, text, score = item[0], str(item[1]), float(item[2])
        except (TypeError, ValueError, IndexError):
            continue
        if not text:
            continue
        xs = [float(point[0]) for point in points]
        ys = [float(point[1]) for point in points]
        x = min(xs) * scale_x + offset_x
        y = min(ys) * scale_y + offset_y
        w = (max(xs) - min(xs)) * scale_x
        h = (max(ys) - min(ys)) * scale_y
        boxes.append({
            "text": text,
            "x": round(x, 1),
            "y": round(y, 1),
            "w": round(max(1.0, w), 1),
            "h": round(max(1.0, h), 1),
            "confidence": round(score, 3),
            "cy": y + h / 2.0,
        })
    boxes.sort(key=lambda item: (item["cy"], item["x"]))
    lines = []
    for box in boxes:
        target = None
        for line in reversed(lines):
            if abs(box["cy"] - line["cy"]) <= max(8.0, line["h"] * 0.6):
                target = line
                break
        if target is None:
            lines.append({
                "text": box["text"],
                "cy": box["cy"],
                "h": box["h"],
                "words": [],
            })
            target = lines[-1]
        else:
            target["text"] = f"{target['text']} {box['text']}"
            target["h"] = max(target["h"], box["h"])
        target["words"].append({
            "text": box["text"],
            "x": box["x"], "y": box["y"], "w": box["w"], "h": box["h"],
        })
    normalized = []
    for line in lines:
        normalized.append({
            "text": normalize_text(line["text"]),
            "words": line["words"],
        })
    return {
        "text": "\n".join(line["text"] for line in normalized),
        "lines": normalized,
        "backend": "rapidocr",
    }


def ocr_png(png: bytes, *, timeout_ms: int = 15000, scale_x: float = 1.0,
            scale_y: float = 1.0, offset_x: float = 0.0,
            offset_y: float = 0.0) -> dict:
    """Run Windows OCR on PNG bytes and return normalized text/lines.

    Raises RuntimeError with a user-facing message on unavailable OCR. The
    caller maps that to an E_UNAVAILABLE protocol error.
    """
    if os.name != "nt":
        raise RuntimeError("Windows OCR is only available on Windows")
    if not png:
        raise RuntimeError("OCR needs a non-empty PNG")
    workdir = Path(tempfile.mkdtemp(prefix="vhcu-ocr-"))
    png_path = workdir / "frame.png"
    script_path = workdir / "ocr.ps1"
    try:
        png_path.write_bytes(png)
        rapid = _rapidocr(png_path, scale_x, scale_y, offset_x, offset_y)
        if rapid is not None and (rapid.get("text") or rapid.get("lines")):
            return rapid
        # UTF-8 BOM makes PowerShell 5.1 read the ASCII script as UTF-8 too.
        script_path.write_text(_PS_SCRIPT, encoding="utf-8-sig")
        try:
            completed = subprocess.run(
                [
                    POWERSHELL,
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy", "Bypass",
                    "-File", str(script_path),
                    "-Path", str(png_path),
                ],
                capture_output=True,
                text=False,
                timeout=max(1.0, timeout_ms / 1000.0),
                check=False,
            )
        except FileNotFoundError as error:
            raise RuntimeError("Windows PowerShell is not available for OCR") from error
        except subprocess.TimeoutExpired as error:
            raise RuntimeError(f"Windows OCR timed out after {timeout_ms} ms") from error
        stdout = completed.stdout.decode("utf-8", errors="replace").strip()
        stderr = completed.stderr.decode("utf-8", errors="replace").strip()
        if completed.returncode != 0 or not stdout:
            detail = (stderr or stdout or "no output").splitlines()[-1][:300]
            raise RuntimeError(f"Windows OCR failed: {detail}")
        # PowerShell may prepend a BOM; strip it before JSON parsing.
        payload = json.loads(stdout.lstrip("\ufeff"))
        if not isinstance(payload, dict):
            raise RuntimeError("Windows OCR returned an unexpected payload")
        normalized = _normalize_payload(payload, scale_x, scale_y, offset_x, offset_y)
        normalized["backend"] = "windows"
        return normalized
    finally:
        for path in (png_path, script_path):
            try:
                path.unlink()
            except OSError:
                pass
        try:
            workdir.rmdir()
        except OSError:
            pass


def available() -> bool:
    """Best-effort capability check without loading a frame."""
    if os.name != "nt":
        return False
    return True
