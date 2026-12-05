from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime

from server.xingjing_storyboard.models import QualitySeverity, Shot, Storyboard


def project_shot(
    storyboard: Storyboard,
    shot: Shot,
    names: Mapping[str, str] | None = None,
    *,
    include_script: bool = False,
    include_history: bool = True,
) -> dict[str, object]:
    versions: list[dict[str, object]] = []
    for version in storyboard.versions if include_history else ():
        versioned_shot = next((item for item in version.shots if item.shot_id == shot.shot_id), None)
        if versioned_shot is None:
            continue
        versions.append(
            {
                "id": f"{storyboard.storyboard_id}-v{version.number}-{shot.shot_id}",
                "versionNo": version.number,
                "shotSize": versioned_shot.shot_size or "",
                "cameraMove": versioned_shot.camera_movement or "",
                "durationMs": versioned_shot.duration_ms,
                "dialogue": versioned_shot.dialogue,
                "prompt": versioned_shot.prompt,
                "status": storyboard.status.value if version.number == storyboard.version else "draft",
                "createdAt": _datetime_text(version.occurred_at),
            }
        )

    candidate_ids = list(dict.fromkeys(replacement.new_media_id for replacement in shot.replacements))
    candidate_media = {item.new_media_id: item.media_type for item in shot.replacements if item.media_type}
    # A keyframe and a video can both be in use. Older selections record their type on the original adoption.
    selected_by_type = {
        candidate_media[item.new_media_id]: item.new_media_id
        for item in shot.replacements
        if item.new_media_id in candidate_media
    }
    selected_ids = set(selected_by_type.values()) if shot.selected_media_id else set()
    generated_candidate_ids = {
        replacement.new_media_id
        for replacement in shot.replacements
        if replacement.reason == "generation_output_adopted"
    }
    if shot.selected_media_id and shot.selected_media_id not in candidate_ids:
        candidate_ids.append(shot.selected_media_id)
    candidates = [
        {
            "id": candidate_id,
            "version": index,
            "selected": candidate_id == shot.selected_media_id or candidate_id in selected_ids,
            **({"mediaType": candidate_media[candidate_id]} if candidate_id in candidate_media else {}),
            "status": shot.generation_status.value,
            **(
                {
                    "mediaUrl": (f"/api/v1/generation-assets/{candidate_id}/content?projectId={storyboard.project_id}"),
                    "thumbnailUrl": (
                        f"/api/v1/generation-assets/{candidate_id}/content?projectId={storyboard.project_id}"
                    ),
                }
                if candidate_id in generated_candidate_ids
                else {}
            ),
        }
        for index, candidate_id in enumerate(candidate_ids, 1)
    ]
    issues = [
        {
            "id": issue.issue_id,
            "code": issue.code,
            "severity": "blocking" if issue.severity is QualitySeverity.ERROR else "warning",
            "message": issue.code,
            "retryable": issue.severity is QualitySeverity.WARNING,
            "recoveryAction": issue.field,
        }
        for issue in shot.quality_issues
    ]
    return {
        "id": shot.shot_id,
        "storyboardId": storyboard.storyboard_id,
        "episodeId": storyboard.episode_id,
        **(
            {"referenceClips": [clip.model_dump(exclude={"ownerId"}) for clip in shot.reference_clips]}
            if shot.reference_clips
            else {}
        ),
        **(
            {
                "sourceAnchors": [
                    {
                        "sceneId": a.scene_id,
                        "sceneTitle": a.scene_title,
                        "paragraphId": a.paragraph_id,
                        "kind": a.kind,
                        "text": a.text,
                        "start": a.start,
                        "end": a.end,
                        **({"heading": {"text": a.heading_text, "start": a.heading_start}} if a.heading_text else {}),
                    }
                    for a in shot.source_anchors
                ]
            }
            if include_script and shot.source_anchors
            else {}
        ),
        **(
            {
                "sourceContext": {
                    "scriptVersionId": storyboard.source_context.script_version_id,
                    "scriptContentDigest": storyboard.source_context.script_content_digest,
                    "assetSnapshotId": storyboard.source_context.asset_snapshot_id,
                    "directorConfirmationId": storyboard.source_context.director_confirmation_id,
                    "directorCandidateId": storyboard.source_context.director_candidate_id,
                    "directorProfileDigest": storyboard.source_context.director_profile_digest,
                }
            }
            if storyboard.source_context is not None
            else {}
        ),
        "shotNo": shot.shot_number,
        "sequenceNo": shot.position,
        "version": storyboard.version,
        "status": storyboard.status.value,
        "shotSize": shot.shot_size or "",
        "cameraMove": shot.camera_movement or "",
        "durationMs": shot.duration_ms,
        "dialogue": shot.dialogue,
        "prompt": shot.prompt,
        **(
            {
                "productionDirections": shot.production_directions.model_dump(
                    mode="json", exclude=set() if include_script else {"evidence"}
                )
            }
            if shot.production_directions
            else {}
        ),
        "negativePrompt": shot.negative_prompt,
        "promptTemplateId": shot.prompt_template_id,
        "promptModelAdapterVersion": None,
        "promptVariables": shot.prompt_variables or {},
        "assetReferences": [
            {
                "id": reference.asset_id,
                "versionId": reference.asset_version_id,
                "type": reference.kind.value,
                "name": reference.asset_id if names is None else names.get(reference.asset_id, ""),
            }
            for reference in shot.asset_references
        ],
        "generationStatus": shot.generation_status.value,
        "generationTaskId": shot.generation_task_id,
        **(
            {
                "generationSubmissionPending": shot.generation_submission.get("state") == "pending",
                "generationPendingMediaType": shot.generation_submission.get("media_type"),
                **(
                    {"generationPendingReviewToken": shot.generation_submission["review_token"]}
                    if shot.generation_submission.get("state") == "pending"
                    and "review_token" in shot.generation_submission
                    else {}
                ),
            }
            if shot.generation_submission is not None
            else {}
        ),
        "issueCount": len(issues),
        "qualityIssues": issues,
        "candidates": candidates,
        "versions": versions,
        "updatedAt": _datetime_text(storyboard.updated_at),
    }


def _datetime_text(value: datetime) -> str:
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")
