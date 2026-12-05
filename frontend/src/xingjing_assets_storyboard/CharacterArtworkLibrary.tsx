import { useEffect, useRef, useState } from "react";
import { Check, Images, RefreshCw } from "lucide-react";
import { Pagination } from "@/components/ui/Pagination";
import { activeAssetArtwork } from "./asset-artwork";
import { ReferencePreview } from "./AssetReferenceGeneration";
import { AssetsStoryboardApiError } from "./api";
import { characterArtworkSource } from "./character-board";
import { characterArtworkKinds, type AssetItem, type AssetsStoryboardPort, type CharacterArtworkKind, type CharacterArtworkPage } from "./contracts";
import { useTurnaroundTranslation } from "./turnaround-i18n";

const pageSize = 8;
const kindLabels = {
  image_generation: "reference",
  character_turnaround: "sheet",
  character_expressions: "expressions",
} as const;

function ArtworkTilePreview(props: { source: string; workspaceId: string; projectId: string; alt: string }) {
  const element = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!element.current || !window.IntersectionObserver) { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "120px" });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={element} className="xj-turn-tile-image">{visible && <ReferencePreview {...props} compact className="xj-turn-thumb" />}</div>;
}

export function CharacterArtworkLibrary({ api, workspaceId, projectId, asset, refreshKey, canEdit, disabled, onAdopt, viewLabel }: {
  api: AssetsStoryboardPort; workspaceId: string; projectId: string; asset: AssetItem;
  refreshKey: string; canEdit: boolean; disabled: boolean; onAdopt: (id: string, kind: CharacterArtworkKind) => void; viewLabel: (view: string) => string;
}) {
  const { t, i18n } = useTurnaroundTranslation();
  const { id: assetId, name } = asset;
  const [offset, setOffset] = useState(0);
  const [filter, setFilter] = useState<CharacterArtworkKind>();
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; page?: CharacterArtworkPage; denied?: boolean }>();
  const key = JSON.stringify([workspaceId, projectId, assetId, filter, offset, refreshKey, reload]);
  useEffect(() => {
    const request = new AbortController();
    async function load() {
      try {
        if (!api.getCharacterArtworks) throw new Error("Character artwork service missing");
        const page = await api.getCharacterArtworks({ workspaceId, projectId }, assetId, offset, pageSize, request.signal, filter);
        if (request.signal.aborted) return;
        if (offset > 0 && offset >= page.total) setOffset(Math.max(0, Math.floor((page.total - 1) / pageSize) * pageSize));
        else setLoaded({ key, page });
      } catch (error) {
        if (!request.signal.aborted) setLoaded({ key, denied: error instanceof AssetsStoryboardApiError && error.status === 403 });
      }
    }
    void load();
    return () => request.abort();
  }, [api, workspaceId, projectId, assetId, filter, offset, key]);
  const result = loaded?.key === key ? loaded : undefined;
  const page = result?.page;
  const dates = new Intl.DateTimeFormat(i18n.resolvedLanguage, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  function selectFilter(kind?: CharacterArtworkKind) {
    setFilter(kind);
    setOffset(0);
  }
  return <section className="xj-turn-panel xj-turn-library" aria-label={t("artLibrary")}>
    <header><h2><Images aria-hidden="true" />{t("artLibrary")}{page && <small>{t("imageCount", { count: page.total })}</small>}</h2>
      <button type="button" className="xj-turn-link" onClick={() => setReload((n) => n + 1)} disabled={!result}><RefreshCw size={14} />{t("refreshArt")}</button></header>
    <p>{t("artHint")}</p>
    <ul className="xj-turn-tiles xj-turn-current-art" aria-label={t("adoptedArts")}>
      {characterArtworkKinds.map(kind => {
        const current = activeAssetArtwork(asset, kind);
        const label = t(kindLabels[kind]);
        return <li key={kind}>
          {current ? <ArtworkTilePreview source={characterArtworkSource(projectId, current.generatedAssetId)}
            workspaceId={workspaceId} projectId={projectId} alt={t("currentArtTitle", { name, kind: label })} />
            : <div className="xj-turn-tile-image xj-turn-empty-art"><Images aria-hidden="true" size={24} /></div>}
          <div className="xj-turn-tile-info">
            <strong>{label}</strong>
            {current ? <span className="xj-turn-used"><Check aria-hidden="true" size={13} />{t("adopted")}
              {current.versionNo != null && ` · ${t("version", { number: current.versionNo })}`}</span>
              : <span className="xj-turn-unselected">{t("noAdoptedArt")}</span>}
          </div>
        </li>;
      })}
    </ul>
    <div className="xj-turn-library-filter xj-turn-choices" role="group" aria-label={t("artFilter")}>
      <button type="button" aria-pressed={filter === undefined} onClick={() => selectFilter()}>{t("allArt")}</button>
      {characterArtworkKinds.map(kind => <button type="button" key={kind} aria-pressed={filter === kind}
        onClick={() => selectFilter(kind)}>{t(kindLabels[kind])}</button>)}
    </div>
    {!result ? <p role="status">{t("loadingArt")}</p> : !page ? <p role="status">{t(result.denied ? "artDenied" : "artFailure")}</p> : !page.items.length
      ? <p>{filter ? t("emptyArtOfKind", { kind: t(kindLabels[filter]) }) : t("emptyArt", { name })}</p> : <>
        <ul className="xj-turn-tiles">{page.items.map((art) => {
          const kind = t(kindLabels[art.capability]);
          const current = activeAssetArtwork(asset, art.capability);
          const date = dates.format(new Date(art.created_at));
          return <li key={art.id}>
            <ArtworkTilePreview source={characterArtworkSource(projectId, art.id)} workspaceId={workspaceId} projectId={projectId} alt={t("artTitle", { name, kind, date })} />
            <div className="xj-turn-tile-info"><strong>{kind}</strong><time dateTime={art.created_at}>{date}</time>
              {(art.views.length > 0 || art.direction) && <details><summary>{t("artNotes")}</summary>
                {art.views.length > 0 && <p>{art.views.map(viewLabel).join(t("listSeparator"))}</p>}{art.direction && <p>{art.direction}</p>}</details>}
              {art.id === current?.generatedAssetId ? <span className="xj-turn-used"><Check aria-hidden="true" size={13} />{t("currentArt")}</span> : canEdit &&
                <button type="button" className="xj-turn-link" disabled={disabled} onClick={() => onAdopt(art.id, art.capability)}>
                  {t(current ? "replaceArtAs" : "adoptArtAs", { kind })}
                </button>}
            </div>
          </li>;
        })}</ul>
        <Pagination label={t("artPages")} pageSize={pageSize} total={page.total} offset={offset} onOffsetChange={setOffset} />
      </>}
  </section>;
}
