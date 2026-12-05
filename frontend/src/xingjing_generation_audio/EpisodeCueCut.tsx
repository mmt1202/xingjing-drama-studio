import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { ArrowRight, Mic, Volume2 } from "lucide-react";
import { CreativeAssistant, CreativeTalkButton } from "@/xingjing_creative_assistant/CreativeAssistant";
import { prepareRecording } from "@/xingjing_creative_assistant/api";
import { useCreativeText } from "@/xingjing_creative_assistant/i18n";
import { useOptionalProjectFlow } from "@/xingjing_creator_projects/ProjectFlowShell";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import type { AssetsStoryboardPort, ShotItem } from "@/xingjing_assets_storyboard/contracts";
import { useEpisodeMediaText } from "@/xingjing_postproduction/episode-media-i18n";
import type { AudioClient } from "./GenerationAudioWorkspace";
import type { AudioTracksData, MediaTask, TrackVersion } from "./contracts";
import type { PaidAudioPayload } from "./paid-request-recovery";
import { AudioPreview } from "./StudioTrackEditor";
import { captionsForShots, readEpisodeShots, type CaptionRow } from "./subtitle-timeline";
import { useStudioText } from "./studio-i18n";

export interface CueProduction {
  locked: boolean;
  revision: number;
  services?: AudioTracksData["services"];
  submit: (payload: PaidAudioPayload) => Promise<boolean>;
}
type Props = {
  api: AudioClient;
  shotsApi: Pick<AssetsStoryboardPort, "listShots">;
  projectId: string;
  workspaceId: string;
  episode: number;
  language: string;
  version?: TrackVersion;
  rows: CaptionRow[];
  production?: CueProduction;
  dirty: boolean;
  writable: boolean;
  canSave: boolean;
  onSave: () => void;
  changeRows: (rows: CaptionRow[], duration: number) => void;
};

function ShotPicture({
  source,
  video,
  projectId,
  workspaceId,
  name,
}: {
  source: string;
  video: boolean;
  projectId: string;
  workspaceId: string;
  name: string;
}) {
  const { t } = useEpisodeMediaText();
  const media = useAuthenticatedMedia({ source, projectId, workspaceId });
  if (media.error)
    return (
      <button className="as-button" onClick={media.retry}>
        {t("retry")}
      </button>
    );
  if (!media.url) return <p role="status">{t("loading")}</p>;
  return video ? (
    <video
      className="max-h-64 w-full bg-black"
      controls
      src={media.url}
      onError={media.decodeFailed}
      aria-label={name}
    >
      <track kind="captions" />
    </video>
  ) : (
    <img className="max-h-64 w-full object-contain" src={media.url} alt={name} onError={media.decodeFailed} />
  );
}

function VoiceLine({
  api,
  projectId,
  workspaceId,
  reference,
  lineText,
  shotLabel,
  episode,
  production,
}: {
  api: AudioClient;
  projectId: string;
  workspaceId: string;
  reference: string;
  lineText: string;
  shotLabel: string;
  episode: number;
  production: CueProduction;
}) {
  const { t, i18n } = useEpisodeMediaText();
  const { t: creative } = useCreativeText();
  const [creativeMode, setCreativeMode] = useState<"talk" | "review">();
  const [jobs, setJobs] = useState<MediaTask[]>();
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [adopt, setAdopt] = useState<{ task: string; state: "loading" | "voiceSaved" | "fail" }>();
  useEffect(() => {
    const controller = new AbortController();
    let timer = 0;
    const load = async () => {
      try {
        const res = await api.audioTasks(
          projectId,
          { resourceId: reference, taskKind: "audio", limit: 10 },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const items = res.data.tasks.filter(
          (i) => i.resource_id === reference && i.resource_type === "subtitle_cue",
        );
        setFailed(false);
        setJobs(items);
        if (items.some((i) => ["queued", "running", "pending", "retrying", "submitting"].includes(i.status)))
          timer = window.setTimeout(() => void load(), 4000);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [api, projectId, reference, reload, production.revision]);
  const active = jobs?.some((i) =>
    ["queued", "pending", "running", "submitting", "retrying"].includes(i.status),
  );
  const latest = jobs?.[0];
  const output = jobs?.flatMap((job) =>
    job.status === "succeeded" && Array.isArray(job.result_metadata?.outputs)
      ? (job.result_metadata.outputs as { mimeType?: string; objectKey?: string }[])
          .filter((o) => o.mimeType?.startsWith("audio/") && o.objectKey)
          .map((o) => ({ ...o, taskId: job.id }))
      : [],
  )[0];
  const amount = production.services?.prices.audio;
  const currency = production.services?.currency;
  const canRecord = !!currency && amount !== undefined && !production.locked && !!jobs && !failed && !active;
  const quote = currency && amount !== undefined ? t("voiceQuote", {
    amount: new Intl.NumberFormat(i18n.resolvedLanguage, { style: "currency", currency }).format(amount / 100),
  }) : undefined;
  const record = (approvedSpeechText: string) => canRecord ? production.submit({
    action: "create_media_task", taskId: crypto.randomUUID(), taskKind: "audio", resourceType: "subtitle_cue", resourceId: reference,
    maxAttempts: 2, budgetScope: { kind: "episode", episodeId: episode }, approvedSpeechText,
  }) : Promise.resolve(false);
  return (
    <div className="grid gap-2 rounded-lg bg-black/20 p-3">
      {output?.objectKey && (
        <>
          <AudioPreview
            source={api.audioObjectUrl(projectId, output.objectKey)}
            workspaceId={workspaceId}
            projectId={projectId}
          />
          <button
            className="as-button w-fit"
            disabled={production.locked || (adopt?.task === output.taskId && adopt.state !== "fail")}
            onClick={() => {
              void (async () => {
                setAdopt({ task: output.taskId, state: "loading" });
                try {
                  await api.audioAction(
                    projectId,
                    { action: "adopt_cue_recording", taskId: output.taskId },
                    "cue-adopt-" + output.taskId,
                  );
                  setAdopt({ task: output.taskId, state: "voiceSaved" });
                } catch {
                  setAdopt({ task: output.taskId, state: "fail" });
                }
              })();
            }}
          >
            {t("keepVoice")}
          </button>
          {adopt?.task === output.taskId && <small role="status">{t(adopt.state)}</small>}
        </>
      )}
      {failed ? (
        <p>
          {t("fail")}{" "}
          <button className="as-button" onClick={() => setReload((r) => r + 1)}>
            {t("retry")}
          </button>
        </p>
      ) : active ? (
        <p role="status">{t("voicePending")}</p>
      ) : (
        (latest?.status === "failed" || latest?.status === "timed_out") && <p>{t("voiceError")}</p>
      )}
      <CreativeTalkButton disabled={production.locked} onClick={() => setCreativeMode("talk")}/>
      {quote ? (
        <>
          <small>
            {quote}
          </small>
          <button
            className="as-button w-fit"
            disabled={!canRecord}
            onClick={() => setCreativeMode("review")}
          >
            <Mic size={16} />
            {t(jobs?.length ? "repeatVoice" : "voice")}
          </button>
        </>
      ) : (
        <p>{t("noVoice")}</p>
      )}
      {creativeMode && <CreativeAssistant scope={{ workspaceId, projectId }} scopeKey={reference} topic="audio" initialMode={creativeMode}
        versionKey={reference} context={{ title: shotLabel, sourceText: lineText, prompt: lineText }} onClose={() => setCreativeMode(undefined)}
        canGenerate={canRecord} productionNote={active ? t("voicePending") : quote ?? t("noVoice")} confirmLabel={creative("audio")}
        onPrepare={proposal => prepareRecording({ workspaceId, projectId }, reference, proposal?.replacementText)}
        onGenerate={({ approvedPrompt }) => record(approvedPrompt)}
        canApply={proposal => canRecord && proposal.action === "regenerateAudio" && !!proposal.replacementText}
        onApply={proposal => proposal.replacementText ? record(proposal.replacementText) : Promise.resolve(false)}/>}
    </div>
  );
}

export function EpisodeCueCut({
  api,
  shotsApi,
  projectId,
  workspaceId,
  episode,
  language,
  version,
  rows,
  production,
  dirty,
  writable,
  canSave,
  onSave,
  changeRows,
}: Props) {
  const { t } = useEpisodeMediaText();
  const { t: studio } = useStudioText();
  const flow = useOptionalProjectFlow();
  const search = useSearch();
  const [path, navigate] = useLocation();
  const params = new URLSearchParams(search);
  const board = params.get("storyboardId") ?? undefined;
  const shotId = params.get("shotId");
  const initialAt = Number(params.get("at")) || 0;
  const lineNumber = Number(params.get("line")) || 1;
  const [shots, setShots] = useState<ShotItem[]>();
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readEpisodeShots(
      shotsApi,
      { workspaceId, projectId, episodeId: String(episode) },
      controller.signal,
      board,
    )
      .then((items) => {
        if (!controller.signal.aborted) {
          setShots(items);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [shotsApi, projectId, workspaceId, episode, board, reload]);
  const imported = useMemo(() => captionsForShots(shots ?? []), [shots]);
  const timed = useMemo(() => {
    const items: { shot: ShotItem; from: number; end: number }[] = [];
    for (const shot of shots ?? []) {
      const from = items.at(-1)?.end ?? 0;
      items.push({ shot, from, end: from + shot.durationMs });
    }
    return items;
  }, [shots]);
  const chosen =
    (shotId
      ? timed.find((item) => item.shot.id === shotId)
      : timed.find((item) => initialAt * 1000 < item.end)) ?? (!shotId ? timed.at(-1) : undefined);
  const shot = chosen?.shot;
  function select(item: ShotItem, line = 1, at?: number) {
    const q = new URLSearchParams(search);
    q.set("shotId", item.id);
    q.set("storyboardId", item.storyboardId);
    q.set("line", String(line));
    q.set("at", String(at ?? (timed.find((i) => i.shot.id === item.id)?.from ?? 0) / 1000));
    navigate(path + "?" + q.toString(), { replace: true });
  }
  const linked = rows.filter(
    (i) => i.source?.shotId === shot?.id && i.source?.storyboardId === shot?.storyboardId && !!i.source,
  );
  const timedLine = linked.find((item) => Number(item.start) <= initialAt && initialAt < Number(item.end));
  const row = (params.has("line") ? linked[lineNumber - 1] : timedLine) ?? linked[0];
  const pending = imported.rows.filter(
    (i) => i.source?.shotId === shot?.id && !linked.some((r) => r.source?.line === i.source?.line),
  );
  const unmatched = rows.filter(
    (i) =>
      !i.source ||
      !timed.some(
        (item) => item.shot.id === i.source?.shotId && item.shot.storyboardId === i.source?.storyboardId,
      ),
  );
  useEffect(() => {
    if (typeof window.speechSynthesis === "undefined") return;
    return () => window.speechSynthesis.cancel();
  }, [shotId, lineNumber, row?.text]);
  function setRows(next: CaptionRow[]) {
    changeRows(next, imported.durationMs);
  }
  function jump(slug: string) {
    if (!shot) return flow?.go(slug, episode);
    const position =
      params.has("at") && Number.isFinite(initialAt) && initialAt >= 0
        ? initialAt
        : row
          ? Number(row.start)
          : (chosen?.from ?? 0) / 1000;
    const q = new URLSearchParams({
      shotId: shot.id,
      storyboardId: shot.storyboardId,
      line: String(row ? linked.indexOf(row) + 1 : lineNumber),
      at: String(position),
    });
    const timelineId = params.get("timelineId");
    if (timelineId && slug === "postproduction") q.set("timelineId", timelineId);
    flow?.go(slug + "?" + q.toString(), episode);
  }
  const selectedCandidate = shot?.candidates.find((item) => item.selected && item.mediaUrl);
  return (
    <section className="grid gap-3 rounded-xl border border-violet-300/25 bg-[#141722] p-4">
      <h2 className="font-semibold">{t("captions")}</h2>
      {failed ? (
        <p>
          {t("fail")}{" "}
          <button className="as-button" onClick={() => setReload((n) => n + 1)}>
            {t("retry")}
          </button>
        </p>
      ) : !shots ? (
        <p role="status">{t("loading")}</p>
      ) : !shots.length ? (
        <p>{t("noShots")}</p>
      ) : (
        <>
          <label className="grid gap-1">
            {t("shotList")}
            <select
              className="rounded-md border border-white/15 bg-[#171a24] p-2"
              value={shot?.id ?? ""}
              onChange={(e) => {
                const item = shots.find((s) => s.id === e.target.value);
                if (item) select(item);
              }}
            >
              {!shot && <option value="">{t("noAnchor")}</option>}
              {shots.map((s) => (
                <option key={s.id} value={s.id}>
                  {t("shot", { name: s.shotNo })} · {s.dialogue?.slice(0, 35) || s.shotSize}
                </option>
              ))}
            </select>
          </label>
          {shot && (
            <>
              {selectedCandidate?.mediaUrl ? (
                <ShotPicture
                  source={selectedCandidate.mediaUrl}
                  video={selectedCandidate.mediaType === "video"}
                  workspaceId={workspaceId}
                  projectId={projectId}
                  name={t("shot", { name: shot.shotNo })}
                />
              ) : (
                <p>{t("noPicture")}</p>
              )}
              {linked.length > 1 && (
                <label>
                  {t("artistVoice")}{" "}
                  <select
                    aria-label={t("artistVoice")}
                    value={row?.id}
                    onChange={(e) => {
                      const i = linked.findIndex((r) => r.id === e.target.value);
                      select(shot, i + 1, Number(linked[i]?.start));
                    }}
                  >
                    {linked.map((r, i) => (
                      <option key={r.id} value={r.id}>
                        {t("cue", { n: i + 1 })} · {r.text.slice(0, 28)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {row ? (
                <>
                  <label className="grid gap-1">
                    {t("cue", { n: linked.indexOf(row) + 1 })}
                    <textarea
                      className="min-h-20 rounded-lg border border-white/15 bg-[#0c0e15] p-3"
                      value={row.text}
                      readOnly={!writable}
                      onChange={(e) =>
                        setRows(rows.map((r) => (r.id === row.id ? { ...r, text: e.target.value } : r)))
                      }
                    />
                  </label>
                  {!row.source?.anchor && <small>{t("noAnchor")}</small>}
                  <div className="as-actions">
                    {"speechSynthesis" in window && (
                      <button
                        className="as-button"
                        disabled={!row.text.trim()}
                        onClick={() => {
                          window.speechSynthesis.cancel();
                          if (speaking) {
                            setSpeaking(false);
                            return;
                          }
                          const utterance = new SpeechSynthesisUtterance(row.text);
                          utterance.lang = language;
                          utterance.onend = utterance.onerror = () => setSpeaking(false);
                          setSpeaking(true);
                          window.speechSynthesis.speak(utterance);
                        }}
                      >
                        <Volume2 size={16} />
                        {t(speaking ? "stop" : "audition")}
                      </button>
                    )}
                    {writable && dirty && (
                      <button className="as-button as-primary" disabled={!canSave} onClick={onSave}>
                        {studio("saveSubs")}
                      </button>
                    )}
                  </div>
                  {!dirty && version && production ? (
                    <VoiceLine
                      key={version.id + ":" + rows.indexOf(row)}
                      api={api}
                      projectId={projectId}
                      workspaceId={workspaceId}
                      episode={episode}
                      reference={version.id + ":" + rows.indexOf(row)}
                      lineText={row.text}
                      shotLabel={shot?.shotNo ?? t("voice")}
                      production={production}
                    />
                  ) : (
                    <small>{t("saveFirst")}</small>
                  )}
                </>
              ) : (
                !pending.length && <p>{t("noLine")}</p>
              )}
              {writable && !rows.length && imported.rows.length > 0 && (
                <button className="as-button as-primary w-fit" onClick={() => setRows(imported.rows)}>
                  {t("useLines")}
                </button>
              )}
              {writable &&
                rows.length > 0 &&
                pending.map((cue) => (
                  <button
                    key={cue.id}
                    className="as-button w-fit"
                    onClick={() => setRows([...rows, cue].sort((a, b) => Number(a.start) - Number(b.start)))}
                  >
                    {t("useLine")} · {cue.text.slice(0, 38)}
                  </button>
                ))}
              {unmatched.length > 0 && (
                <details>
                  <summary>
                    {t("reviewLink")} ({unmatched.length})
                  </summary>
                  {unmatched.map((r) => (
                    <p key={r.id} className="my-2">
                      {r.text.slice(0, 70)}{" "}
                      {writable && (
                        <button
                          className="as-button"
                          onClick={() =>
                            setRows(
                              rows.map((item) =>
                                item.id === r.id
                                  ? {
                                      ...item,
                                      sourceLineId: shot.id,
                                      source: {
                                        shotId: shot.id,
                                        shotNo: shot.shotNo,
                                        storyboardId: shot.storyboardId,
                                        line: Math.max(0, ...linked.map((l) => l.source?.line ?? 0)) + 1,
                                      },
                                    }
                                  : item,
                              ),
                            )
                          }
                        >
                          {t("assign")}
                        </button>
                      )}
                    </p>
                  ))}
                </details>
              )}
              <div className="as-actions">
                {flow && (
                  <button className="as-button" onClick={() => jump("storyboard")}>
                    {t("toShot")}
                    <ArrowRight size={14} />
                  </button>
                )}
                {flow && (
                  <button className="as-button" onClick={() => jump("postproduction")}>
                    {t("timeline")}
                    <ArrowRight size={14} />
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
