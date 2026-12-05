import { useEffect, useMemo, useRef, useState } from "react";
import { useAuthStore } from "@/stores/auth-store";
import { getTokenForSession } from "@/utils/auth";
import { createAssetsStoryboardApi } from "./api";
import type { ShotItem, WorkspaceProjectScope } from "./contracts";
import { readScopeShots } from "./shot-reading";
import { useShotProductionText } from "./shot-production-i18n";
import "./shot-impact.css";

import { findShotChanges } from "./script-shot-impact";

export function ShotRevisionImpact({ scope, scriptVersionId, before, after, onOpen }: {
  scope: WorkspaceProjectScope; scriptVersionId: string; before: string; after: string;
  onOpen: (path: string, episode?: number) => void;
}) {
  const { t } = useShotProductionText();
  const epoch = useAuthStore(state => state.sessionEpoch);
  const api = useMemo(() => createAssetsStoryboardApi({ getAccessToken: () => getTokenForSession(epoch) }), [epoch]);
  const { workspaceId, projectId, episodeId } = scope;
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [reading, setReading] = useState<{ key: string; shots?: ShotItem[]; failed?: boolean; canEdit?: boolean }>();
  const [selected, setSelected] = useState<string[]>([]);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [saving, setSaving] = useState<string>();
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const key = JSON.stringify([epoch, workspaceId, projectId, episodeId, scriptVersionId, refresh]);
  useEffect(() => {
    if (!open || !episodeId) return;
    const controller = new AbortController();
    const target = { workspaceId, projectId, episodeId };
    Promise.all([readScopeShots(api, target, undefined, controller.signal), api.getSessionContext(target, controller.signal)])
      .then(([shots, context]) => {
        if (!controller.signal.aborted) setReading({ key, shots, canEdit: context.permissions.includes("shot.manage") });
      }).catch(() => { if (!controller.signal.aborted) setReading({ key, failed: true }); });
    return () => controller.abort();
  }, [open, key, api, workspaceId, projectId, episodeId]);
  const current = reading?.key === key ? reading : undefined;
  const changes = useMemo(() => findShotChanges(current?.shots ?? [], scriptVersionId, before, after), [current, scriptVersionId, before, after]);
  if (!episodeId || before === after) return null;
  function visit(shot: ShotItem, audio: boolean, line?: number) {
    const q = new URLSearchParams({ shotId: shot.id, boardId: shot.storyboardId });
    if (audio && line) q.set("line", String(line));
    onOpen((audio ? "audio" : "storyboard") + "?" + q.toString(), Number(episodeId));
  }
  async function update(shot: ShotItem, dialogue: string) {
    if (lock.current || !current?.canEdit || shot.status === "frozen") return;
    lock.current = true; setSaving(shot.id);
    try {
      const result = await api.shotAction(scope, { action: "batchUpdate", version: shot.version,
        payload: { itemIds: [shot.id], changes: { dialogue } } });
      if (!result.shots?.some(s => s.id === shot.id && s.dialogue === dialogue)) throw new Error("SHOT_SAVE_FAILED");
      setMessage(t("lineSaved", { no: shot.shotNo })); setRefresh(n => n + 1);
    } catch { setMessage(t("changed")); }
    finally { lock.current = false; setSaving(undefined); }
  }
  return <section className="xj-shot-impact">
    <h3>{t("impact")}</h3><p>{t("impactHelp")}</p>
    {!open ? <button className="xj-board-action" type="button" onClick={() => setOpen(true)}>{t("readImpact")}</button> :
      !current ? <p role="status">{t("loading")}</p> : current.failed ? <p role="alert">{t("loadError")} <button type="button" onClick={() => setRefresh(n => n + 1)}>{t("refresh")}</button></p> :
      !changes.length ? <p role="status">{t("noChange")}</p> :
      <><button type="button" className="xj-board-action" disabled={!selected.length && !selectedOnly}
        aria-pressed={selectedOnly} onClick={() => setSelectedOnly(!selectedOnly)}>{t(selectedOnly ? "showAll" : "chosen")}</button>
        <ul>{changes.filter(row => !selectedOnly || selected.includes(row.shot.id)).map(({ shot, manual, excerpt, line, speech, replacement }) =>
          <li key={shot.id}><label><input type="checkbox" checked={selected.includes(shot.id)} onChange={e => setSelected(values =>
            e.target.checked ? [...values, shot.id] : values.filter(id => id !== shot.id))}/> <b>{shot.shotNo}</b> · {t(manual ? "manual" : "exact")}</label>
            {excerpt && <p>{t("changedLine")} · {excerpt}</p>}
            {speech && shot.status !== "frozen" && current.canEdit && <p>{replacement} <button type="button" className="xj-board-action" disabled={!!saving}
              onClick={() => void update(shot, speech)}>{t("applyLine")}</button></p>}
            <div><button type="button" className="xj-board-link" onClick={() => visit(shot, false)}>{t("visualImpact")}</button>
              {(manual || line || shot.dialogue) && <button type="button" className="xj-board-link" onClick={() => visit(shot, true, line)}>{t("audioImpact")}</button>}</div>
          </li>)}</ul></>}
    {message && <p role="status">{message}</p>}
  </section>;
}
