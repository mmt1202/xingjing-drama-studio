import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { CreatorApiError } from "./api";
import type { ControlEpisode } from "./control-api";
import { episodeMaterials } from "./episode-workflow";
import type { EpisodesApi } from "./episodes-api";
import { useJourneyText } from "./journey-i18n";

interface Props {
  api: EpisodesApi;
  projectId: string;
  episode: ControlEpisode;
  canBind: boolean;
  open: (target: "next" | "extract" | "episodes") => void;
}

/** Check the authoritative list again when the creator accepts it. */
export function AssetStepContinue({ api, projectId, episode, canBind, open }: Props) {
  const { t } = useJourneyText();
  const [state, setState] = useState<"idle" | "busy" | "missing" | "manual" | "error" | "permission">("idle");
  const owner = useRef(true);
  const pending = useRef(false);
  useEffect(() => { owner.current = true; return () => { owner.current = false; }; }, []);
  async function next() {
    if (pending.current) return;
    pending.current = true;
    setState("busy");
    try {
      const [plan, catalog] = await Promise.all([api.list(projectId), api.production(projectId)]);
      if (!owner.current) return;
      const selected = plan.items.find(item => item.episode === episode.episode);
      if (!selected || plan.revision !== catalog.revision || selected.production?.scriptVersionId !== episode.scriptVersionId) {
        setState("error"); return;
      }
      const materials = episodeMaterials(selected, plan.items, catalog);
      if (materials.shots || materials.assets) { open("next"); return; }
      if (!materials.snapshots.length) { setState("missing"); return; }
      if (materials.snapshots.length !== 1 || materials.binding.assetSnapshotId || (plan.total ?? plan.items.length) !== plan.items.length) { setState("manual"); return; }
      if (!canBind) { setState("permission"); return; }
      const production = { ...materials.binding, assetSnapshotId: materials.snapshots[0].id };
      await api.save(projectId, plan.revision, plan.items.map(item => item === selected ? { ...item, production } : item), { budgetAccess: false });
      if (owner.current) open("next");
    } catch (error) {
      if (owner.current) setState(error instanceof CreatorApiError && error.status === 403 ? "permission" : "error");
    } finally { pending.current = false; if (owner.current) setState(value => value === "busy" ? "idle" : value); }
  }
  return <div className="xj-casting-continue">
    <button type="button" className="xj-lib-primary" disabled={state === "busy"} onClick={() => void next()}>
      {t(state === "busy" ? "checkingList" : "useList")} <ArrowRight size={15} aria-hidden="true" />
    </button>
    {state !== "idle" && state !== "busy" && <p role="status">
      {t({ missing: "emptyList", manual: "chooseList", error: "changedList", permission: "bindPermission" }[state])}
      {state === "missing" && <button className="xj-lib-textbtn" onClick={() => open("extract")}>{t("extractList")}</button>}
      {state === "manual" && <button className="xj-lib-textbtn" onClick={() => open("episodes")}>{t("chooseEpisodeList")}</button>}
    </p>}
  </div>;
}
