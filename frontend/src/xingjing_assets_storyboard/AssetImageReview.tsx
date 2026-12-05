import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Image, RefreshCw } from "lucide-react";
import { AssetListPagination } from "./AssetListPagination";
import { AssetsStoryboardApiError } from "./api";
import type { AssetItem, AssetListQuery, AssetsStoryboardPort, WorkspaceProjectScope } from "./contracts";
import { ReferencePreview } from "./AssetReferenceGeneration";
import { useDraftProtection } from "./useDraftProtection";
import { useAssetReviewText } from "./asset-review-i18n";
import { useAssetLibraryTranslation } from "./asset-library-i18n";
import { useProductionText } from "./production-i18n";
import { currentImage, failedReviewStep, imageWorking, readReviewAssets, readReviewProgress, reviewCandidates, reviewPhases, reviewState, reviewStates, selectedCandidate,
  type ReviewChoice, type ReviewPhase, type ReviewRow, type ReviewState } from "./asset-review";
import "./asset-review.css";

type Props = {
  api: AssetsStoryboardPort; scope: WorkspaceProjectScope; query: AssetListQuery; storageKey: string;
  manage: boolean; busy: boolean; refresh: number; onRefresh: () => void; onBusy: (busy: boolean) => void;
  onOpen: (asset: AssetItem, artwork?: ReviewPhase) => void; onBatchProduce: (assets: AssetItem[]) => void;
  pageSize: number; onPageSize: (size: number) => void; selectedAssets: readonly AssetItem[];
  onSelectAssets: (assets: readonly AssetItem[], add: boolean) => void; onClearAssets: () => void;
  onRights: (assets: AssetItem[]) => void; ownerLibrary?: string;
};
type ReviewBrowse = { filter: ReviewState; offset: number; choices: Record<string, ReviewChoice>; focusAsset?: string; focusArtwork?: ReviewPhase; scrollTop?: number };
const choiceKey = (assetId: string, phase: ReviewPhase) => `${assetId}:${phase}`;
type ReviewTarget = { row: ReviewRow; phase: ReviewPhase; choice: ReviewChoice };

function phaseChoice(row: ReviewRow, phase: ReviewPhase, choices: ReviewBrowse["choices"]) {
  const saved = choices[choiceKey(row.asset.id, phase)] ?? choices[row.asset.id];
  return selectedCandidate(row, saved, phase) ? saved : undefined;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function restoreReview(key: string): ReviewBrowse {
  const empty: ReviewBrowse = { filter: "all", offset: 0, choices: {} };
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (!isRecord(saved) || !reviewStates.some((state) => state === saved.filter) || typeof saved.offset !== "number" || !Number.isSafeInteger(saved.offset) || saved.offset < 0) return empty;
    const choices: Record<string, ReviewChoice> = {};
    for (const [id, value] of Object.entries(isRecord(saved.choices) ? saved.choices : {})) {
      if (value && typeof value === "object" && "id" in value && typeof value.id === "string" &&
          "version" in value && typeof value.version === "number" && "key" in value && typeof value.key === "string") {
        choices[id] = { id: value.id, version: value.version, key: value.key };
      }
    }
    return { filter: saved.filter as ReviewState, offset: saved.offset, choices,
      focusAsset: typeof saved.focusAsset === "string" ? saved.focusAsset : undefined,
      focusArtwork: saved.focusArtwork === "reference" || saved.focusArtwork === "turnaround" || saved.focusArtwork === "expression" ? saved.focusArtwork : undefined,
      scrollTop: typeof saved.scrollTop === "number" && Number.isFinite(saved.scrollTop) ? saved.scrollTop : undefined };
  } catch { return empty; }
}
export function resetImageReviewBrowse(key: string) {
  const previous = restoreReview(key);
  try { sessionStorage.setItem(key, JSON.stringify({ ...previous, filter: "all", offset: 0, focusAsset: undefined, focusArtwork: undefined, scrollTop: undefined })); }
  catch { /* Filtering works without storage. */ }
}
function scrollPane(element: HTMLElement | null) {
  for (let parent = element?.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return document.scrollingElement;
}

export function AssetImageReview(props: Props) {
  const { api, scope, query, storageKey, pageSize } = props;
  const { t } = useAssetReviewText();
  const { t: libraryText } = useAssetLibraryTranslation();
  const { t: productionText } = useProductionText();
  const [browse, setBrowse] = useState(() => restoreReview(storageKey));
  const [rows, setRows] = useState<ReviewRow[]>();
  const [error, setError] = useState(false);
  const [revision, reload] = useState(0);
  const [saving, setSaving] = useState<{ done: number; total: number }>();
  const [report, setReport] = useState<{ done: number; failed: number }>();
  const [messages, setMessages] = useState<Record<string, string>>({});
  const lock = useRef(false);
  const poll = useRef<AbortController | null>(null);
  const root = useRef<HTMLElement>(null);
  const mounted = useRef(true);
  const restoredFocus = useRef(false);
  useDraftProtection(Boolean(saving));
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    try { sessionStorage.setItem(storageKey, JSON.stringify(browse)); } catch { /* Storage is optional. */ }
  }, [storageKey, browse]);
  useEffect(() => {
    const controller = new AbortController();
    poll.current = controller;
    let timer: number;
    async function read() {
      let delay = 20000;
      try {
        const assets = await readReviewAssets(api, scope, query, controller.signal);
        const next = await readReviewProgress(api, scope, assets, controller.signal);
        if (controller.signal.aborted || lock.current) return;
        setRows(next); setError(false);
        if (next.some((row) => reviewState(row) === "working" || row.progress?.order?.state === "active")) delay = 4000;
      } catch {
        if (!controller.signal.aborted && !lock.current) setError(true);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void read(), delay);
    }
    void read();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [api, scope, query, props.refresh, revision]);
  useLayoutEffect(() => {
    if (!rows || restoredFocus.current) return;
    restoredFocus.current = true;
    const button = Array.from(root.current?.querySelectorAll<HTMLButtonElement>("[data-library-asset]") ?? [])
      .find((element) => element.dataset.libraryAsset === browse.focusAsset && element.dataset.libraryArtwork === browse.focusArtwork);
    if (!button) return;
    button.focus({ preventScroll: true });
    const pane = scrollPane(button);
    if (pane && browse.scrollTop !== undefined) pane.scrollTop = browse.scrollTop;
  }, [rows, browse.focusAsset, browse.focusArtwork, browse.scrollTop]);

  function openAsset(asset: AssetItem, button: HTMLButtonElement, artwork?: ReviewPhase) {
    const next = { ...browse, focusAsset: asset.id, focusArtwork: artwork, scrollTop: scrollPane(button)?.scrollTop };
    setBrowse(next);
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Storage is optional. */ }
    props.onOpen(asset, artwork);
  }

  const filtered = (rows ?? []).filter((row) => browse.filter === "all" || reviewState(row) === browse.filter);
  const offset = Math.min(Math.floor(browse.offset / pageSize) * pageSize, Math.max(0, Math.floor((filtered.length - 1) / pageSize) * pageSize));
  const visible = filtered.slice(offset, offset + pageSize);
  const manageable = (asset: AssetItem) => props.manage && Boolean(asset.projectId ?? scope.projectId) &&
    (!scope.projectId || !asset.projectId || scope.projectId === asset.projectId);
  const editable = (row: ReviewRow) => manageable(row.asset) && !row.unavailable && row.progress?.order?.state !== "active" && !row.asset.jointSpeech;
  const selectedIds = new Set(props.selectedAssets.map((asset) => asset.id));
  const selectedAssets = (rows ?? []).filter((row) => manageable(row.asset) && selectedIds.has(row.asset.id));
  const selected = selectedAssets.filter(editable).flatMap(row => reviewPhases(row.asset).flatMap(phase => {
    const choice = phaseChoice(row, phase, browse.choices);
    return choice ? [{ row, phase, choice }] : [];
  }));
  const disabled = props.busy || Boolean(saving) || error;
  const pageAssets = visible.filter((row) => manageable(row.asset));
  const matchingAssets = filtered.filter((row) => manageable(row.asset));
  const matchingIds = new Set(matchingAssets.map((row) => row.asset.id));
  const selectedOutside = selectedAssets.filter((row) => !matchingIds.has(row.asset.id)).length;
  const selectedOnPage = pageAssets.filter((row) => selectedIds.has(row.asset.id)).length;
  const pageSelected = pageAssets.length > 0 && selectedOnPage === pageAssets.length;
  const allSelected = matchingAssets.length > 0 && matchingAssets.every((row) => selectedIds.has(row.asset.id));
  function selectAssets(targets: ReviewRow[], add: boolean) {
    props.onSelectAssets(targets.map((row) => row.asset), add);
    if (!add) return;
    setBrowse((previous) => {
      const choices = { ...previous.choices };
      for (const row of targets) {
        if (!editable(row)) continue;
        for (const phase of reviewPhases(row.asset)) {
          if (phaseChoice(row, phase, choices)) continue;
          const candidate = reviewCandidates(row).find(item => item.phase === phase && !item.used && !item.earlier);
          if (candidate) choices[choiceKey(row.asset.id, phase)] = { id: candidate.id, version: row.asset.version, key: crypto.randomUUID() };
        }
      }
      return { ...previous, choices };
    });
  }
  const choose = (row: ReviewRow, phase: ReviewPhase, id: string) => {
    props.onSelectAssets([row.asset], true);
    setBrowse((previous) => {
      const choices = { ...previous.choices };
      const key = choiceKey(row.asset.id, phase);
      if (phaseChoice(row, phase, choices)?.id === id) delete choices[key];
      else choices[key] = { id, version: row.asset.version, key: crypto.randomUUID() };
      if (selectedCandidate(row, choices[row.asset.id], phase)) delete choices[row.asset.id];
      return { ...previous, choices };
    });
    setMessages((previous) => { const next = { ...previous }; delete next[row.asset.id]; return next; });
  };
  async function adopt(targets: ReviewTarget[]) {
    if (lock.current || disabled || !targets.length) return;
    lock.current = true;
    poll.current?.abort();
    props.onBusy(true);
    setSaving({ done: 0, total: targets.length }); setReport(undefined);
    let done = 0; let failed = 0;
    const updated = new Map<string, AssetItem>();
    const interrupted = new Set<string>();
    try {
      for (const { row, phase, choice } of targets) {
        const asset = updated.get(row.asset.id) ?? row.asset;
        const key = choiceKey(asset.id, phase);
        if (interrupted.has(asset.id)) {
          failed += 1;
          if (mounted.current) setSaving({ done: done + failed, total: targets.length });
          continue;
        }
        try {
          if (!editable(row) || !selectedCandidate(row, choice, phase)) throw new Error("Invalid selection");
          const result = await api.assetAction({ ...scope, projectId: asset.projectId ?? scope.projectId }, {
            action: "adoptGenerationOutput", targetId: asset.id, version: asset.version,
            payload: { generatedAssetId: choice.id }, idempotencyKey: choice.key,
          });
          const adopted = result.asset;
          if (adopted?.id !== asset.id || currentImage(adopted, phase)?.generatedAssetId !== choice.id) {
            throw new Error("Missing asset receipt");
          }
          updated.set(asset.id, adopted);
          done += 1;
          if (mounted.current) {
            setRows((previous) => previous?.map((item) => item.asset.id === asset.id ? { ...item, asset: adopted } : item));
            setBrowse((previous) => {
              const choices = { ...previous.choices };
              if (choices[asset.id]?.id === choice.id) delete choices[asset.id];
              delete choices[key];
              for (const slot of reviewPhases(asset)) {
                const otherKey = choiceKey(asset.id, slot);
                const other = choices[otherKey];
                if (other?.version === asset.version) choices[otherKey] = { ...other, version: adopted.version };
              }
              return { ...previous, choices };
            });
            setMessages((previous) => ({ ...previous, [asset.id]: "saved" }));
          }
        } catch (cause) {
          failed += 1;
          interrupted.add(asset.id);
          if (mounted.current) {
            const state = cause instanceof AssetsStoryboardApiError ? cause.status === 409 ? "conflict" : cause.status === 403 ? "denied" : "uncertain" : "uncertain";
            setMessages((previous) => ({ ...previous, [asset.id]: state }));
            setBrowse((previous) => ({ ...previous, choices: { ...previous.choices, [key]: { ...choice, version: asset.version } } }));
          }
        }
        if (mounted.current) setSaving({ done: done + failed, total: targets.length });
      }
    } finally {
      lock.current = false;
      props.onBusy(false);
      if (mounted.current) { setSaving(undefined); setReport({ done, failed }); reload((n) => n + 1); }
      props.onRefresh();
    }
  }
  function move(filter: ReviewState, nextOffset = 0) {
    if (filter !== browse.filter) props.onClearAssets();
    setBrowse((previous) => ({ ...previous, filter, offset: nextOffset }));
    root.current?.scrollIntoView({ block: "start" });
    root.current?.focus({ preventScroll: true });
  }
  function changePageSize(size: number) {
    setBrowse((previous) => ({ ...previous, offset: Math.floor(offset / size) * size }));
    props.onPageSize(size);
    root.current?.scrollIntoView({ block: "start" });
  }
  const paging = (position: "top" | "bottom") => <AssetListPagination position={position} total={filtered.length} offset={offset} pageSize={pageSize}
    disabled={disabled || !rows} onOffsetChange={(nextOffset) => move(browse.filter, nextOffset)} onPageSize={changePageSize}/>;
  return <section className="xj-image-review" aria-label={t("review")} ref={root} tabIndex={-1}>
    <header className="xj-review-heading"><div><h3>{t("title")}</h3><p>{t("intro")}</p></div>
      <div className="xj-review-actions">
      <button type="button" className="xj-lib-btn" disabled={Boolean(saving) || props.busy} onClick={() => reload((n) => n + 1)}><RefreshCw size={14}/>{t("retry")}</button>
      </div>
    </header>
    {rows && <p className="xj-review-scope">{t("scope", { count: rows.length })}</p>}
    <div className="xj-review-filters" role="group" aria-label={t("review")}>{reviewStates.map((state) => <button type="button" key={state}
      aria-pressed={browse.filter === state} disabled={Boolean(saving) || props.busy} onClick={() => move(state)}>
      {t(state)} <span>{rows ? state === "all" ? rows.length : rows.filter((row) => reviewState(row) === state).length : "—"}</span>
    </button>)}</div>
    {error && <div role="alert" className="xj-review-error">{t("loadFailed")} <button className="xj-lib-btn" type="button" onClick={() => reload((n) => n + 1)}><RefreshCw size={14}/>{t("retry")}</button></div>}
    {!rows && !error && <p role="status" className="xj-review-empty">{t("loading")}</p>}
    {props.manage && rows && <div className="xj-review-selection">
      <div className="xj-review-select-scope">
        <label className="xj-asset-page-select"><input type="checkbox" checked={pageSelected}
          ref={(node) => { if (node) node.indeterminate = selectedOnPage > 0 && !pageSelected; }} disabled={disabled || !pageAssets.length}
          onChange={() => selectAssets(pageAssets, !pageSelected)}/>{t("selectAssetsPage")}</label>
        {selectedOnPage > 0 && <button type="button" className="xj-lib-textbtn" disabled={disabled} onClick={() => selectAssets(pageAssets, false)}>{t("clearPage")}</button>}
        {matchingAssets.length > pageAssets.length && <button type="button" className="xj-lib-textbtn" disabled={disabled || allSelected}
          onClick={() => selectAssets(matchingAssets, true)}>{t("selectAllAssets", { count: matchingAssets.length })}</button>}
        {selectedAssets.length > 0 && <button type="button" className="xj-lib-textbtn" disabled={disabled} onClick={props.onClearAssets}>{t("clear")}</button>}
      </div>
      <div className="xj-review-selection-summary" aria-live="polite"><strong>{t("selectedAssets", { count: selectedAssets.length })}</strong>
        <span>{t("selectedPages", { page: selectedOnPage, other: selectedAssets.length - selectedOnPage - selectedOutside })}</span>
        {selectedOutside > 0 && <span>{t("selectedOutside", { count: selectedOutside })}</span>}
        <span>{t("selectedCandidates", { count: selected.length })}</span>
      </div>
      <div className="xj-review-actions">
        <button type="button" className="xj-lib-btn" disabled={disabled || !selectedAssets.length} onClick={() => props.onRights(selectedAssets.map((row) => row.asset))}>{t("batchRights")}</button>
        {scope.projectId && <button type="button" className="xj-lib-btn" disabled={disabled || !selectedAssets.length} onClick={() => props.onBatchProduce(selectedAssets.map((row) => row.asset))}>{t("batchProduction", { count: selectedAssets.length })}</button>}
        {!scope.projectId && props.ownerLibrary && !disabled && <a className="xj-lib-btn" href={props.ownerLibrary}>{productionText("openOwnerAssets")}</a>}
        <button type="button" className="xj-lib-primary" disabled={disabled || !selected.length} onClick={() => void adopt(selected)}>
          {saving ? t("saving", saving) : t("useMany", { count: selected.length })}
        </button>
      </div>
      <div className="xj-review-selection-help"><p>{t("selectionRules")}</p><p>{t("candidateChoiceHint")}</p>
        {!scope.projectId && selectedAssets.length > 0 && <p>{productionText("projectProductionHint")}</p>}
      </div>
      {selectedAssets.some(row => reviewPhases(row.asset).some(phase =>
        browse.choices[choiceKey(row.asset.id, phase)] && !phaseChoice(row, phase, browse.choices)
      )) && <p role="status">{t("staleSelection")}</p>}
    </div>}
    {report && <p className="xj-review-report" role="status">{t("result", report)}</p>}
    {rows && paging("top")}
    {rows && !filtered.length && <p className="xj-review-empty">{t(browse.filter === "all" ? "emptyAll" : "empty", { state: t(browse.filter) })}</p>}
    <div className="xj-review-grid">{visible.map((row) => {
      const { asset, progress } = row;
      const candidates = reviewCandidates(row).filter((candidate) => !candidate.used);
      const phases = reviewPhases(asset);
      const projectId = asset.projectId ?? scope.projectId;
      const status = reviewState(row);
      const blocked = disabled || !editable(row);
      const artworkButton = (phase: ReviewPhase) => {
        if (!scope.projectId || !manageable(asset)) return null;
        const hasImage = currentImage(asset, phase) || candidates.some(candidate => candidate.phase === phase);
        const working = progress?.order?.state === "active" || imageWorking.has(progress?.[phase]?.state ?? "");
        return <button type="button" className="xj-lib-btn" data-library-asset={asset.id} data-library-artwork={phase}
          disabled={disabled || working} onClick={event => openAsset(asset, event.currentTarget, phase)}>{t(hasImage ? "makeAnother" : "makeArtwork", { kind: t(phase) })}</button>;
      };
      const preview = (id: string, alt: string) => projectId && <div className="xj-review-preview"><ReferencePreview key={id} compact workspaceId={scope.workspaceId} projectId={projectId}
        source={`/api/v1/generation-assets/${encodeURIComponent(id)}/content?projectId=${encodeURIComponent(projectId)}`} alt={alt} className="xj-review-image"/></div>;
      const stages = phases.flatMap(phase => progress?.[phase] ?? []);
      const failedStep = status === "attention" ? failedReviewStep(row) : undefined;
      const failedImage = failedStep && failedStep !== "profile" ? progress?.[failedStep] : undefined;
      const keptImage = failedStep && failedStep !== "profile" ? currentImage(asset, failedStep) : undefined;
      const task = failedStep ? (failedImage && failedImage.state !== "succeeded" ? failedImage.taskId : undefined)
        : (candidates[0]?.phase ? progress?.[candidates[0].phase]?.taskId : undefined) ??
        stages.find(stage => stage.state !== "succeeded")?.taskId ?? stages.at(-1)?.taskId;
      const params = new URLSearchParams({ ...(task ? { taskId: task } : {}), ...(scope.episodeId ? { episodeId: scope.episodeId } : {}) });
      const hint = asset.jointSpeech ? "joint" : asset.type === "voice" ? "voice" : row.unavailable ? "unavailable" :
        stages.some((stage) => stage.hasOutput && !stage.outputId) ? "imagePermission" :
        status === "working" ? "waiting" : failedStep ? (keptImage?.versionNo != null ? "failedWithCurrent" : "failed") : status === "unmade" ? "unmadeHint" : "noNew";
      return <article key={asset.id} className="xj-review-card" aria-label={asset.name} data-selected={selectedIds.has(asset.id)}>
        <header><div className="xj-review-card-identity">
          {manageable(asset) && <label className="xj-asset-card-select"><input type="checkbox" aria-label={t("selectAsset", { name: asset.name })}
            checked={selectedIds.has(asset.id)} disabled={disabled} onChange={() => selectAssets([row], !selectedIds.has(asset.id))}/></label>}
          <div><small className="xj-review-kind">{libraryText(asset.type)}</small><h4>{asset.name}</h4></div>
        </div><span className={`xj-review-status is-${status}`}>{t(status)}</span></header>
        {asset.description && <p className="xj-review-description" title={asset.description}>{asset.description}</p>}
        {phases.map(phase => {
          const current = currentImage(asset, phase);
          const choice = phaseChoice(row, phase, browse.choices);
          const options = candidates.filter(candidate => candidate.phase === phase);
          return <section key={phase} className="xj-review-slot" aria-label={t(phase)}>
            <div className="xj-review-current">
              <div><strong>{t(phase)}</strong><small>{current ? t("currentVersion", { version: current.versionNo ?? "—" }) : t("none")}</small>
                {phases.length > 1 && artworkButton(phase)}</div>
              {current ? preview(current.generatedAssetId, asset.name + " · " + t(phase)) : <Image size={20} aria-hidden="true"/>}
            </div>
            {!!options.length && <div className="xj-review-candidates">{options.map((candidate, index) => {
              const label = { name: asset.name, phase: t(phase), number: index + 1 };
              return <div key={candidate.id} className="xj-review-candidate" data-selected={choice?.id === candidate.id}>
                <div className="xj-review-caption"><strong>{t("candidate", label)}</strong></div>
                {preview(candidate.id, t("candidate", label))}
                {candidate.earlier && <p className="xj-review-warning">{t("earlier")}</p>}
                {props.manage && <div className="xj-review-candidate-actions">
                  <button type="button" className="xj-lib-btn" aria-pressed={choice?.id === candidate.id}
                    aria-label={t("chooseLabel", label)} disabled={blocked} onClick={() => choose(row, phase, candidate.id)}>
                    {choice?.id === candidate.id && <Check size={14}/>} {t(choice?.id === candidate.id ? "chosen" : "choose")}
                  </button>
                  <button type="button" className="xj-lib-primary" aria-label={t("useLabel", label)} disabled={blocked} onClick={() => {
                    const pick = choice?.id === candidate.id ? choice : { id: candidate.id, version: asset.version, key: crypto.randomUUID() };
                    void adopt([{ row, phase, choice: pick }]);
                  }}>{t("use")}</button>
                </div>}
              </div>;
            })}</div>}
          </section>;
        })}
        {!candidates.length && <p className="xj-review-hint">{t(hint, {
          step: failedStep === "profile" ? productionText("profileData") : failedStep ? t(failedStep) : "",
          version: keptImage?.versionNo,
        })}</p>}
        {progress?.order?.state === "active" && candidates.length > 0 && <p className="xj-review-hint">{t("waiting")}</p>}
        {!manageable(asset) && props.manage && <p className="xj-review-hint">{t("owner")}</p>}
        {messages[asset.id] && <p className={messages[asset.id] === "saved" ? "xj-review-success" : "xj-review-warning"} role="status">{t(messages[asset.id])}</p>}
        <footer><button type="button" data-library-asset={asset.id} className="xj-lib-textbtn" disabled={disabled} onClick={event => openAsset(asset, event.currentTarget)}>{t("record")}</button>
          {task && projectId && <a href={`/app/workspaces/${encodeURIComponent(scope.workspaceId)}/projects/${encodeURIComponent(projectId)}/tasks?${params}`} aria-disabled={Boolean(saving)} onClick={(event) => { if (saving) event.preventDefault(); }}>{t("task")}</a>}
          {phases.length === 1 && artworkButton(phases[0])}
        </footer>
      </article>;
    })}</div>
    {rows && paging("bottom")}
  </section>;
}
