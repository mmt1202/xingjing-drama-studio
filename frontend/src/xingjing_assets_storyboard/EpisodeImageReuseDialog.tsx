import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ReferencePreview } from "./AssetReferenceGeneration";
import { AssetsStoryboardApiError, createAssetRequestKey } from "./api";
import type { AssetItem, AssetsStoryboardPort, EpisodeImageNeed, EpisodeImageReuseOption, WorkspaceProjectScope } from "./contracts";
import { useDraftProtection } from "./useDraftProtection";

export function EpisodeImageReuseDialog({ asset, need, scope, api, mayLink, onClose, onLinked, onReload, onProduce }: {
  asset: AssetItem;
  need: EpisodeImageNeed;
  scope: WorkspaceProjectScope;
  api: AssetsStoryboardPort;
  mayLink: boolean;
  onClose: () => void;
  onLinked: (source: EpisodeImageReuseOption) => void;
  onReload: () => void;
  onProduce: () => void;
}) {
  const { t } = useTranslation("episodeImages");
  const { t: common } = useTranslation("common");
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const requestKeys = useRef(new Map<string, string>());
  const [choice, setChoice] = useState<EpisodeImageReuseOption>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"reuseChanged" | "reuseFailed">();
  useDraftProtection(saving);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  async function link() {
    if (saving || !mayLink || !choice || error === "reuseChanged") return;
    setSaving(true);
    setError(undefined);
    const { id, profileVersionId } = choice;
    const requestKey = requestKeys.current.get(id) ?? createAssetRequestKey();
    requestKeys.current.set(id, requestKey);
    try {
      await api.assetAction(scope, {
        action: "updateAsset",
        targetId: asset.id,
        version: asset.version,
        idempotencyKey: requestKey,
        payload: {
          expectedAnchorVersionId: profileVersionId,
          metadata: { continuityAnchorId: id, continuityImagePolicy: "shared" },
        },
      });
      onLinked(choice);
    } catch (failure: unknown) {
      setError(failure instanceof AssetsStoryboardApiError && [400, 409].includes(failure.status ?? 0)
        ? "reuseChanged" : "reuseFailed");
    } finally {
      setSaving(false);
    }
  }

  return <dialog ref={dialog} className="xj-permission-dialog xj-episode-reuse-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <header><div><h2 id={title}>{t("reuseTitle", { name: asset.name })}</h2>
      <p>{t("reuseScope", { count: need.missing.length })}</p></div></header>
    <div className="xj-episode-reuse-body">
      {asset.description && <blockquote>{asset.description}</blockquote>}
      <ul className="xj-episode-reuse-list">{need.reuseOptions?.map(source => {
        const artwork = t("reuseArtwork", { name: source.name, version: source.version });
        return <li key={source.id}>
          <div className="xj-review-preview"><ReferencePreview compact workspaceId={scope.workspaceId}
            projectId={source.sourceProject} className="xj-review-image" alt={artwork}
            source={"/api/v1/generation-assets/" + encodeURIComponent(source.outputId) + "/content?projectId=" + encodeURIComponent(source.sourceProject)} /></div>
          <div>
            <label>
              {mayLink && <input type="radio" name={title} checked={choice?.id === source.id} disabled={saving || error === "reuseChanged"}
                onChange={() => { setChoice(source); setError(undefined); }} />}
              <strong>{artwork}</strong>
            </label>
            <small>{t(source.match)}</small>
            {source.description && <p>{source.description}</p>}
          </div>
        </li>;
      })}</ul>
      {mayLink && <p>{t("reuseHelp")}</p>}
      {error && <p role="alert">{t(error)} {error === "reuseChanged" &&
        <button type="button" className="xj-lib-textbtn" onClick={onReload}>{t("refresh")}</button>}</p>}
    </div>
    <footer>
      <button type="button" className="xj-lib-btn" disabled={saving} onClick={onClose}>{common("cancel")}</button>
      {mayLink && <>
        <button type="button" className="xj-lib-btn" disabled={saving || error === "reuseChanged"} onClick={onProduce}>{t("independent")}</button>
        <button type="button" className="xj-lib-primary" disabled={saving || !choice || error === "reuseChanged"} onClick={() => void link()}>
          {saving ? common("loading") : t("reuseLink")}
        </button>
      </>}
    </footer>
  </dialog>;
}
