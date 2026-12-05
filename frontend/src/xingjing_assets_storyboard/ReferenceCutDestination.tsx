import { useEffect, useState } from "react";
import type { ReferenceDestination } from "@/xingjing_creative_assistant/api";
import type { AssetsStoryboardPort, ShotListInfo, WorkspaceProjectScope } from "./contracts";
import { useReferenceCutText } from "./reference-cut-i18n";

type Directory = { boards: ShotListInfo["boards"]; episodes: { id: string; title: string }[]; canEdit: boolean };
export function ReferenceCutDestination({ api, scope, preferredBoard, revision, locked, value, onChange }: {
  api: AssetsStoryboardPort; scope: WorkspaceProjectScope; preferredBoard?: string; revision: number; locked: boolean;
  value?: ReferenceDestination; onChange: (next: ReferenceDestination | undefined) => void;
}) {
  const t = useReferenceCutText();
  const [directory, setDirectory] = useState<Directory>();
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const { workspaceId, projectId, episodeId } = scope;
  useEffect(() => {
    const controller = new AbortController();
    const loadScope = { workspaceId, projectId, episodeId };
    void Promise.all([api.listShots(loadScope, { browseStoryboard: true, omitHistory: true, pageSize: 1 }, controller.signal),
      !episodeId && api.getSmartInputs ? api.getSmartInputs(loadScope, controller.signal).catch(() => undefined) : undefined])
      .then(([page, project]) => {
        if (controller.signal.aborted) return;
        const boards = page.shotList?.boards ?? [];
        const names = new Map((project?.episodes ?? []).map(episode => [String(episode.number), episode.title]));
        for (const board of boards) if (!names.has(board.episodeId)) names.set(board.episodeId, "");
        if (episodeId) names.set(episodeId, names.get(episodeId) ?? "");
        setDirectory({ boards, episodes: Array.from(names, ([id, title]) => ({ id, title })), canEdit: page.shotList?.canEdit === true });
        setFailed(false);
      }).catch(() => { if (!controller.signal.aborted) { setDirectory(undefined); setFailed(true); } });
    return () => controller.abort();
  }, [api, workspaceId, projectId, episodeId, reload, revision]);
  const currentEpisode = episodeId ?? value?.episodeId ?? directory?.episodes[0]?.id;
  const boards = directory?.boards.filter(board => board.episodeId === currentEpisode) ?? [];
  const defaultBoard = boards.find(board => board.id === preferredBoard && board.status === "draft") ?? boards.filter(board => board.status === "draft").at(-1);
  useEffect(() => {
    if (locked || !directory) return;
    if (!directory.canEdit || !currentEpisode) { if (value) onChange(undefined); return; }
    const board = value?.episodeId === currentEpisode ? directory.boards.find(item => item.id === value.boardId && item.status === "draft") : defaultBoard;
    const next = { episodeId: currentEpisode, boardId: board?.id, boardVersion: board?.version };
    if (value?.episodeId !== next.episodeId || value?.boardId !== next.boardId || value?.boardVersion !== next.boardVersion) onChange(next);
  }, [directory, currentEpisode, defaultBoard, locked, value, onChange]);
  if (failed) return <div role="alert">{t("unavailable")} <button type="button" onClick={() => { setFailed(false); setReload(n => n + 1); }}>{t("retry")}</button></div>;
  if (!directory) return <p role="status">{t("waitBoards")}</p>;
  if (!directory.canEdit || !directory.episodes.length) return <p role="status">{t(directory.canEdit ? "needEpisode" : "denied")}</p>;
  function pickEpisode(id: string) {
    const board = directory?.boards.filter(item => item.episodeId === id && item.status === "draft").at(-1);
    onChange({ episodeId: id, boardId: board?.id, boardVersion: board?.version });
  }
  return <div className="xj-cut-pair">
    <label>{t("destination")}<select aria-label={t("destination")} disabled={locked || !!episodeId} value={currentEpisode ?? ""} onChange={e => pickEpisode(e.target.value)}>
      {directory.episodes.map(item => <option key={item.id} value={item.id}>{t("episode", { n: item.id })}{item.title ? " · " + item.title : ""}</option>)}</select></label>
    <label>{t("board")}<select aria-label={t("board")} disabled={locked} value={value?.boardId ?? ""} onChange={e => {
      const board = boards.find(item => item.id === e.target.value);
      if (currentEpisode) onChange({ episodeId: currentEpisode, boardId: board?.id, boardVersion: board?.version });
    }}>
      {boards.map(board => <option key={board.id} value={board.id} disabled={board.status !== "draft"}>{t("boardVersion", { version: board.version, n: board.count })}{board.status !== "draft" ? " · " + t("lockedBoard") : ""}</option>)}
      <option value="">{t("newBoard")}</option></select></label>
  </div>;
}
