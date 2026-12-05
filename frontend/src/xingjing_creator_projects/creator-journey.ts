import type { ControlEpisode, ProjectControl } from "./control-api";

export const productionSteps = ["script", "assets", "shots", "film", "delivery"] as const;
export type ProductionStep = (typeof productionSteps)[number];

export function freeCanvasGate(data: ProjectControl) {
  const stage = data.stages.find(item => item.id === "storyboard");
  if (!["project.view", "shot.view"].every(permission => data.permissions.includes(permission))) {
    return { id: "storyboard", reason: "permission", recovery: null };
  }
  if (data.project.archived) return { id: "storyboard", reason: "archived", recovery: null };
  if (data.project.setupState && data.project.setupState !== "ready") {
    return { id: "storyboard", reason: "setup", recovery: "guided-create" };
  }
  if (stage?.reason && !["shots", "assets", "frozen", "source"].includes(stage.reason)) return stage;
}

export function stepForStage(stage: string): ProductionStep | undefined {
  if (["script", "checkup", "director"].includes(stage)) return "script";
  if (stage === "assets") return "assets";
  if (["shots", "storyboard", "generation"].includes(stage)) return "shots";
  if (["audio", "editing"].includes(stage)) return "film";
  if (["export", "compliance", "review"].includes(stage)) return "delivery";
  return undefined;
}

export function suggestedStep(episode?: ControlEpisode): ProductionStep {
  if (!episode) return "script";
  if (episode.finalVersionId) return "delivery";
  if (episode.timelineId || (episode.shots && episode.shotsWithMedia === episode.shots)) return "film";
  if (episode.shots || episode.assetsReady) return "shots";
  return episode.scriptVersionId && !episode.sourceChanged ? "assets" : "script";
}

export function stepTarget(step: ProductionStep, data: ProjectControl, episode?: ControlEpisode): string {
  switch (step) {
    case "script": return episode?.scriptId && !episode.sourceChanged ? "source" : "script-import";
    case "assets": return "assets";
    case "shots": return data.project.configuration?.generationMode === "reference_video" ? "generation/video"
      : episode?.shots || (!episode && data.episodes.some(item => item.shots)) ? "storyboard" : "shots-smart";
    case "film": return data.permissions.includes("audio.view") ? "audio" : "postproduction";
    case "delivery": return "exports";
  }
}

// Only creator positions can be restored. Billing actions, generation requests and signed URLs never enter storage.
const positionRoutes = new Map<string, ProductionStep>([
  ...["source", "script-import", "script-checkup", "script-lab", "rewrite", "versions", "ai-director", "source-mapping"].map(route => [route, "script"] as const),
  ["assets", "assets"], ["assets-extract", "assets"], ["shots-smart", "shots"], ["storyboard", "shots"], ["shots", "shots"],
  ...["generation/video", "generation/image", "generation/image-to-video", "generation/text-to-video", "generation/first-last-video"].map(route => [route, "shots"] as const),
  ["audio", "film"], ["postproduction", "film"],
  ["editing-suite", "film"], ["timeline-preview", "film"], ["final-render", "film"], ["exports", "delivery"],
]);
const positionParams = ["scriptId", "book", "chapter", "part", "v", "library", "listPage", "reader", "boardId", "shotId", "line", "at", "timelineId"];
function readPosition(key: string): Record<string, unknown> | undefined {
  const value: unknown = JSON.parse(localStorage.getItem(key) || "null");
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}

function storeKey(actor: string, workspace: string, project: string) {
  return JSON.stringify(["creator-episode", actor, workspace, project]);
}

export function rememberPosition(actor: string, data: ProjectControl, episode: ControlEpisode, route: string, search: string) {
  const step = positionRoutes.get(route);
  if (!step) return;
  const key = storeKey(actor, data.workspaceId, data.project.id);
  const source = new URLSearchParams(search);
  const params = new URLSearchParams();
  for (const name of positionParams) {
    const value = source.get(name);
    if (value && value.length <= 1500) params.set(name, value);
  }
  if (route === "storyboard" || route === "shots") {
    const view = source.get("view");
    if (view === "canvas" || view === "table" || view === "free") params.set("view", view);
    if (source.get("panel") === "production") params.set("panel", "production");
  }
  try {
    localStorage.setItem(key + "/" + episode.episode + "/" + step, JSON.stringify({ route, params: params.toString() }));
    localStorage.setItem(key + "/" + episode.episode, JSON.stringify({ step }));
    localStorage.setItem(key, JSON.stringify({ episode: episode.episode, step }));
  } catch { /* Storage is optional in restricted browsers. */ }
}

export function rememberEpisode(actor: string, data: ProjectControl, episode: ControlEpisode) {
  const key = storeKey(actor, data.workspaceId, data.project.id);
  try {
    const prior = readPosition(key);
    if (prior?.episode !== episode.episode) localStorage.setItem(key, JSON.stringify({ episode: episode.episode }));
  } catch { /* Storage is optional in restricted browsers. */ }
}

export function resumeTarget(data: ProjectControl, actor?: string, selected?: ControlEpisode, preferred?: ProductionStep) {
  const key = actor && storeKey(actor, data.workspaceId, data.project.id);
  let episode = selected;
  let step = preferred;
  try {
    if (key) {
      const last = readPosition(key);
      episode ??= data.episodes.find(item => item.episode === last?.episode);
      if (episode && !step) {
        const savedStep = readPosition(key + "/" + episode.episode)?.step ?? (last?.episode === episode.episode ? last.step : undefined);
        step = productionSteps.find(item => item === savedStep);
      }
    }
  } catch { /* Ignore unavailable or obsolete positions. */ }
  episode ??= data.episodes.find(item => !item.formalExport && (item.hasSource || item.scriptId)) ?? data.episodes[0];
  step ??= suggestedStep(episode);
  let target = stepTarget(step, data, episode);
  const permissions = data.permissions;
  const allowed = (route: string) => {
    if (route.startsWith("generation/")) return permissions.includes("generation.view");
    if (route === "audio") return permissions.includes("audio.view");
    if (step === "film") return permissions.includes("final.view");
    if (step === "delivery") return permissions.includes("export.view");
    if (step === "assets") return permissions.includes("asset.view");
    return permissions.includes(step === "script" ? "script.view" : "shot.view");
  };
  if (!preferred && !allowed(target)) target = "episodes";
  try {
    if (key && episode) {
      const position = readPosition(key + "/" + episode.episode + "/" + step);
      if (position && typeof position.route === "string" && positionRoutes.get(position.route) === step && allowed(position.route) && typeof position.params === "string") {
        const params = new URLSearchParams(position.params);
        const script = params.get("scriptId");
        if (step !== "script" || ((!script || script === episode.scriptId) && !episode.sourceChanged && data.permissions.includes("script.view"))) {
          target = position.route + (params.size ? "?" + params.toString() : "");
        }
      }
    }
  } catch { /* Use the current episode state if the saved position can't be read. */ }
  return { target, episode, step };
}
