import { useEffect, useRef, useState } from "react";
import { Play, Pause } from "lucide-react";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import { useEpisodeMediaText } from "./episode-media-i18n";
import type { EditingClip, EditingTimelineSnapshot, EditingTimelineTrack } from "./editing-api";

function playbackSource(clip: EditingClip, kind: string, project: string, workspace: string) {
  const key = clip.source_object_key;
  if (key && (kind !== "video" || (key.split("/")[1] === workspace && key.split("/")[2] === project)))
    return (
      "/api/v1/projects/" +
      encodeURIComponent(project) +
      "/audio-objects/" +
      key.split("/").map(encodeURIComponent).join("/")
    );
  return kind === "video" && clip.source_version_id
    ? "/api/v1/generation-assets/" +
        encodeURIComponent(clip.source_version_id) +
        "/content?projectId=" +
        encodeURIComponent(project)
    : "";
}
function Captions({ url, ms }: { url: string; ms: number }) {
  const [lines, setLines] = useState<{ start: number; end: number; text: string }[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal })
      .then((r) => r.text())
      .then((s) => {
        const timestamp = (h: string, m: string, sec: string, f: string) =>
          ((Number(h) * 60 + Number(m)) * 60 + Number(sec)) * 1000 + Number(f.padEnd(3, "0"));
        const cues = [];
        for (const block of s.trim().split(/\r?\n\s*\r?\n/)) {
          const match = block.match(
            /(\d{2,}):(\d\d):(\d\d)[,.](\d{1,3})\s*-->\s*(\d{2,}):(\d\d):(\d\d)[,.](\d{1,3})[^\n]*\n([\s\S]+)/,
          );
          if (match)
            cues.push({
              start: timestamp(match[1], match[2], match[3], match[4]),
              end: timestamp(match[5], match[6], match[7], match[8]),
              text: match[9].trim(),
            });
        }
        if (!controller.signal.aborted) setLines(cues);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [url]);
  const current = lines.find((l) => ms >= l.start && ms < l.end);
  return (
    current && (
      <span className="absolute bottom-4 left-1/2 max-w-[90%] -translate-x-1/2 whitespace-pre-line rounded bg-black/80 px-3 py-1 text-center text-white">
        {current.text}
      </span>
    )
  );
}
function Stream({
  clip,
  kind,
  project,
  workspace,
  at,
  playing,
  onReady,
}: {
  clip: EditingClip;
  kind: EditingTimelineTrack["kind"];
  project: string;
  workspace: string;
  at: number;
  playing: boolean;
  onReady: (id: string, ready: boolean) => void;
}) {
  const { t } = useEpisodeMediaText();
  const media = useAuthenticatedMedia({
    source: playbackSource(clip, kind, project, workspace),
    workspaceId: workspace,
    projectId: project,
  });
  const node = useRef<HTMLMediaElement | null>(null);
  const rate = (clip.source_out_ms - clip.source_in_ms) / (clip.timeline_end_ms - clip.timeline_start_ms);
  const position = clip.source_in_ms + (at - clip.timeline_start_ms) * rate;
  useEffect(() => {
    const el = node.current;
    if (!el || !media.url) return;
    const desired = Math.max(0, position / 1000);
    if (el.readyState > 0 && Math.abs(el.currentTime - desired) > (playing ? 0.23 : 0.02))
      el.currentTime = desired;
    el.volume = Math.max(0, Math.min(1, clip.volume_milli / 1000));
    if (rate > 0.0625 && rate <= 16) el.playbackRate = rate;
    if (playing && el.paused) void el.play().catch(() => {});
    else if (!playing && !el.paused) el.pause();
  }, [media.url, position, playing, rate, clip.volume_milli]);
  useEffect(() => {
    onReady(clip.clip_id, !!media.url);
    return () => onReady(clip.clip_id, false);
  }, [clip.clip_id, media.url, onReady]);
  if (media.error)
    return (
      <button className="as-button relative z-10" onClick={media.retry}>
        {t("fail")} · {t("retry")}
      </button>
    );
  if (!media.url) return <small role="status">{t("loading")}</small>;
  if (kind === "subtitle") return <Captions url={media.url} ms={position} />;
  if (kind === "video" || kind === "opening" || kind === "ending")
    return (
      <video
        aria-label={t("shotPicture")}
        className="h-64 w-full object-contain"
        src={media.url}
        ref={(el) => {
          node.current = el;
        }}
        playsInline
        onError={media.decodeFailed}
      >
        <track kind="captions" />
      </video>
    );
  // The subtitle stream is rendered against the same playhead as the audio.
  return (
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <audio
      src={media.url}
      ref={(el) => {
        node.current = el;
      }}
      onError={media.decodeFailed}
    />
  );
}
export function EpisodeCutPlayer({
  snapshot,
  project,
  workspace,
  at,
  onPosition,
  onPause,
}: {
  snapshot: EditingTimelineSnapshot;
  project: string;
  workspace: string;
  at: number;
  onPosition: (ms: number) => void;
  onPause: () => void;
}) {
  const { t } = useEpisodeMediaText();
  const [wantPlay, setWantPlay] = useState(false);
  const [ready, setReady] = useState<string[]>([]);
  const [markReady] = useState(
    () => (id: string, yes: boolean) =>
      setReady((ids) =>
        yes ? (ids.includes(id) ? ids : [...ids, id]) : ids.includes(id) ? ids.filter((v) => v !== id) : ids,
      ),
  );
  const all = snapshot.tracks.flatMap((track) => track.clips.map((clip) => ({ kind: track.kind, clip })));
  const duration = Math.max(0, ...all.map(({ clip }) => clip.timeline_end_ms));
  const active = all.filter(
    ({ clip, kind }) =>
      clip.timeline_start_ms <= at &&
      at < clip.timeline_end_ms &&
      !["review_marker", "watermark"].includes(kind),
  );
  const playing = wantPlay && active.every(({ clip }) => ready.includes(clip.clip_id));
  useEffect(() => {
    if (!playing) return;
    const last = performance.now();
    const timer = window.setTimeout(() => {
      const next = Math.min(duration, at + Math.round(performance.now() - last));
      if (next >= duration) setWantPlay(false);
      onPosition(next);
    }, 100);
    return () => window.clearTimeout(timer);
  }, [at, duration, playing, onPosition]);
  return (
    <div className="grid gap-2">
      <div className="relative flex min-h-40 items-center justify-center rounded-lg bg-black">
        {!active.some((a) => ["video", "opening", "ending"].includes(a.kind)) && <p>{t("noClip")}</p>}
        {active.map(({ kind, clip }) => (
          <Stream
            key={clip.clip_id + "-" + clip.source_version_id}
            clip={clip}
            kind={kind}
            project={project}
            workspace={workspace}
            at={at}
            playing={playing}
            onReady={markReady}
          />
        ))}
      </div>
      <div className="flex items-center gap-3">
        <button
          className="as-button"
          onClick={() => {
            if (wantPlay) onPause();
            else if (at >= duration) onPosition(0);
            setWantPlay(!wantPlay);
          }}
        >
          {wantPlay ? <Pause size={15} /> : <Play size={15} />} {t(wantPlay ? "pause" : "play")}
        </button>
        <input
          className="w-full"
          type="range"
          min={0}
          max={duration}
          step={50}
          aria-label={t("playhead")}
          value={Math.min(at, duration)}
          onChange={(e) => {
            setWantPlay(false);
            onPosition(Number(e.target.value));
          }}
          onPointerUp={onPause}
          onKeyUp={onPause}
        />
        <span className="whitespace-nowrap tabular-nums">
          {(at / 1000).toFixed(1)} / {(duration / 1000).toFixed(1)} s
        </span>
      </div>
      <small>{t("roughHint")}</small>
    </div>
  );
}
