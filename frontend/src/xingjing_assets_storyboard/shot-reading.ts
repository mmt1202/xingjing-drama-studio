import type { AssetsStoryboardPort, ShotItem, WorkspaceProjectScope } from "./contracts";
import { PROCESSING_TASK_STATUSES } from "@/xingjing_generation_center/contracts";

export const activeStatuses: ReadonlySet<string> = new Set(PROCESSING_TASK_STATUSES);

export function shotInProduction(shot: ShotItem) {
  return activeStatuses.has(shot.generationStatus ?? "");
}

export function shotWorkStatus(shot: ShotItem) {
  switch (shot.generationStatus) {
    case "queued": return "sceneQueued";
    case "running": return "active";
    case "retrying": return "retryingTask";
    case "cancelling": return "cancellingTask";
  }
  if (shot.generationSubmissionPending) return shot.generationPendingReplaceable ? "unsubmitted" : "unknown";
  if (shot.generationTaskId && !shot.generationStatus) return "unknown";
  switch (shot.generationStatus) {
    case "failed": case "timeout": case "cancelled": return "sceneFailed";
  }
}

/** A board snapshot is used for the batch quote. Each submission also rereads its target. */
export async function readScopeShots(api: Pick<AssetsStoryboardPort, "listShots">, scope: WorkspaceProjectScope,
  boardId: string | undefined, signal: AbortSignal) {
  const items: ShotItem[] = [];
  const tokens = new Set<string>();
  let offset: string | undefined;
  let version: number | undefined;
  do {
    const page = await api.listShots(scope, { storyboardId: boardId, pageSize: 100, pageToken: offset, omitHistory: true }, signal);
    signal.throwIfAborted();
    if (offset && (version !== page.collectionVersion || !page.items.length)) throw new Error("VERSION_CONFLICT");
    if (page.items.some(shot => (boardId && shot.storyboardId !== boardId) || (scope.episodeId && shot.episodeId !== scope.episodeId))) {
      throw new Error("SHOT_SCOPE_CHANGED");
    }
    version = page.collectionVersion;
    items.push(...page.items);
    offset = page.nextToken ?? undefined;
    if (offset && tokens.has(offset)) throw new Error("INVALID_PAGE_TOKEN");
    if (offset) tokens.add(offset);
  } while (offset);
  return items;
}

export function shotScene(shot: ShotItem) {
  const anchor = shot.sourceAnchors?.[0];
  if (anchor && shot.sourceAnchors?.every(item => item.sceneId === anchor.sceneId))
    return { key: anchor.sceneId, label: anchor.sceneTitle };
  return { key: "", label: undefined };
}

export type ShotTextField = "prompt" | "dialogue";

export function shotText(shot: ShotItem, field: ShotTextField) {
  const value = shot[field];
  if (value?.trim()) return value;
  return [...new Set(shot.sourceAnchors?.filter(anchor =>
    field === "prompt" ? anchor.kind === "action" : anchor.kind !== "action").map(anchor => anchor.text.trim()))].join("\n");
}

export interface ShotVisual {
  id?: string;
  mediaType?: "image" | "video";
  source: string;
  poster: string;
  selected: boolean;
}

export function shotVisuals(shot: ShotItem) {
  const viewable = new Map<string, ShotVisual>();
  const pending = new Set<string>();
  const adoptedIds = new Set<string>();
  for (const item of shot.candidates) {
    const source = item.mediaUrl || item.thumbnailUrl;
    if (item.selected) adoptedIds.add(item.id);
    else pending.add(item.id);
    if (source) viewable.set(item.id, {
      id: item.id, source, poster: item.thumbnailUrl || source, mediaType: item.mediaType, selected: item.selected,
    });
  }
  // Generated outputs are ordered from oldest to newest. They need no adoption to be viewable.
  for (const item of shot.generatedCandidates ?? []) {
    const selected = adoptedIds.has(item.id);
    if (!selected) pending.add(item.id);
    if (!item.mediaUrl) continue;
    const existing = viewable.get(item.id);
    viewable.delete(item.id);
    viewable.set(item.id, {
      id: item.id, source: item.mediaUrl, poster: existing?.poster ?? item.mediaUrl, mediaType: item.mediaType,
      selected,
    });
  }
  const visuals = [...viewable.values()];
  if (shot.generationStatus === "succeeded" && shot.generationPreviewUrl &&
      !visuals.some(item => item.source === shot.generationPreviewUrl || item.poster === shot.generationPreviewUrl)) {
    visuals.push({ source: shot.generationPreviewUrl, poster: shot.generationPreviewUrl, mediaType: shot.generationMediaType, selected: false });
  }
  const adopted = visuals.filter(item => item.selected);
  return {
    visuals,
    cover: adopted.find(item => item.mediaType === "image") ?? adopted.at(-1) ?? visuals.at(-1),
    playback: adopted.find(item => item.mediaType === "video") ?? adopted.at(-1),
    pending: pending.size || visuals.filter(item => !item.selected).length,
  };
}
