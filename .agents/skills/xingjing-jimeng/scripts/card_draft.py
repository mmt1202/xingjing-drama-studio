"""Preview a Xingjing card locally or save it as an editable Jimeng canvas node."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Literal
from uuid import NAMESPACE_URL, UUID, uuid5
from zipfile import ZIP_STORED, BadZipFile, ZipFile

from pydantic import BaseModel, Field


class Source(BaseModel):
    workspaceId: str = Field(min_length=1)
    projectId: str = Field(min_length=1)
    cardId: str = Field(min_length=1)


class Reference(BaseModel):
    file: str = Field(pattern=r"^references/[0-9]{2}\.(?:jpg|png|webp|gif|avif|mp4|mov|webm)$")
    role: Literal[
        "identity",
        "wardrobe",
        "environment",
        "appearance",
        "composition",
        "motion",
        "firstFrame",
        "lastFrame",
        "instruction",
        "sourceCandidate",
    ]
    name: str

    @property
    def video(self) -> bool:
        return self.file.endswith((".mp4", ".mov", ".webm"))


class Card(BaseModel):
    format: Literal["xingjing-jimeng-card"]
    version: Literal[1]
    title: str = Field(min_length=1, max_length=512)
    source: Source
    media: Literal["image", "video"]
    prompt: str = Field(min_length=1)
    aspectRatio: Literal["9:16", "16:9", "1:1"]
    durationSeconds: int | None = Field(default=None, gt=0)
    references: list[Reference]

    def generation_inputs(self) -> tuple[str, list[Reference]]:
        frames = [r for r in self.references if r.role in {"firstFrame", "lastFrame"}]
        if self.media == "image":
            if frames or any(ref.video for ref in self.references):
                raise ValueError("This image card requires still image references.")
            return ("i2i" if self.references else "t2i"), self.references
        parents = [r for r in self.references if r.role == "sourceCandidate"]
        if any(parent.video for parent in parents):
            raise ValueError("This card extends an existing clip. Select an explicit Jimeng video editing operation.")
        if frames or parents:
            first = [r for r in self.references if r.role in {"firstFrame", "sourceCandidate"}]
            last = [r for r in frames if r.role == "lastFrame"]
            if (
                len(first) != 1
                or len(last) > 1
                or len(first + last) != len(self.references)
                or any(r.video for r in first + last)
            ):
                raise ValueError("Frame-based video needs one still first frame and at most one still last frame.")
            return "first_last_frame", first + last
        return ("m2v" if self.references else "t2v"), self.references


def read_package(bundle: Path, directory: Path) -> tuple[Card, dict[str, Path]]:
    with ZipFile(bundle) as archive:
        manifest = archive.getinfo("card.json")
        if manifest.file_size > 4_000_000 or manifest.compress_type != ZIP_STORED:
            raise ValueError("Invalid Xingjing card manifest. Export the card again.")
        card = Card.model_validate_json(archive.read(manifest), strict=True)
        names = [r.file for r in card.references]
        if len(names) != len(set(names)) or sorted(archive.namelist()) != sorted(["card.json", *names]):
            raise ValueError("The package does not match the references on this card.")
        paths = {}
        for name in names:
            info = archive.getinfo(name)
            if not info.file_size or info.compress_type != ZIP_STORED:
                raise ValueError(f"Missing original or unsupported packing method: {name}")
            path = directory / Path(name).name
            with archive.open(info) as source, path.open("xb") as dest:
                shutil.copyfileobj(source, dest)
            paths[name] = path
    return card, paths


def cli_path() -> str:
    binary = shutil.which("dreamina-canvas")
    if binary:
        return binary
    if os.name == "nt":
        installed = Path.home() / "bin" / "dreamina-canvas.exe"
        if installed.is_file():
            return str(installed)
    raise ValueError("Install the official dreamina-canvas CLI or add its directory to PATH.")


def call(cli: str, profile: str, args: list[str]) -> dict[str, Any]:
    result = subprocess.run(
        [cli, "--profile", profile, "--format", "json", "--non-interactive", *args],
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    stream = result.stdout.strip() or result.stderr.strip()
    try:
        envelope = json.loads(stream)
    except ValueError:
        raise ValueError(f"Jimeng CLI returned an unreadable response (exit {result.returncode}).") from None
    if result.returncode or not envelope.get("ok"):
        error = envelope.get("error", {})
        message = error.get("message", "request failed")
        if error.get("code") == 2:
            details = [entry["detail"] for entry in error.get("diagnostics", []) if entry.get("detail")]
            message = " ".join([message, *details])
        raise ValueError(f"Jimeng CLI {error.get('code', result.returncode)}: {message}")
    return envelope["data"]


def stable_id(*parts: object) -> str:
    return str(uuid5(NAMESPACE_URL, json.dumps(["xingjing-jimeng-card", *parts], ensure_ascii=False, sort_keys=True)))


def transfer(bundle: Path, model: str, resolution: str | None, target: UUID | None, profile: str) -> dict[str, Any]:
    cli = cli_path()
    with tempfile.TemporaryDirectory(prefix="xingjing-jimeng-") as work:
        card, paths = read_package(bundle, Path(work))
        mode, refs = card.generation_inputs()
        project = str(target) if target else "local-preview"
        scope = ["--project-id", project] if target else []
        settings = ["--mode", mode, "--model", model, "--ratio", card.aspectRatio]
        if resolution:
            settings += ["--resolution", resolution]
        if card.durationSeconds is not None and card.media == "video":
            settings += ["--duration", str(card.durationSeconds)]
        uploads = []
        prompt = card.prompt.replace("{{", r"\{{")
        roles = {
            "identity": "人物身份",
            "wardrobe": "服装",
            "environment": "环境与光线",
            "appearance": "外观",
            "composition": "构图",
            "motion": "运动",
            "firstFrame": "首帧",
            "lastFrame": "尾帧",
            "instruction": "创作参考",
            "sourceCandidate": "起始素材",
        }
        for ref in refs:
            path = paths[ref.file]
            with path.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            resource = stable_id(project, digest)
            upload = [
                "resource",
                "upload",
                "--file",
                str(path),
                "--name",
                ref.name or path.name,
                "--resource-id",
                resource,
            ]
            call(cli, profile, [*upload, "--dry-run"])
            uploads.append((resource, upload))
            settings += ["--ref", f"res:{resource}"]
            label = ref.name.replace("{{", r"\{{")
            prompt += f"\n{roles[ref.role]} · {label} {{{{res:{resource}}}}}"
        identity = stable_id(project, card.source.model_dump(), card.title, prompt, settings)
        # The canvas uses ten lowercase Crockford Base32 digits for a node's identity.
        alphabet = "0123456789abcdefghjkmnpqrstvwxyz"
        bits = UUID(identity).int
        node = "node_" + "".join(alphabet[(bits >> shift) & 31] for shift in range(45, -1, -5))
        command = [
            "node",
            "create",
            card.media,
            *scope,
            "--title",
            card.title,
            "--prompt",
            prompt,
            "--node-id",
            node,
            "--update-id",
            identity,
            *settings,
        ]
        plan = call(cli, profile, [*command, "--dry-run"])
        if not target:
            return {"dryRun": True, "plan": plan["plan"], "unverified": plan.get("unverified", [])}
        receipt = {"projectId": project, "nodeId": node}
        try:
            lookup = call(cli, profile, ["node", "show", *scope, "--node-id", node])
            matches = lookup.get("nodes", [])
            if len(matches) != 1:
                raise ValueError("Could not confirm the identity of the draft.")
            match = matches[0]
            if match.get("result") == "FOUND":
                existing = match.get("node", {})
                if existing.get("nodeId") != node or existing.get("type") != card.media:
                    raise ValueError("Jimeng returned an unexpected node for this draft.")
                return {**receipt, "alreadySaved": True, "title": existing.get("title")}
            if match.get("result") != "NOT_FOUND" or match.get("nodeId") != node:
                raise ValueError("Could not confirm that the target node is available.")
            for resource, upload in uploads:
                saved = call(cli, profile, [*upload, *scope])
                if saved.get("resourceId") != resource or saved.get("sourceProjectId", project) != project:
                    raise ValueError("Jimeng returned a different reference identity.")
            saved = call(cli, profile, command)
            if saved.get("node", {}).get("nodeId") != node:
                raise ValueError("Read back this node to confirm the draft.")
        except (OSError, ValueError) as exc:
            raise ValueError(f"{exc} Check project {project}, node {node} before retrying.") from exc
        return {**receipt, "saved": True, "title": card.title, "referenceCount": len(refs)}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--model", required=True, help="Canonical model from the Jimeng CLI catalog")
    parser.add_argument("--resolution")
    parser.add_argument("--profile", default="default")
    parser.add_argument(
        "--save-to", type=UUID, metavar="CANVAS_UUID", help="Upload selected originals and save an editable draft"
    )
    args = parser.parse_args()
    try:
        receipt = transfer(args.bundle, args.model, args.resolution, args.save_to, args.profile)
    except (BadZipFile, KeyError, OSError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(json.dumps(receipt, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
