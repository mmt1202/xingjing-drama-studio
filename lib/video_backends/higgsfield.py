"""Higgsfield Seedance video endpoints, uploads and asynchronous request lifecycle."""

from __future__ import annotations

import asyncio
import mimetypes
import re
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import httpx

from lib.config.registry import model_info_for
from lib.video_backends.base import (
    ProviderJobIdPersistenceMixin,
    VideoCapabilities,
    VideoCapabilityError,
    VideoGenerationRequest,
    VideoGenerationResult,
    download_video,
    poll_with_retry,
    should_retry_poll,
)

BASE_URL = "https://api.higgsfield.ai"
MODELS = ("bytedance/seedance-2.0", "bytedance/seedance-2.5")
ASPECT_RATIOS = ("9:16", "16:9", "1:1", "4:3", "3:4", "21:9")


class HiggsfieldVideoBackend(ProviderJobIdPersistenceMixin):
    def __init__(self, *, api_key: str, model: str, base_url: str | None = None, **_kwargs) -> None:
        if not re.fullmatch(r"[A-Za-z0-9-]+:[A-Za-z0-9_-]+", api_key):
            raise ValueError("Higgsfield requires KEY_ID:KEY_SECRET")
        if (base_url or BASE_URL).rstrip("/") != BASE_URL:
            raise ValueError("Higgsfield credentials require the production API origin")
        self.video_capabilities_for_model(model)
        self._model = model
        self._headers = {"Authorization": f"Key {api_key}"}

    @property
    def name(self) -> str:
        return "higgsfield"

    @property
    def model(self) -> str:
        return self._model

    @staticmethod
    def video_capabilities_for_model(model: str) -> VideoCapabilities:
        if model not in MODELS:
            raise VideoCapabilityError("Unsupported Higgsfield model")
        return VideoCapabilities(first_frame=True, last_frame=True, max_reference_images=9)

    @property
    def video_capabilities(self) -> VideoCapabilities:
        return self.video_capabilities_for_model(self.model)

    def validate_request(self, request: VideoGenerationRequest) -> None:
        info = model_info_for(self.name, self.model)
        if (
            info is None
            or type(request.duration_seconds) is not int
            or request.duration_seconds not in info.supported_durations
            or request.resolution not in info.resolutions
            or request.aspect_ratio not in (*ASPECT_RATIOS, "adaptive")
            or type(request.generate_audio) is not bool
            or not request.prompt.strip()
            or request.end_image
            and not request.start_image
            or request.start_image
            and request.reference_images
            or len(request.reference_images or []) > self.video_capabilities.max_reference_images
            or request.reference_audio_files
            or request.seed is not None
            or request.service_tier != "default"
        ):
            raise VideoCapabilityError("Unsupported Higgsfield video parameters")

    @staticmethod
    def api_url(value: object) -> str:
        if not isinstance(value, str):
            raise ValueError("Missing Higgsfield lifecycle URL")
        parsed = urlsplit(value)
        if (
            parsed.scheme != "https"
            or parsed.netloc != "api.higgsfield.ai"
            or not parsed.path.startswith("/requests/")
            or parsed.fragment
        ):
            raise ValueError("Invalid Higgsfield lifecycle URL")
        return value

    async def upload(self, client: httpx.AsyncClient, path: Path) -> str:
        content_type = mimetypes.guess_type(path.name)[0]
        if content_type not in {"image/jpeg", "image/png", "image/webp"} or path.stat().st_size > 20 * 1024 * 1024:
            raise ValueError("Higgsfield images must be JPEG, PNG or WebP up to 20 MiB")
        response = await client.post(
            f"{BASE_URL}/files/generate-upload-url", headers=self._headers, json={"content_type": content_type}
        )
        response.raise_for_status()
        upload = response.json()
        for field in ("upload_url", "public_url"):
            parsed = urlsplit(upload.get(field, ""))
            if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
                raise ValueError("Invalid Higgsfield upload URL")
        # Storage receives only its presigned headers; the API credential stays on the API origin.
        headers = upload.get("upload_headers") or {"Content-Type": content_type}
        if not isinstance(headers, dict) or any(k.lower() in {"authorization", "cookie", "host"} for k in headers):
            raise ValueError("Invalid Higgsfield upload headers")
        response = await client.put(
            upload["upload_url"], content=await asyncio.to_thread(path.read_bytes), headers=headers
        )
        response.raise_for_status()
        return upload["public_url"]

    async def prepare_payload(self, client: httpx.AsyncClient, request: VideoGenerationRequest) -> tuple[str, dict]:
        self.validate_request(request)
        payload: dict = {
            "prompt": request.prompt,
            "duration": request.duration_seconds,
            "resolution": request.resolution,
            "generate_audio": request.generate_audio is not False,
        }
        if request.start_image:
            endpoint = "image-to-video"
            payload["image_url"] = await self.upload(client, Path(request.start_image))
            if request.end_image:
                payload["end_image_url"] = await self.upload(client, Path(request.end_image))
        else:
            endpoint = "reference-to-video" if request.reference_images else "text-to-video"
            payload["aspect_ratio"] = request.aspect_ratio
            if request.reference_images:
                payload["image_urls"] = [await self.upload(client, Path(image)) for image in request.reference_images]
        return f"{self.model}/{endpoint}", payload

    async def submit_once(self, client: httpx.AsyncClient, endpoint: str, payload: dict, key: str) -> dict:
        if endpoint not in {
            f"{self.model}/{mode}" for mode in ("text-to-video", "image-to-video", "reference-to-video")
        }:
            raise ValueError("Invalid Higgsfield model endpoint")
        response = await client.post(
            f"{BASE_URL}/{endpoint}", json=payload, headers={**self._headers, "Idempotency-Key": key}
        )
        response.raise_for_status()
        receipt = response.json()
        if not isinstance(receipt.get("request_id"), str) or not receipt["request_id"]:
            raise ValueError("Missing Higgsfield request ID")
        self.api_url(receipt.get("status_url"))
        self.api_url(receipt.get("cancel_url"))
        return receipt

    async def query_task(self, client: httpx.AsyncClient, status_url: str) -> dict:
        response = await client.get(self.api_url(status_url), headers=self._headers)
        response.raise_for_status()
        result = response.json()
        if result.get("status") not in {"queued", "in_progress", "completed", "failed", "nsfw", "canceled"}:
            raise ValueError("Invalid Higgsfield request state")
        return result

    async def cancel_pending_task(self, client: httpx.AsyncClient, cancel_url: str) -> bool:
        response = await client.post(self.api_url(cancel_url), headers=self._headers)
        if response.status_code == 400:
            return False
        response.raise_for_status()
        return response.status_code == 202

    @staticmethod
    def video_url(result: dict) -> str:
        video = result.get("video")
        value = video.get("url") if isinstance(video, dict) else None
        if not isinstance(value, str) or urlsplit(value).scheme != "https":
            raise ValueError("Missing Higgsfield video output")
        return value

    async def generate(self, request: VideoGenerationRequest) -> VideoGenerationResult:
        async with httpx.AsyncClient(timeout=httpx.Timeout(90, connect=10)) as client:
            endpoint, payload = await self.prepare_payload(client, request)
            receipt = await self.submit_once(client, endpoint, payload, request.task_id or str(uuid4()))
            await self._persist_provider_job_id(request, receipt["request_id"], provider=self.name)
            return await self._finish(client, receipt["status_url"], receipt["request_id"], request)

    async def resume_video(self, job_id: str, request: VideoGenerationRequest) -> VideoGenerationResult:
        if not re.fullmatch(r"[A-Za-z0-9-]+", job_id):
            raise ValueError("Invalid Higgsfield request ID")
        async with httpx.AsyncClient(timeout=30) as client:
            return await self._finish(client, f"{BASE_URL}/requests/{job_id}/status", job_id, request)

    async def _finish(self, client: httpx.AsyncClient, url: str, job_id: str, request: VideoGenerationRequest):
        result = await poll_with_retry(
            poll_fn=lambda: self.query_task(client, url),
            is_done=lambda value: value["status"] in {"completed", "failed", "nsfw", "canceled"},
            is_failed=lambda value: (
                f"Higgsfield {value['status']}" if value["status"] in {"failed", "nsfw", "canceled"} else None
            ),
            poll_interval=10,
            max_wait=3600,
            retry_if=should_retry_poll,
            label="Higgsfield",
        )
        video_url = self.video_url(result)
        await download_video(video_url, request.output_path)
        return VideoGenerationResult(
            video_path=request.output_path,
            provider=self.name,
            model=self.model,
            duration_seconds=request.duration_seconds,
            video_uri=video_url,
            task_id=job_id,
            generate_audio=request.generate_audio is not False,
        )
