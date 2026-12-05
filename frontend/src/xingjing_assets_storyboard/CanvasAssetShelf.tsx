import { useEffect, useRef, useState } from "react";
import {
  AudioLines, Box, Check, Film, FolderOpen, Grid3X3, Image as ImageIcon, List, MapPin, Search,
  Shirt, SlidersHorizontal, UserRound, X,
} from "lucide-react";
import { CanvasMedia, useCanvasProjectAssets } from "./CanvasLibrary";
import { CanvasPaletteItem, type CanvasPoint } from "./CanvasPaletteItem";
import { resolveCanvasAsset } from "./CanvasResolvedAssets";
import { useCanvasText } from "./creation-canvas-i18n";
import type { AssetItem, AssetType, AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import "./canvas-asset-shelf.css";

const kinds = {
  character: { Icon: UserRound, label: "subjectCharacter" },
  scene: { Icon: MapPin, label: "subjectScene" },
  prop: { Icon: Box, label: "subjectProp" },
  costume: { Icon: Shirt, label: "subjectCostume" },
  voice: { Icon: AudioLines, label: "shelfVoice" },
  image: { Icon: ImageIcon, label: "newImageTool" },
  video: { Icon: Film, label: "newVideoTool" },
  asset: { Icon: FolderOpen, label: "asset" },
} as const;
const projectTypes = ["character", "scene", "prop", "costume", "voice"] as const;
type ShelfKind = keyof typeof kinds;
type ShelfSource = "project" | "canvas";
type ShelfVisual = { url: string; kind: "image" | "video"; scope: WorkspaceProjectScope };

export interface CanvasShelfEntry {
  id: string;
  name: string;
  kind: ShelfKind;
  media?: ShelfVisual;
  alternateVersion?: number;
}

interface Props {
  id: string;
  scope: WorkspaceProjectScope;
  api: AssetsStoryboardPort;
  entries: readonly CanvasShelfEntry[];
  placed: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  subjects: boolean;
  target?: string;
  onClose: () => void;
  onChooseAsset: (asset: AssetItem, point?: CanvasPoint) => void;
  onFocusCard: (id: string) => void;
}

function shelfStamp(seconds: number) {
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  return `${String(minutes).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

function ShelfArtwork({ entry, placed = false }: { entry: CanvasShelfEntry; placed?: boolean }) {
  const t = useCanvasText();
  const holder = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  const [duration, setDuration] = useState<{ source: string; text: string }>();
  const { media, name, kind, alternateVersion } = entry;
  const { Icon, label } = kinds[kind];
  const hasMedia = !!media;
  useEffect(() => {
    const element = holder.current;
    if (!element || visible || !hasMedia || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([result]) => {
      if (!result.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    }, { root: element.closest(".xj-canvas-shelf-scroll"), rootMargin: "100px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasMedia, visible]);
  return <>
    <span ref={holder} className="xj-canvas-shelf-art" data-kind={kind} data-media={hasMedia} aria-hidden="true">
      {media && visible ? <CanvasMedia scope={media.scope} url={media.url} kind={media.kind} title={name}
        onDuration={seconds => setDuration({ source: media.url, text: shelfStamp(seconds) })}/>
        : <Icon size={25} strokeWidth={1.5} />}
      {hasMedia && <span className="xj-canvas-shelf-type-icon"><Icon size={12} strokeWidth={2}/></span>}
      {placed && <span className="xj-canvas-shelf-placed" title={t("shelfPlaced")}><Check size={12}/></span>}
      {alternateVersion !== undefined && <span className="xj-canvas-shelf-alt-version"
        title={t("availableRef", { version: alternateVersion })}>{t("shelfReference")}</span>}
      {media && duration?.source === media.url && <span className="xj-canvas-shelf-duration">{duration.text}</span>}
    </span>
    <span className="xj-canvas-shelf-description">
      <span title={name}>{name}</span>
      <small>{t(label)}</small>
    </span>
  </>;
}

export function CanvasAssetShelf({ id, scope, api, entries, placed, selected, subjects, target, onClose, onChooseAsset, onFocusCard }: Props) {
  const t = useCanvasText();
  const [source, setSource] = useState<ShelfSource>("project");
  const [canvasSearch, setCanvasSearch] = useState("");
  const [canvasType, setCanvasType] = useState<ShelfKind>();
  const [showFilters, setShowFilters] = useState(subjects);
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const searchField = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const project = useCanvasProjectAssets(api, scope, subjects ? "character" : undefined, source === "project");
  const isProject = source === "project";
  const filter = isProject ? project.type : canvasType;
  const search = isProject ? project.search : canvasSearch;
  const availableKinds: readonly ShelfKind[] = isProject ? projectTypes : Object.keys(kinds).filter(
    (kind): kind is ShelfKind => entries.some(entry => entry.kind === kind)
  );
  const term = canvasSearch.trim().toLocaleLowerCase();
  const visibleEntries = isProject ? [] : entries.filter(entry => (!canvasType || entry.kind === canvasType)
    && (!term || entry.name.toLocaleLowerCase().includes(term)));

  useEffect(() => {
    const initial = window.matchMedia("(pointer: fine)").matches ? searchField.current : closeButton.current;
    initial?.focus({ preventScroll: true });
  }, []);
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [source, filter, search, layout]);

  return <aside id={id} className="xj-canvas-shelf" aria-label={t("newLibraryTool")}>
    <header className="xj-canvas-shelf-header">
      <strong><FolderOpen size={17} aria-hidden="true"/>{t("newLibraryTool")}</strong>
      <button ref={closeButton} type="button" onClick={onClose} title={t("closeShelf")} aria-label={t("closeShelf")}><X size={17}/></button>
    </header>
    <div className="xj-canvas-shelf-controls">
      <div className="xj-canvas-shelf-sources" role="group" aria-label={t("shelfScope")}>
        <button type="button" aria-pressed={isProject} onClick={() => setSource("project")}>{t("library")}</button>
        <button type="button" aria-pressed={!isProject} onClick={() => setSource("canvas")}>{t("shelfCanvas")}</button>
      </div>
      <div className="xj-canvas-shelf-query">
        <label>
          <Search size={15} aria-hidden="true"/>
          <input ref={searchField} type="search" placeholder={t("shelfSearch")} aria-label={t("shelfSearch")}
            value={search} onChange={event => (isProject ? project.setSearch : setCanvasSearch)(event.target.value)}/>
        </label>
        <button type="button" aria-expanded={showFilters} data-filtered={!!filter} title={t("shelfFilter")} aria-label={t("shelfFilter")}
          onClick={() => setShowFilters(value => !value)}><SlidersHorizontal size={16}/></button>
        <button type="button" aria-label={t(layout === "grid" ? "shelfList" : "shelfGrid")} title={t(layout === "grid" ? "shelfList" : "shelfGrid")}
          onClick={() => setLayout(value => value === "grid" ? "list" : "grid")}>{layout === "grid" ? <List size={17}/> : <Grid3X3 size={16}/>}</button>
      </div>
      {showFilters && <div className="xj-canvas-shelf-filters" role="group" aria-label={t("subjectTypes")}>
        {[undefined, ...availableKinds].map(kind => <button type="button" key={kind ?? "all"} aria-pressed={kind === filter}
          onClick={() => isProject ? project.setType(kind as AssetType | undefined) : setCanvasType(kind)}>
          {t(kind ? kinds[kind].label : "shelfAllTypes")}
        </button>)}
      </div>}
      {target && isProject && <p className="xj-canvas-shelf-target">{t("shelfTarget", { name: target })}</p>}
    </div>
    <div ref={scroll} className="xj-canvas-shelf-scroll" aria-busy={isProject && project.busy}>
      <ul className="xj-canvas-shelf-items" data-layout={layout} aria-label={t(isProject ? "library" : "shelfCanvas")}>
        {isProject ? project.items.map(asset => {
          const visual = resolveCanvasAsset({ assetId: asset.id }, asset, [], scope.projectId).visual;
          const media = visual && { url: visual.url, kind: visual.kind, scope: { ...scope, projectId: visual.projectId } };
          const onCanvas = placed.has(JSON.stringify([asset.id, asset.currentVersionId ?? null]));
          return <li key={asset.id} data-kind={asset.type}>
            <CanvasPaletteItem label={asset.name} hint={t(onCanvas ? "shelfPlaced" : "dragToCanvas")} onChoose={point => onChooseAsset(asset, point)}>
              <ShelfArtwork entry={{ id: asset.id, name: asset.name, kind: asset.type, media }} placed={onCanvas}/>
            </CanvasPaletteItem>
          </li>;
        }) : visibleEntries.map(entry => <li key={entry.id} data-kind={entry.kind}>
          <button type="button" aria-current={selected.has(entry.id)}
            title={[t("shelfLocate", { name: entry.name }), entry.alternateVersion !== undefined &&
              t("availableRef", { version: entry.alternateVersion })].filter(Boolean).join(" · ")}
            onClick={() => onFocusCard(entry.id)}><ShelfArtwork entry={entry}/></button>
        </li>)}
      </ul>
      {isProject ? <div className="xj-canvas-shelf-state">
        {project.error ? <><p role="status">{t("shelfLoadError")}</p><button type="button" onClick={project.retry}>{t("retry")}</button></>
          : project.busy ? <p role="status">{t("shelfLoading")}</p>
          : !project.items.length ? <p>{t("noAssets")}</p>
          : project.next && <button type="button" onClick={project.loadMore}>{t("loadMore")}</button>}
      </div> : !visibleEntries.length && <p className="xj-canvas-shelf-state">{t(entries.length ? "noAssets" : "shelfEmptyCanvas")}</p>}
    </div>
  </aside>;
}
