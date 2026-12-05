import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Clapperboard, ImageOff, Pause, Play } from "lucide-react";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import { useBoardText } from "./board-studio-i18n";
import { useShotProductionText } from "./shot-production-i18n";
import type { ShotItem, WorkspaceProjectScope } from "./contracts";
import { assetDisplayName } from "./ShotReviewList";
import { shotWorkStatus } from "./shot-reading";
import { shotScene, shotVisuals } from "./shot-reading";
import "./storyboard-episode-preview.css";

export function visualForShot(shot: ShotItem) {
  return shotVisuals(shot).cover?.source;
}

function PreviewMedia({ scope, source, label, playing, onReady }: {
  scope: WorkspaceProjectScope; source: string; label: string; playing: boolean; onReady: () => void;
}) {
  const { t } = useBoardText();
  const media = useAuthenticatedMedia({ source, workspaceId: scope.workspaceId, projectId: scope.projectId ?? "" });
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (video.current) {
      if (playing) void video.current.play().catch(() => undefined);
      else video.current.pause();
    }
  }, [playing, media.url]);
  if (media.error) return <p role="status">{t("previewFailed")} <button className="xj-board-action" type="button" onClick={media.retry}>{t("retryPreview")}</button></p>;
  if (!media.url) return <p role="status">{t("previewLoad")}</p>;
  if (media.mimeType?.startsWith("video/")) return <video ref={video} aria-label={label} src={media.url} muted playsInline
    onLoadedData={onReady} onError={media.decodeFailed}><track kind="captions"/></video>;
  return <img alt={label} src={media.url} onLoad={onReady} onError={media.decodeFailed}/>;
}

function MissingVisual({ shot, canGenerate, adoptedOnly, pause, open }: {
  shot: ShotItem; canGenerate: boolean; adoptedOnly: boolean; pause: () => void; open: () => void;
}) {
  const { t } = useShotProductionText();
  const { t: board } = useBoardText();
  const anchors = shot.sourceAnchors ?? [];
  const scene = anchors[0]?.heading?.text.trim() || shotScene(shot).label?.trim() || t("scene");
  const people = [...new Set(shot.assetReferences.flatMap(ref => {
    const name = ref.type === "character" ? assetDisplayName(ref) : undefined;
    return name ? [name] : [];
  }))];
  const passages = (kind: (typeof anchors)[number]["kind"]) => [...new Set(
    anchors.filter(anchor => anchor.kind === kind).map(anchor => anchor.text.trim()).filter(Boolean),
  )];
  const action = passages("action");
  const narration = passages("narration");
  const dialogue = shot.dialogue?.trim();
  const originalLines = passages("dialogue").filter(line => line !== dialogue);
  const description = shot.prompt?.trim();
  const script = [
    { label: t("previewAction"), lines: action },
    { label: t("previewNarration"), lines: narration },
    { label: board("description"), lines: !action.length && !narration.length && description ? [description] : [] },
    { label: t("indexLine"), lines: dialogue ? [dialogue] : [] },
    { label: t("previewOriginalLines"), lines: originalLines },
  ].filter(item => item.lines.length);
  const work = shotWorkStatus(shot);
  const unavailable = shot.generationHistoryUnavailable ||
    (adoptedOnly ? shot.candidates.some(candidate => candidate.selected) : !!shot.candidates.length || !!shot.generationOutputCount);
  const status = work ? t(work) : unavailable ? board("previewFailed") :
    adoptedOnly ? t("sceneNoVisual") : board("first");

  return <div className="xj-preview-story">
    <div className="xj-preview-story-heading">
      <div>
        <p className="xj-preview-story-status"><ImageOff size={15} aria-hidden="true"/>{status}</p>
        <h3>{scene}</h3>
      </div>
      <button type="button" className={canGenerate ? "xj-board-primary" : "xj-board-action"} onFocus={pause} onClick={open}>
        <Clapperboard size={15} aria-hidden="true"/>{t(canGenerate ? "completePreviewShot" : "viewPreviewShot")}
      </button>
    </div>
    {!!(people.length || script.length) && <dl>
      {!!people.length && <div>
        <dt>{t("previewCharacters")}</dt>
        <dd><ul>{people.map(name => <li key={name}>{name}</li>)}</ul></dd>
      </div>}
      {script.map(({ label, lines }) => <div key={label}>
        <dt>{label}</dt><dd>{lines.map(line => <p key={line}>{line}</p>)}</dd>
      </div>)}
    </dl>}
    {!script.length && <p className="xj-preview-story-empty">{t("previewNoStory")}</p>}
  </div>;
}

function TimedFrame({ shot, scope, source, canGenerate, adoptedOnly, playing, advance, pause, open }: {
  shot: ShotItem; scope: WorkspaceProjectScope; source?: string; canGenerate: boolean; playing: boolean;
  adoptedOnly: boolean; advance: () => void; pause: () => void; open: () => void;
}) {
  const [ready, setReady] = useState(!source);
  const consumed = useRef(0);
  useEffect(() => {
    if (!playing || !ready) return;
    const started = performance.now();
    const timer = window.setTimeout(advance, Math.max(0, shot.durationMs - consumed.current));
    return () => { window.clearTimeout(timer); consumed.current += performance.now() - started; };
  }, [playing, ready, shot.durationMs, advance]);
  return <article className={source ? "xj-timed-frame" : undefined} aria-label={shot.shotNo}>
    {source ? <PreviewMedia scope={scope} source={source} label={shot.shotNo} playing={playing} onReady={() => setReady(true)}/> :
      <MissingVisual shot={shot} canGenerate={canGenerate} adoptedOnly={adoptedOnly} pause={pause} open={open}/>}
  </article>;
}

export function StoryboardEpisodePreview({ shots, scope, initialShotId, canGenerate, onOpenShot, adoptedOnly = false }: {
  shots: readonly ShotItem[]; scope: WorkspaceProjectScope; initialShotId?: string; canGenerate: boolean;
  onOpenShot: (id: string) => void; adoptedOnly?: boolean;
}) {
  const { t, i18n } = useShotProductionText();
  const { t: board } = useBoardText();
  const [shotId, setShotId] = useState(initialShotId);
  const [playing, setPlaying] = useState(!initialShotId);
  const [finished, setFinished] = useState(false);
  const [run, setRun] = useState(0);
  const index = Math.max(0, shots.findIndex(shot => shot.id === shotId));
  const shot = shots[index];
  const nextId = shots[index + 1]?.id;
  const advance = useCallback(() => {
    if (nextId) setShotId(nextId);
    else { setPlaying(false); setFinished(true); }
  }, [nextId]);
  function step(next: number) { setShotId(shots[next]?.id); setFinished(false); }
  if (!shot) return null;
  const { playback, cover } = shotVisuals(shot);
  const source = playback?.source ?? (adoptedOnly ? undefined : cover?.source);
  const seconds = shot.durationMs / 1000;
  const duration = new Intl.NumberFormat(i18n.resolvedLanguage, { style: "unit", unit: "second", maximumFractionDigits: 3 }).format(seconds);
  return <section className="xj-episode-preview" aria-label={t(adoptedOnly ? "playScene" : "playEpisode")}>
    <div className="xj-episode-preview-controls">
      <div className="xj-episode-preview-position" aria-live={playing ? "off" : "polite"}>
        <strong>{shot.shotNo}</strong><span>{index + 1} / {shots.length}</span><time dateTime={`PT${seconds}S`}>{duration}</time>
      </div>
      <div className="xj-episode-preview-transport">
        <button type="button" className="xj-board-action" disabled={!index} aria-label={board("previous")} onClick={() => step(index - 1)}><ChevronLeft size={15} aria-hidden="true"/></button>
        <button type="button" className="xj-board-action" onClick={() => {
          if (finished) { step(0); setRun(n => n + 1); setPlaying(true); } else setPlaying(!playing);
        }}>{playing ? <Pause size={15} aria-hidden="true"/> : <Play size={15} aria-hidden="true"/>} {t(playing ? "pausePreview" : finished ? "replay" : "play")}</button>
        <button type="button" className="xj-board-action" disabled={!nextId} aria-label={board("following")} onClick={() => step(index + 1)}><ChevronRight size={15} aria-hidden="true"/></button>
        {adoptedOnly && source && <button type="button" className="xj-board-action" onFocus={() => setPlaying(false)}
          onClick={() => onOpenShot(shot.id)}>{t("viewPreviewShot")}</button>}
      </div>
    </div>
    <TimedFrame key={JSON.stringify([shot.id, source, run])} shot={shot} scope={scope} source={source} canGenerate={canGenerate}
      adoptedOnly={adoptedOnly} playing={playing} advance={advance} pause={() => setPlaying(false)} open={() => onOpenShot(shot.id)}/>
  </section>;
}
