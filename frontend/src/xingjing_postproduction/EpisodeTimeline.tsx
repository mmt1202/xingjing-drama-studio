import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearch } from "wouter";
import { ArrowLeft, ArrowRight, Film, Scissors } from "lucide-react";
import { getTokenForSession } from "@/utils/auth";
import { useAuthStore } from "@/stores/auth-store";
import { createEpisodesApi, emptyProduction } from "@/xingjing_creator_projects/episodes-api";
import { useProjectFlow, useProjectNavigationBlocker } from "@/xingjing_creator_projects/ProjectFlowShell";
import type { ControlEpisode } from "@/xingjing_creator_projects/control-api";
import { createAssetsStoryboardApi } from "@/xingjing_assets_storyboard/api";
import type { ShotItem } from "@/xingjing_assets_storyboard/contracts";
import { readEpisodeShots } from "@/xingjing_generation_audio/subtitle-timeline";
import { EpisodeCutPlayer } from "./EpisodeCutPlayer";
import { useEpisodeMediaText } from "./episode-media-i18n";
import {
  EditingApiError,
  type CreateTimelineInput,
  type EditingApi,
  type EditingFinalVideoVersion,
  type EditingPreview,
  type EditingRenderTask,
  type EditingSourceVersion,
  type EditingTimelineSnapshot,
} from "./editing-api";
import "@/xingjing_generation_audio/audio-studio.css";

const renderProfile = {
  container: "mp4",
  video_codec: "h264",
  audio_codec: "aac",
  width: 1920,
  height: 1080,
  frame_rate_milli: 24000,
} as const;

export function EpisodeTimeline({
  api,
  projectId,
  episode,
  timelineId,
  manual,
}: {
  api: EditingApi;
  projectId: string;
  episode: ControlEpisode;
  timelineId?: string;
  manual: ReactNode;
}) {
  const { t, i18n } = useEpisodeMediaText();
  const flow = useProjectFlow();
  const epoch = useAuthStore((s) => s.sessionEpoch);
  const shotsApi = useMemo(
    () => createAssetsStoryboardApi({ getAccessToken: () => getTokenForSession(epoch) }),
    [epoch],
  );
  const episodesApi = useMemo(() => createEpisodesApi(() => getTokenForSession(epoch)), [epoch]);
  const [path, navigate] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const number = episode.episode;
  const workspace = flow.data.workspaceId;
  const [advanced, setAdvanced] = useState(false);
  const [at, setAt] = useState(() => Math.max(0, Math.round((Number(params.get("at")) || 0) * 1000)));
  const [data, setData] = useState<{
    shots: ShotItem[];
    sources: EditingSourceVersion[];
    cuts: readonly EditingPreview[];
    snapshot?: EditingTimelineSnapshot;
    preview?: EditingPreview;
    quote?: { currency: string; estimatedMinor: number; version: string };
    finals: readonly EditingFinalVideoVersion[];
  }>();
  const [history, setHistory] = useState<EditingRenderTask[]>([]);
  const [reload, setReload] = useState(0);
  const [failure, setFailure] = useState("");
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  useProjectNavigationBlocker(working);
  const [selected, setSelected] = useState<string[]>([]);
  const proposal = useRef<{ signature: string; key: string } | undefined>(undefined);
  const canManage = flow.data.permissions.includes("final.manage");
  const board = params.get("storyboardId") ?? undefined;
  const [manualAvailable, setManualAvailable] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      const readingSources = async () => {
        const combined: EditingSourceVersion[] = [];
        for (let offset = 0; ; offset += 100) {
          const page = await api.listSources(projectId, offset);
          if (abort.signal.aborted) return [];
          combined.push(...page);
          if (page.length < 100) return combined;
        }
      };
      const [shots, sources, cuts] = await Promise.all([
        readEpisodeShots(
          shotsApi,
          { workspaceId: workspace, projectId, episodeId: String(number) },
          abort.signal,
          board,
        ).catch(() => undefined),
        readingSources(),
        api.listTimelines(projectId, { episodeId: String(number), limit: 100 }),
      ]);
      if (abort.signal.aborted) return;
      const current = timelineId;
      const snapshot = current ? await api.getTimeline(projectId, current) : undefined;
      if (snapshot && (snapshot.episode_id !== String(number) || snapshot.project_id !== projectId))
        throw new Error("stale");
      const preview = current ? await api.getPreview(projectId, current) : undefined;
      if (
        preview &&
        (preview.episode_id !== String(number) || preview.timeline_version_id !== snapshot?.version_id)
      )
        throw new Error("stale");
      const [quote, finals] = await Promise.all([
        current && canManage ? api.getRenderQuote?.(projectId, current).catch(() => undefined) : undefined,
        snapshot ? api.listFinalVideoVersions(projectId, snapshot.final_video_id).catch(() => []) : [],
      ]);
      if (abort.signal.aborted) return;
      setData({
        shots: shots ?? [],
        sources,
        cuts,
        snapshot,
        preview,
        quote,
        finals: finals.filter((f) => f.preview.episode_id === String(number) && f.timeline_id === current),
      });
      setFailure(shots === undefined && !current ? "fail" : "");
    })().catch((e) => {
      if (!abort.signal.aborted)
        setFailure(
          e instanceof EditingApiError && [401, 403].includes(e.status)
            ? "permission"
            : e instanceof Error && e.message === "stale"
              ? "stale"
              : "fail",
        );
    });
    return () => abort.abort();
  }, [api, projectId, workspace, number, timelineId, shotsApi, canManage, board, reload]);
  useEffect(() => {
    if (!timelineId) return;
    let alive = true;
    let timer = 0;
    const load = async () => {
      try {
        const tasks = await api.listRenderTasks(projectId);
        if (!alive) return;
        const items = tasks.filter((job) => job.timeline_id === timelineId);
        setHistory([...items]);
        if (items.some((job) => ["queued", "running", "retrying", "cancelling"].includes(job.status)))
          timer = window.setTimeout(() => void load(), 4000);
      } catch {
        /* Rendering can be disabled while the timeline is editable. */
      }
    };
    void load();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [api, projectId, timelineId, reload]);
  const latest = history.find((task) => task.timeline_version_id === data?.snapshot?.version_id);
  const currentFinal = data?.finals.find((f) => f.timeline_version_id === data.snapshot?.version_id);
  const output = latest?.status === "succeeded" ? latest.output_version_id : currentFinal?.version_id;
  const activeTask = latest && ["queued", "running", "retrying", "cancelling"].includes(latest.status);
  const videos = new Map(data?.sources.filter((s) => s.media_kind === "video").map((s) => [s.version_id, s]));
  const shots = (data?.shots ?? []).map((shot) => {
    const candidate = shot.candidates.find(c => c.selected && c.mediaType === "video")
      ?? shot.candidates.find(c => c.selected && !c.mediaType && videos.has(c.id));
    return { shot, source: candidate ? videos.get(candidate.id) : undefined };
  });
  const missing = shots.filter((s) => !s.source);
  const sound = data?.sources.filter((s) => s.episode_number === number && s.media_kind !== "video") ?? [];
  function goSound() {
    const clip = data?.snapshot?.tracks
      .find((tr) => tr.kind === "video")
      ?.clips.find((c) => at >= c.timeline_start_ms && at < c.timeline_end_ms);
    const q = new URLSearchParams({ at: String(at / 1000) });
    if (timelineId) q.set("timelineId", timelineId);
    const subtitle = data?.snapshot?.tracks
      .filter((track) => track.kind === "subtitle")
      .flatMap((track) => track.clips)
      .find((item) => at >= item.timeline_start_ms && at < item.timeline_end_ms);
    if (subtitle?.source_asset_id) {
      q.set("subtitleTrackId", subtitle.source_asset_id);
      q.set("subtitleVersionId", subtitle.source_version_id);
    }
    const shotId = clip?.shot_id ?? params.get("shotId");
    if (shotId) q.set("shotId", shotId);
    if (shotId && board) q.set("storyboardId", board);
    flow.go("audio?" + q.toString(), number);
  }
  function savePosition() {
    const values = new URLSearchParams(search);
    values.set("at", String(at / 1000));
    navigate(path + "?" + values.toString(), { replace: true });
  }
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    setFailure("");
    try {
      await action();
    } catch (e) {
      setFailure(
        e instanceof EditingApiError && [401, 403].includes(e.status)
          ? "permission"
          : e instanceof Error && e.message === "stale"
            ? "stale"
            : "fail",
      );
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }
  function goCut(id: string) {
    const q = new URLSearchParams(search);
    q.set("timelineId", id);
    navigate(path + "?" + q.toString());
  }
  async function create() {
    if (!shots.length || missing.length || !data) return;
    let start = 0;
    const clips = [];
    for (const { shot, source } of shots) {
      if (!source) return;
      clips.push({
        shotId: shot.id,
        versionId: source.version_id,
        length: Math.min(shot.durationMs, source.duration_ms),
        start,
      });
      start += shot.durationMs;
    }
    const tracks: NonNullable<CreateTimelineInput["episodeTracks"]> = [
      { kind: "video", clips },
      ...sound
        .filter((s) => selected.includes(s.version_id))
        .map((s) => ({
          kind: s.media_kind,
          clips: [
            {
              versionId: s.version_id,
              start: s.episode_start_ms ?? 0,
              length: s.duration_ms,
              shotId: s.shot_id ?? undefined,
            },
          ],
        })),
    ];
    const signature = JSON.stringify(tracks);
    if (proposal.current?.signature !== signature) proposal.current = { signature, key: crypto.randomUUID() };
    const result = await api.createTimeline(projectId, {
      episodeId: String(number),
      sourceVersionId: clips[0].versionId,
      sourceOutMs: clips[0].length,
      episodeTracks: tracks,
      requestKey: proposal.current.key,
    });
    goCut(result.timeline_id);
  }
  async function render() {
    if (!data?.preview || !data.quote || activeTask) return;
    const key = JSON.stringify([
      "episode-render",
      epoch,
      workspace,
      projectId,
      data.preview.timeline_version_id,
    ]);
    let previous: { key: string; deadline: string } | undefined;
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
      if (
        saved &&
        typeof saved === "object" &&
        "key" in saved &&
        typeof saved.key === "string" &&
        "deadline" in saved &&
        typeof saved.deadline === "string"
      )
        previous = { key: saved.key, deadline: saved.deadline };
    } catch {
      /* Independent browser session. */
    }
    const attempt = previous ?? {
      key: crypto.randomUUID(),
      deadline: new Date(Date.now() + 3600000).toISOString(),
    };
    try {
      sessionStorage.setItem(key, JSON.stringify(attempt));
    } catch {
      /* Use the in-page submission lock when storage is unavailable. */
    }
    try {
      const task = await api.submitRender(projectId, {
        preview: data.preview,
        profile: renderProfile,
        deadlineAt: attempt.deadline,
        maxAttempts: 2,
        requestKey: attempt.key,
      });
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* No stored submission. */
      }
      setHistory((items) => [task, ...items.filter((i) => i.task_id !== task.task_id)]);
      setReload((x) => x + 1);
    } catch (e) {
      if (e instanceof EditingApiError && e.status > 0 && e.status < 500) {
        try {
          sessionStorage.removeItem(key);
        } catch {
          /* No stored submission. */
        }
      }
      throw e;
    }
  }
  async function selectFinal() {
    if (!output || !timelineId) return;
    const current = await api.listFinalVideoVersions(projectId, data?.snapshot?.final_video_id);
    if (
      !current.some(
        (f) =>
          f.version_id === output && f.timeline_id === timelineId && f.preview.episode_id === String(number),
      )
    )
      throw new Error("stale");
    const snapshot = await episodesApi.list(projectId);
    const items = [...snapshot.items];
    while (items.length < (snapshot.total ?? items.length)) {
      const page = await episodesApi.list(projectId, items.length);
      if (page.revision !== snapshot.revision || !page.items.length) throw new Error("stale");
      items.push(...page.items);
    }
    const existing = items.find((item) => item.episode === number);
    if (!existing) throw new Error("stale");
    if (existing.production?.finalVideoVersionId !== output) {
      if ((existing.production?.finalVideoVersionId || null) !== episode.finalVersionId)
        throw new Error("stale");
      await episodesApi.save(
        projectId,
        snapshot.revision,
        items.map((item) =>
          item === existing
            ? {
                ...item,
                production: { ...(item.production ?? emptyProduction()), finalVideoVersionId: output },
              }
            : item,
        ),
        { budgetAccess: snapshot.permissions?.canManageBudget === true },
      );
    }
    const q = new URLSearchParams({
      episodeId: String(number),
      projectVersion: output,
      timelineId,
      target: flow.data.project.targetPlatform,
      at: String(at / 1000),
    });
    navigate(path.slice(0, path.lastIndexOf("/")) + "/exports?" + q.toString());
  }
  if (advanced)
    return (
      <section>
        <button
          className="as-button mb-3"
          onClick={() => {
            setAdvanced(false);
            setReload((x) => x + 1);
          }}
        >
          <ArrowLeft size={15} />
          {t("timelineTitle")}
        </button>
        {manual}
      </section>
    );
  return (
    <section className="as-studio">
      <header className="as-header">
        <div>
          <p className="as-context">
            {t("episode", { n: number })} · {episode.title}
          </p>
          <h1>{t("timelineTitle")}</h1>
        </div>
        <button className="as-button" onClick={goSound}>
          <ArrowLeft size={15} />
          {t("goSound")}
        </button>
      </header>
      {failure && (
        <p role="alert" className="as-notice">
          {t(failure)}{" "}
          <button className="as-button" onClick={() => setReload((x) => x + 1)}>
            {t("retry")}
          </button>
        </p>
      )}
      {!data ? (
        !failure && <p role="status">{t("loading")}</p>
      ) : data.snapshot ? (
        <>
          <article className="as-card grid gap-3 p-4">
            <h2>{t("rough")}</h2>
            <EpisodeCutPlayer
              snapshot={data.snapshot}
              project={projectId}
              workspace={workspace}
              at={at}
              onPosition={setAt}
              onPause={savePosition}
            />
          </article>
          <article className="as-card grid gap-3 p-4">
            <h2>{t("renderCut")}</h2>
            {output ? (
              <>
                {flow.data.permissions.includes("project.manage") || episode.finalVersionId === output ? (
                  <button
                    disabled={working}
                    className="as-button as-primary w-fit"
                    onClick={() => void run(selectFinal)}
                  >
                    {t("useFinal")}
                    <ArrowRight size={16} />
                  </button>
                ) : (
                  <p>{t("permission")}</p>
                )}
              </>
            ) : activeTask ? (
              <p role="status">{t("rendering")}</p>
            ) : (
              <>
                {latest && <p>{t("renderFailed")}</p>}
                {data.quote && data.quote.version === data.preview?.timeline_version_id ? (
                  <>
                    <p>
                      {t("renderCost", {
                        amount: new Intl.NumberFormat(i18n.resolvedLanguage, {
                          style: "currency",
                          currency: data.quote.currency,
                        }).format(data.quote.estimatedMinor / 100),
                      })}
                    </p>
                    <button
                      disabled={working}
                      className="as-button as-primary w-fit"
                      onClick={() => void run(render)}
                    >
                      <Film size={16} />
                      {t("renderCut")}
                    </button>
                  </>
                ) : (
                  <p>{t(canManage ? "missingRender" : "permission")}</p>
                )}
              </>
            )}
          </article>
        </>
      ) : (
        <article className="as-card grid gap-3 p-4">
          {data.cuts.map((c) => (
            <button key={c.timeline_id} className="as-button w-fit" onClick={() => goCut(c.timeline_id)}>
              {t("existingCut", { n: c.timeline_revision })} ·{" "}
              {new Date(c.updated_at).toLocaleString(i18n.resolvedLanguage)}
            </button>
          ))}
          <h2>{t("arrange")}</h2>
          <p>{t("timingHint")}</p>
          {shots.length > 0 ? (
            <>
              <p>{t("videoCount", { ready: shots.length - missing.length, count: shots.length })}</p>
              {missing.length > 0 && (
                <div>
                  <p>{t("missingCut")}</p>
                  <div className="as-actions">
                    {missing.slice(0, 8).map(({ shot }) => (
                      <button
                        key={shot.id}
                        className="as-button"
                        onClick={() =>
                          flow.go(
                            "storyboard?" +
                              new URLSearchParams({
                                shotId: shot.id,
                                storyboardId: shot.storyboardId,
                              }).toString(),
                            number,
                          )
                        }
                      >
                        {t("shot", { name: shot.shotNo })}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {shots.some((s) => s.source && s.source.duration_ms < s.shot.durationMs) && (
                <p>{t("shortCut")}</p>
              )}
              {sound.length > 0 && (
                <fieldset className="grid gap-2">
                  <legend>{t("addMedia")}</legend>
                  {sound.map((s) => (
                    <label key={s.version_id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selected.includes(s.version_id)}
                        onChange={(e) =>
                          setSelected((v) =>
                            e.target.checked ? [...v, s.version_id] : v.filter((i) => i !== s.version_id),
                          )
                        }
                      />
                      {s.title || t("captions")} · {t("mediaClock", { seconds: s.duration_ms / 1000 })}
                    </label>
                  ))}
                </fieldset>
              )}
              {canManage && (
                <button
                  className="as-button as-primary w-fit"
                  disabled={working || !!missing.length}
                  onClick={() => void run(create)}
                >
                  <Scissors size={16} />
                  {t("arrange")}
                </button>
              )}
            </>
          ) : (
            <p>{t("noShots")}</p>
          )}
        </article>
      )}
      <details className="as-card p-3" onToggle={(e) => setManualAvailable(e.currentTarget.open)}>
        <summary>{t(data?.snapshot ? "advancedCut" : "advanced")}</summary>
        {manualAvailable && (
          <button className="as-button mt-2" onClick={() => setAdvanced(true)}>
            {t(data?.snapshot ? "advancedCut" : "advanced")}
            <ArrowRight size={14} />
          </button>
        )}
      </details>
    </section>
  );
}
