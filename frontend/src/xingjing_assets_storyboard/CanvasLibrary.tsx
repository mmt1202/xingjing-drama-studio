import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Box, ImageOff, Maximize2, Search } from "lucide-react";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import type { AssetItem, AssetType, AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import { useCanvasText } from "./creation-canvas-i18n";
import { ArtworkViewer } from "./ArtworkViewer";
import { useShotProductionText } from "./shot-production-i18n";

export type CanvasImageSource = { url: string; title: string; scope: WorkspaceProjectScope };

export function CanvasImagePreview({ image, onClose }: { image: CanvasImageSource; onClose: () => void }) {
  const t = useCanvasText();
  const media = useAuthenticatedMedia({
    source: image.url,
    workspaceId: image.scope.workspaceId,
    projectId: image.scope.projectId ?? "",
  });
  return createPortal(<ArtworkViewer title={image.title} url={media.url} mime={media.mimeType}
    onClose={onClose} onImageError={media.decodeFailed}
    placeholder={media.error ? <>
      <p role="alert">{t("imagePreviewUnavailable")}</p>
      <button type="button" onClick={media.retry}>{t("retry")}</button>
    </> : <p role="status">{t("imagePreviewLoading")}</p>}/>, document.fullscreenElement ?? document.body);
}

export function CanvasMedia({
  url,
  kind,
  scope,
  title,
  controls = false,
  onAspectRatio,
  onDuration,
}: {
  url: string;
  kind: "image" | "video" | "audio";
  scope: WorkspaceProjectScope;
  title: string;
  controls?: boolean;
  onAspectRatio?: (ratio: number) => void;
  onDuration?: (seconds: number) => void;
}) {
  const t = useCanvasText();
  const { t: shot } = useShotProductionText();
  const [expanded, setExpanded] = useState(false);
  const media = useAuthenticatedMedia({
    source: url,
    workspaceId: scope.workspaceId,
    projectId: scope.projectId ?? "",
  });
  if (media.error)
    return controls ? (
      <button className="xj-canvas-media-error" type="button" onClick={media.retry}>
        {t("retry")}
      </button>
    ) : (
      <span className="xj-canvas-media-error" role="img" aria-label={t("missing")}>
        <ImageOff size={18} />
      </span>
    );
  if (!media.url) return <span className="xj-canvas-loading-media" aria-label={t("loading")} />;
  if (kind === "audio") return <audio src={media.url} aria-label={title} controls preload="metadata" onError={media.decodeFailed}>
    <track kind="captions" />
  </audio>;
  return kind === "video" ? (
    <video
      src={media.url}
      aria-label={title}
      playsInline
      controls={controls}
      muted={!controls}
      preload="metadata"
      onLoadedMetadata={e => {
        const video = e.currentTarget;
        if (video.videoHeight) onAspectRatio?.(video.videoWidth / video.videoHeight);
        if (Number.isFinite(video.duration) && video.duration > 0) onDuration?.(video.duration);
      }}
    >
      <track kind="captions" />
    </video>
  ) : controls ? <>
    <button type="button" className="xj-canvas-open-art" aria-label={shot("zoom") + " · " + title} onClick={() => setExpanded(true)}>
      <img alt={title} src={media.url} draggable={false} onError={media.decodeFailed} />
      <span><Maximize2 size={13} />{shot("zoom")}</span>
    </button>
    {expanded && createPortal(<ArtworkViewer url={media.url} title={title} mime={media.mimeType ?? undefined}
      onClose={() => setExpanded(false)} />, document.fullscreenElement ?? document.body)}
  </> : (
    <img alt={title} src={media.url} draggable={false} onError={media.decodeFailed}
      onLoad={e => { const img = e.currentTarget; if (img.naturalHeight) onAspectRatio?.(img.naturalWidth / img.naturalHeight); }} />
  );
}

type AssetPage = { filter: string; request: string; items: readonly AssetItem[]; next: string | null };

export function useCanvasProjectAssets(
  api: AssetsStoryboardPort,
  { workspaceId, projectId }: WorkspaceProjectScope,
  initialType?: AssetType,
  enabled = true,
) {
  const [query, setQuery] = useState<{ search: string; type?: AssetType; page?: string }>({ search: "", type: initialType });
  const [result, setResult] = useState<AssetPage>();
  const [errorKey, setErrorKey] = useState<string>();
  const [reload, setReload] = useState(0);
  const { type, page } = query;
  const term = query.search.trim();
  const filter = JSON.stringify([workspaceId, projectId, term, type]);
  const request = JSON.stringify([filter, page, reload]);
  const error = errorKey === request;
  const busy = enabled && result?.request !== request && !error;
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      void api.listAssets({ workspaceId, projectId }, { assetType: type, search: term, pageToken: page, pageSize: 24 }, abort.signal)
        .then(response => {
          if (abort.signal.aborted) return;
          setResult(previous => {
            const items = page && previous?.filter === filter
              ? [...new Map([...previous.items, ...response.items].map(asset => [asset.id, asset])).values()]
              : response.items;
            return { filter, request, items, next: response.nextToken };
          });
        })
        .catch(() => { if (!abort.signal.aborted) setErrorKey(request); });
    }, page || !term ? 0 : 170);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [api, enabled, workspaceId, projectId, type, term, page, filter, request]);
  return {
    search: query.search,
    type,
    items: result?.filter === filter ? result.items : [],
    next: result?.request === request ? result.next : null,
    busy,
    error,
    setSearch: (search: string) => setQuery(current => ({ ...current, search, page: undefined })),
    setType: (assetType?: AssetType) => setQuery(current => ({ ...current, type: assetType, page: undefined })),
    loadMore: () => {
      const next = result?.request === request ? result.next : null;
      if (next) setQuery(current => ({ ...current, page: next }));
    },
    retry: () => setReload(attempt => attempt + 1),
  };
}

export function CanvasLibrary({
  scope,
  api,
  onSelect,
}: {
  scope: WorkspaceProjectScope;
  api: AssetsStoryboardPort;
  onSelect: (asset: AssetItem) => void;
}) {
  const t = useCanvasText();
  const page = useCanvasProjectAssets(api, scope);
  return (
    <div className="xj-canvas-library">
      <label>
        <Search size={15} aria-hidden="true"/>
        <input
          aria-label={t("findAssets")}
          placeholder={t("findAssets")}
          value={page.search}
          onChange={(e) => page.setSearch(e.target.value)}
        />
      </label>
      <div className="xj-canvas-lib-list">
        {page.items.map(item => (
          <button type="button" key={item.id} aria-label={item.name} onClick={() => onSelect(item)}>
            {item.thumbnailUrl ? (
              <CanvasMedia scope={scope} url={item.thumbnailUrl} kind="image" title={item.name} />
            ) : (
              <Box size={17} aria-hidden="true"/>
            )}
            <span>{item.name}</span>
          </button>
        ))}
      </div>
      {page.error ? (
        <button type="button" onClick={page.retry}>
          {t("retry")}
        </button>
      ) : page.busy ? (
        <p role="status">{t("loading")}</p>
      ) : !page.items.length ? (
        <p>{t("noAssets")}</p>
      ) : (
        page.next && (
          <button type="button" onClick={page.loadMore}>
            {t("loadMore")}
          </button>
        )
      )}
    </div>
  );
}
