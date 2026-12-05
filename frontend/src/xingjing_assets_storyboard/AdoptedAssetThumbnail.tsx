import { useEffect, useRef, useState } from "react";
import { ImageOff, ZoomIn } from "lucide-react";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import { ArtworkViewer } from "./ArtworkViewer";
import { useAssetLibraryTranslation } from "./asset-library-i18n";
import { useTurnaroundTranslation } from "./turnaround-i18n";

export function AdoptedAssetThumbnail({ imageId, name, workspaceId, projectId, onInspect }: {
  imageId: string; name: string; workspaceId: string; projectId: string; onInspect: () => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!holder.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "180px" });
    observer.observe(holder.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={holder} className="xj-lib-art xj-lib-adopted-art">
    {(visible || typeof IntersectionObserver === "undefined") &&
      <ThumbnailImage source={`/api/v1/generation-assets/${encodeURIComponent(imageId)}/content?projectId=${encodeURIComponent(projectId)}`}
        workspaceId={workspaceId} projectId={projectId} name={name} onInspect={onInspect} />}
  </div>;
}

function ThumbnailImage({ source, name, workspaceId, projectId, onInspect }: {
  source: string; name: string; workspaceId: string; projectId: string; onInspect: () => void;
}) {
  const { t } = useAssetLibraryTranslation();
  const { t: art } = useTurnaroundTranslation();
  const media = useAuthenticatedMedia({ source, workspaceId, projectId });
  const [opened, setOpened] = useState<string>();
  if (media.error) return <button type="button" title={t("retryThumbnail", { name })} aria-label={t("retryThumbnail", { name })} onClick={media.retry}><ImageOff size={20} /></button>;
  if (!media.url) return <span aria-label={t("loadingThumbnail")} role="status">…</span>;
  return <>
    <button type="button" title={art("enlarge", { name })} aria-label={art("enlarge", { name })} onClick={() => { onInspect(); setOpened(media.url); }}>
      <img src={media.url} alt={name} onError={media.decodeFailed} /><ZoomIn className="xj-lib-zoom" size={16} aria-hidden="true" />
    </button>
    {opened === media.url && <ArtworkViewer title={name} url={media.url} mime={media.mimeType} onClose={() => setOpened(undefined)} />}
  </>;
}
