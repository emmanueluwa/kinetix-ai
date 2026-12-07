from __future__ import annotations

import io
import uuid
from dataclasses import dataclass

import boto3
from botocore.config import Config as BotoConfig
from PIL import Image, ImageOps

from app.core.config import Settings

_DEFAULT_WEBP_QUALITY = 84
_DEFAULT_WEBP_METHOD = 4
_MAX_IMAGE_PIXELS = 40_000_000  # ~40 MP decompression bomb guard

Image.MAX_IMAGE_PIXELS = _MAX_IMAGE_PIXELS


@dataclass(frozen=True)
class PresignedUploadResult:
    object_key: str
    upload_url: str
    expires_in: int


class ObjectStorageService:
    """S3 / Cloudflare R2 client for private physique photos and EXIF sanitization."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.bucket = settings.s3_bucket_name
        self.client = boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint_url,
            aws_access_key_id=settings.s3_access_key_id.get_secret_value(),
            aws_secret_access_key=settings.s3_secret_access_key.get_secret_value(),
            region_name=settings.s3_region,
            config=BotoConfig(
                signature_version="s3v4",
                max_pool_connections=32,
                connect_timeout=5,
                read_timeout=15,
                retries={"max_attempts": 2, "mode": "standard"},
            ),
        )

    def close(self) -> None:
        client = getattr(self, "client", None)
        if client is not None:
            close_fn = getattr(client, "close", None)
            if callable(close_fn):
                close_fn()

    def create_presigned_upload(
        self,
        user_id: uuid.UUID,
        category: str = "raw",
        content_type: str = "image/jpeg",
    ) -> PresignedUploadResult:
        """Issue a short-lived presigned PUT URL scoped strictly to the tenant's prefix."""
        ext = "webp" if content_type == "image/webp" else "jpg"
        object_key = f"users/{user_id}/{category}/{uuid.uuid4()}.{ext}"

        upload_url: str = self.client.generate_presigned_url(
            ClientMethod="put_object",
            Params={
                "Bucket": self.bucket,
                "Key": object_key,
                "ContentType": content_type,
            },
            ExpiresIn=self.settings.presigned_url_expiry_seconds,
        )
        return PresignedUploadResult(
            object_key=object_key,
            upload_url=upload_url,
            expires_in=self.settings.presigned_url_expiry_seconds,
        )

    def create_presigned_read_url(self, object_key: str, expires_in: int = 300) -> str:
        """Generate a temporary read URL so private photos are never exposed publicly."""
        bounded_expiry = max(1, min(int(expires_in), self.settings.presigned_url_expiry_seconds))
        return str(
            self.client.generate_presigned_url(
                ClientMethod="get_object",
                Params={"Bucket": self.bucket, "Key": object_key},
                ExpiresIn=bounded_expiry,
            )
        )

    def download_bytes(self, object_key: str) -> bytes:
        response = self.client.get_object(Bucket=self.bucket, Key=object_key)
        body = response["Body"]
        try:
            data: bytes = body.read()
            return data
        finally:
            body.close()

    def upload_bytes(
        self,
        object_key: str,
        data: bytes,
        content_type: str = "image/webp",
    ) -> None:
        self.client.put_object(
            Bucket=self.bucket,
            Key=object_key,
            Body=data,
            ContentType=content_type,
        )

    def delete_object_best_effort(self, object_key: str) -> None:
        if not object_key:
            return
        try:
            self.client.delete_object(Bucket=self.bucket, Key=object_key)
        except Exception:
            # Ignore missing objects or transient storage errors during cleanup
            return

    @staticmethod
    def strip_exif_and_encode_webp(raw_bytes: bytes, max_dimension: int = 1280) -> bytes:
        """Remove EXIF metadata, apply orientation, cap resolution, and encode to WebP."""
        safe_max = max(64, min(int(max_dimension), 4096))
        with Image.open(io.BytesIO(raw_bytes)) as img:
            oriented = ImageOps.exif_transpose(img).convert("RGB")
            oriented.thumbnail((safe_max, safe_max), Image.Resampling.LANCZOS)

            # Re-encoding a fresh RGB image without passing EXIF/ICC info strips metadata cleanly.
            buffer = io.BytesIO()
            oriented.save(
                buffer,
                format="WEBP",
                quality=_DEFAULT_WEBP_QUALITY,
                method=_DEFAULT_WEBP_METHOD,
            )
            return buffer.getvalue()
