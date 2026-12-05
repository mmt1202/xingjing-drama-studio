import { useEffect, useId, useRef, useState } from "react";
import { ChevronRight, X } from "lucide-react";
import type { AssetItem, AssetsStoryboardPort, ShotItem, WorkspaceProjectScope } from "./contracts";
import { useAssetLibraryTranslation } from "./asset-library-i18n";
import { useShotReviewTranslation } from "./shot-review-i18n";
import { readScopeShots, shotScene } from "./shot-reading";

export function AssetLibraryShotList({ asset, api, scope, scopeTitle, onClose, onOpen }: {
  asset: AssetItem; api: AssetsStoryboardPort; scope: WorkspaceProjectScope; scopeTitle: string;
  onClose: () => void; onOpen: (boardId: string, shotId: string, asset: AssetItem) => void;
}) {
  const { t } = useAssetLibraryTranslation();
  const { t: review } = useShotReviewTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ attempt: number; shots?: ShotItem[]; boardNumbers?: Map<string, number> }>();
  const { workspaceId, projectId, episodeId } = scope;
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  useEffect(() => {
    if (!projectId || !episodeId) return;
    const controller = new AbortController();
    const target = { workspaceId, projectId, episodeId };
    readScopeShots(api, target, undefined, controller.signal).then(async rows => {
      const shots = rows.filter(shot => shot.assetReferences.some(ref => ref.id === asset.id));
      const boardNumbers = new Map<string, number>();
      if (new Set(shots.map(shot => shot.storyboardId)).size > 1) {
        const page = await api.listShots(target, { browseStoryboard: true, pageSize: 1, omitHistory: true }, controller.signal);
        page.shotList?.boards.forEach((board, index) => boardNumbers.set(board.id, index + 1));
      }
      if (!controller.signal.aborted) setResult({ attempt, shots, boardNumbers });
    }).catch(() => { if (!controller.signal.aborted) setResult({ attempt }); });
    return () => controller.abort();
  }, [api, workspaceId, projectId, episodeId, asset.id, attempt]);
  const loaded = result?.attempt === attempt;
  const shots = loaded ? result.shots : undefined;
  const groups = new Map<string, { title: string; boardId: string; rows: ShotItem[] }>();
  for (const shot of shots ?? []) {
    const scene = shotScene(shot);
    const key = JSON.stringify([shot.storyboardId, scene.key]);
    const group = groups.get(key) ?? { title: scene.label || t("unassignedScene"), boardId: shot.storyboardId, rows: [] };
    group.rows.push(shot);
    groups.set(key, group);
  }
  const manyBoards = new Set(shots?.map(shot => shot.storyboardId)).size > 1;
  return <dialog ref={dialog} className="xj-lib-shot-dialog" aria-labelledby={titleId} onCancel={onClose}>
    <header><div><small>{scopeTitle}</small><h2 id={titleId}>{t("shotListTitle", { name: asset.name })}</h2></div>
      <button type="button" className="xj-lib-btn" onClick={onClose} aria-label={t("close")}><X size={17}/></button></header>
    <div className="xj-lib-shot-body">
      {!shots && <p role="status">{t(loaded ? "shotListFailed" : "shotListLoading")} {loaded &&
        <button type="button" className="xj-lib-textbtn" onClick={() => setAttempt(n => n + 1)}>{t("tryAgain")}</button>}</p>}
      {shots?.length === 0 && <p role="status">{t("shotListEmpty")}</p>}
      {[...groups].map(([key, group]) => <section key={key}><h3>
        {manyBoards && result?.boardNumbers?.has(group.boardId) && <>{review("group", { n: result.boardNumbers.get(group.boardId) })} · </>}{group.title}
      </h3>
        {manyBoards && <details><summary>{t("boardDetails")}</summary><code>{group.boardId}</code></details>}
        <ul>{group.rows.map(shot => {
          const text = shot.sourceAnchors?.find(a => a.text.trim())?.text || shot.dialogue || shot.prompt;
          return <li key={shot.id}><button type="button" onClick={() => onOpen(shot.storyboardId, shot.id, asset)}>
            <strong>{shot.shotNo}</strong>{text && <span>{text}</span>}<ChevronRight size={16} aria-hidden="true"/>
          </button></li>;
        })}</ul>
      </section>)}
    </div>
  </dialog>;
}
