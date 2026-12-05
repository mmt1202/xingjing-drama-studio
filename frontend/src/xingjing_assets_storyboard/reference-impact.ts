import { getSessionEpoch } from "@/utils/auth";
import type { AiSelection } from "@/xingjing_ai/overrides";
import { bindShotGenerationReceipt, CreativeError, getShotGenerationReceipt, getShotVisualChoices, prepareCreativePrompt, type PreferredShotVisual } from "@/xingjing_creative_assistant/api";
import { generationQuote, type GenerationService } from "@/xingjing_generation_center/services";
import { AssetsStoryboardApiError } from "./api";
import type { AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import { clearProductionDraft, readProductionDraft, writeProductionDraft } from "./draft-state";
import { shotInProduction } from "./shot-reading";

interface Recipe {
  inputs: (PreferredShotVisual & { mediaDigest: string; role?: string })[];
  referenceIds: string[];
  approvedPrompt: string;
  outputAspectRatio?: string;
  mediaOperation?: Record<string, unknown>;
}
interface PastRun { taskId: string; outputIds: string[]; oldVersion: number | null; model: string | null; createdAt: string }
export interface ImpactRow extends PastRun {
  boardId: string; episodeId: string; shotId: string; shotNo: string; sequence: number;
  mediaType: "image" | "video"; capability: string; newVersion: number | null; selectedId: string | null;
  role: string; relation: "direct" | "derived"; state: "changed" | "current" | "review" | "parent" | "active";
  history: PastRun[]; recipe?: Recipe;
  upstream: { boardId: string; episodeId: string; shotId: string; shotNo: string }[];
}
export interface ReferenceImpact { assetVersionId: string; rows: ImpactRow[]; unknownShots: number }
export interface ImpactOffer { service: GenerationService; options: AiSelection; consume: () => void }
export type ImpactOutcome = "accepted" | "active" | "stale" | "priceChanged" | "denied" | "unknown" | "failed" | "storage";

interface Command { key: string; version: number; payload: Record<string, unknown>; options: AiSelection }
function saved(value: unknown): value is Command {
  return !!value && typeof value === "object" && "key" in value && typeof value.key === "string"
    && "payload" in value && !!value.payload && typeof value.payload === "object"
    && "options" in value && !!value.options && typeof value.options === "object" && "version" in value && Number.isInteger(value.version);
}

function receiptSlot(scope: WorkspaceProjectScope, assetId: string, row: ImpactRow) {
  const epoch = getSessionEpoch();
  return { epoch, key: JSON.stringify(["reference-impact", epoch, scope.workspaceId, scope.projectId, row.boardId, row.shotId, assetId, row.taskId]) };
}

export function pendingImpact(scope: WorkspaceProjectScope, assetId: string, row: ImpactRow) {
  return readProductionDraft(receiptSlot(scope, assetId, row), saved)?.value;
}

function fail(cause: unknown, pending: boolean): ImpactOutcome {
  if (cause instanceof AssetsStoryboardApiError || cause instanceof CreativeError) {
    if (cause.status === 403) return "denied";
    if (cause.code === "GENERATION_QUOTE_CHANGED") return "priceChanged";
    if (["GENERATION_SUBMISSION_VERIFICATION_REQUIRED", "SHOT_GENERATION_SUBMISSION_PENDING"].includes(cause.code)) return "unknown";
    if (cause.status === 409 || cause.status === 412 || cause.status === 404 || cause.code === "SHOT_VISUAL_INPUTS_CHANGED") return "stale";
    if (cause.status && cause.status < 500) return "failed";
  }
  return pending ? "unknown" : "failed";
}

function sameOffer(before: GenerationService, after?: GenerationService) {
  return !!after?.available && before.capability === after.capability && (before.modelId ?? before.model) === (after.modelId ?? after.model)
    && JSON.stringify(generationQuote(before)) === JSON.stringify(generationQuote(after));
}

async function commandId(parts: unknown[]) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return "ref-update-" + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function submitImpact(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, assetId: string,
  assetVersion: string, row: ImpactRow, offer: ImpactOffer | undefined, signal: AbortSignal): Promise<ImpactOutcome> {
  const { workspaceId, projectId } = scope;
  if (!projectId || !api.getReferenceImpact || !api.getGenerationServices) return "failed";
  const creativeScope = { workspaceId, projectId };
  const scoped = { ...creativeScope, episodeId: row.episodeId };
  const slot = receiptSlot(scope, assetId, row);
  let pending = readProductionDraft(slot, saved)?.value;
  let preparedHere = false;
  try {
    let key = pending?.key ?? await commandId([projectId, row.taskId, assetId, assetVersion, row.recipe?.inputs, row.recipe?.mediaOperation, row.recipe?.referenceIds]);
    const seen = new Set<string>();
    for (;;) {
      const existing = await getShotGenerationReceipt(creativeScope, row.boardId, row.shotId, key, signal);
      if (!existing.taskId) break;
      if (existing.pendingBinding) await bindShotGenerationReceipt(creativeScope, row.boardId, row.shotId, existing.taskId);
      const task = await api.getGenerationTask(scoped, { taskId: existing.taskId }, signal);
      if (!["failed", "cancelled", "timed_out", "timeout"].includes(task.status)) {
        clearProductionDraft(slot);
        return "accepted";
      }
      if (seen.has(existing.taskId)) return "unknown";
      seen.add(existing.taskId);
      key = await commandId([key, existing.taskId]);
      clearProductionDraft(slot);
      pending = undefined;
    }
    if (!pending) {
      if (!row.recipe || !offer) return "stale";
      const [report, services, page] = await Promise.all([
        api.getReferenceImpact(scoped, assetId, signal),
        api.getGenerationServices(scoped, [row.capability], signal, row.mediaType, offer.options.model),
        api.listShots(scoped, { storyboardId: row.boardId, search: row.shotId, pageSize: 100, omitHistory: true }, signal),
      ]);
      const live = report.rows.find(item => item.taskId === row.taskId);
      const shot = page.items.find(item => item.id === row.shotId && item.storyboardId === row.boardId);
      if (!shot || report.assetVersionId !== assetVersion || live?.state !== "changed" || JSON.stringify(live.recipe) !== JSON.stringify(row.recipe)) return "stale";
      if (shotInProduction(shot) || shot.generationSubmissionPending) return "active";
      const service = services.find(item => item.capability === row.capability);
      if (!sameOffer(offer.service, service)) return "priceChanged";
      const { inputs, ...settings } = row.recipe;
      const choices = inputs.length ? await getShotVisualChoices(creativeScope, row.boardId, row.shotId, shot.version, inputs, signal) : [];
      const visualInputs = [];
      for (const wanted of inputs) {
        const verified = choices.find(item => item.id === wanted.id)?.selection;
        if (!verified || verified.versionId !== wanted.versionId || verified.sourceAssetId !== wanted.sourceAssetId || verified.mediaDigest !== wanted.mediaDigest) return "stale";
        visualInputs.push({ ...verified, ...(wanted.role ? { role: wanted.role } : {}) });
      }
      const payload = { ...settings, storyboardId: row.boardId, mediaType: row.mediaType, referenceUpdate: { assetId, versionId: assetVersion },
        referenceMode: inputs.length ? "visual" : "description", ...(inputs.length ? { visualInputs } : {}) };
      const preview = await prepareCreativePrompt(creativeScope, "shots", row.shotId, shot.version, "generateShotMedia", payload, offer.options, signal);
      if (!preview.previewToken || preview.aspectRatioConflict) return "stale";
      pending = { key, version: shot.version, options: offer.options, payload: { ...payload, approvedPrompt: preview.prompt,
        outputAspectRatio: preview.outputAspectRatio, previewToken: preview.previewToken, expectedQuote: generationQuote(service) } };
      if (!writeProductionDraft(slot, String(shot.version), pending)) return "storage";
      preparedHere = true;
    }
    const receipt = await api.shotAction(scoped, { action: "generateShotMedia", targetId: row.shotId,
      version: pending.version, payload: pending.payload, aiOptions: pending.options, idempotencyKey: pending.key }, signal);
    if (!receipt.task?.taskId) return "unknown";
    clearProductionDraft(slot);
    if (preparedHere) offer?.consume();
    return "accepted";
  } catch (cause) {
    const result = fail(cause, !!pending);
    if (result !== "unknown") clearProductionDraft(slot);
    return result;
  }
}
