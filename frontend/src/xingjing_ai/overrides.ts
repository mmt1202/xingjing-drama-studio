export type AiOptions = { model: string; thinking: "on" | "off"; effort: "low" | "medium" | "high" | "xhigh" | "max"; search: "off" | "auto" | "required"; searchStrength: "light" | "standard" | "deep" };
export type AiSelection = Readonly<Partial<AiOptions>>;
export const inheritedSelection: AiSelection = Object.freeze({});
const actionPrefix = "xingjing:ai-action:";
const actionChoices = new Map<string, AiSelection>();
const listeners = new Set<() => void>();

export function actionChoiceKey(session: string, workspace: string, project: string, kind: string, target: string) {
  return actionPrefix + JSON.stringify([session, workspace, project, kind, target]);
}

const assetActions = new Set(["draftAssetProfile", "draftTurnaroundPlan", "generateReferenceImage", "generateTurnaround", "generateExpressions"]);

export function rememberedChoiceTarget(target: string): string {
  try {
    const parts: unknown = JSON.parse(target);
    if (Array.isArray(parts) && parts.length === 3) {
      if (typeof parts[1] === "string" && typeof parts[2] === "string" && assetActions.has(parts[2])) return JSON.stringify([parts[1], parts[2]]);
      if (parts[1] === "batchGenerateShots") return JSON.stringify([parts[0], "generateShots"]);
    }
  } catch { /* A target may be a plain identifier. */ }
  return target;
}

export function choiceTarget(key?: string): string | undefined {
  if (!key?.startsWith(actionPrefix)) return;
  try {
    const parts: unknown = JSON.parse(key.slice(actionPrefix.length));
    if (Array.isArray(parts) && parts.length === 5 && typeof parts[4] === "string" && parts[4].length <= 1024) return rememberedChoiceTarget(parts[4]);
  } catch { /* Non-object actions can still have a one-time selection. */ }
}

function validSelection(input: unknown): input is AiSelection {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  return Object.entries(input).every(([field, value]) => {
    if (typeof value !== "string") return false;
    if (field === "model") return value.length > 0 && value.length <= 300;
    if (field === "thinking") return ["on", "off"].includes(value);
    if (field === "effort") return ["low", "medium", "high", "xhigh", "max"].includes(value);
    if (field === "search") return ["off", "auto", "required"].includes(value);
    return field === "searchStrength" && ["light", "standard", "deep"].includes(value);
  });
}

export function readActionChoice(key: string): AiSelection {
  const cached = actionChoices.get(key);
  if (cached) return cached;
  try {
    const raw = sessionStorage.getItem(key);
    const parsed: unknown = raw && JSON.parse(raw);
    if (validSelection(parsed) && Object.keys(parsed).length) {
      const selection = Object.freeze(parsed);
      actionChoices.set(key, selection);
      return selection;
    }
  } catch { /* A pending choice remains usable in memory when tab storage is unavailable. */ }
  return inheritedSelection;
}

export function writeActionChoice(key: string, selection: AiSelection) {
  const explicit = Object.keys(selection).length > 0;
  if (explicit) actionChoices.set(key, Object.freeze({ ...selection }));
  else actionChoices.delete(key);
  try {
    if (explicit) sessionStorage.setItem(key, JSON.stringify(selection));
    else sessionStorage.removeItem(key);
  } catch { /* The current tab can still submit the in-memory selection. */ }
  for (const update of listeners) update();
}

export function subscribeActionChoices(update: () => void) {
  listeners.add(update);
  return () => { listeners.delete(update); };
}

export function consumeActionChoice(key: string, submitted: AiSelection) {
  if (submitted !== inheritedSelection && readActionChoice(key) === submitted) writeActionChoice(key, inheritedSelection);
}

export function sameAiOptions(a: AiSelection, b: AiSelection) {
  return Object.keys(a).length === Object.keys(b).length && (Object.keys(a) as (keyof AiOptions)[]).every(key => a[key] === b[key]);
}
export function clearAiOverrides() {
  actionChoices.clear();
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(actionPrefix)) sessionStorage.removeItem(key);
  } catch { /* Signing out still clears all in-memory choices. */ }
  for (const update of listeners) update();
}
export function aiSubmissionKind(path: string, body: unknown): string | undefined {
  if (typeof body !== "string") return undefined;
  try {
    const payload = JSON.parse(body) as { action?: string; media_type?: string; payload?: { mediaType?: string } };
    if (path.endsWith("/assistant/sessions/send")) return "assistant";
    const kinds: Record<string, string> = { analyze: "script", rewrite: "rewrite", generateDirector: "director", suggestPassage: "passage", draftAssetProfile: "asset_description", draftTurnaroundPlan: "asset_description", extractAssets: "asset_description", generateShots: "storyboard", generateReferenceImage: "image", generateTurnaround: "image", generateExpressions: "image" };
    if (payload.action && kinds[payload.action]) return kinds[payload.action];
    if (path.endsWith("/generation-tasks") || payload.action === "generateShotMedia") return payload.media_type ?? payload.payload?.mediaType ?? "image";
  } catch { return undefined; }
}
