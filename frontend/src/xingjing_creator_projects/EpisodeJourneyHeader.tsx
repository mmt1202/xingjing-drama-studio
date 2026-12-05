import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, BookOpen, Boxes, Check, ChevronDown, ChevronRight, Clapperboard, Film, FolderOpen, Headphones, Search, X } from "lucide-react";
import type { ControlEpisode, ProjectControl } from "./control-api";
import { productionSteps, type ProductionStep } from "./creator-journey";
import { useJourneyText } from "./journey-i18n";
import { AiDefaultsDialog } from "@/xingjing_ai/AiDefaults";
import { useAiTranslation } from "@/xingjing_ai/i18n";
import "./episode-journey.css";

const icons = { script: BookOpen, assets: Boxes, shots: Clapperboard, film: Headphones, delivery: Film };
const projectTools = [
  ["overview", "control", "project.view"], ["episodes", "episodes", "project.view"], ["shared", "assets", "asset.view"],
  ["tasks", "tasks", "generation.view"], ["history", "version-history", "project.view"],
] as const;

interface Props {
  data: ProjectControl; selected?: ControlEpisode; active?: ProductionStep;
  openStep: (step: ProductionStep) => void;
  go: (route: string, episode?: number | null) => void; switchEpisode: (episode: ControlEpisode) => void; openLibrary: () => void;
  studioBack?: { label: string; open: () => void };
}

export function EpisodeJourneyHeader({ data, selected, active, openStep, go, switchEpisode, openLibrary, studioBack }: Props) {
  const { t } = useJourneyText();
  const { t: ai } = useAiTranslation();
  const [defaults, setDefaults] = useState(false);
  const [menu, setMenu] = useState<"episodes" | "tools">();
  const [filter, setFilter] = useState("");
  const header = useRef<HTMLElement>(null);
  const episodeTrigger = useRef<HTMLButtonElement>(null);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    if (!menu) return;
    if (menu === "episodes") search.current?.focus();
    const outside = (event: PointerEvent) => { if (!header.current?.contains(event.target as Node)) setMenu(undefined); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setMenu(undefined); (menu === "tools" ? toolsTrigger : episodeTrigger).current?.focus(); }
    };
    document.addEventListener("pointerdown", outside); document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [menu]);
  const options = data.episodes.filter(item => (t("episode", { n: item.episode }) + " " + item.title).toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  return <header ref={header} className="xj-journey-head">
    <div className="xj-journey-top">
      <div className="xj-journey-identity">{studioBack
        ? <button type="button" className="xj-journey-studio-back" aria-label={studioBack.label} title={studioBack.label} onClick={studioBack.open}><ArrowLeft size={16} aria-hidden="true"/><span>{studioBack.label}</span></button>
        : <button type="button" onClick={openLibrary}>{t("library")}</button>}<ChevronRight size={14} aria-hidden="true" /><strong title={data.project.name}>{data.project.name}</strong></div>
      <div className="xj-journey-actions">
        <div className="xj-journey-select">
          <button type="button" ref={episodeTrigger} className="xj-journey-select-btn xj-dropdown-trigger" aria-label={t("choose")} aria-expanded={menu === "episodes"} aria-controls={id + "-episodes"} onClick={() => { setFilter(""); setMenu(menu === "episodes" ? undefined : "episodes"); }}>
            <Clapperboard size={16} aria-hidden="true" /><span>{selected ? t("episode", { n: selected.episode }) + " · " + selected.title : t("choose")}</span><ChevronDown size={14} aria-hidden="true" />
          </button>
          {menu === "episodes" && <section className="xj-journey-pop xj-dropdown-panel" id={id + "-episodes"} aria-label={t("choose")}>
            <label><Search size={15} aria-hidden="true" /><input ref={search} type="search" value={filter} placeholder={t("find")} aria-label={t("find")} onChange={e => setFilter(e.target.value)} /></label>
            <ul>{options.map(item => <li key={item.episode}><button type="button" className="xj-dropdown-option" aria-current={selected?.episode === item.episode ? "true" : undefined} onClick={() => { setMenu(undefined); switchEpisode(item); }}><span>{t("episode", { n: item.episode })} · {item.title}</span>{selected?.episode === item.episode && <Check size={14} aria-hidden="true"/>}</button></li>)}</ul>
            {!options.length && <p role="status">{t("empty")}</p>}
            <button type="button" className="xj-journey-foot xj-dropdown-option" onClick={() => { setMenu(undefined); go("episodes", null); }}>{t("episodes")}<ArrowUpRight size={14} /></button>
          </section>}
        </div>
        <div className="xj-journey-select">
          <button type="button" ref={toolsTrigger} className="xj-journey-tools xj-dropdown-trigger" aria-expanded={menu === "tools"} aria-controls={id + "-tools"} onClick={() => setMenu(menu === "tools" ? undefined : "tools")}>
            <FolderOpen size={16} aria-hidden="true" />{t("tools")}{menu === "tools" ? <X size={13} /> : <ChevronDown size={13} />}
          </button>
          {menu === "tools" && <nav className="xj-journey-pop xj-journey-tool-list xj-dropdown-panel" id={id + "-tools"} aria-label={t("tools")}>
            {studioBack && <>
              {productionSteps.map(step => <button type="button" className="xj-dropdown-option" key={step} aria-current={active === step ? "step" : undefined} onClick={() => { setMenu(undefined); openStep(step); }}>{t(step === "shots" && data.project.configuration?.generationMode === "reference_video" ? "pictures" : step)}<ChevronRight size={14} aria-hidden="true"/></button>)}
              <button type="button" className="xj-journey-foot xj-dropdown-option" onClick={() => { setMenu(undefined); openLibrary(); }}>{t("library")}<ArrowUpRight size={14} aria-hidden="true"/></button>
            </>}
            {projectTools.filter(([, , permission]) => data.permissions.includes(permission)).map(([label, path]) => <button type="button" className="xj-dropdown-option" key={path} onClick={() => { setMenu(undefined); go(path, null); }}>{t(label)}<ArrowUpRight size={14} /></button>)}
            {data.permissions.includes("project.view") && <button type="button" className="xj-dropdown-option" aria-haspopup="dialog" onClick={() => { setMenu(undefined); setDefaults(true); }}>{ai("projectDefaults")}<ChevronRight size={14} aria-hidden="true" /></button>}
          </nav>}
        </div>
      </div>
    </div>
    {!studioBack && <nav className="xj-journey-steps" aria-label={t("journey")}>
      {productionSteps.map((step, index) => {
        const Icon = icons[step];
        return <button type="button" key={step} aria-current={active === step ? "step" : undefined} onClick={() => { setMenu(undefined); openStep(step); }}>
          <span className="xj-journey-number">{index + 1}</span><Icon size={16} aria-hidden="true" /><span>{t(step === "shots" && data.project.configuration?.generationMode === "reference_video" ? "pictures" : step)}</span>
        </button>;
      })}
    </nav>}
    {defaults && <AiDefaultsDialog key={data.project.id} workspaceId={data.workspaceId} projectId={data.project.id}
      canManage={!data.project.archived && data.permissions.includes("project.manage")}
      onClose={() => { setDefaults(false); requestAnimationFrame(() => toolsTrigger.current?.focus({ preventScroll: true })); }} />}
  </header>;
}
