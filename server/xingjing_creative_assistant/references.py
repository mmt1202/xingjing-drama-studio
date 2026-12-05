from __future__ import annotations

import asyncio
import html
import json
import math
import re
import shutil
import sys
import tempfile
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Any
from uuid import uuid4

from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import select

from lib.db import async_session_factory
from lib.text_backends.base import ImageInput
from server.xingjing_generation_runtime.artifact_storage import (
    GeneratedArtifactStorageError,
    LocalGenerationArtifactStore,
)

from .models import ReferenceRow
from .types import CreativeError

MAX_UPLOAD_BYTES = 32 * 1024 * 1024
MAX_IMAGE_PIXELS = 32_000_000
PROBE_TIMEOUT = 8
FRAME_TIMEOUT = 12
MAX_VIDEO_SECONDS = 180
IMAGE_FORMATS = {"PNG": ".png", "JPEG": ".jpg", "WEBP": ".webp"}
VIDEO_PTS = re.compile(r"\bpts_time:(-?[0-9]+(?:\.[0-9]+)?)")


@dataclass(frozen=True, slots=True)
class CreativeReference:
    id: str
    workspace_id: str
    project_id: str
    actor_id: str
    topic: str
    name: str
    kind: str
    media_type: str
    size_bytes: int
    sha256: str
    object_key: str

    def public(self) -> dict[str, Any]:
        return {"id": self.id, "fileName": self.name, "kind": self.kind, "mediaType": self.media_type}


@dataclass(frozen=True, slots=True)
class VideoInfo:
    length: float
    start_time: float
    format: str
    suffix: str


def _reference(row: ReferenceRow) -> CreativeReference:
    return CreativeReference(
        id=row.id,
        workspace_id=row.workspace_id,
        project_id=row.project_id,
        actor_id=row.actor_id,
        topic=row.topic,
        name=row.name,
        kind=row.kind,
        media_type=row.media_type,
        size_bytes=row.size_bytes,
        sha256=row.sha256,
        object_key=row.object_key,
    )


async def get_reference(
    workspace_id: str, project_id: str, actor_id: str, reference_id: str
) -> CreativeReference | None:
    async with async_session_factory() as session:
        row = await session.scalar(
            select(ReferenceRow).where(
                ReferenceRow.id == reference_id,
                ReferenceRow.workspace_id == workspace_id,
                ReferenceRow.project_id == project_id,
                ReferenceRow.actor_id == actor_id,
            )
        )
        return _reference(row) if row else None


def _file_name(filename: str) -> str:
    name = filename.replace("\\", "/").rsplit("/", 1)[-1]
    return "".join(char for char in name if char.isprintable()).strip()[:200] or "reference"


def _static_image_suffix(path: Path) -> str | None:
    try:
        with Image.open(path) as image:
            suffix = IMAGE_FORMATS.get(image.format or "")
            width, height = image.size
            if suffix is None or getattr(image, "n_frames", 1) != 1 or width * height > MAX_IMAGE_PIXELS:
                raise CreativeError("CREATIVE_REFERENCE_FORMAT")
            image.verify()
            return suffix
    except UnidentifiedImageError:
        return None
    except (OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise CreativeError("CREATIVE_REFERENCE_FORMAT") from error


async def _run_media(command: Sequence[str], timeout: int) -> tuple[bytes, bytes]:
    if sys.platform == "win32" and isinstance(asyncio.get_running_loop(), asyncio.SelectorEventLoop):
        return await asyncio.to_thread(_run_media_windows, command, timeout)
    try:
        proc = await asyncio.create_subprocess_exec(
            *command, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
    except (OSError, NotImplementedError) as error:
        raise CreativeError("CREATIVE_VIDEO_UNAVAILABLE", 503) from error
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout)
    except (TimeoutError, asyncio.CancelledError):
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            await proc.wait()
        raise
    if proc.returncode:
        raise CreativeError("CREATIVE_REFERENCE_FORMAT")
    return stdout, stderr


def _run_media_windows(command: Sequence[str], timeout: int) -> tuple[bytes, bytes]:
    # Uvicorn uses SelectorEventLoop with --reload on Windows. Launch the bounded decoder on a Proactor loop.
    with asyncio.Runner(loop_factory=getattr(asyncio, "ProactorEventLoop")) as runner:
        return runner.run(_run_media(command, timeout))


async def _probe_video(path: Path, header: bytes) -> VideoInfo:
    if header[4:8] == b"ftyp":
        format = "mov"
        suffix = ".mov" if header[8:12] == b"qt  " else ".mp4"
    elif header.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in header:
        format, suffix = "matroska", ".webm"
    else:
        raise CreativeError("CREATIVE_REFERENCE_FORMAT")
    executable = shutil.which("ffprobe")
    if not executable:
        raise CreativeError("CREATIVE_VIDEO_UNAVAILABLE", 503)
    try:
        stdout, _ = await _run_media(
            [
                executable,
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-f",
                format,
                "-select_streams",
                "V:0",
                "-show_entries",
                "stream=duration,width,height:format=duration,start_time",
                "-of",
                "json",
                str(path),
            ],
            PROBE_TIMEOUT,
        )
        data = json.loads(stdout)
        stream = data.get("streams", [])[0]
        size = int(stream["width"]) * int(stream["height"])
        stream_duration = stream.get("duration")
        duration = float(
            data.get("format", {}).get("duration", 0) if stream_duration in {None, "N/A"} else stream_duration
        )
        timing = data.get("format", {}).get("start_time")
        start_time = 0.0 if timing in {None, "N/A"} else float(timing)
    except (ValueError, TimeoutError, TypeError, KeyError, IndexError) as error:
        if isinstance(error, CreativeError):
            raise
        raise CreativeError("CREATIVE_REFERENCE_FORMAT") from error
    if (
        not math.isfinite(duration)
        or not math.isfinite(start_time)
        or duration <= 0
        or not 0 < size <= MAX_IMAGE_PIXELS
    ):
        raise CreativeError("CREATIVE_REFERENCE_FORMAT")
    if duration > MAX_VIDEO_SECONDS:
        raise CreativeError("CREATIVE_VIDEO_TOO_LONG", 413)
    return VideoInfo(duration, start_time, format, suffix)


async def reference_video_info(path: Path) -> VideoInfo:
    with path.open("rb") as source:
        header = source.read(128)
    return await _probe_video(path, header)


async def _embedded_captions(executable: str, path: Path, video: VideoInfo) -> list[dict[str, object]]:
    try:
        data, _ = await _run_media(
            [
                executable,
                "-nostdin",
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-f",
                video.format,
                "-i",
                str(path),
                "-map",
                "0:s:0",
                "-t",
                str(video.length),
                "-fs",
                "262144",
                "-f",
                "srt",
                "-",
            ],
            8,
        )
    except (TimeoutError, CreativeError):
        return []
    timestamp = r"(\d{2}):(\d{2}):(\d{2}),(\d{3})"
    clock = re.compile(rf"{timestamp} --> {timestamp}")

    def milliseconds(parts: tuple[str, ...]) -> int:
        h, m, s, ms = map(int, parts)
        return ((h * 60 + m) * 60 + s) * 1000 + ms

    result: list[dict[str, object]] = []
    for block in data.decode("utf-8-sig", "replace").replace("\r\n", "\n").split("\n\n"):
        lines = block.strip().splitlines()
        if len(lines) < 3 or not (match := clock.fullmatch(lines[1])):
            continue
        start = milliseconds(match.groups()[:4])
        end = min(milliseconds(match.groups()[4:]), round(video.length * 1000))
        text = html.unescape(re.sub(r"</?[^>]+>", "", "\n".join(lines[2:]))).strip()
        if text and 0 <= start < end:
            result.append({"startMs": start, "endMs": end, "text": text[:2000]})
        if len(result) == 500:
            break
    return result


async def reference_cuts(path: Path) -> dict[str, object]:
    video = await reference_video_info(path)
    duration = max(1, round(video.length * 1000))
    result: dict[str, object] = {"durationMs": duration, "cutsMs": [], "detection": "manual"}
    executable = shutil.which("ffmpeg")
    if not executable:
        return result
    result["captions"] = await _embedded_captions(executable, path, video)
    try:
        _, log = await _run_media(
            [
                executable,
                "-nostdin",
                "-hide_banner",
                "-nostats",
                "-threads",
                "1",
                "-protocol_whitelist",
                "file",
                "-f",
                video.format,
                "-i",
                str(path),
                "-map",
                "0:V:0",
                "-an",
                "-sn",
                "-dn",
                "-filter_threads",
                "1",
                "-vf",
                "scale=160:-2,setsar=1,setpts=PTS-STARTPTS,select='gt(scene,0.25)',showinfo",
                "-frames:v",
                "80",
                "-f",
                "null",
                "-",
            ],
            35,
        )
    except (TimeoutError, CreativeError):
        return result
    positions = sorted({round(float(time) * 1000) for time in VIDEO_PTS.findall(log.decode("utf-8", "replace"))})
    cuts: list[int] = []
    for position in positions:
        if position - (cuts[-1] if cuts else 0) >= 150 and duration - position >= 150:
            cuts.append(position)
    return {**result, "cutsMs": cuts[:79], "detection": "limited" if len(positions) >= 80 else "complete"}


async def _write_upload(path: Path, blocks: AsyncIterator[bytes]) -> bytes:
    total = 0
    header = b""
    with path.open("xb") as file:
        async for block in blocks:
            total += len(block)
            if total > MAX_UPLOAD_BYTES:
                raise CreativeError("CREATIVE_REFERENCE_TOO_LARGE", 413)
            if len(header) < 128:
                header = (header + block[:128])[:128]
            file.write(block)
    if total <= 0:
        raise CreativeError("CREATIVE_REFERENCE_FORMAT")
    return header


async def store_reference(
    store: LocalGenerationArtifactStore,
    *,
    workspace_id: str,
    project_id: str,
    actor_id: str,
    topic: str,
    filename: str,
    blocks: AsyncIterator[bytes],
) -> CreativeReference:
    reference_id = f"creative-ref-{uuid4().hex}"
    with tempfile.TemporaryDirectory(prefix="xingjing-creative-") as temporary:
        source_root = Path(temporary)
        initial = source_root / "reference.upload"
        header = await _write_upload(initial, blocks)
        suffix = await asyncio.to_thread(_static_image_suffix, initial)
        kind = "image" if suffix else "video"
        if suffix is None:
            suffix = (await _probe_video(initial, header)).suffix
        source = initial.rename(initial.with_suffix(suffix))
        artifact = await store.import_project_file(
            project_root=source_root,
            workspace_id=workspace_id,
            project_id=project_id,
            task_id="creative-references",
            asset_id=reference_id,
            media_type=kind,
            source_path=source,
        )
    row = ReferenceRow(
        id=reference_id,
        workspace_id=workspace_id,
        project_id=project_id,
        actor_id=actor_id,
        topic=topic,
        name=_file_name(filename),
        kind=kind,
        media_type=artifact.mime_type,
        size_bytes=artifact.size_bytes,
        sha256=artifact.content_sha256,
        object_key=artifact.object_key,
        created_at=datetime.now(UTC),
    )
    try:
        async with async_session_factory() as session, session.begin():
            session.add(row)
            await session.flush()
            return _reference(row)
    except Exception:
        try:
            await asyncio.to_thread(store.resolve_object_key(artifact.object_key).unlink, missing_ok=True)
        except (GeneratedArtifactStorageError, OSError):
            pass
        raise


def resolve_verified_file(store: LocalGenerationArtifactStore, reference: CreativeReference) -> Path:
    try:
        path = store.resolve_object_key(reference.object_key)
        if path.stat().st_size != reference.size_bytes:
            raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE", 404)
        digest = sha256()
        with path.open("rb") as contents:
            while chunk := contents.read(1024 * 1024):
                digest.update(chunk)
    except (GeneratedArtifactStorageError, OSError) as error:
        raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE", 404) from error
    if digest.hexdigest() != reference.sha256:
        raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE", 404)
    return path


def prepare_vision_image(path: Path, output: Path) -> None:
    with Image.open(path) as image:
        upright = ImageOps.exif_transpose(image)
        upright.thumbnail((1024, 1024))
        if upright.mode not in {"RGB", "RGBA"}:
            upright = upright.convert("RGBA" if "transparency" in upright.info else "RGB")
        upright.save(output, format="PNG")


async def _frame(executable: str, path: Path, video: VideoInfo, position: float, output: Path) -> float | None:
    try:
        _, stderr = await _run_media(
            [
                executable,
                "-hide_banner",
                "-nostdin",
                "-loglevel",
                "info",
                "-protocol_whitelist",
                "file",
                "-f",
                video.format,
                "-threads",
                "2",
                "-ss",
                f"{position:.4f}",
                "-copyts",
                "-i",
                str(path),
                "-map",
                "0:V:0",
                "-frames:v",
                "1",
                "-an",
                "-sn",
                "-dn",
                "-vf",
                "scale=w='min(1024,iw)':h='min(1024,ih)':force_original_aspect_ratio=decrease,showinfo",
                "-threads",
                "1",
                str(output),
            ],
            FRAME_TIMEOUT,
        )
    except TimeoutError as error:
        raise CreativeError("CREATIVE_VIDEO_UNAVAILABLE", 503) from error
    if not output.is_file():
        return None
    pts = VIDEO_PTS.search(stderr.decode("utf-8", errors="replace"))
    return round(max(0, float(pts.group(1)) - video.start_time) if pts else position, 3)


async def vision_inputs(
    store: LocalGenerationArtifactStore,
    references: Sequence[CreativeReference],
    output_dir: Path,
) -> tuple[list[ImageInput], dict[str, list[float]]]:
    images: list[ImageInput] = []
    samples: dict[str, list[float]] = {}
    video_frames = min(8, 24 // max(1, sum(reference.kind == "video" for reference in references)))
    for reference in references:
        path = await asyncio.to_thread(resolve_verified_file, store, reference)
        if reference.kind == "image":
            output = output_dir / f"{reference.id}.png"
            await asyncio.to_thread(prepare_vision_image, path, output)
            images.append(ImageInput(path=output))
            continue
        executable = shutil.which("ffmpeg")
        if not executable:
            raise CreativeError("CREATIVE_VIDEO_UNAVAILABLE", 503)
        with path.open("rb") as source:
            video = await _probe_video(path, source.read(128))
        frame_count = min(video_frames, max(2, math.ceil(video.length * 2)))
        sample_times: list[float] = []
        for index in range(frame_count):
            position = video.length * index / frame_count
            output = output_dir / f"{reference.id}-{index}.png"
            timestamp = await _frame(executable, path, video, position, output)
            if timestamp is not None and timestamp not in sample_times:
                images.append(ImageInput(path=output))
                sample_times.append(timestamp)
        if not sample_times:
            raise CreativeError("CREATIVE_REFERENCE_FORMAT")
        samples[reference.id] = sample_times
    return images, samples
