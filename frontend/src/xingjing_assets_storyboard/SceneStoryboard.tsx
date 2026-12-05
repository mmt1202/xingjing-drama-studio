import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Columns2, Film, ImageOff, ImagePlus, LayoutGrid, List, MoreHorizontal, Play, Workflow } from "lucide-react";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import type { ShotItem, WorkspaceProjectScope } from "./contracts";
import { assetDisplayName } from "./ShotReviewList";
import { useBoardText } from "./board-studio-i18n";
import { shotInProduction, shotScene, shotText, shotVisuals, shotWorkStatus, type ShotTextField, type ShotVisual } from "./shot-reading";
import { useShotProductionText } from "./shot-production-i18n";
import { useShotReviewTranslation } from "./shot-review-i18n";
import "./scene-storyboard.css";

interface SceneShots {
  key: string;
  title?: string;
  shots: ShotItem[];
}

export function storyboardScenes(shots: readonly ShotItem[]) {
  const groups = new Map<string, SceneShots>();
  for (const shot of shots) {
    const { key, label } = shotScene(shot);
    const group = groups.get(key) ?? { key, title: label, shots: [] };
    group.shots.push(shot);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function PosterMedia({ visual, scope }: { visual: ShotVisual; scope: WorkspaceProjectScope }) {
  const { t } = useBoardText();
  const media = useAuthenticatedMedia({ source: visual.poster, workspaceId: scope.workspaceId, projectId: scope.projectId ?? "" });
  if (media.error) return <span title={t("previewFailed")}><ImageOff size={18} aria-hidden="true"/>{t("previewFailed")}</span>;
  if (!media.url) return <span className="xj-story-loading" aria-hidden="true"/>;
  if (media.mimeType?.startsWith("video/") || (media.mimeType === "application/octet-stream" && visual.mediaType === "video"))
    return <><video src={media.url} muted playsInline preload="metadata" aria-hidden="true" onError={media.decodeFailed}/><Film className="xj-story-film" size={15} aria-hidden="true"/></>;
  return <img src={media.url} alt="" onError={media.decodeFailed}/>;
}

export function ShotPoster({ visual, scope }: { visual: ShotVisual; scope: WorkspaceProjectScope }) {
  const container = useRef<HTMLSpanElement>(null);
  const [nearby, setNearby] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (nearby || !container.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setNearby(true); observer.disconnect(); }
    }, { rootMargin: "160px" });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [nearby]);
  return <span className="xj-story-media" ref={container}>{nearby && <PosterMedia visual={visual} scope={scope}/>}</span>;
}

export type ReadingLayout = "read" | "paired" | "tiles";
interface SceneStoryboardProps {
  scenes: readonly SceneShots[];
  scene: SceneShots;
  shot: ShotItem;
  scope: WorkspaceProjectScope;
  layout: ReadingLayout;
  busy: boolean;
  writable: boolean;
  canGenerate: boolean;
  previewing: boolean;
  editingId?: string;
  field?: ShotTextField;
  editor?: ReactNode;
  preview?: ReactNode;
  duration: (shot: ShotItem) => string;
  onLayout: (layout: ReadingLayout) => void;
  onFocus: (shot: ShotItem) => void;
  onEdit: (shot: ShotItem, field?: ShotTextField) => void;
  onVisual: (shot: ShotItem, candidateId?: string) => void;
  onCanvas: (shot: ShotItem) => void;
  onPreview: () => void;
  onAudio?: (shot: ShotItem) => void;
  onMove?: (id: string, delta: number) => void;
  order: readonly string[];
}

function ShotRow({ item, board }: { item: ShotItem; board: SceneStoryboardProps }) {
  const { t } = useShotProductionText();
  const { t: review } = useShotReviewTranslation();
  const { t: common } = useBoardText();
  const { cover, visuals, pending } = shotVisuals(item);
  const busy = board.busy;
  const selected = item.id === board.shot.id;
  const work = shotWorkStatus(item);
  const position = board.order.indexOf(item.id);
  const camera = [item.shotSize, item.cameraMove].filter(Boolean);
  const recorded = !!(item.candidates.length || item.generatedCandidates?.length || item.generationOutputCount);
  const label = cover ? cover.selected ? t("sceneAdopted") : t("candidateCount", { n: pending }) :
    work ? t(work) : recorded ? common("previewFailed") : t(board.canGenerate ? "makeVisual" : "sceneToMake");
  function renderText(field: ShotTextField) {
    if (board.editingId === item.id && board.field === field) return board.editor;
    const value = shotText(item, field);
    const content = value || (board.writable ? field === "prompt" ? t("missing") : t("addLines") : "");
    if (!content) return null;
    return board.writable ? <button type="button" className={"xj-story-text xj-story-" + field} data-empty={!value}
      aria-label={t("editText", { no: item.shotNo, field: review(field) })} disabled={busy}
      id={"story-" + field + "-" + item.id} onClick={() => board.onEdit(item, field)}>{content}</button> :
      <p className={"xj-story-text xj-story-" + field}>{content}</p>;
  }
  return <li className="xj-story-row" data-current={selected || undefined} data-editing={board.editingId === item.id || undefined}>
    <div className="xj-story-row-head">
      <button id={"scene-shot-" + item.id} type="button" className="xj-story-shot-number" aria-current={selected ? "step" : undefined}
        aria-label={common("selectShot", { no: item.shotNo })} disabled={busy} onClick={() => board.onFocus(item)}>{item.shotNo}</button>
      <time dateTime={"PT" + item.durationMs / 1000 + "S"}>{board.duration(item)}</time>
    </div>
    <div className="xj-story-copy">
      {renderText("prompt")}
      {renderText("dialogue")}
      {(!!camera.length || !!item.assetReferences.length) && <div className="xj-story-specs">
        {camera.map((name, index) => <span key={index}>{name}</span>)}
        {item.assetReferences.map(ref => <span className="xj-story-ref" key={ref.id + ":" + ref.versionId}>
          {assetDisplayName(ref) || review("unknownRef", { kind: review(ref.type) })}
        </span>)}
      </div>}
      {!!item.sourceAnchors?.length && <details className="xj-story-sources"><summary>{t("source")}</summary><ul>{item.sourceAnchors.map(anchor =>
        <li key={anchor.sceneId + ":" + anchor.paragraphId + ":" + anchor.start}>{anchor.sceneTitle} · {anchor.text}</li>)}</ul></details>}
    </div>
    <div className="xj-story-preview-cell">
      <button type="button" className="xj-story-cover" data-empty={!cover || undefined}
        disabled={busy || (!cover && !board.canGenerate && !item.generationTaskId && !recorded)}
        aria-label={t(cover || recorded || !board.canGenerate ? "openVisual" : "generateFor", { no: item.shotNo })} onClick={() => board.onVisual(item, cover?.id)}>
        {cover ? <ShotPoster visual={cover} scope={board.scope}/> : recorded ? <ImageOff size={16} aria-hidden="true"/> : <ImagePlus size={16} aria-hidden="true"/>}
        <span className="xj-story-cover-caption" data-selected={cover?.selected || undefined}>{label}</span>
      </button>
      {cover?.selected && !!pending && <small>{t("otherCandidates", { n: pending })}</small>}
      {work && cover && work !== "unsubmitted" && <small>{t(work)}</small>}
      {(["image", "video"] as const).filter(kind => visuals.some(item => item.selected && item.mediaType === kind)).map(kind =>
        <small key={kind}>{common(kind)} · {t("sceneAdopted")}</small>)}
    </div>
    <div className="xj-story-row-tools">
      <button type="button" className="xj-story-icon" aria-label={t("openCanvas", { no: item.shotNo })} title={t("canvas")}
        disabled={busy} onClick={() => board.onCanvas(item)}><Workflow size={16} aria-hidden="true"/></button>
      <details className="xj-story-menu"><summary className="xj-story-icon xj-dropdown-trigger" aria-label={t("shotOptions", { no: item.shotNo })}><MoreHorizontal size={16} aria-hidden="true"/></summary>
        <div className="xj-dropdown-panel"><button type="button" className="xj-dropdown-option" disabled={busy} onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); board.onEdit(item); }}>
          {review(board.writable ? "edit" : "review")}</button>
          {board.onAudio && !!item.dialogue && <button type="button" className="xj-dropdown-option" disabled={busy} onClick={() => board.onAudio?.(item)}>{t("audio")}</button>}
        </div></details>
      {board.onMove && <><button type="button" className="xj-story-icon" aria-label={review("up", { no: item.shotNo })} disabled={busy || position < 1}
        onClick={() => board.onMove?.(item.id, -1)}><ArrowUp size={15}/></button>
        <button type="button" className="xj-story-icon" aria-label={review("down", { no: item.shotNo })} disabled={busy || position < 0 || position >= board.order.length - 1}
          onClick={() => board.onMove?.(item.id, 1)}><ArrowDown size={15}/></button></>}
    </div>
  </li>;
}

export function SceneStoryboard(props: SceneStoryboardProps) {
  const { scenes, scene, shot, busy, layout } = props;
  const { t } = useShotProductionText();
  const list = useRef<HTMLOListElement>(null);
  const currentId = shot.id;
  const titleOf = (item: SceneShots) => item.title || t("unassigned");
  const previewing = props.previewing;
  useLayoutEffect(() => {
    const root = list.current;
    const row = document.getElementById("scene-shot-" + currentId)?.closest<HTMLElement>(".xj-story-row");
    if (!root || !row || previewing) return;
    const bounds = root.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    if (box.top < bounds.top || box.top >= bounds.bottom || box.bottom > bounds.bottom && box.height < bounds.height)
      root.scrollTop += box.top - bounds.top;
  }, [currentId, layout, previewing]);
  const producing = scene.shots.filter(shotInProduction).length;
  const pending = scene.shots.filter(item => shotVisuals(item).pending > 0).length;
  const layouts = [{ mode: "read", icon: List }, { mode: "paired", icon: Columns2 }, { mode: "tiles", icon: LayoutGrid }] as const;
  return <section className="xj-story-reading" aria-label={t("table")}>
    <nav aria-label={t("sceneDirectory")} className="xj-story-scenes">
      <h2>{t("sceneDirectory")}</h2>
      <ol>{scenes.map(item => <li key={item.key}><button type="button" aria-current={item.key === scene.key ? "true" : undefined}
        disabled={busy} onClick={() => props.onFocus(item.shots[0])}><span>{titleOf(item)}</span><small>{item.shots.length}</small></button></li>)}</ol>
    </nav>
    <div className="xj-story-sheet">
      <header className="xj-story-sheet-head">
        <div className="xj-story-scene-label">
          <h2>{scene.key ? titleOf(scene) : scenes.length === 1 ? t("unassignedEpisode", { n: scene.shots.length }) : titleOf(scene)}</h2>
          <span>{[producing > 0 && t("producingCount", { n: producing }), pending > 0 && t("reviewCount", { n: pending })].filter(Boolean).join(" · ")}</span>
        </div>
        {scenes.length > 1 && <select className="xj-story-mobile-scene" value={scene.key} aria-label={t("sceneJump")} disabled={busy}
          onChange={event => { const next = scenes.find(item => item.key === event.target.value); if (next) props.onFocus(next.shots[0]); }}>
          {scenes.map(item => <option key={item.key} value={item.key}>{titleOf(item)}</option>)}</select>}
        <div role="group" aria-label={t("boardView")} className="xj-story-layouts">{layouts.map(({ mode, icon: Icon }) => <button key={mode}
          type="button" aria-label={t(mode)} title={t(mode)} aria-pressed={mode === layout} disabled={busy} onClick={() => props.onLayout(mode)}><Icon size={16} aria-hidden="true"/></button>)}</div>
        <button type="button" className="xj-story-icon" aria-label={t(previewing ? "closePreview" : "playScene")} title={t(previewing ? "closePreview" : "playScene")}
          disabled={busy} aria-expanded={previewing} onClick={props.onPreview}><Play size={16} aria-hidden="true"/></button>
      </header>
      {props.preview}
      <ol className="xj-story-rows" ref={list} data-layout={layout}>
        {scene.shots.map(item => <ShotRow key={item.id} item={item} board={props}/>)}
      </ol>
    </div>
  </section>;
}
