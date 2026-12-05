# pyright: reportMissingImports=false
from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from fastapi import Request

from server.xingjing_generation_runtime import GenerationRuntime
from server.xingjing_identity_context import TrustedWorkspaceContext
from server.xingjing_storyboard.continuity import ContinuityFact
from server.xingjing_storyboard.models import Shot, Storyboard
from server.xingjing_storyboard.service import AccessContext, ShotDraft, SmartDraftResult, StoryboardService
from server.xingjing_storyboard_persistence import SqlAlchemyPromptTemplateRepository, SqlAlchemyStoryboardRepository
from server.xingjing_storyboard_persistence.candidate_review import CandidateReviews
from server.xingjing_storyboard_persistence.canvas_repository import CanvasRepository

if TYPE_CHECKING:
    from server.xingjing_assets.visual_identity import VisualIdentity
    from server.xingjing_storyboard_runtime.continuity import StoryContinuity

TrustedContextResolver = Callable[[Request], TrustedWorkspaceContext | Awaitable[TrustedWorkspaceContext]]
ProjectScopeAuthorizer = Callable[[TrustedWorkspaceContext, str], bool | Awaitable[bool]]
SmartDraftGenerator = Callable[
    [AccessContext, str, str, str],
    tuple[ShotDraft, ...] | SmartDraftResult | Awaitable[tuple[ShotDraft, ...] | SmartDraftResult],
]


@dataclass(frozen=True, slots=True)
class StoryboardHttpDependencies:
    service: StoryboardService
    trusted_context_resolver: TrustedContextResolver | None
    project_scope_authorizer: ProjectScopeAuthorizer | None
    upload_store: object
    smart_draft_generator: SmartDraftGenerator | None = None
    prompt_repository: SqlAlchemyPromptTemplateRepository | None = None
    audit_repository: SqlAlchemyStoryboardRepository | None = None
    generation_runtime: GenerationRuntime | None = None
    check_episode_binding: Callable[[AccessContext, str, str, str], None] | None = None
    asset_names: Callable[[AccessContext, set[str]], dict[str, str]] | None = None
    continuity: StoryContinuity | None = None
    canvases: CanvasRepository | None = None
    asset_identities: Callable[[AccessContext], dict[str, VisualIdentity]] | None = None
    candidate_reviews: CandidateReviews | None = None

    @property
    def shot_continuity(self) -> Callable[[AccessContext, Storyboard, Shot], tuple[ContinuityFact, ...]] | None:
        return self.continuity.for_shot if self.continuity else None


def create_storyboard_http_dependencies(
    *,
    service: StoryboardService,
    trusted_context_resolver: TrustedContextResolver | None = None,
    project_scope_authorizer: ProjectScopeAuthorizer | None = None,
    upload_store: object,
    smart_draft_generator: SmartDraftGenerator | None = None,
    prompt_repository: SqlAlchemyPromptTemplateRepository | None = None,
    audit_repository: SqlAlchemyStoryboardRepository | None = None,
    generation_runtime: GenerationRuntime | None = None,
    check_episode_binding: Callable[[AccessContext, str, str, str], None] | None = None,
    asset_names: Callable[[AccessContext, set[str]], dict[str, str]] | None = None,
    continuity: StoryContinuity | None = None,
    canvases: CanvasRepository | None = None,
    candidate_reviews: CandidateReviews | None = None,
    asset_identities: Callable[[AccessContext], dict[str, VisualIdentity]] | None = None,
) -> StoryboardHttpDependencies:
    return StoryboardHttpDependencies(
        service=service,
        trusted_context_resolver=trusted_context_resolver,
        project_scope_authorizer=project_scope_authorizer,
        upload_store=upload_store,
        smart_draft_generator=smart_draft_generator,
        prompt_repository=prompt_repository,
        audit_repository=audit_repository,
        generation_runtime=generation_runtime,
        check_episode_binding=check_episode_binding,
        asset_names=asset_names,
        continuity=continuity,
        canvases=canvases,
        candidate_reviews=candidate_reviews,
        asset_identities=asset_identities,
    )
