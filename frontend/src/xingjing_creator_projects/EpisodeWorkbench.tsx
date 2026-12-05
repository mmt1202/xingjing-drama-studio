import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Clapperboard, Play, RefreshCw, Waypoints } from "lucide-react";
import { createAssetsStoryboardApi } from "@/xingjing_assets_storyboard/api";
import type { ShotItem } from "@/xingjing_assets_storyboard/contracts";
import { readScopeShots, shotScene } from "@/xingjing_assets_storyboard/shot-reading";
import { StoryboardEpisodePreview, visualForShot } from "@/xingjing_assets_storyboard/StoryboardEpisodePreview";
import { activeStatuses, VisualPreview } from "@/xingjing_assets_storyboard/ShotVisuals";
import { CreativeAssistant, CreativeTalkButton } from "@/xingjing_creative_assistant/CreativeAssistant";
import type { ControlEpisode, ProjectControl } from "./control-api";
import { freeCanvasGate, type ProductionStep } from "./creator-journey";
import { useJourneyText } from "./journey-i18n";
import "./episode-workbench-i18n";

interface Props {
  data: ProjectControl;
  episode?: ControlEpisode;
  actor?: string;
  next: string;
  nextStep?: ProductionStep;
  go: (target: string, episode?: number | null) => void;
}

export function EpisodeWorkbench({ data, episode, actor, next, nextStep, go }: Props) {
  const { t } = useJourneyText();
  const episodeId = episode ? String(episode.episode) : undefined;
  const scope = useMemo(() => ({ workspaceId: data.workspaceId, projectId: data.project.id, episodeId }), [data.workspaceId, data.project.id, episodeId]);
  const api = useMemo(() => createAssetsStoryboardApi(), []);
  const storageKey = JSON.stringify(["episode-workbench-shot", actor, scope.workspaceId, scope.projectId, episodeId]);
  const [selection, setSelection] = useState<string>();
  const remembered = useMemo(() => {
    try { return actor ? localStorage.getItem(storageKey) : null; } catch { return null; }
  }, [actor, storageKey]);
  const [load, setLoad] = useState<{ attempt: number; shots?: ShotItem[] }>();
  const [attempt, setAttempt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const canReadShots = data.permissions.includes("shot.view");
  const hasDirectory = Boolean(episodeId && episode?.shots && canReadShots);
  useEffect(() => {
    if (!hasDirectory) return;
    const controller = new AbortController();
    void readScopeShots(api, scope, undefined, controller.signal).then(shots => {
      if (!controller.signal.aborted) setLoad({ attempt, shots });
    }).catch(() => {
      if (!controller.signal.aborted) setLoad({ attempt });
    });
    return () => controller.abort();
  }, [api, attempt, hasDirectory, scope]);
  const shots = load?.attempt === attempt ? load.shots : undefined;
  const sceneGroups = new Map<string, { name: string; items: ShotItem[] }>();
  for (const item of shots ?? []) {
    const scene = shotScene(item);
    const key = JSON.stringify([item.storyboardId, scene.key]);
    const group = sceneGroups.get(key);
    if (group) group.items.push(item);
    else sceneGroups.set(key, { name: scene.label || t("workbenchScene"), items: [item] });
  }
  const shot = shots?.find(item => item.id === (selection ?? remembered)) ?? shots?.[0];
  const scene = shot && sceneGroups.get(JSON.stringify([shot.storyboardId, shotScene(shot).key]));
  const visual = shot && visualForShot(shot);
  const openShot = (item: ShotItem) => go("storyboard?" + new URLSearchParams({ view: "canvas", shotId: item.id, boardId: item.storyboardId }).toString(), episode?.episode);
  function selectShot(id: string) {
    setPlaying(false);
    setSelection(id);
    if (actor) { try { localStorage.setItem(storageKey, id); } catch { /* Session state remains available. */ } }
  }
  const readyCount = episode?.shotsWithMedia;

  return <section className="xj-episode-board">
    <header className="xj-episode-board-header">
      <div>
        <p>{t("workbench")}</p>
        <h1>{episode ? t("episode", { n: episode.episode }) + " · " + episode.title : data.project.name}</h1>
        <div className="xj-episode-board-progress">
          {episode?.scriptVersionId && <span>{t("scriptConfirmed")}</span>}
          {episode?.assetsReady && <span>{t("materialsReady")}</span>}
          {readyCount != null && episode?.shots != null && <span>{t("shotsReady", { done: readyCount, total: episode.shots })}</span>}
          {episode?.finalVersionId && <span>{t("cutReady")}</span>}
        </div>
      </div>
      <div className="xj-episode-board-actions">
        {!freeCanvasGate(data) && <button type="button" className="xj-episode-board-free" onClick={() => go("storyboard?view=free", episode?.episode ?? null)}><Waypoints size={16} aria-hidden="true"/>{t("openFreeCanvas")}</button>}
        <button type="button" className="xj-episode-board-main" onClick={() => go(next, episode?.episode)}>
          {t(next === "script-import" && !episode?.hasSource && !episode?.scriptId ? "import" : "continue")}
          {episode && nextStep && next !== "episodes" && <span>· {t(nextStep)}</span>}<ArrowRight size={17} aria-hidden="true"/>
        </button>
      </div>
    </header>
    {hasDirectory && !shots && <p className="xj-episode-board-empty" role="status">
      {t(load?.attempt === attempt ? "workbenchReadFailed" : "workbenchReading")}
      {load?.attempt === attempt && <button type="button" onClick={() => setAttempt(value => value + 1)}><RefreshCw size={15} aria-hidden="true"/>{t("workbenchRetry")}</button>}
    </p>}
    {shot && scene && <div className="xj-episode-board-body">
      <nav aria-label={t("workbenchDirectory")} className="xj-episode-board-directory">
        <h2>{t("workbenchDirectory")}</h2>
        {Array.from(sceneGroups, ([key, group]) => <section key={key}>
          <h3>{group.name}</h3>
          {group.items.map(item => <button type="button" key={item.id} aria-current={item.id === shot.id ? "true" : undefined} onClick={() => selectShot(item.id)}>
            <strong>{item.shotNo}</strong><span>{t(item.candidates.some(candidate => candidate.selected) ? "workbenchAdopted" : activeStatuses.has(item.generationStatus ?? "") ? "workbenchRunning" : visualForShot(item) ? "workbenchCandidate" : "workbenchMissing")}</span>
          </button>)}
        </section>)}
      </nav>
      <article className="xj-episode-board-shot">
        <header><div><p>{scene.name}</p><h2>{shot.shotNo}</h2></div><div>
          <CreativeTalkButton onClick={() => setAssistant(true)}/>
          <button type="button" onClick={() => openShot(shot)}><Clapperboard size={15} aria-hidden="true"/>{t("workbenchOpenShot")}</button>
        </div></header>
        {playing ? <StoryboardEpisodePreview key={shot.id} shots={scene.items} scope={scope} initialShotId={shot.id} canGenerate={data.permissions.includes("generation.manage")}
          onOpenShot={id => { const item = scene.items.find(candidate => candidate.id === id); if (item) openShot(item); }}/>
          : visual ? <VisualPreview key={visual} source={visual} scope={scope} label={shot.shotNo}/> : <p className="xj-episode-board-empty">{t("workbenchEmptyShot")}</p>}
        <footer>
          <button type="button" aria-pressed={playing} onClick={() => setPlaying(!playing)}><Play size={15} aria-hidden="true"/>{t(playing ? "workbenchClosePreview" : "workbenchPreview")}</button>
          {episode?.timelineId && data.permissions.includes("final.view") && <button type="button" onClick={() => go("postproduction", episode.episode)}>{t("toEdit")}</button>}
        </footer>
        {(shot.dialogue || shot.prompt) && <p className="xj-episode-board-shot-text">{shot.dialogue || shot.prompt}</p>}
      </article>
      {assistant && <CreativeAssistant scope={scope} scopeKey={shot.id} topic="shot" initialMode="talk" versionKey={shot.version} onClose={() => setAssistant(false)}
        context={{ title: `${scene.name} · ${shot.shotNo}`, prompt: shot.prompt, sourceText: [shot.dialogue, ...(shot.sourceAnchors?.map(item => item.text) ?? [])].filter(Boolean).join("\n") }}/>}
    </div>}
    {(!hasDirectory || !!shots && !shot) && <p className="xj-episode-board-empty">{t("workbenchEmptyEpisode")}</p>}
  </section>;
}
