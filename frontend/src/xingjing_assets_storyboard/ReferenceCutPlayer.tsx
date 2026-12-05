import { useEffect, useRef, useState, type RefObject } from "react";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import type { SourceCaption } from "@/xingjing_creative_assistant/api";
import { useReferenceCutText } from "./reference-cut-i18n";
import type { ShotItem, WorkspaceProjectScope } from "./contracts";

export function referenceTime(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}

export function ReferenceCutPlayer({ scope, source, title, player, startMs = 0, stopAtRef, captions, onReady }: {
  scope: WorkspaceProjectScope; source: string; title: string; player: RefObject<HTMLVideoElement | null>;
  startMs?: number; stopAtRef: RefObject<number | undefined>; captions?: SourceCaption[]; onReady?: (ready: boolean) => void;
}) {
  const t = useReferenceCutText();
  const media = useAuthenticatedMedia({ source, workspaceId: scope.workspaceId, projectId: scope.projectId ?? "" });
  const captionTrack = useRef<HTMLTrackElement>(null);
  useEffect(() => {
    const track = captionTrack.current;
    if (!track || !captions?.length) return;
    const timestamp = (ms: number) => new Date(ms).toISOString().slice(11, 23);
    const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const body = captions.map(cue => `${timestamp(cue.startMs)} --> ${timestamp(cue.endMs)}\n${escape(cue.text)}`).join("\n\n");
    const url = URL.createObjectURL(new Blob(["WEBVTT\n\n" + body], { type: "text/vtt" }));
    track.src = url;
    return () => URL.revokeObjectURL(url);
  }, [captions, media.url]);
  if (!media.url) return <p role="status">{t(media.error ? "videoError" : "loadingVideo")} {media.error != null &&
    <button type="button" onClick={media.retry}>{t("retry")}</button>}</p>;
  // eslint-disable-next-line jsx-a11y/media-has-caption -- Show the text track only when the source contains timestamped captions.
  return <video ref={player} aria-label={title} src={media.url} controls playsInline preload="metadata"
    onLoadedMetadata={e => { e.currentTarget.currentTime = startMs / 1000; onReady?.(true); }}
    onTimeUpdate={e => {
      const video = e.currentTarget;
      const end = stopAtRef.current;
      if (end !== undefined && !video.paused && video.currentTime >= end / 1000) {
        video.pause(); video.currentTime = end / 1000; stopAtRef.current = undefined;
      }
    }} onError={() => { onReady?.(false); media.decodeFailed(); }}>{captions?.length ? <track kind="captions" ref={captionTrack} label={t("sourceCaptions")} srcLang="und"/> : null}</video>;
}

function SavedClipPlayer({ scope, shot, clip }: { scope: WorkspaceProjectScope; shot: ShotItem; clip: NonNullable<ShotItem["referenceClips"]>[number] }) {
  const t = useReferenceCutText();
  const player = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const stopAt = useRef<number>(clip.endMs);
  const url = `/api/v1/projects/${encodeURIComponent(scope.projectId ?? "")}/creative-assistant/shot-references/${encodeURIComponent(shot.storyboardId)}/${encodeURIComponent(shot.id)}/${encodeURIComponent(clip.referenceId)}`;
  return <div className="xj-cut-source"><ReferenceCutPlayer scope={scope} source={url} title={clip.fileName} player={player} stopAtRef={stopAt} startMs={clip.startMs} onReady={setReady}/>
    <button type="button" disabled={!ready} onClick={() => { if (player.current) { player.current.currentTime = clip.startMs / 1000; stopAt.current = clip.endMs; void player.current.play().catch(() => undefined); } }}>{t("preview")}</button>
    {clip.sound && <p>{t("sound")} · {clip.sound}</p>}</div>;
}

export function ReferenceClipSources({ scope, shot }: { scope: WorkspaceProjectScope; shot: ShotItem }) {
  const t = useReferenceCutText();
  const [open, setOpen] = useState<number>();
  return <div className="xj-cut-sources">{shot.referenceClips?.map((clip, i) => <details key={clip.referenceId + ":" + i}
    open={i === open} onToggle={event => { if (event.currentTarget.open) setOpen(i); else setOpen(current => current === i ? undefined : current); }}>
    <summary>{t("source")} · {clip.fileName} · {referenceTime(clip.startMs)}–{referenceTime(clip.endMs)}</summary>
    {i === open && <SavedClipPlayer scope={scope} shot={shot} clip={clip}/>}</details>)}</div>;
}
