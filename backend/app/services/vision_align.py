from __future__ import annotations

import io
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision
from PIL import Image, ImageOps

_MAX_LONG_EDGE_PX = 1024
_MAX_IMAGE_PIXELS = 40_000_000
_WEBP_QUALITY = 80
_MIN_TILT_CORRECTION_DEG = 0.25
_MAX_TILT_CORRECTION_DEG = 25.0
_MIN_KEYPOINT_VISIBILITY = 0.4

Image.MAX_IMAGE_PIXELS = _MAX_IMAGE_PIXELS


@dataclass
class AlignmentResult:
    aligned_image_bytes: bytes
    pose_detected: bool
    shoulder_to_waist_ratio: float | None = None
    waist_to_hip_ratio: float | None = None
    landmarks_summary: dict[str, Any] = field(default_factory=dict)


def _default_model_path() -> Path:
    # backend/app/services/vision_align.py -> parents[2] is backend/
    backend_root = Path(__file__).resolve().parents[2]
    candidate = backend_root / "models" / "pose_landmarker_full.task"
    if candidate.exists():
        return candidate
    return Path("models/pose_landmarker_full.task")


class PhysiqueVisionNormalizer:
    """Normalizes image orientation/roll and estimates torso proportions via MediaPipe PoseLandmarker."""

    def __init__(self, model_path: str | Path | None = None) -> None:
        resolved_path = Path(model_path) if model_path is not None else _default_model_path()
        if not resolved_path.exists():
            raise FileNotFoundError(
                f"PoseLandmarker model not found at '{resolved_path}'. "
                "Download pose_landmarker_full.task into backend/models/."
            )

        base_options = mp_python.BaseOptions(model_asset_path=str(resolved_path))
        options = mp_vision.PoseLandmarkerOptions(
            base_options=base_options,
            running_mode=mp_vision.RunningMode.IMAGE,
            num_poses=1,
            min_pose_detection_confidence=0.5,
            min_pose_presence_confidence=0.5,
            min_tracking_confidence=0.5,
        )
        self._landmarker: mp_vision.PoseLandmarker | None = mp_vision.PoseLandmarker.create_from_options(options)

    def close(self) -> None:
        landmarker = getattr(self, "_landmarker", None)
        if landmarker is not None:
            landmarker.close()
            self._landmarker = None

    def __del__(self) -> None:
        self.close()

    @staticmethod
    def _cap_long_edge(pil_img: Image.Image, max_edge: int = _MAX_LONG_EDGE_PX) -> Image.Image:
        width, height = pil_img.size
        longest = max(width, height)
        if longest <= max_edge:
            return pil_img
        scale = max_edge / float(longest)
        new_w = max(1, int(round(width * scale)))
        new_h = max(1, int(round(height * scale)))
        return pil_img.resize((new_w, new_h), Image.Resampling.LANCZOS)

    @classmethod
    def _decode_oriented_rgb_bgr(cls, image_bytes: bytes) -> tuple[np.ndarray, np.ndarray]:
        if not isinstance(image_bytes, (bytes, bytearray)) or not image_bytes:
            raise ValueError("Image payload is empty or invalid.")
        try:
            with Image.open(io.BytesIO(image_bytes)) as pil_img:
                transposed = ImageOps.exif_transpose(pil_img).convert("RGB")
                capped = cls._cap_long_edge(transposed)
                rgb = np.ascontiguousarray(np.array(capped))
                bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
                return rgb, bgr
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError("Unable to decode image bytes for pose normalization.") from exc

    def normalize_and_measure(self, image_bytes: bytes) -> AlignmentResult:
        landmarker = self._landmarker
        if landmarker is None:
            raise RuntimeError("PhysiqueVisionNormalizer has already been closed.")

        rgb, bgr = self._decode_oriented_rgb_bgr(image_bytes)
        h, w, _ = bgr.shape
        mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        detection = landmarker.detect(mp_image)

        if not detection.pose_landmarks or len(detection.pose_landmarks) == 0:
            return AlignmentResult(
                aligned_image_bytes=self._encode_webp(bgr),
                pose_detected=False,
                shoulder_to_waist_ratio=None,
                waist_to_hip_ratio=None,
                landmarks_summary={
                    "detected": False,
                    "landmark_count": 0,
                    "keypoints": {},
                },
            )

        landmarks = detection.pose_landmarks[0]
        # MediaPipe Pose indices: 11 = left shoulder, 12 = right shoulder, 23 = left hip, 24 = right hip
        l_sh = landmarks[11]
        r_sh = landmarks[12]
        l_hip = landmarks[23]
        r_hip = landmarks[24]

        vis_l_sh = float(getattr(l_sh, "visibility", 0.0) or 0.0)
        vis_r_sh = float(getattr(r_sh, "visibility", 0.0) or 0.0)
        vis_l_hip = float(getattr(l_hip, "visibility", 0.0) or 0.0)
        vis_r_hip = float(getattr(r_hip, "visibility", 0.0) or 0.0)

        torso_visible = min(vis_l_sh, vis_r_sh, vis_l_hip, vis_r_hip) >= _MIN_KEYPOINT_VISIBILITY

        shoulder_width_px = math.hypot((r_sh.x - l_sh.x) * w, (r_sh.y - l_sh.y) * h)
        hip_width_px = math.hypot((r_hip.x - l_hip.x) * w, (r_hip.y - l_hip.y) * h)

        dy = (r_sh.y - l_sh.y) * h
        dx = (r_sh.x - l_sh.x) * w
        tilt_deg = math.degrees(math.atan2(dy, dx)) if abs(dx) > 1e-6 else 0.0

        center_x = ((l_sh.x + r_sh.x + l_hip.x + r_hip.x) / 4.0) * w
        center_y = ((l_sh.y + r_sh.y + l_hip.y + r_hip.y) / 4.0) * h

        # Skip warp for near-level frames; avoid aggressive rotation on noisy partial detections
        if torso_visible and _MIN_TILT_CORRECTION_DEG <= abs(tilt_deg) <= _MAX_TILT_CORRECTION_DEG:
            rot_matrix = cv2.getRotationMatrix2D((center_x, center_y), tilt_deg, 1.0)
            aligned = cv2.warpAffine(
                bgr,
                rot_matrix,
                (w, h),
                flags=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_REPLICATE,
            )
        else:
            aligned = bgr

        s_to_w: float | None = None
        w_to_h: float | None = None

        if torso_visible:
            sh_mid_x = ((l_sh.x + r_sh.x) / 2.0) * w
            sh_mid_y = ((l_sh.y + r_sh.y) / 2.0) * h
            hip_mid_x = ((l_hip.x + r_hip.x) / 2.0) * w
            hip_mid_y = ((l_hip.y + r_hip.y) / 2.0) * h

            waist_y = int(round(sh_mid_y + 0.62 * (hip_mid_y - sh_mid_y)))
            waist_center_x = int(round(sh_mid_x + 0.62 * (hip_mid_x - sh_mid_x)))
            waist_width_px = self._estimate_horizontal_span_px(
                aligned,
                y_px=waist_y,
                center_x_px=waist_center_x,
                max_half_width_px=max(int(max(shoulder_width_px, hip_width_px) * 0.75), 30),
            )

            s_to_w = round(shoulder_width_px / waist_width_px, 3) if waist_width_px and waist_width_px > 1.0 else None
            w_to_h = round(waist_width_px / hip_width_px, 3) if waist_width_px and hip_width_px > 1.0 else None

        keypoints = {
            "left_shoulder": {
                "x": round(l_sh.x, 4),
                "y": round(l_sh.y, 4),
                "visibility": round(vis_l_sh, 3),
            },
            "right_shoulder": {
                "x": round(r_sh.x, 4),
                "y": round(r_sh.y, 4),
                "visibility": round(vis_r_sh, 3),
            },
            "left_hip": {
                "x": round(l_hip.x, 4),
                "y": round(l_hip.y, 4),
                "visibility": round(vis_l_hip, 3),
            },
            "right_hip": {
                "x": round(r_hip.x, 4),
                "y": round(r_hip.y, 4),
                "visibility": round(vis_r_hip, 3),
            },
        }
        landmarks_summary = {
            "detected": True,
            "torso_visible": torso_visible,
            "landmark_count": len(landmarks),
            "tilt_deg": round(tilt_deg, 2),
            "keypoints": keypoints,
        }

        return AlignmentResult(
            aligned_image_bytes=self._encode_webp(aligned),
            pose_detected=True,
            shoulder_to_waist_ratio=s_to_w,
            waist_to_hip_ratio=w_to_h,
            landmarks_summary=landmarks_summary,
        )

    def normalize_and_measure_from_raw(self, raw_bytes: bytes) -> AlignmentResult:
        """Single-pass decode, EXIF transpose, cap, and pose alignment without double WebP encoding."""
        return self.normalize_and_measure(raw_bytes)

    @staticmethod
    def _estimate_horizontal_span_px(
        bgr_image: np.ndarray,
        y_px: int,
        center_x_px: int,
        max_half_width_px: int,
    ) -> float | None:
        h, w, _ = bgr_image.shape
        if y_px < 0 or y_px >= h:
            return None

        left_bound = max(0, center_x_px - max_half_width_px)
        right_bound = min(w, center_x_px + max_half_width_px + 1)
        if right_bound - left_bound < 10 or center_x_px <= left_bound or center_x_px >= right_bound:
            return None

        # Compute luma only on the horizontal span needed instead of converting the full image.
        span_bgr = bgr_image[y_px, left_bound:right_bound].astype(np.float32)
        luma = 0.114 * span_bgr[:, 0] + 0.587 * span_bgr[:, 1] + 0.299 * span_bgr[:, 2]
        grad = np.abs(np.gradient(luma))

        split_idx = center_x_px - left_bound
        left_slice = grad[:split_idx]
        right_slice = grad[split_idx:]
        if left_slice.size == 0 or right_slice.size == 0:
            return None

        left_peak_idx = left_bound + int(np.argmax(left_slice))
        right_peak_idx = center_x_px + int(np.argmax(right_slice))
        span = float(right_peak_idx - left_peak_idx)
        return span if span > 5.0 else None

    @staticmethod
    def _encode_webp(bgr_image: np.ndarray, quality: int = _WEBP_QUALITY) -> bytes:
        ok, buf = cv2.imencode(".webp", bgr_image, [int(cv2.IMWRITE_WEBP_QUALITY), quality])
        if not ok:
            raise RuntimeError("Failed to encode normalized image to WebP.")
        return buf.tobytes()
