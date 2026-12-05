import type { ShotVisualChoice, ShotVisualOption } from "@/xingjing_creative_assistant/api";
import type { AssetItem, AssetVersion } from "./contracts";
import type { CanvasNode } from "./creation-canvas-model";

const contentUrl = (id: string, project: string) =>
  `/api/v1/generation-assets/${encodeURIComponent(id)}/content?projectId=${encodeURIComponent(project)}`;

function versionImage(version: AssetVersion | undefined, project: string | undefined) {
  if (!version || !project) return;
  const kind = version.generatedMediaType ?? "image";
  const full = version.mediaUrl || (version.generatedAssetId ? contentUrl(version.generatedAssetId, project) : undefined);
  const url = version.thumbnailUrl || full;
  return url ? { url, full, fullKind: kind, kind: version.thumbnailUrl ? "image" as const : kind, projectId: project, outputId: version.generatedAssetId } : undefined;
}

function checkedImage(option: Partial<ShotVisualOption> | undefined) {
  if (!option?.outputId || !option.sourceProject) return;
  const url = contentUrl(option.outputId, option.sourceProject);
  return { url, full: url, fullKind: "image" as const, kind: "image" as const, projectId: option.sourceProject, outputId: option.outputId };
}

export function resolveCanvasAsset(node: Pick<CanvasNode, "assetId" | "versionId">, asset: AssetItem | undefined,
  rows: readonly ShotVisualChoice[], projectId?: string) {
  const row = rows.find(item => item.id === node.assetId);
  const selectedId = node.versionId || row?.selection?.versionId || asset?.currentVersionId;
  const version = selectedId ? asset?.versions.find(item => item.id === selectedId) : undefined;
  const owner = asset?.projectId || projectId;
  const profile = version?.profile;
  const description = profile?.description?.trim() || Object.values(profile ?? {}).find(value => value.trim())?.trim()
    || (selectedId === asset?.currentVersionId ? asset?.description?.trim() : undefined);
  const checked = row?.options?.find(item => item.selection.versionId === selectedId)
    ?? (row?.selection?.versionId === selectedId ? row : undefined);
  const verified = checkedImage(checked);
  const current = selectedId && selectedId === asset?.currentVersionId;
  const visual = verified || (row?.reason === "permission" ? undefined : versionImage(version, owner)
    || (current && asset.thumbnailUrl && owner ? { url: asset.thumbnailUrl, full: undefined, fullKind: undefined, kind: "image" as const, projectId: owner, outputId: undefined } : undefined));
  const adopted = asset?.type !== "voice" && row?.reason !== "permission" && asset?.currentVersionId !== selectedId
    ? asset?.versions.find(item => item.id === asset.currentVersionId) : undefined;
  const alternateVisual = versionImage(adopted, owner);
  const alternatives: { versionId: string; versionNo: number; visual: NonNullable<ReturnType<typeof versionImage>>;
    artworkKind?: ShotVisualOption["artworkKind"]; sourceName?: string; sourceAssetId?: string }[] = row?.options?.filter(option => option.selection.versionId !== selectedId).flatMap(option => {
    const image = checkedImage(option);
    return image ? [{ versionId: option.selection.versionId, versionNo: option.version, visual: image,
      artworkKind: option.artworkKind, sourceName: option.sourceName, sourceAssetId: option.selection.sourceAssetId }] : [];
  }) ?? [];
  if (!alternatives.length && !row?.options && adopted && alternateVisual) {
    alternatives.push({ versionId: adopted.id, versionNo: adopted.versionNo, visual: alternateVisual,
      artworkKind: undefined, sourceName: undefined });
  }
  return { description, visual, alternatives, versionId: selectedId, versionNo: version?.versionNo ?? checked?.version,
    artworkKind: checked?.artworkKind, sourceName: checked?.sourceName, sourceAssetId: checked?.selection?.sourceAssetId };
}
