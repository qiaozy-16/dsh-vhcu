"""Windows OCR bridge (v1.1.3).

The daemon keeps pixels in Python, but Windows' built-in OCR is exposed through
WinRT (Windows.Media.Ocr), which is not available from the daemon's Python
environment without an extra native package. This module uses the OS-provided
PowerShell host as a narrowly scoped adapter:

    PNG (temp) -> PowerShell WinRT OCR -> JSON text/lines/words

It is intentionally on-demand: OCR is only called by a model-facing scene/text
tool, never by the 1 fps capture loop. The adapter has a hard timeout, writes
only under the system temp directory, and always removes its files.

This is a bridge, not a general-purpose OCR engine: the returned coordinates are
in the downloaded image's pixel space; the caller scales them back to the source
frame.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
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
        return _normalize_payload(payload, scale_x, scale_y, offset_x, offset_y)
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
