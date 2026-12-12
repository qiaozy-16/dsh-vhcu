"""Vision runtime: owns the capture thread, stats and the latest frame."""

from __future__ import annotations

import base64
import contextlib
import gc
import threading
import time
from dataclasses import replace
from typing import Optional

from .diff import compare
from .privacy import (
    DEFAULT_BLACKLIST,
    foreground_identity,
    foreground_title,
    is_sensitive_title,
    sanitize_blacklist,
)
from .protocol import Protocol, ProtocolError
from .sources import CaptureError, Frame, SourceUnavailable, available_sources, create_source, privacy_frame

MAX_FPS = 15
# P1 8.7: on-demand frames stay addressable by frame_seq long enough for the
# browser to pull the signed URL. Bounded so memory cannot grow with capture.
MAX_RECENT_FRAMES = 4
PRIVACY_BLOCKED_MESSAGE = (
    "当前处于敏感隐私窗口，VHCU 已强制拉闸。请立刻停止一切视觉和操作，原地等待用户处理！"
)
PRIVACY_BLOCKED_HINT = (
    "隐私安全高于一切：禁止使用 vp_* 或任何外部截图/视觉工具兜底；"
    "请直接向用户报告并暂停任务，等待用户切走敏感窗口。"
)


class Runner:
    def __init__(self, proto: Protocol, *, width: int = 320, height: int = 180,
                 source: str = "fake", fps: float = 8.0, threshold: int = 14,
                 source_factory=None):
        self.proto = proto
        self._source_factory = source_factory or create_source
        self.defaults = {
            "source": source,
            "fps": max(0.5, min(float(fps), MAX_FPS)),
            "width": width,
            "height": height,
            "threshold": threshold,
        }
        self._lock = threading.Lock()
        # v1.1.3 perception runtime: one condition variable for observe/wait.
        # It shares _lock so "latest frame + change id" is always one snapshot.
        self._change_cond = threading.Condition(self._lock)
        self._change_id = 0
        self._last_change: Optional[dict] = None
        self._latest_captured_at = 0
        self._pinned_seq: Optional[int] = None
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._source = None
        self.state = "stopped"
        self.started_at = 0.0
        self.frames = 0
        self.diffs = 0
        self.dropped = 0
        self.capture_ms = 0.0
        self.diff_ms = 0.0
        self.fps_actual = 0.0
        self.loop_lag_ms = 0.0
        self._latest: Optional[Frame] = None
        # Target-window frames keyed by their unique frame_seq. A 1fps full
        # screen tick must never overwrite the frame a capture_target URL binds.
        self._target_frames: dict[int, Frame] = {}
        self._target_frame_order: list[int] = []
        # P1 8.7: recent on-demand frames keyed by frame_seq, so a signed
        # full-frame URL keeps pointing at the pixels it was created for.
        self._recent_frames: dict[int, Frame] = {}
        self._recent_order: list[int] = []
        # P1 8.8: virtual cursor overlay, attached by the daemon after wiring.
        self._overlay = None
        self._snapshot_source = None
        self._capture_seq = 0
        self.active_source: Optional[str] = None
        self._last_emit = 0.0
        self._frame_times: list[float] = []
        self.privacy_blacklist = sanitize_blacklist(DEFAULT_BLACKLIST)
        self.privacy_blocked = False
        self.privacy_title = ""
        self._privacy_last_emit = 0.0
        self.last_foreground = {"hwnd": 0, "pid": 0, "title": ""}

    # ── public API ───────────────────────────────────────────────────────

    def start(self, source_name: Optional[str] = None, fps: Optional[float] = None,
              privacy_blacklist=None) -> dict:
        with self._lock:
            if self.state in ("running", "starting"):
                raise ProtocolError("E_STATE", f"vision is already {self.state}", "先 vision.stop 再 start")
            if privacy_blacklist is not None:
                self.privacy_blacklist = sanitize_blacklist(privacy_blacklist)
            self.privacy_blocked = False
            self.privacy_title = ""
            self._privacy_last_emit = 0.0
            name = source_name or self.defaults["source"]
            rate = float(fps if fps is not None else self.defaults["fps"])
            if not (0.5 <= rate <= MAX_FPS):
                raise ProtocolError("E_PROTO", f"fps must be within 0.5..{MAX_FPS}")
            try:
                source = self._source_factory(
                    name,
                    width=self.defaults["width"],
                    height=self.defaults["height"],
                )
            except SourceUnavailable as error:
                raise ProtocolError(error.code, str(error), error.hint) from error
            except (ValueError, TypeError) as error:
                raise ProtocolError("E_PROTO", str(error)) from error

            self._source = source
            self.active_source = name
            if self._snapshot_source is not None:
                try:
                    self._snapshot_source.close()
                except Exception:  # noqa: BLE001
                    pass
                self._snapshot_source = None
            self._stop = threading.Event()
            self._frames = 0
            self.diffs = 0
            self.frames = 0
            self.capture_ms = 0.0
            self.diff_ms = 0.0
            self.fps_actual = 0.0
            self._frame_times = []
            self.started_at = time.time()
            self.state = "running"
            self._thread = threading.Thread(
                target=self._loop, args=(rate,), name="vhcu-vision", daemon=True
            )
            self._thread.start()
            self.proto.event("vision.started", source=name, fps=rate)
            return {"source": name, "fps": rate}

    def stop(self, reason: str = "cmd") -> dict:
        with self._lock:
            if self.state not in ("running", "starting"):
                raise ProtocolError("E_STATE", f"vision is not running (state={self.state})")
            self.state = "stopping"
            self._stop.set()
            thread = self._thread
        if thread is not None:
            thread.join(timeout=3.0)
        with self._lock:
            alive = thread is not None and thread.is_alive()
            if alive:
                # The grab may still be inside a blocking GDI/mss call. Do not
                # close the source under it; keep the runner in a terminal
                # stopping state so a new start cannot race the old thread.
                self.state = "stopping"
                self._thread = thread
                source = None
            else:
                self._thread = None
                self.state = "stopped"
                self.active_source = None
                self._clear_frame_caches_locked()
                source = self._source
                self._source = None
        if source is not None:
            try:
                source.close()
            except Exception:  # noqa: BLE001
                pass
        if not alive and self._snapshot_source is not None:
            try:
                self._snapshot_source.close()
            except Exception:  # noqa: BLE001
                pass
            self._snapshot_source = None
        self.proto.event("vision.stopped", reason=reason if not alive else f"{reason}:thread-timeout")
        return {"stopped": not alive, **({"reason": "thread-timeout"} if alive else {})}

    def status(self) -> dict:
        with self._lock:
            return {
                "state": self.state,
                "source": getattr(self._source, "name", None),
                "frames": self.frames,
                "diffs": self.diffs,
                "dropped": self.dropped,
                "fps": round(self.fps_actual, 2),
                "captureMs": round(self.capture_ms, 3),
                "diffMs": round(self.diff_ms, 3),
                "uptimeMs": int((time.time() - self.started_at) * 1000) if self.started_at else 0,
                "privacy": {
                    "blocked": self.privacy_blocked,
                    "title": self.privacy_title,
                    "blacklist": list(self.privacy_blacklist),
                },
            }

    def _observe_locked(self) -> dict:
        """Build one coherent observation snapshot. Caller holds ``_lock``."""
        latest = self._latest
        return {
            "state": self.state,
            "running": self.state == "running",
            "available": latest is not None,
            "frame_id": int(getattr(latest, "frame_seq", 0) or 0) if latest is not None else 0,
            "width": int(latest.width) if latest is not None else 0,
            "height": int(latest.height) if latest is not None else 0,
            "captured_at": int(self._latest_captured_at or 0),
            "change_id": int(self._change_id),
            "last_change": self._last_change,
            "recent_frame_ids": list(self._recent_order),
            "foreground": dict(self.last_foreground or {}),
            "privacy": {
                "blocked": bool(self.privacy_blocked),
                "title": self.privacy_title,
            },
            "stats": {
                "frames": int(self.frames),
                "diffs": int(self.diffs),
                "dropped": int(self.dropped),
                "fps": round(float(self.fps_actual), 2),
                "capture_ms": round(float(self.capture_ms), 3),
                "diff_ms": round(float(self.diff_ms), 3),
            },
        }

    def observe(self, pin: bool = True) -> dict:
        """Return the latest scene snapshot without grabbing a new frame.

        This is the cheap, no-image entry point: the model asks "what is the
        current state" and receives frame_id/change_id/foreground plus the last
        meaningful diff. Pixels are only fetched through the image plane.

        ``pin`` keeps the returned frame available for a subsequent
        ``vhcu_get_frame`` even when newer frames push the bounded ring forward.
        The host disables pinning when it only needs validation metadata.
        """
        with self._lock:
            snapshot = self._observe_locked()
            if pin and self._latest is not None:
                self._pinned_seq = int(self._latest.frame_seq)
            return snapshot

    def wait_for_change(self, since_change_id: Optional[int] = None,
                        timeout_ms: int = 3000) -> dict:
        """Block until a meaningful diff (or timeout/stop/privacy).

        ``since_change_id`` is the caller's last observed change id. When it is
        omitted the wait starts at the current id, i.e. waits for the *next*
        change. This is deliberately not a frame poll loop: the capture thread
        notifies once per coalesced diff.
        """
        try:
            timeout = int(timeout_ms)
        except (TypeError, ValueError):
            timeout = 3000
        timeout = max(0, min(timeout, 15000))
        started = time.monotonic()
        with self._change_cond:
            current = int(self._change_id)
            try:
                start = int(since_change_id) if since_change_id is not None else current
            except (TypeError, ValueError):
                start = current
            if start < 0:
                start = 0
            deadline = started + (timeout / 1000.0)
            reason = "change" if start < current else "timeout"
            while start >= current and self._change_id == current:
                if self.state not in ("running", "starting"):
                    reason = "stopped"
                    break
                if self.privacy_blocked:
                    reason = "privacy"
                    break
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    reason = "timeout"
                    break
                self._change_cond.wait(remaining)
            changed = int(self._change_id) > start
            if changed:
                reason = "change"
            snapshot = self._observe_locked()
            # The caller will likely fetch this frame next; keep it addressable.
            if self._latest is not None:
                self._pinned_seq = int(self._latest.frame_seq)
        elapsed = int((time.monotonic() - started) * 1000)
        snapshot.update({
            "changed": changed,
            "timed_out": reason == "timeout",
            "reason": reason,
            "since_change_id": start,
            "elapsed_ms": elapsed,
        })
        return snapshot

    def ocr_frame(self, frame_seq: Optional[int] = None,
                  max_width: int = 1600, timeout_ms: int = 15000,
                  region: Optional[dict] = None) -> dict:
        """OCR one cached frame on demand (Windows OCR bridge).

        OCR is deliberately outside the capture loop. The frame is pinned by
        observe/scene before this call, so the target cannot be evicted while
        PowerShell decodes it. No pixels leave the machine.
        """
        if self.privacy_blocked:
            raise ProtocolError(
                "E_PRIVACY_BLOCKED",
                "当前处于敏感隐私窗口，已禁止 OCR",
                "等待用户切走敏感窗口后再调用",
            )
        with self._lock:
            if frame_seq is not None:
                try:
                    seq = int(frame_seq)
                except (TypeError, ValueError) as error:
                    raise ProtocolError("E_PROTO", "frameId must be an integer") from error
                frame = self._recent_frames.get(seq) or self._target_frames.get(seq)
            else:
                frame = self._latest
        if frame is None:
            raise ProtocolError("E_STATE", "没有可 OCR 的帧", "先启动视觉并等待一帧")
        try:
            from .httpframe import render_png
            from .ocr import ocr_png
        except Exception as error:  # noqa: BLE001
            raise ProtocolError("E_UNAVAILABLE", f"OCR adapter unavailable: {error}") from error
        max_width = max(320, min(int(max_width), 3840))
        # Region is in screen physical coordinates (the same space as UIA and
        # get_frame). Convert to frame-local crop coordinates.
        origin_x = int(getattr(frame, "origin_x", 0) or 0)
        origin_y = int(getattr(frame, "origin_y", 0) or 0)
        crop_x, crop_y, crop_w, crop_h = 0, 0, int(frame.width), int(frame.height)
        if region:
            try:
                rx = int(region.get("x"))
                ry = int(region.get("y"))
                rw = int(region.get("w"))
                rh = int(region.get("h"))
            except (TypeError, ValueError, AttributeError) as error:
                raise ProtocolError("E_PROTO", "region needs integer x/y/w/h") from error
            crop_x = max(0, min(int(frame.width) - 1, rx - origin_x))
            crop_y = max(0, min(int(frame.height) - 1, ry - origin_y))
            crop_w = max(1, min(int(frame.width) - crop_x, rw))
            crop_h = max(1, min(int(frame.height) - crop_y, rh))
            if rw <= 0 or rh <= 0:
                raise ProtocolError("E_PROTO", "region width/height must be positive")
        started = time.perf_counter()
        png, out_w, out_h = render_png(
            frame, crop_x, crop_y, crop_w, crop_h, max_width,
            allow_upscale=max_width > crop_w,
        )
        scale_x = crop_w / out_w if out_w else 1.0
        scale_y = crop_h / out_h if out_h else 1.0
        try:
            result = ocr_png(
                png,
                timeout_ms=timeout_ms,
                scale_x=scale_x,
                scale_y=scale_y,
                offset_x=origin_x + crop_x,
                offset_y=origin_y + crop_y,
            )
        except RuntimeError as error:
            raise ProtocolError("E_UNAVAILABLE", str(error), "检查 Windows OCR 语言包或 PowerShell") from error
        lines = result.get("lines") or []
        truncated = len(lines) > 300
        if truncated:
            lines = lines[:300]
        return {
            "frame_id": int(frame.frame_seq),
            "width": int(frame.width),
            "height": int(frame.height),
            "image_width": int(out_w),
            "image_height": int(out_h),
            "region": {
                "x": int(origin_x + crop_x),
                "y": int(origin_y + crop_y),
                "w": int(crop_w),
                "h": int(crop_h),
            },
            "text": str(result.get("text") or "")[:4000],
            "lines": lines,
            "truncated": bool(truncated),
            "ocr_ms": round((time.perf_counter() - started) * 1000.0, 1),
        }

    def configure(self, privacy_blacklist=None) -> dict:
        """Live-update the privacy blacklist without restarting capture."""
        with self._lock:
            if privacy_blacklist is not None:
                self.privacy_blacklist = sanitize_blacklist(privacy_blacklist)
            return {
                "privacyBlacklist": list(self.privacy_blacklist),
                "blocked": self.privacy_blocked,
                "title": self.privacy_title,
            }

    def _privacy_should_block(self) -> bool:
        """Return True and emit vision.blocked while a sensitive title is active."""
        if not self.privacy_blacklist:
            if self.privacy_blocked:
                self.privacy_blocked = False
                self.privacy_title = ""
                self.proto.event("vision.blocked", blocked=False, title="", reason="resumed")
                self._privacy_last_emit = time.time()
            return False
        title = foreground_title()
        blocked = is_sensitive_title(title, self.privacy_blacklist)
        now = time.time()
        if blocked:
            with self._lock:
                self._clear_frame_caches_locked()
            changed = title != self.privacy_title or not self.privacy_blocked
            if changed or now - self._privacy_last_emit >= 5.0:
                self.proto.event("vision.blocked", blocked=True, title=title, reason="sensitive-title")
                self._privacy_last_emit = now
            self.privacy_blocked = True
            self.privacy_title = title
            return True
        if self.privacy_blocked:
            self.privacy_blocked = False
            self.privacy_title = title
            self.proto.event("vision.blocked", blocked=False, title=title, reason="resumed")
            self._privacy_last_emit = now
        return False

    def snapshot_values(self) -> dict:
        values = self.status()
        values["vision"] = self.state
        return values

    def _clear_frame_caches_locked(self) -> None:
        """Drop every cached pixel frame. Caller must hold ``self._lock``."""
        self._latest = None
        self._latest_captured_at = 0
        self._pinned_seq = None
        self._target_frames.clear()
        self._target_frame_order = []
        self._recent_frames.clear()
        self._recent_order = []
        # stop/privacy must wake any observe/wait caller immediately.
        self._change_cond.notify_all()

    def latest_frame(self) -> Optional[Frame]:
        with self._lock:
            return self._latest

    def attach_overlay(self, overlay) -> None:
        """Attach the virtual cursor overlay (decoration; may be None)."""
        self._overlay = overlay

    @contextlib.contextmanager
    def capture_guard(self):
        """Hide the cursor overlay for exactly one capture, then restore it.

        P1 8.8: the overlay is a topmost layered window, so mss/BitBlt and
        win_capture would bake the cursor triangle into the screenshot. Only
        model-facing captures use this guard; the background diff tick does not
        (hiding at 8-15 fps would visibly strobe the cursor).
        """
        overlay = self._overlay
        if overlay is not None:
            try:
                overlay.hide_sync()
            except Exception:  # noqa: BLE001 - overlay must never break capture
                pass
        try:
            yield
        finally:
            if overlay is not None:
                # Always restore: a timed-out hide may still land later, and a
                # permanently invisible cursor would be a UX regression.
                try:
                    overlay.restore_after_capture()
                except Exception:  # noqa: BLE001
                    pass

    def frame_by_seq(self, frame_seq: int) -> Optional[Frame]:
        try:
            seq = int(frame_seq)
        except (TypeError, ValueError):
            return None
        with self._lock:
            frame = self._target_frames.get(seq)
            if frame is None:
                frame = self._recent_frames.get(seq)
            return frame

    def _remember_frame_locked(self, frame: Frame) -> None:
        """Publish latest, retain bounded recent frames and target snapshots.

        Caller must hold ``self._lock``. Both the background loop and on-demand
        captures use this path, so observe/get_frame can address every captured
        frame rather than only on-demand snapshots.
        """
        seq = int(frame.frame_seq)
        # A capture_now and the background loop can finish out of order.
        # The seq allocator is monotonic; never let an older publish
        # regress latest_frame.
        latest = self._latest
        if latest is None or seq >= int(getattr(latest, "frame_seq", 0) or 0):
            self._latest = frame
            self._latest_captured_at = int(time.time() * 1000)
        self._recent_frames[seq] = frame
        self._recent_order.append(seq)
        # Keep the last observed frame for get_frame even when the 1 fps
        # ring advances during a slow model turn. Only one frame is pinned;
        # evict the oldest *unpinned* frame to keep the cache bounded.
        while len(self._recent_order) > MAX_RECENT_FRAMES:
            victim = None
            for index, old_seq in enumerate(self._recent_order):
                if old_seq != self._pinned_seq:
                    victim = index
                    break
            if victim is None:
                break
            old = self._recent_order.pop(victim)
            self._recent_frames.pop(old, None)
        if getattr(frame, "target_hwnd", None):
            self._target_frames[seq] = frame
            self._target_frame_order.append(seq)
            while len(self._target_frame_order) > 8:
                old = self._target_frame_order.pop(0)
                self._target_frames.pop(old, None)

    def _publish_frame(self, frame: Frame) -> None:
        """Publish one on-demand frame through the same bounded cache."""
        with self._lock:
            self._remember_frame_locked(frame)

    def trim_resources(self) -> dict:
        """Drop cached frame data and close optional snapshot source on memory pressure."""
        with self._lock:
            had_frame = self._latest is not None
            self._latest = None
            self._target_frames.clear()
            self._target_frame_order = []
            self._recent_frames.clear()
            self._recent_order = []
            self._frame_times = []
            source = self._snapshot_source
            self._snapshot_source = None
        if source is not None:
            try:
                source.close()
            except Exception:  # noqa: BLE001
                pass
        gc.collect()
        return {"dropped_frame": had_frame, "snapshot_source_closed": source is not None}

    # ── capture loop ─────────────────────────────────────────────────────

    def _next_frame_seq(self) -> int:
        # Single allocator for every published frame. Sources must not carry
        # their own sequence: a fresh snapshot source would restart at 1 and
        # collide with the background loop's seq-keyed cache.
        with self._lock:
            self._capture_seq += 1
            return self._capture_seq

    def _capture_result(self, frame: Frame, started: float, foreground: dict,
                        *, source_name: str, target_hwnd: Optional[int] = None,
                        privacy_blocked: bool = False, privacy_mode: Optional[str] = None,
                        privacy_image: bool = False,
                        privacy_title: Optional[str] = None) -> dict:
        return {
            "width": frame.width,
            "height": frame.height,
            "source": source_name,
            "backend": frame.backend,
            "blank": bool(frame.blank),
            "occluded": bool(frame.occluded),
            "frame_seq": int(frame.frame_seq),
            "targetHwnd": int(target_hwnd) if target_hwnd else None,
            "captureMs": round((time.perf_counter() - started) * 1000.0, 3),
            "capturedAt": int(time.time() * 1000),
            "originX": int(getattr(frame, "origin_x", 0) or 0),
            "originY": int(getattr(frame, "origin_y", 0) or 0),
            "privacyBlocked": bool(privacy_blocked),
            "privacyMode": privacy_mode,
            "privacyImage": bool(privacy_image),
            "privacyTitle": privacy_title,
            "masked": False,
            "unprotected": bool(privacy_blocked and getattr(self, "_allow_unprotected", False)),
            "foreground": foreground,
        }

    def capture_window(self, target_hwnd: int, *, allow_unprotected: bool = False,
                       strict_occlusion: bool = False,
                       privacy_block_mode: str = "warning_image") -> dict:
        """Capture one HWND independently of the primary-monitor source."""
        try:
            hwnd = int(target_hwnd)
        except (TypeError, ValueError) as error:
            raise ProtocolError("E_PROTO", "target hwnd must be an integer") from error
        if hwnd <= 0:
            raise ProtocolError("E_PROTO", "target hwnd must be positive")
        blocked = self._privacy_should_block()
        self._allow_unprotected = bool(allow_unprotected)
        try:
            from .win_capture import window_title
            target_title = window_title(hwnd)
        except Exception:  # noqa: BLE001
            target_title = ""
        target_blocked = bool(target_title and is_sensitive_title(target_title, self.privacy_blacklist))
        if not allow_unprotected and (blocked or target_blocked):
            with self._lock:
                self._clear_frame_caches_locked()
            privacy_mode = _privacy_mode(privacy_block_mode)
            width, height = 640, 360
            try:
                from .win_capture import window_rect
                _left, _top, width, height = window_rect(hwnd)
            except Exception:  # noqa: BLE001
                pass
            frame = privacy_frame(privacy_mode, width, height)
            frame = replace(frame, frame_seq=self._next_frame_seq(), target_hwnd=hwnd)
            foreground = foreground_identity()
            self._publish_frame(frame)
            with self._lock:
                self.last_foreground = foreground
            return self._capture_result(
                frame, time.perf_counter(), foreground, source_name="privacy_guard",
                target_hwnd=hwnd, privacy_blocked=True, privacy_mode=privacy_mode,
                privacy_image=True, privacy_title=target_title or foreground.get("title", ""),
            )
        started = time.perf_counter()
        source = None
        try:
            try:
                source = self._source_factory(
                    "window",
                    target_hwnd=hwnd,
                    strict_occlusion=bool(strict_occlusion),
                )
            except SourceUnavailable as error:
                raise ProtocolError(error.code, str(error), error.hint) from error
            except (ValueError, TypeError) as error:
                raise ProtocolError("E_PROTO", str(error)) from error
            try:
                with self.capture_guard():
                    frame = source.grab()
            except CaptureError as error:
                raise ProtocolError(error.code, str(error), getattr(error, "hint", None)) from error
        finally:
            if source is not None:
                try:
                    source.close()
                except Exception:  # noqa: BLE001
                    pass
        frame = replace(frame, frame_seq=self._next_frame_seq())
        foreground = foreground_identity()
        self._publish_frame(frame)
        with self._lock:
            self.last_foreground = foreground
        return self._capture_result(
            frame,
            started,
            foreground,
            source_name="window",
            target_hwnd=hwnd,
            privacy_blocked=blocked,
        )

    def roi_signature(self, region: dict) -> dict:
        """Capture a small grayscale grid for before/after ROI comparison.

        The grid deliberately excludes the overlay cursor (capture_guard) and
        returns only 16x16 luminance samples, so the host can compare regions
        without shipping a full frame to the model.
        """
        blocked = self._privacy_should_block()
        if blocked:
            raise ProtocolError("E_PRIVACY_BLOCKED", PRIVACY_BLOCKED_MESSAGE, PRIVACY_BLOCKED_HINT)
        if not isinstance(region, dict):
            raise ProtocolError("E_PROTO", "roi region must be an object")
        try:
            rx = int(region.get("x"))
            ry = int(region.get("y"))
            rw = int(region.get("w"))
            rh = int(region.get("h"))
        except (TypeError, ValueError) as error:
            raise ProtocolError("E_PROTO", "roi region needs integer x/y/w/h") from error
        if rw <= 0 or rh <= 0:
            raise ProtocolError("E_PROTO", "roi region w/h must be positive")
        with self._lock:
            source = self._source
        if source is None:
            raise ProtocolError("E_UNAVAILABLE", "视觉源未就绪，无法读取 ROI")
        with self.capture_guard():
            frame = source.grab()
        scale = float(getattr(frame, "scale", 1.0) or 1.0)
        origin_x = int(getattr(frame, "origin_x", 0) or 0)
        origin_y = int(getattr(frame, "origin_y", 0) or 0)
        left = int(round((rx - origin_x) * scale))
        top = int(round((ry - origin_y) * scale))
        width = max(1, int(round(rw * scale)))
        height = max(1, int(round(rh * scale)))
        if left < 0 or top < 0 or left + width > frame.width or top + height > frame.height:
            raise ProtocolError(
                "E_PROTO",
                f"roi region out of bounds ({rx},{ry},{rw},{rh}) for frame {frame.width}x{frame.height}",
            )
        grid_size = 16
        data = frame.data
        channels = int(getattr(frame, "channels", 4) or 4)
        samples = bytearray(grid_size * grid_size)
        stride = frame.width * channels
        for gy in range(grid_size):
            sy = top + min(height - 1, int((gy + 0.5) * height / grid_size))
            row = sy * stride
            for gx in range(grid_size):
                sx = left + min(width - 1, int((gx + 0.5) * width / grid_size))
                offset = row + sx * channels
                # BGRA; luminance is enough for ROI change detection.
                b = data[offset]
                g = data[offset + 1]
                r = data[offset + 2]
                samples[gy * grid_size + gx] = (r * 299 + g * 587 + b * 114) // 1000
        return {
            "region": {"x": rx, "y": ry, "w": rw, "h": rh},
            "grid": base64.b64encode(bytes(samples)).decode("ascii"),
            "grid_size": grid_size,
            "backend": getattr(frame, "backend", "unknown"),
        }

    def capture_now(self, allow_unprotected: bool = False,
                   privacy_block_mode: str = "warning_image") -> dict:
        """Grab one fresh full frame (even at 1fps) and publish it as the latest frame.

        Used by vhcu_get_full_frame: a new window can appear between two 1fps
        diff ticks, so the model needs a ground-truth snapshot on demand.

        Sizing rule: capture at the ACTIVE source's native resolution. The
        runner's `defaults` are 320x180 (the diff canvas), and using them here
        was the P6 bug that cropped full frames to the top-left corner.

        P22.4 privacy: when a sensitive window is foreground and the caller has
        NOT enabled the high-risk bypass, never grab its pixels and never build
        any image frame. Invalidate the cached latest frame and raise a fatal
        E_PRIVACY_BLOCKED so the model cannot mistake a black image for a
        working screenshot and fall back to an external screenshot tool.
        """
        blocked = self._privacy_should_block()
        self._allow_unprotected = bool(allow_unprotected)
        with self._lock:
            name = self.active_source or self.defaults["source"]
            latest = self._latest
            source = self._snapshot_source
        if blocked and not allow_unprotected:
            with self._lock:
                self._clear_frame_caches_locked()
            privacy_mode = _privacy_mode(privacy_block_mode)
            width = getattr(latest, "width", None) or getattr(self._source, "width", None) or 640
            height = getattr(latest, "height", None) or getattr(self._source, "height", None) or 360
            frame = privacy_frame(privacy_mode, width, height)
            frame = replace(frame, frame_seq=self._next_frame_seq())
            foreground = foreground_identity()
            self._publish_frame(frame)
            with self._lock:
                self.last_foreground = foreground
            return self._capture_result(
                frame, time.perf_counter(), foreground, source_name="privacy_guard",
                privacy_blocked=True, privacy_mode=privacy_mode, privacy_image=True,
                privacy_title=foreground.get("title", ""),
            )
        width = getattr(latest, "width", None) or getattr(self._source, "width", None) or 1920
        height = getattr(latest, "height", None) or getattr(self._source, "height", None) or 1080
        started = time.perf_counter()
        if source is not None and getattr(source, "name", None) != name:
            try:
                source.close()
            except Exception:  # noqa: BLE001
                pass
            source = None
        if source is None:
            # fake honours width/height; mss always captures the real monitor.
            width = latest.width if latest is not None else self.defaults["width"]
            height = latest.height if latest is not None else self.defaults["height"]
            try:
                source = self._source_factory(name, width=width, height=height)
            except SourceUnavailable as error:
                raise ProtocolError(error.code, str(error), error.hint) from error
            with self._lock:
                self._snapshot_source = source
        try:
            with self.capture_guard():
                frame = source.grab()
        except CaptureError as error:
            raise ProtocolError(error.code, str(error), getattr(error, "hint", None)) from error
        frame = replace(frame, frame_seq=self._next_frame_seq())
        foreground = foreground_identity()
        # P1 8.7: publish through the seq-indexed path so the just-signed
        # full-frame URL can still fetch exactly this frame later.
        self._publish_frame(frame)
        with self._lock:
            self.last_foreground = foreground
        return self._capture_result(
            frame,
            started,
            foreground,
            source_name=name,
            privacy_blocked=blocked,
        )

    def _loop(self, fps: float) -> None:
        interval = 1.0 / fps
        previous: Optional[Frame] = None
        consecutive_errors = 0
        next_at = time.perf_counter()
        while not self._stop.is_set():
            started = time.perf_counter()
            if self._privacy_should_block():
                # Hard privacy: do not grab pixels and invalidate any cached
                # frame so /frame cannot serve the previous sensitive screen.
                previous = None
                with self._lock:
                    self._clear_frame_caches_locked()
                time.sleep(interval)
                continue
            try:
                # P1 8.8: background diff ticks are not model-facing images, so
                # they skip capture_guard() — hiding the overlay at 8-15 fps
                # would visibly strobe the virtual cursor. On-demand captures
                # (capture_now / capture_window) are guarded instead.
                frame = self._source.grab()
            except CaptureError as error:
                consecutive_errors += 1
                self.proto.error("E_CAPTURE", str(error), fatal=False)
                if consecutive_errors >= 3:
                    with self._lock:
                        self.state = "stopped"
                        source = self._source
                        self._source = None
                        self._clear_frame_caches_locked()
                    if source is not None:
                        try:
                            source.close()
                        except Exception:  # noqa: BLE001
                            pass
                    self.proto.event("vision.stopped", reason="capture-error")
                    return
                time.sleep(min(1.0, interval * consecutive_errors))
                continue
            capture_ms = (time.perf_counter() - started) * 1000.0
            consecutive_errors = 0
            frame = replace(frame, frame_seq=self._next_frame_seq())
            foreground = foreground_identity()

            result = compare(previous, frame, threshold=self.defaults["threshold"])
            previous = frame
            rois = [roi.as_dict(index + 1) for index, roi in enumerate(result.rois)]
            screen = {"width": frame.width, "height": frame.height, "scale": frame.scale}
            with self._lock:
                self.frames += 1
                self.capture_ms = capture_ms
                self.diff_ms = result.diff_ms
                self._remember_frame_locked(frame)
                self.last_foreground = foreground
                if result.rois:
                    self.diffs += 1
                    self._change_id += 1
                    self._last_change = {
                        "change_id": int(self._change_id),
                        "frame_id": int(frame.frame_seq),
                        "at": int(self._latest_captured_at),
                        "screen": screen,
                        "rois": rois,
                        "foreground": dict(foreground or {}),
                    }
                    # Wake observe/wait immediately; the caller gets one snapshot.
                    self._change_cond.notify_all()
                self._frame_times.append(started)
                if len(self._frame_times) > 60:
                    self._frame_times = self._frame_times[-60:]
                if len(self._frame_times) >= 2:
                    span = self._frame_times[-1] - self._frame_times[0]
                    if span > 0:
                        self.fps_actual = (len(self._frame_times) - 1) / span

            if result.rois:
                try:
                    self.proto.event(
                        "vision.diff",
                        screen=screen,
                        rois=rois,
                        foreground=foreground,
                        stats={
                            "frame": self.frames,
                            "captureMs": round(capture_ms, 3),
                            "diffMs": round(result.diff_ms, 3),
                            "changedCells": result.changed_cells,
                            "cellTotal": result.cell_total,
                        },
                    )
                except Exception as error:  # noqa: BLE001
                    with self._lock:
                        self.dropped += 1
                    print(f"vhcu-daemon: diff emit failed: {error}", flush=True)

            next_at += interval
            now = time.perf_counter()
            with self._lock:
                self.loop_lag_ms = max(0.0, (now - next_at) * 1000.0)
            sleep_for = next_at - now
            if sleep_for > 0:
                self._stop.wait(sleep_for)
            else:
                next_at = now  # fell behind: do not accumulate debt


def _privacy_mode(mode: str) -> str:
    return "black_image" if str(mode) == "black_image" else "warning_image"


__all__ = ["MAX_FPS", "Runner", "available_sources"]
