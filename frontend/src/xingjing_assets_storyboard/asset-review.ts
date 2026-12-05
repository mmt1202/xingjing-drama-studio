import type { AssetItem, AssetListQuery, AssetsStoryboardPort, CharacterArtworkKind, LibraryProduction, WorkspaceProjectScope } from "./contracts";
import { activeAssetArtwork } from "./asset-artwork";

export const reviewStates = ["all", "pending", "adopted", "working", "attention", "unmade", "exempt"] as const;
export type ReviewState = typeof reviewStates[number];
export const artworkPhase = { reference: "image_generation", turnaround: "character_turnaround", expression: "character_expressions" } as const satisfies Record<string, CharacterArtworkKind>;
export type ReviewPhase = keyof typeof artworkPhase;
export type ReviewCandidate = { id: string; phase: ReviewPhase; source: string; earlier: boolean; used: boolean };
export type ReviewChoice = { id: string; version: number; key: string };
export type ReviewRow = { asset: AssetItem; progress?: LibraryProduction; unavailable?: boolean };
export const imageWorking = new Set(["queued", "running", "publishing", "retrying", "cancelling", "checking"]);

export function reviewPhases(asset: AssetItem): ReviewPhase[] {
  if (asset.jointSpeech || asset.type === "voice") return [];
  return asset.type === "character" ? ["reference", "turnaround", "expression"] : ["reference"];
}

export function currentImage(asset: AssetItem, phase: ReviewPhase) {
  return activeAssetArtwork(asset, artworkPhase[phase]);
}

export function imageAdoptedAfter(asset: AssetItem, phase: ReviewPhase, endedAt?: string): boolean {
  const image = currentImage(asset, phase);
  if (!image || !endedAt) return false;
  const cutoff = Date.parse(endedAt);
  const selected = asset.versions.find(version => version.id === image.versionId);
  if (!selected || !(Date.parse(selected.createdAt) > cutoff)) return false;
  if (asset.type === "character" && asset.adoptedArtwork) return true;

  // A profile edit can carry forward the same image without selecting it again.
  const previous = asset.versions.filter(version => version.versionNo < selected.versionNo)
    .sort((a, b) => b.versionNo - a.versionNo);
  for (const version of previous) {
    if (version.generatedAssetId !== image.generatedAssetId) break;
    if (!(Date.parse(version.createdAt) > cutoff)) return false;
  }
  return true;
}

export function currentProductionOrder(asset: AssetItem, progress?: LibraryProduction) {
  const order = progress?.order;
  if (order?.state !== "failed" || order.step === "profile" || !order.failedAt) return order;
  const image = progress?.[order.step];
  if (image?.state === "succeeded" && (image.outputId || image.outputIds?.length || image.hasOutput)
    && image.updatedAt && Date.parse(image.updatedAt) > Date.parse(order.failedAt)) return undefined;
  return imageAdoptedAfter(asset, order.step, order.failedAt) ? undefined : order;
}

export function failedReviewStep({ asset, progress }: ReviewRow) {
  const order = currentProductionOrder(asset, progress);
  if (order?.state === "failed") return order.step;
  return reviewPhases(asset).find(phase => {
    const image = progress?.[phase];
    return image && image.state !== "succeeded" && !imageWorking.has(image.state) && !imageAdoptedAfter(asset, phase, image.updatedAt);
  });
}

export function reviewCandidates({ asset, progress }: ReviewRow): ReviewCandidate[] {
  return reviewPhases(asset).flatMap((phase) => {
    const image = progress?.[phase];
    if (image?.state !== "succeeded") return [];
    const used = currentImage(asset, phase)?.generatedAssetId;
    return [...new Set(image.outputIds ?? (image.outputId ? [image.outputId] : []))].map(id => ({
      id, phase, source: image.source, earlier: image.source !== asset.currentVersionId, used: used === id,
    }));
  });
}

export function reviewState(row: ReviewRow): ReviewState {
  if (row.asset.jointSpeech || row.asset.type === "voice") return "exempt";
  if (row.unavailable) return "attention";
  if (reviewCandidates(row).some((item) => !item.used)) return "pending";
  const phases = reviewPhases(row.asset);
  const stages = phases.map(phase => row.progress?.[phase]).filter(Boolean);
  if (row.progress?.order?.state === "active" || stages.some((stage) => imageWorking.has(stage!.state))) return "working";
  if (failedReviewStep(row) || stages.some(stage => stage!.hasOutput && !stage!.outputId)) return "attention";
  return phases.some(phase => currentImage(row.asset, phase)) ? "adopted" : "unmade";
}

export function selectedCandidate(row: ReviewRow, choice?: ReviewChoice, phase?: ReviewPhase) {
  if (!choice || choice.version !== row.asset.version) return undefined;
  return reviewCandidates(row).find(item => item.id === choice.id && !item.used && (!phase || item.phase === phase));
}

export async function readReviewAssets(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, query: AssetListQuery, signal: AbortSignal) {
  const assets = new Map<string, AssetItem>();
  const tokens = new Set<string>();
  let token: string | undefined;
  let total: number | undefined;
  let fetched = 0;
  do {
    const page = await api.listAssets(scope, { ...query, pageSize: 200, pageToken: token }, signal);
    if (total !== undefined && page.total !== undefined && page.total !== total) throw new Error("Asset collection changed");
    total = page.total ?? total;
    fetched += page.items.length;
    for (const asset of page.items) assets.set(asset.id, asset);
    token = page.nextToken || undefined;
    if (token && tokens.has(token)) throw new Error("Repeated asset page");
    if (token) tokens.add(token);
  } while (token && !signal.aborted);
  if (fetched !== assets.size || (total !== undefined && assets.size !== total)) throw new Error("Incomplete asset collection");
  return [...assets.values()];
}

export async function readReviewProgress(api: AssetsStoryboardPort, scope: WorkspaceProjectScope, assets: readonly AssetItem[], signal: AbortSignal): Promise<ReviewRow[]> {
  const projects = new Map<string, AssetItem[]>();
  const status = new Map<string, LibraryProduction>();
  const unavailable = new Set<string>();
  for (const asset of assets) {
    const project = asset.projectId ?? scope.projectId;
    if (!project) { unavailable.add(asset.id); continue; }
    projects.set(project, [...(projects.get(project) ?? []), asset]);
  }
  for (const [projectId, items] of projects) {
    for (let offset = 0; offset < items.length; offset += 200) {
      const ids = items.slice(offset, offset + 200).map((asset) => asset.id);
      try {
        const progress = await api.getLibraryProduction!({ ...scope, projectId }, ids, signal);
        for (const id of ids) {
          if (progress[id]) status.set(id, progress[id]);
          else unavailable.add(id);
        }
      } catch (error) {
        if (signal.aborted) throw error;
        ids.forEach((id) => unavailable.add(id));
      }
    }
  }
  return assets.map((asset) => ({ asset, progress: status.get(asset.id), unavailable: unavailable.has(asset.id) }));
}
