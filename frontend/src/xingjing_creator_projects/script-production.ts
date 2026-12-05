import i18n from "@/i18n";
import { CreatorApiError } from "./api";
import { emptyProduction, type EpisodesApi } from "./episodes-api";
import type { DirectorProfile, ProjectSetup, ScriptDocument, ScriptScene, ScriptVersion } from "./types";
import "./script-studio-i18n";

export const directionFields = ["audience", "pacing", "visualStyle", "cameraLanguage"] as const;

export function seriesDirection(settings?: Partial<ProjectSetup>): DirectorProfile {
  const t = i18n.getFixedT(settings?.reviewLanguage || "zh", "episodeScriptStudio");
  return {
    audience: t("defaultAudience"),
    pacing: settings?.episodeDurationSeconds ? t("duration", { seconds: settings.episodeDurationSeconds }) : t("defaultPacing"),
    visualStyle: settings?.visualStyle?.trim() || t("defaultVisual"),
    cameraLanguage: settings?.directorStyle?.trim() || t("defaultCamera"),
    productionConstraints: [],
  };
}

export function passageRange(version: ScriptVersion, paragraph: ScriptScene["paragraphs"][number]) {
  const map = version.scriptMappings?.find(item => item.targetId === paragraph.paragraphId);
  if (!map) return;
  const characters = Array.from(version.sourceContent);
  const line = characters.slice(map.sourceStart, map.sourceEnd).join("");
  const start = characters.slice(0, map.sourceStart).join("").length;
  const from = line.lastIndexOf(paragraph.text);
  if (!paragraph.text || from < 0) return;
  return { start: start + from, end: start + from + paragraph.text.length };
}

export async function bindEpisodeScript(api: EpisodesApi, projectId: string, number: number, document: ScriptDocument) {
  const snapshot = await api.list(projectId);
  const items = [...snapshot.items];
  while (items.length < (snapshot.total ?? 0)) {
    const next = await api.list(projectId, items.length);
    if (next.revision !== snapshot.revision || !next.items.length) throw new CreatorApiError(409, "VERSION_CONFLICT", "");
    items.push(...next.items);
  }
  const entry = items.find(item => item.episode === number);
  const previous = entry?.production ?? emptyProduction();
  const version = document.id + "@" + document.lockedVersionNumber;
  if (!entry || !document.lockedVersionNumber || document.directorState !== "confirmed") throw new CreatorApiError(409, "VERSION_CONFLICT", "");
  if (previous.scriptVersionId === version) return "linked" as const;
  if (entry.workingScript?.scriptId !== document.id) throw new CreatorApiError(409, "VERSION_CONFLICT", "");
  if (previous.scriptVersionId && (previous.finalVideoVersionId || (await api.production(projectId)).items.find(item => item.episode === number)?.boards.length)) {
    return "previous" as const;
  }
  if (!entry.workingScript.rangeMatches) throw new CreatorApiError(409, "EPISODE_WORKING_SCRIPT_SOURCE_MISMATCH", "");
  await api.save(projectId, snapshot.revision, items.map(item => item.episode === number
    ? { ...item, production: { ...previous, scriptVersionId: version, assetSnapshotId: "" } } : item), { budgetAccess: false });
  return "linked" as const;
}
