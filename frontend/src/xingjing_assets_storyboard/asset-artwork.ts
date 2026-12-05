import type { AdoptedArtwork, AssetItem, CharacterArtworkKind } from "./contracts";

export function activeAssetArtwork(asset: AssetItem, kind: CharacterArtworkKind): AdoptedArtwork | undefined {
  if (asset.type === "character" && asset.adoptedArtwork) return asset.adoptedArtwork[kind];
  const version = asset.versions.find(item => item.id === asset.currentVersionId);
  if (version?.generatedMediaType !== "image" || !version.generatedAssetId) return undefined;
  if ((version.imageCapability || "image_generation") !== kind) return undefined;
  return { generatedAssetId: version.generatedAssetId, versionId: version.id, versionNo: version.versionNo };
}
