import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useAssetEditorTranslation } from "./editor-i18n";
import {
  BookOpen,
  Boxes,
  ChevronRight,
  CircleHelp,
  Clapperboard,
  MapPin,
  Mic,
  Search,
  ShieldCheck,
  Shirt,
  SlidersHorizontal,
  UserRound,
} from "lucide-react";
import { AssetListPagination, ASSET_PAGE_SIZES, DEFAULT_ASSET_PAGE_SIZE } from "./AssetListPagination";
import { useAssetLibrarySelection } from "./useAssetLibrarySelection";
import { useAssetLibraryTranslation } from "./asset-library-i18n";
import type { AssetItem, AssetListQuery, AssetsStoryboardPort, AssetType, BatchReceipt, RightsStatus, WorkspaceProjectScope } from "./contracts";
import { AdoptedAssetThumbnail } from "./AdoptedAssetThumbnail";
import { AssetLibraryShotList } from "./AssetLibraryShotList";
import { EpisodeImagePlan } from "./EpisodeImagePlan";
import { BatchResultPanel } from "./ui";
import { AssetBatchDialog } from "./AssetBatchDialog";
import { ArtDirectionSummary, DirectionPicker, useArtDirection } from "./ArtDirection";
import { AssetProductionStatus, usePageProduction } from "./AssetProduction";
import { AssetImageReview, resetImageReviewBrowse } from "./AssetImageReview";
import type { ReviewPhase } from "./asset-review";
import { useAssetReviewText } from "./asset-review-i18n";
import { useProductionText } from "./production-i18n";
import { activeAssetArtwork } from "./asset-artwork";
import "./asset-library.css";
import "./asset-production.css";

export const LIBRARY_PAGE_SIZE = DEFAULT_ASSET_PAGE_SIZE;
const pageSizes = ASSET_PAGE_SIZES;
export const assetKinds = { character: UserRound, scene: MapPin, prop: Boxes, costume: Shirt, voice: Mic };
const states: readonly RightsStatus[] = ["missing", "pending", "verified", "expired", "blocked"];
export const rightsAction = {
  missing: "register",
  pending: "review",
  verified: "view",
  expired: "renew",
  blocked: "replace",
} as const;
type BrowseState = { query: AssetListQuery; offset: number; pageSize?: number; focusAsset?: string; scrollTop?: number; focusShots?: boolean };
type LibraryView = "review" | "records" | "needs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function recallLibrary(key: string): BrowseState {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (
      isRecord(saved) &&
      typeof saved.offset === "number" &&
      Number.isSafeInteger(saved.offset) &&
      saved.offset >= 0 &&
      saved.offset <= 2147483647 &&
      saved.offset % (pageSizes.includes(Number(saved.pageSize)) ? Number(saved.pageSize) : LIBRARY_PAGE_SIZE) === 0 &&
      isRecord(saved.query)
    ) {
      const { search, assetType, rightsStatus } = saved.query;
      return {
        offset: saved.offset,
        pageSize: pageSizes.includes(Number(saved.pageSize)) ? Number(saved.pageSize) : LIBRARY_PAGE_SIZE,
        query: {
          search: typeof search === "string" ? search : undefined,
          assetType:
            typeof assetType === "string" && Object.hasOwn(assetKinds, assetType)
              ? (assetType as AssetType)
              : undefined,
          rightsStatus: states.find((state) => state === rightsStatus),
        },
        scrollTop: typeof saved.scrollTop === "number" && Number.isFinite(saved.scrollTop) && saved.scrollTop >= 0 ? saved.scrollTop : undefined,
        focusShots: saved.focusShots === true,
        focusAsset: typeof saved.focusAsset === "string" ? saved.focusAsset : undefined,
      };
    }
  } catch {
    /* Browsing also works without session storage. */
  }
  return { query: {}, offset: 0 };
}
export function rememberLibrary(key: string, value: BrowseState) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Session storage is optional. */
  }
}

interface LibraryProps {
  scopeTitle: string;
  project: boolean;
  episode?: boolean;
  manage: boolean;
  ownerProject?: string;
  assets: readonly AssetItem[];
  total: number;
  offset: number;
  query: AssetListQuery;
  loading: boolean;
  busy: boolean;
  storageKey: string;
  onOpenShot?: (boardId: string, shotId: string, asset: AssetItem) => void;
  api: AssetsStoryboardPort;
  scope: WorkspaceProjectScope;
  actorId: string;
  onRefresh: () => void;
  onConfirm: (action: "confirmAssets" | "retryFailedItems", payload: Record<string, unknown>) => Promise<BatchReceipt | undefined>;
  manual?: ReactNode;
  pageSize: number;
  onApply: (query: AssetListQuery, offset: number, pageSize?: number) => void;
  onOpen: (asset: AssetItem, artwork?: ReviewPhase) => void;
  onRights: (asset: AssetItem) => void;
  onCast: (asset: AssetItem, version: string, choice: string) => void;
}

function EpisodeCasting({ asset, manage, onCast }: Pick<LibraryProps, "manage" | "onCast"> & { asset: AssetItem }) {
  const { t } = useProductionText();
  const casting = asset.metadata.episodeCasting;
  if (!isRecord(casting) || typeof casting.scriptVersionId !== "string") return null;
  const version = casting.scriptVersionId;
  const states = { new: "castNew", reused: "castReused", changed: "castChanged", ambiguous: "castAmbiguous", reviewed: "castReviewed" } as const;
  if (typeof casting.state !== "string" || !Object.hasOwn(states, casting.state)) return null;
  const label = t(states[casting.state as keyof typeof states]);
  if (casting.state !== "changed" && casting.state !== "ambiguous") return <small className="xj-casting-state">{label}</small>;
  const alternatives = Array.isArray(casting.alternatives) ? casting.alternatives.filter(isRecord) : [];
  return <details className="xj-episode-casting">
    <summary>{label} · {t("castReview")}</summary>
    {typeof casting.description === "string" && casting.description && <p><strong>{t("castContext")}</strong> {casting.description}</p>}
    {alternatives.map(choice => typeof choice.id === "string" && <div className="xj-casting-option" key={choice.id}>
      <p><strong>{t("castOther", { version: choice.version })}</strong> {typeof choice.description === "string" && choice.description}
        {typeof choice.createdAt === "string" && <small> · {new Date(choice.createdAt).toLocaleDateString()}</small>}</p>
      {manage && <button type="button" className="xj-lib-btn" onClick={() => onCast(asset, version, String(choice.id))}>{t("castChoose")}</button>}
    </div>)}
    {casting.state === "ambiguous" && !alternatives.length && <p>{t("castNoOther")}</p>}
    {manage && <button type="button" className="xj-lib-btn" onClick={() => onCast(asset, version, asset.id)}>{t("castKeep")}</button>}
  </details>;
}

function scrollContainer(element: HTMLElement | null) {
  for (let parent = element?.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return document.scrollingElement;
}

export function AssetLibrary(props: LibraryProps) {
  const { t } = useAssetLibraryTranslation();
  const { t: editor } = useAssetEditorTranslation();
  const { query, assets, offset, total, pageSize } = props;
  const { t: pt } = useProductionText();
  const { t: reviewText } = useAssetReviewText();
  const { t: episodeText } = useTranslation("episodeImages");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewFilterRevision, resetReviewFilter] = useState(0);
  const canPlan = Boolean(props.episode && props.onOpenShot
    && typeof props.api.readEpisodeImageNeeds === "function" && typeof props.api.getLibraryProduction === "function");
  const [view, setView] = useState<LibraryView>(() => {
    try {
      const saved = sessionStorage.getItem(props.storageKey + ":view");
      if (saved === "records" || (saved === "needs" && canPlan)) return saved;
    } catch { /* Storage is optional. */ }
    return props.api.getLibraryProduction ? "review" : "records";
  });
  const changeView = (next: LibraryView) => {
    if (reviewBusy || selecting) return;
    setView(next);
    try { sessionStorage.setItem(props.storageKey + ":view", next); } catch { /* Storage is optional. */ }
  };
  const art = useArtDirection(props.api, props.scope, props.project);
  const [editingStyle, setEditingStyle] = useState(false);
  const editStyle = props.manage && props.api.saveArtStyle && art.value ? () => setEditingStyle(true) : undefined;
  const [progressRevision, refreshProduction] = useState(0);
  const production = usePageProduction(props.api, props.scope, assets, progressRevision, props.onRefresh, view === "records");
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState(false);
  const selectionRequest = useRef<AbortController | null>(null);
  useEffect(() => () => selectionRequest.current?.abort(), []);
  const [search, setSearch] = useState(query.search ?? "");
  const { selected, setSelected, restoring, restoreFailed } = useAssetLibrarySelection(props.api, props.scope, query, props.storageKey + ":selected-assets");
  const selectedOwner = selected[0]?.projectId;
  const ownerLibrary = !props.project && selectedOwner && selected.every((asset) => asset.projectId === selectedOwner)
    ? `/app/workspaces/${encodeURIComponent(props.scope.workspaceId)}/projects/${encodeURIComponent(selectedOwner)}/assets`
    : undefined;
  const [mode, setMode] = useState<"rights" | "production">();
  const [referenceBatch, setReferenceBatch] = useState(false);
  const [batchAssets, setBatchAssets] = useState<readonly AssetItem[]>([]);
  const openBatch = (next: "rights" | "production", items: readonly AssetItem[] = selected, referencesOnly = false) => {
    setBatchAssets(items); setMode(next); setReferenceBatch(referencesOnly);
  };
  const [report, setReport] = useState<{ receipt: BatchReceipt; assets: readonly AssetItem[] }>();
  const pending = selected.filter((asset) => asset.rightsStatus === "pending");
  const projectConfirmation = props.project && pending.length > 0 && pending.length === selected.length && pending.length <= 100;
  const manageable = (asset: AssetItem) => props.manage && Boolean(props.ownerProject || asset.projectId)
    && (!props.ownerProject || !asset.projectId || props.ownerProject === asset.projectId);
  const page = assets.filter(manageable);
  const selectedIds = new Set(selected.map((asset) => asset.id));
  const pageSelected = page.length > 0 && page.every((asset) => selectedIds.has(asset.id));
  const selectedOnPage = page.filter((asset) => selectedIds.has(asset.id)).length;
  const changeSelection = (items: readonly AssetItem[], add: boolean) => {
    const ids = new Set(items.map((asset) => asset.id));
    setSelected((previous) => add
      ? [...previous.filter((asset) => !ids.has(asset.id)), ...items]
      : previous.filter((asset) => !ids.has(asset.id)));
  };
  function resetSelection() {
    selectionRequest.current?.abort();
    setSelecting(false); setSelectionError(false); setSelected([]); setReport(undefined);
  }
  async function selectMatches() {
    selectionRequest.current?.abort();
    const controller = new AbortController();
    selectionRequest.current = controller;
    setSelecting(true); setSelectionError(false);
    try {
      const found = new Map<string, AssetItem>();
      const tokens = new Set<string>();
      let token: string | undefined;
      let fetched = 0;
      do {
        const result = await props.api.listAssets(props.scope,{...query,pageSize: 200,pageToken: token},controller.signal);
        if (controller.signal.aborted) return;
        for (const asset of result.items) if (manageable(asset)) found.set(asset.id,asset);
        fetched += result.items.length;
        token = result.nextToken || undefined;
        if (result.total !== undefined && result.total !== total || token && tokens.has(token)) throw new Error("list changed");
        if (token) tokens.add(token);
      } while (token);
      if (fetched !== total) throw new Error("list changed");
      setSelected([...found.values()]);
    } catch { if (!controller.signal.aborted) setSelectionError(true); }
    finally { if (!controller.signal.aborted) setSelecting(false); }
  }
  const results = useRef<HTMLElement>(null);
  const [restore] = useState(() => recallLibrary(props.storageKey));
  const [shotAsset, setShotAsset] = useState<AssetItem>();
  const rememberRow = (asset: AssetItem, focusShots: boolean) => {
    rememberLibrary(props.storageKey, { query, offset, pageSize, focusAsset: asset.id, focusShots,
      scrollTop: scrollContainer(results.current)?.scrollTop });
  };
  const openEditor = (asset: AssetItem, artwork?: ReviewPhase) => { rememberRow(asset, false); props.onOpen(asset, artwork); };
  const focused = useRef(false);
  const scrollOnLoad = useRef(false);
  useLayoutEffect(() => {
    if (props.loading) return;
    if (scrollOnLoad.current) {
      scrollOnLoad.current = false;
      results.current?.scrollIntoView?.({ block: "start" });
      results.current?.focus({ preventScroll: true });
    } else if (!focused.current && restore.focusAsset && assets.length) {
      const row = Array.from(
        results.current?.querySelectorAll<HTMLButtonElement>(restore.focusShots ? "[data-library-shots]" : "[data-library-asset]") ?? [],
      ).find((element) => (element.dataset.libraryShots ?? element.dataset.libraryAsset) === restore.focusAsset);
      row?.focus({ preventScroll: true });
      const pane = scrollContainer(row ?? null);
      if (row && pane && restore.scrollTop !== undefined) pane.scrollTop = restore.scrollTop;
      row?.scrollIntoView?.({ block: "nearest" });
    }
    focused.current = true;
  }, [props.loading, restore, assets]);
  const filtered = Boolean(query.search || query.assetType || query.rightsStatus);
  function applyFilters(nextQuery: AssetListQuery) {
    resetSelection();
    resetImageReviewBrowse(props.storageKey + ":review:" + JSON.stringify(nextQuery));
    resetReviewFilter((revision) => revision + 1);
    props.onApply(nextQuery, 0);
  }
  function filter(changes: Partial<AssetListQuery>) {
    applyFilters({ ...query, search: search.trim() || undefined, ...changes });
  }
  async function confirm(items: readonly AssetItem[], previousOperationId?: string) {
    const records = Object.fromEntries(items.filter((asset) => asset.rights?.id)
      .map((asset) => [asset.id, { version: asset.version, rightsId: asset.rights!.id }]));
    const receipt = await props.onConfirm(previousOperationId ? "retryFailedItems" : "confirmAssets", {
      itemIds: items.map((asset) => asset.id),
      ...(Object.keys(records).length ? { records } : {}),
      ...(previousOperationId ? { previousOperationId } : {}),
    });
    if (!receipt) return;
    const names = new Map(items.map((asset) => [asset.id, asset.name]));
    const succeeded = new Set(receipt.items.filter((item) => item.status === "succeeded").map((item) => item.id));
    setSelected((current) => current.filter((asset) => !succeeded.has(asset.id)));
    setReport({ assets: items, receipt: { ...receipt, items: receipt.items.map((item) => ({
      ...item, name: item.name ?? names.get(item.id) ?? t("assetLabel"),
      message: item.message && /^[A-Z_]+$/.test(item.message)
        ? t(["RIGHTS_SELECTION_CHANGED", "VERSION_CONFLICT"].includes(item.message) ? "conflict" : "proofError") : item.message,
    })) } });
  }
  const paging = (position: "top" | "bottom") => <AssetListPagination position={position} total={total} pageSize={pageSize} offset={offset}
    disabled={props.busy || props.loading} onPageSize={(size) => {
      scrollOnLoad.current = true;
      props.onApply(query, Math.floor(offset / size) * size, size);
    }} onOffsetChange={(value) => {
      scrollOnLoad.current = true;
      props.onApply(query, value);
    }}/>;
  return (
    <div className="xj-asset-library">
      {props.project && props.api.readArtStyle && <ArtDirectionSummary value={art.value} failed={art.failed} edit={editStyle} reload={art.reload}/>}
      {view === "records" && <details className="xj-lib-guide">
        <summary>
          <CircleHelp size={17} aria-hidden="true" />
          {t("help")}
          <ChevronRight size={16} aria-hidden="true" />
        </summary>
        <p>{t("helpBody")}</p>
        <p>{t("helpAction")}</p>
      </details>}
      {view === "records" && props.manual}
      <section
        ref={results}
        tabIndex={-1}
        className="xj-lib-results"
        aria-label={props.scopeTitle}
        aria-busy={props.loading}
      >
        <div className="xj-lib-heading">
          <div>
            <h2>{props.scopeTitle}</h2>
            <p>{t(props.episode ? "episodeTip" : props.project ? "scopeTip" : "globalTip")}</p>
          </div>
          <span role="status" className="xj-lib-count">
            {props.loading ? t("loading") : t("count", { count: total })}
          </span>
        </div>
        {props.api.getLibraryProduction && <div className="xj-library-views" role="group" aria-label={reviewText("views")}>
          {(["review", "records"] as const).map((item) => <button type="button" key={item} aria-pressed={view === item}
            disabled={reviewBusy || props.busy || selecting} onClick={() => changeView(item)}>{reviewText(item)}</button>)}
          {canPlan && <button type="button" aria-pressed={view === "needs"} disabled={reviewBusy || props.busy || selecting}
            onClick={() => changeView("needs")}>{episodeText("tab")}</button>}
        </div>}
        <fieldset disabled={reviewBusy}>
        <form
          className="xj-lib-filters"
          onSubmit={(event) => {
            event.preventDefault();
            filter({});
          }}
        >
          <label className="xj-lib-search">
            <Search size={16} aria-hidden="true" />
            <span className="sr-only">{t("search")}</span>
            <input
              type="search"
              placeholder={t("placeholder")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label>
            <span className="sr-only">{t("type")}</span>
            <select
              aria-label={t("type")}
              value={query.assetType ?? ""}
              onChange={(event) => filter({ assetType: (event.target.value as AssetType) || undefined })}
            >
              <option value="">{t("allTypes")}</option>
              {(Object.keys(assetKinds) as AssetType[]).map((kind) => (
                <option value={kind} key={kind}>
                  {t(kind)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="sr-only">{t("status")}</span>
            <select
              aria-label={t("status")}
              value={query.rightsStatus ?? ""}
              onChange={(event) =>
                filter({ rightsStatus: (event.target.value as RightsStatus) || undefined })
              }
            >
              <option value="">{t("allRights")}</option>
              {states.map((state) => (
                <option value={state} key={state}>
                  {t(state)}
                </option>
              ))}
            </select>
          </label>
          <button className="xj-lib-btn" type="submit">
            {t("apply")}
          </button>
          {filtered ? (
            <button
              type="button"
              className="xj-lib-textbtn"
              onClick={() => {
                setSearch("");
                applyFilters({});
              }}
            >
              {t("clear")}
            </button>
          ) : null}
        </form>
        </fieldset>
        {restoring && <p role="status" className="xj-lib-note">{reviewText("restoringSelection")}</p>}
        {restoreFailed && <p role="alert" className="xj-lib-note">{reviewText("selectionRestoreFailed")}</p>}
        {view === "needs" && canPlan && <EpisodeImagePlan key={props.storageKey + ":" + JSON.stringify(query)} api={props.api} scope={props.scope} query={query}
          storageKey={props.storageKey + ":needs:" + JSON.stringify(query)} onRefresh={props.onRefresh}
          manage={props.manage} busy={props.busy} refresh={progressRevision} pageSize={pageSize}
          onPageSize={size => props.onApply(query, Math.floor(offset / size) * size, size)} onOpen={openEditor}
          onOpenShot={(boardId, shotId, asset) => { rememberRow(asset, false); props.onOpenShot?.(boardId, shotId, asset); }}
          onReview={asset => { setSearch(asset.name); filter({ search: asset.name, assetType: asset.type }); changeView("review"); }}
          onBatchProduce={items => openBatch("production", items, true)}/>}
        {view === "review" && <AssetImageReview key={JSON.stringify(query) + ":" + reviewFilterRevision} api={props.api} scope={props.scope} query={query}
          storageKey={props.storageKey + ":review:" + JSON.stringify(query)} manage={props.manage} busy={props.busy}
          refresh={progressRevision} onRefresh={props.onRefresh} onBusy={setReviewBusy} onOpen={openEditor}
          pageSize={pageSize} onPageSize={(size) => props.onApply(query, Math.floor(offset / size) * size, size)}
          selectedAssets={selected} onSelectAssets={changeSelection} onClearAssets={() => setSelected([])} ownerLibrary={ownerLibrary}
          onRights={(items) => openBatch("rights", items)} onBatchProduce={(items) => openBatch("production", items)} />}
        {view === "records" && <>
        {!props.manage ? <p className="xj-lib-note">{t("readOnly")}</p> : null}
        {props.manage && (page.length > 0 || selected.length > 0) ? (
          <div className="xj-lib-selection">
            <label className="xj-batch-select">
              <input type="checkbox" aria-label={t("pageSelect")} checked={pageSelected}
                ref={(node) => { if (node) node.indeterminate = !pageSelected && page.some((item) => selectedIds.has(item.id)); }}
                disabled={props.busy || props.loading || selecting || !page.length} onChange={() => changeSelection(page, !pageSelected)} />
              {t("pageSelect")}
            </label>
            {total > page.length && <button type="button" className="xj-lib-textbtn" disabled={props.busy || props.loading || selecting || selected.length === total}
              onClick={() => void selectMatches()}>{pt(selecting ? "collect" : "all",{count: total})}</button>}
            <span aria-live="polite">{t("selected", { count: selected.length })}</span>
            {selected.length > 0 && <span className="xj-selection-pages">{reviewText("selectedPages", { page: selectedOnPage, other: selected.length - selectedOnPage })}</span>}
            {selectedOnPage > 0 && <button type="button" className="xj-lib-textbtn" disabled={props.busy || props.loading || selecting} onClick={() => changeSelection(page, false)}>{reviewText("clearPage")}</button>}
            {selected.length > 0 && <button type="button" className="xj-lib-textbtn" disabled={props.busy || props.loading} onClick={resetSelection}>{t("clearSelection")}</button>}
            <div className="xj-batch-buttons">
              <button type="button" className="xj-lib-btn" disabled={!selected.length || selecting || props.busy || props.loading}
                onClick={() => openBatch("rights")}>{pt("license")}</button>
              {projectConfirmation && <button type="button" className="xj-lib-btn" disabled={selecting || props.busy || props.loading}
                onClick={() => void confirm(pending)}>{t("bulk")}</button>}
              {props.project && <button type="button" className="xj-lib-primary" disabled={!selected.length || selecting || props.busy || props.loading}
                onClick={() => openBatch("production")}>{pt("produce")}</button>}
              {ownerLibrary && !props.busy && !props.loading && <a className="xj-lib-btn" href={ownerLibrary}>{pt("openOwnerAssets")}</a>}
            </div>
            {projectConfirmation && <p className="xj-lib-note">{t("bulkHint", { count: pending.length })}</p>}
            {!props.project && selected.length > 0 && <p className="xj-lib-note">{pt("projectProductionHint")}</p>}
            <p className="xj-lib-note">{reviewText("selectionRules")}</p>
          </div>
        ) : null}
        {selectionError && <p role="alert" className="xj-lib-note">{pt("collectionError")}</p>}
        {report && <BatchResultPanel hideOperationId receipt={report.receipt} busy={props.busy}
          onRetry={(ids) => void confirm(report.assets.filter((asset) => ids.includes(asset.id)), report.receipt.operationId)} />}
        {paging("top")}
        {assets.length ? (
          <ul className="xj-lib-list">
            {assets.map((asset) => {
              const Icon = assetKinds[asset.type];
              const adopted = activeAssetArtwork(asset, "image_generation");
              const mediaProject = asset.projectId ?? props.scope.projectId;
              const adoptedLabel = adopted && t("adoptedVisual", { version: adopted.versionNo ?? asset.version });
              const places = asset.metadata.sourceSceneIds;
              const paragraphs = asset.metadata.sourceParagraphIds;
              const sourceCount = (ids: unknown[]) =>
                new Set(ids.filter((id) => typeof id === "string" && id.trim())).size;
              let description = asset.description?.trim();
              if (!description && Array.isArray(places) && sourceCount(places))
                description = t("inScenes", { count: sourceCount(places) });
              if (!description && Array.isArray(paragraphs) && sourceCount(paragraphs))
                description = t("inParagraphs", { count: sourceCount(paragraphs) });
              const own = !props.ownerProject || !asset.projectId || props.ownerProject === asset.projectId;
              const manage = props.manage && own;
              return (
                <li key={asset.id} className="xj-lib-row">
                  {adopted?.generatedAssetId && mediaProject ? <AdoptedAssetThumbnail key={adopted.generatedAssetId} imageId={adopted.generatedAssetId}
                    workspaceId={props.scope.workspaceId} projectId={mediaProject} name={asset.name + " · " + adoptedLabel}
                    onInspect={() => rememberRow(asset, false)} /> :
                    <div className={"xj-lib-art xj-lib-" + asset.type}><Icon size={23} strokeWidth={1.6} aria-hidden="true" /></div>}
                  <div className="xj-lib-identity">
                    <div className="xj-lib-name">
                      <span>{t(asset.type)}</span>
                      <button
                        data-library-asset={asset.id}
                        type="button"
                        disabled={props.loading}
                        onClick={() => openEditor(asset)}
                      >
                        {asset.name}
                      </button>
                    </div>
                    {adoptedLabel && <small className="xj-lib-version">{adoptedLabel}</small>}
                    <p title={description}>{description || t("noDescription")}</p>
                    {props.episode && <EpisodeCasting asset={asset} manage={manage && !props.loading && !props.busy} onCast={props.onCast} />}
                    <AssetProductionStatus asset={asset} progress={production?.data?.[asset.id]} known={Boolean(production?.data)} failed={production?.error}
                      scope={props.scope}/>
                  </div>
                  {props.episode && props.onOpenShot && asset.referenceCount > 0 ? <button
                    type="button" className="xj-lib-shots xj-lib-shot-link" data-library-shots={asset.id} aria-haspopup="dialog"
                    aria-label={t("openShotList", { name: asset.name, count: asset.referenceCount })}
                    disabled={props.loading || props.busy} onClick={() => { rememberRow(asset, true); setShotAsset(asset); }}>
                    <Clapperboard size={14} aria-hidden="true" />{t("shots", { count: asset.referenceCount })}<ChevronRight size={13} aria-hidden="true" />
                  </button> : <span className="xj-lib-shots">
                    <Clapperboard size={14} aria-hidden="true" />
                    {asset.referenceCount ? t("shots", { count: asset.referenceCount }) : t("unused")}
                  </span>}
                  <div className="xj-lib-permission">
                    <span className={"xj-lib-state is-" + asset.rightsStatus}>{t(asset.rightsStatus)}</span>
                    <button
                      type="button"
                      className="xj-lib-textbtn"
                      disabled={props.loading || props.busy}
                      onClick={() => props.onRights(asset)}
                    >
                      {t(manage ? rightsAction[asset.rightsStatus] : "view")}
                      <ChevronRight size={13} aria-hidden="true" />
                    </button>
                  </div>
                  <div className="xj-lib-commands">
                    <button
                      type="button"
                      className="xj-lib-btn"
                      disabled={props.loading || props.busy}
                      onClick={() => openEditor(asset)}
                    >
                      {editor(asset.type + "Title")}
                    </button>
                    {manageable(asset) ? (
                      <input
                        type="checkbox"
                        aria-label={t("choose", { name: asset.name })}
                        disabled={props.loading || props.busy || selecting}
                        checked={selectedIds.has(asset.id)}
                        onChange={() => changeSelection([asset], !selectedIds.has(asset.id))}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : props.loading ? (
          <p className="xj-lib-empty">{t("loading")}</p>
        ) : (
          <div className="xj-lib-empty">
            {filtered ? <SlidersHorizontal aria-hidden="true" /> : <BookOpen aria-hidden="true" />}
            <h3>{t(filtered ? "noMatch" : "none")}</h3>
            <p>{t(filtered ? "noMatchHint" : props.project ? "noneProject" : "noneWorkspace")}</p>
          </div>
        )}
        {paging("bottom")}
        </>}
      </section>
      {shotAsset && props.onOpenShot && <AssetLibraryShotList key={shotAsset.id} api={props.api} scope={props.scope}
        scopeTitle={props.scopeTitle} asset={shotAsset} onClose={() => setShotAsset(undefined)}
        onOpen={(boardId, shotId, asset) => {
          rememberRow(asset, true); setShotAsset(undefined); props.onOpenShot?.(boardId, shotId, asset);
        }} />}
      {mode && <AssetBatchDialog key={mode} tab={mode} style={art.value} onEditStyle={editStyle} onReloadStyle={art.reload} assets={batchAssets} scope={props.scope} api={props.api} referenceBatch={referenceBatch}
        onQueued={() => {refreshProduction((n) => n+1); props.onRefresh();}}
        onClose={(updated) => {
          setMode(undefined);
          if (updated.length) {
            const byId = new Map(updated.map((asset) => [asset.id, asset]));
            setSelected((items) => items.map((asset) => byId.get(asset.id) ?? asset));
            refreshProduction((n) => n + 1);
            props.onRefresh();
          }
        }} />}
      {editingStyle && art.value && <DirectionPicker api={props.api} scope={props.scope} value={art.value} onSave={art.setValue} onClose={()=>setEditingStyle(false)} />}
    </div>
  );
}

export function RightsSummary({
  asset,
  onOpen,
  disabled,
  editable,
}: {
  asset: AssetItem;
  editable: boolean;
  onOpen: () => void;
  disabled: boolean;
}) {
  const { t } = useAssetLibraryTranslation();
  return (
    <section className="xj-lib-summary">
      <h2>
        <ShieldCheck size={19} aria-hidden="true" />
        {t("status")}
      </h2>
      <span className={"xj-lib-state is-" + asset.rightsStatus}>{t(asset.rightsStatus)}</span>
      <p>{t((asset.rightsStatus + "Help") as "missingHelp")}</p>
      <button type="button" className="xj-lib-btn" onClick={onOpen} disabled={disabled}>
        {t(editable ? rightsAction[asset.rightsStatus] : "view")}
      </button>
      {disabled ? <p>{t("settingsFirst")}</p> : null}
    </section>
  );
}
