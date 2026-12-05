import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { CreativeError, importCanvasMedia, importShotCandidate, uploadReference, type CreativeScope, type ImportedCreatorMedia } from "@/xingjing_creative_assistant/api";
import { getSessionEpoch } from "@/utils/auth";
import { clearProductionDraft, readProductionDraft, writeProductionDraft } from "./draft-state";
import { useShotMediaText } from "./shot-media-i18n";
import type { ShotItem } from "./contracts";

export function CreatorMediaImport({ scope, shot, sourceId, mediaType, disabled, onImported, onRefresh }: {
  scope: CreativeScope; shot?: ShotItem; sourceId?: string; mediaType?: "image" | "video"; disabled: boolean;
  onImported: (candidate: ImportedCreatorMedia) => void; onRefresh?: () => void;
}) {
  const { t } = useShotMediaText();
  const slot = { epoch: getSessionEpoch(), key: JSON.stringify([shot ? "import-shot-file" : "import-canvas-file", getSessionEpoch(), scope.workspaceId, scope.projectId, shot?.id, sourceId]) };
  const [pending, setPending] = useState(() => readProductionDraft(slot, (v): v is string => typeof v === "string")?.value);
  const [state, setState] = useState<string>();
  const working = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  async function importFile(file?: File) {
    if (working.current || disabled) return;
    working.current = true; setState("importing");
    try {
      const uploadId = file ? (await uploadReference(scope, "shot", file)).id : pending;
      if (!uploadId) throw new Error("missing uploaded file");
      setPending(uploadId); writeProductionDraft(slot, String(shot?.version ?? "canvas"), uploadId);
      const result = shot ? await importShotCandidate(scope, shot.storyboardId, shot.id, shot.version, uploadId, sourceId)
        : await importCanvasMedia(scope, uploadId);
      setPending(undefined); clearProductionDraft(slot); setState("imported"); onImported(result.candidate); onRefresh?.();
    } catch (e) {
      const changed = e instanceof CreativeError && e.status === 409;
      setState(changed ? "importChanged" : "importFailed"); if (changed) onRefresh?.();
    } finally { working.current = false; }
  }
  return <div className="xj-shot-import">
    <button type="button" className="xj-board-link" disabled={disabled || state === "importing"} onClick={() => picker.current?.click()}>
      <Upload size={15} aria-hidden="true"/>{t(sourceId ? "importRevision" : "importCandidate")}
    </button>
    <input ref={picker} hidden type="file" accept={mediaType === "image" ? "image/png,image/jpeg,image/webp" : mediaType === "video" ? "video/mp4,video/quicktime,video/webm" : "image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm"}
      disabled={disabled || state === "importing"} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void importFile(file); }}/>
    {state && <small role="status">{t(state)}</small>}
    {pending && state !== "importing" && <button type="button" disabled={disabled} onClick={() => void importFile()}>{t("attach")}</button>}
  </div>;
}
