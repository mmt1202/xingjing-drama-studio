import { createAuthenticatedFetcher, getSessionEpoch } from "@/utils/auth";
import type { ShotMediaOperation } from "@/xingjing_creative_assistant/api";
import type { WorkspaceProjectScope } from "./contracts";

export interface CandidateReviewScope { scope: WorkspaceProjectScope; boardId: string; shotId: string }
export interface ReviewMark { id: string; atMs: number; endMs: number | null; change: string; preserve: string }
export interface SavedReviewMark extends ReviewMark { candidateId: string; taskId: string; resolved: boolean; boardVersion: number }
export interface ReviewPosition { candidateId: string; atMs: number; open: boolean; compareId?: string; compareOpen?: boolean; noteId?: string }

export function timecode(ms: number) {
  const value = Math.max(0, Math.round(ms));
  return Math.floor(value / 60000) + ":" + String(Math.floor(value / 1000) % 60).padStart(2, "0") + "." + String(value % 1000).padStart(3, "0");
}

export function reviewKey({ scope, boardId, shotId }: CandidateReviewScope) {
  return JSON.stringify(["video-review", getSessionEpoch(), scope.workspaceId, scope.projectId, boardId, shotId]);
}

export function reviewPosition(key: string): ReviewPosition | undefined {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (!raw || typeof raw !== "object") return;
    const value = raw as Partial<ReviewPosition>;
    if (typeof value.candidateId === "string" && typeof value.atMs === "number" && Number.isSafeInteger(value.atMs) && value.atMs >= 0
      && typeof value.open === "boolean") return { candidateId: value.candidateId, atMs: value.atMs, open: value.open,
        compareId: typeof value.compareId === "string" ? value.compareId : undefined, compareOpen: value.compareOpen === true,
        noteId: typeof value.noteId === "string" ? value.noteId : undefined };
  } catch { /* A private browser session can still review clips. */ }
}

export function saveReviewPosition(key: string, value: ReviewPosition) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* Shared notes are stored independently. */ }
}

export function candidateReviewApi({ scope, boardId, shotId }: CandidateReviewScope, id: string) {
  const root = "/api/v1/projects/" + encodeURIComponent(scope.projectId ?? "") + "/storyboards/" + encodeURIComponent(boardId)
    + "/shots/" + encodeURIComponent(shotId) + "/video-candidates/" + encodeURIComponent(id) + "/notes";
  const fetcher = createAuthenticatedFetcher({ workspaceId: scope.workspaceId });
  async function request<T>(init: RequestInit): Promise<T> {
    const response = await fetcher(root, { cache: "no-store", ...init, headers: { "Content-Type": "application/json" } });
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json() as { data: T }).data;
  }
  return {
    list: (signal: AbortSignal) => request<SavedReviewMark[]>({ signal }),
    save: (mark: ReviewMark) => request<SavedReviewMark>({ method: "POST", body: JSON.stringify(mark) }),
    resolve: (id: string, resolved: boolean) => request<SavedReviewMark>({ method: "PATCH", body: JSON.stringify({ id, resolved }) }),
  };
}

type ReviewSide = { id: string; edit?: ShotMediaOperation };
export function comparisonAlignment(a: ReviewSide, b: ReviewSide) {
  const interval = (s: ReviewSide) => s.edit?.kind === "replacement" && s.edit.sourceId && s.edit.startMs != null && s.edit.endMs != null
    ? { owner: s.edit.sourceId, start: s.edit.startMs, end: s.edit.endMs } : undefined;
  const left = interval(a), right = interval(b);
  if (!(left?.owner === b.id || right?.owner === a.id || left && right && left.owner === right.owner)) return;
  const one = left?.owner === b.id || left?.owner === right?.owner ? left : undefined;
  const two = right?.owner === a.id || right?.owner === left?.owner ? right : undefined;
  const startA = one?.start ?? 0, startB = two?.start ?? 0;
  return { deltaMs: startA - startB, startMs: Math.max(0, startB - startA), endMs: Math.min(one?.end ?? Infinity, two?.end ?? Infinity) - startA };
}
