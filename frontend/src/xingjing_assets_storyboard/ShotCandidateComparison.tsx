import { useEffect, useRef, useState } from "react";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import type { WorkspaceProjectScope } from "./contracts";
import { useShotMediaText } from "./shot-media-i18n";
import { useBoardText } from "./board-studio-i18n";
import { useTurnaroundTranslation } from "./turnaround-i18n";
import { timecode } from "./candidate-review";
import { useCandidateReviewText } from "./candidate-review-i18n";
import "./artwork-viewer.css";

type Side = { source: string; label: string; mediaType?: "image" | "video" };

export function ShotCandidateComparison({ first, second, scope, initialAtMs = 0, alignment, resolvingAlignment, onPosition, onClose }: {
  first: Side; second: Side; scope: WorkspaceProjectScope; initialAtMs?: number;
  alignment?: { deltaMs: number; startMs: number; endMs: number }; resolvingAlignment?: boolean;
  onPosition?: (ms: number) => void; onClose: (ms: number) => void;
}) {
  const { t } = useShotMediaText();
  const { t: board } = useBoardText();
  const { t: art } = useTurnaroundTranslation();
  const review = useCandidateReviewText();
  const a = useAuthenticatedMedia({ ...scope, projectId: scope.projectId ?? "", source: first.source });
  const b = useAuthenticatedMedia({ ...scope, projectId: scope.projectId ?? "", source: second.source });
  const dialog = useRef<HTMLDialogElement>(null);
  const panes = useRef<(HTMLDivElement | null)[]>([]);
  const clips = useRef<(HTMLVideoElement | null)[]>([]);
  const [scale, setScale] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [times, setTimes] = useState<number[]>([]);
  const [time, setTime] = useState(initialAtMs / 1000);
  const saved = useRef(initialAtMs / 1000);
  const initialized = useRef(false);
  const isVideo = (mime: string | undefined, side: Side) => mime?.startsWith("video/") || side.mediaType === "video" && mime === "application/octet-stream";
  const videos = isVideo(a.mimeType, first) && isVideo(b.mimeType, second);
  const delta = (alignment?.deltaMs ?? 0) / 1000;
  const start = (alignment?.startMs ?? 0) / 1000;
  const measured = Number.isFinite(times[0]) && Number.isFinite(times[1]) && !resolvingAlignment;
  const limit = measured ? Math.min(times[0], times[1] - delta, (alignment?.endMs ?? Infinity) / 1000) : 0;
  const playable = measured && limit > start;
  useEffect(() => {
    const element = dialog.current; element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (!playable || initialized.current) return;
    initialized.current = true;
    const target = Math.min(Math.max(saved.current, start), limit);
    if (clips.current[0]) clips.current[0].currentTime = target;
    if (clips.current[1]) clips.current[1].currentTime = target + delta;
    saved.current = target;
    setTime(target);
  }, [playable, start, limit, delta]);
  function remember(value: number) { saved.current = value; setTime(value); onPosition?.(Math.round(value * 1000)); }
  function pause() { clips.current.forEach(clip => clip?.pause()); setPlaying(false); }
  function seek(value: number) {
    const next = Math.min(limit, Math.max(start, value)); remember(next);
    clips.current.forEach((clip, index) => { if (clip && Number.isFinite(clip.duration)) clip.currentTime = next + (index ? delta : 0); });
  }
  async function play() {
    if (playing) return pause();
    seek(time >= limit - .03 ? start : time);
    try { await Promise.all(clips.current.flatMap(clip => clip ? [clip.play()] : [])); setPlaying(true); }
    catch { pause(); }
  }
  function scrollFrom(index: number) {
    const source = panes.current[index], target = panes.current[1 - index];
    if (!source || !target) return;
    const x = (target.scrollWidth - target.clientWidth) * source.scrollLeft / Math.max(1, source.scrollWidth - source.clientWidth);
    const y = (target.scrollHeight - target.clientHeight) * source.scrollTop / Math.max(1, source.scrollHeight - source.clientHeight);
    if (Math.abs(target.scrollLeft - x) > 1 || Math.abs(target.scrollTop - y) > 1) target.scrollTo(x, y);
  }
  function close() { onClose(Math.round(saved.current * 1000)); }
  return <dialog ref={dialog} onCancel={close} aria-label={t("compareSync")} className="xj-art-viewer xj-shot-compare-dialog">
    <header><strong>{t("compareSync")}</strong><div className="xj-art-tools">
      {a.mimeType?.startsWith("image/") && b.mimeType?.startsWith("image/") && [1, 2, 4].map(value =>
        <button type="button" key={value} aria-pressed={value === scale} onClick={() => setScale(value)}>{value === 1 ? art("fit") : `${value}×`}</button>)}
      {videos && <button type="button" disabled={!playable} onClick={() => void play()}>{t(playing ? "pause" : "play")}</button>}
      <button type="button" onClick={close}>{art("closeViewer")}</button></div></header>
    {videos && resolvingAlignment && <p role="status" className="xj-compare-caption">{board("previewLoad")}</p>}
    {videos && measured && !playable && <p className="xj-compare-caption">{review("noOverlap")}</p>}
    {videos && playable && <label className="xj-compare-time">{t("time")} <input type="range" min={start} max={limit} step=".001"
      value={time} onChange={event => { pause(); seek(event.currentTarget.valueAsNumber); }}/><output>{timecode(time * 1000)}</output></label>}
    {videos && playable && alignment && <small className="xj-compare-caption">{review("lineUp")}</small>}
    <div className="xj-shot-sync-pair">{([a, b] as const).map((media, index) => <section key={index}>
      <div className="xj-compare-caption">{index ? second.label : first.label} {videos && playable && <small>{timecode((time + (index ? delta : 0)) * 1000)}</small>}{media.url && <a href={media.url} download>{t("download")}</a>}</div>
      <div className="xj-shot-sync-pane" ref={el => { panes.current[index] = el; }} onScroll={() => scrollFrom(index)}>
        {media.error ? <button type="button" onClick={media.retry}>{board("retryPreview")}</button> : !media.url ? <p role="status">{board("previewLoad")}</p> :
          isVideo(media.mimeType, index ? second : first) ? <video ref={el => { clips.current[index] = el; }} src={media.url} preload="metadata" controls={!videos || measured && !playable}
            muted={index === 1} onError={media.decodeFailed} onEnded={playable ? pause : undefined} aria-label={index ? second.label : first.label}
            onLoadedMetadata={event => { const duration = event.currentTarget.duration; if (Number.isFinite(duration)) setTimes(values => { const next = [...values]; next[index] = duration; return next; }); }}
            onTimeUpdate={event => {
              if (!videos || index !== 0 || !playing) return;
              const now = event.currentTarget.currentTime;
              if (now >= limit) { pause(); seek(limit); return; }
              remember(now);
              const other = clips.current[1]; if (other && Math.abs(other.currentTime - now - delta) > .12) other.currentTime = now + delta;
            }}><track kind="captions"/></video>
            : <img alt={index ? second.label : first.label} onError={media.decodeFailed} src={media.url} style={{ width: scale * 100 + "%", height: scale * 100 + "%" }}/>}
      </div>
    </section>)}</div>
  </dialog>;
}
