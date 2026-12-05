import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import i18n from "@/i18n";
import type { AssetItem, AssetListQuery, AssetsStoryboardPort, EpisodeImageNeed, EpisodeImageNeeds, WorkspaceProjectScope } from "./contracts";
import { AssetListPagination } from "./AssetListPagination";
import { EpisodeImageReuseDialog } from "./EpisodeImageReuseDialog";
import { useAssetLibraryTranslation } from "./asset-library-i18n";
import { currentImage, imageWorking, readReviewAssets, readReviewProgress, reviewCandidates, type ReviewRow } from "./asset-review";
import "./episode-image-plan.css";

const copy = {
  tab: ["本集补图", "Episode image needs", "Ảnh cần bổ sung"],
  title: ["先补这些镜头用得上的图", "Prepare images for the shots that need them", "Chuẩn bị ảnh cho các cảnh cần dùng"],
  basis: ["按本集分镜第 {{version}} 版检查。共 {{shots}} 镜，{{remaining}} 镜还没有采用画面。", "Checking episode storyboard V{{version}}. {{remaining}} of {{shots}} shots have no adopted visual.", "Kiểm tra bảng phân cảnh V{{version}}. {{remaining}} / {{shots}} cảnh chưa có hình ảnh được chọn."],
  loading: ["正在检查本集镜头的参考图…", "Checking episode reference images…", "Đang kiểm tra ảnh tham chiếu của tập…"],
  failed: ["清单读取失败。请重新检查后再制作。", "The list could not be loaded. Check again before producing images.", "Không tải được danh sách. Hãy kiểm tra lại trước khi tạo ảnh."],
  refresh: ["重新检查", "Check again", "Kiểm tra lại"],
  noBoard: ["本集还没有分镜。先完成分镜，再查看哪些素材需要补图。", "Create a storyboard for this episode to see which assets need images.", "Hãy tạo bảng phân cảnh của tập để xem tư liệu nào cần bổ sung ảnh."],
  covered: ["本集分镜均已采用画面。", "All storyboard shots in this episode have adopted visuals.", "Mọi cảnh trong tập đã có hình ảnh được chọn."],
  noLinks: ["未采用画面的镜头还没有关联角色、场景或道具。", "The remaining shots have no linked characters, locations or props.", "Các cảnh còn lại chưa liên kết nhân vật, bối cảnh hay đạo cụ."],
  noList: ["这个筛选下没有待处理的素材。", "There are no assets to handle in this view.", "Không có tư liệu cần xử lý trong bộ lọc này."],
  priority: ["优先补图", "Prepare first", "Nên bổ sung trước"],
  optional: ["可选补图", "Optional images", "Có thể bổ sung"],
  reuse: ["待核对复用", "Review possible reuse", "Kiểm tra ảnh có thể dùng lại"],
  review: ["等待采用", "Awaiting adoption", "Chờ chọn dùng"],
  working: ["制作中", "In production", "Đang tạo"],
  ready: ["可沿用", "Ready to reuse", "Có thể dùng lại"],
  attention: ["需核对", "Needs review", "Cần kiểm tra"],
  cast: ["本集有镜头要沿用角色造型。", "Remaining shots need a consistent character design.", "Các cảnh còn lại cần tạo hình nhân vật nhất quán."],
  location: ["本集有镜头要沿用场景布局。", "Remaining shots need a consistent location layout.", "Các cảnh còn lại cần bố cục bối cảnh nhất quán."],
  closeUp: ["本集有镜头需要看清这件素材的细节。", "A remaining close-up needs the asset’s detail to read.", "Một cảnh cận cần thấy rõ chi tiết của tư liệu."],
  recurring: ["多个未采用画面的镜头会用到这项素材。", "Several remaining shots link this asset.", "Nhiều cảnh chưa chọn hình ảnh có liên kết tư liệu này."],
  optionalHint: ["目前只在一个镜头使用。可先按文字制作草稿。", "Currently linked to one shot. It can be drafted from the description.", "Hiện chỉ liên kết một cảnh. Có thể tạo bản nháp từ mô tả."],
  readyHint: ["已有可用的参考图。", "A usable reference image is already available.", "Đã có ảnh tham chiếu dùng được."],
  reuseHint: ["已有同名或别名档案。确认是同一项素材后，可以沿用已有参考图。", "Existing profiles match the name or an alias. Confirm the identity to reuse an existing reference.", "Có hồ sơ trùng tên hoặc tên khác. Hãy xác nhận cùng một tư liệu để dùng lại ảnh."],
  reuseOpen: ["核对 {{count}} 张已有参考图", "Review {{count}} existing references", "Kiểm tra {{count}} ảnh tham chiếu có sẵn"],
  reuseTitle: ["为「{{name}}」核对已有参考图", "Review existing references for {{name}}", "Kiểm tra ảnh có sẵn cho {{name}}"],
  reuseScope: ["本集有 {{count}} 个尚未采用画面的镜头引用这份档案。", "{{count}} shots in this episode still need a visual and link this profile.", "{{count}} cảnh trong tập chưa chọn hình ảnh và đang liên kết hồ sơ này."],
  reuseArtwork: ["{{name}} · 参考图 V{{version}}", "{{name}} · Reference V{{version}}", "{{name}} · Ảnh tham chiếu V{{version}}"],
  sameName: ["同名档案", "Matching name", "Trùng tên"],
  alias: ["名称与已登记的别名匹配", "Matches a registered alias", "Khớp với tên khác đã đăng ký"],
  reuseHelp: ["确认后，这两份档案会关联为同一资产。项目里引用此档案的镜头，后续制作会优先沿用所选档案的参考图。", "Link these profiles only if they represent the same asset. Future production for shots linked to this profile will prefer the selected profile’s reference.", "Chỉ liên kết nếu hai hồ sơ là cùng một tư liệu. Khi tạo cảnh về sau, các cảnh dùng hồ sơ này sẽ ưu tiên ảnh của hồ sơ đã chọn."],
  reuseLink: ["关联档案并沿用", "Link and reuse the reference", "Liên kết và dùng lại ảnh"],
  independent: ["作为独立资产补图", "Create an independent reference", "Tạo ảnh cho tư liệu riêng"],
  reuseChanged: ["档案或参考图有变化，请重新检查后再关联。", "A profile or reference changed. Check again before linking.", "Hồ sơ hoặc ảnh đã đổi. Hãy kiểm tra lại trước khi liên kết."],
  reuseFailed: ["暂时无法确认是否保存成功，可以重试。", "The link could not be confirmed. Try again.", "Chưa xác nhận được liên kết. Hãy thử lại."],
  reuseSaved: ["已关联「{{name}}」和「{{source}}」。", "Linked {{name}} with {{source}}.", "Đã liên kết {{name}} với {{source}}."],
  showReady: ["查看可沿用素材", "See reusable assets", "Xem tư liệu có thể dùng lại"],
  reviewHint: ["已有候选图。选一张采用后再做分镜画面。", "Review the existing candidates and adopt one for the storyboard.", "Xem ảnh đề xuất và chọn một ảnh cho bảng phân cảnh."],
  workingHint: ["已在制作参考图。", "A reference image is already in production.", "Ảnh tham chiếu đang được tạo."],
  attentionHint: ["部分绑定版本、用图文件或制作状态需要核对。", "Check linked versions, image files or production status.", "Hãy kiểm tra phiên bản liên kết, tệp ảnh hoặc trạng thái tạo."],
  joint: ["共同发声请沿用成员角色的造型。", "For joint speech, reuse the individual character designs.", "Khi nói cùng nhau, hãy dùng lại tạo hình từng nhân vật."],
  unknown: ["关联素材", "Linked asset", "Tư liệu liên kết"],
  shots: ["查看 {{count}} 个关联镜头", "See {{count}} linked shots", "Xem {{count}} cảnh liên kết"],
  gap: ["缺参考图", "Missing reference", "Thiếu ảnh tham chiếu"],
  available: ["可用 V{{number}}", "V{{number}} available", "Có thể dùng V{{number}}"],
  source: ["沿用「{{name}}」", "Reused from {{name}}", "Dùng lại từ {{name}}"],
  permission: ["需核对使用权限", "Check image permissions", "Kiểm tra quyền dùng ảnh"],
  conflict: ["镜头绑定了不同版本", "Conflicting shot versions", "Xung đột phiên bản cảnh"],
  changed: ["用图版本已变化", "Reference version changed", "Phiên bản tham chiếu đã đổi"],
  unavailable: ["图片暂不可核对", "Image could not be verified", "Chưa xác minh được ảnh"],
  profile: ["查看资料", "Open profile", "Xem hồ sơ"],
  choose: ["去选图", "Review candidates", "Chọn ảnh"],
  select: ["选择「{{name}}」", "Select {{name}}", "Chọn {{name}}"],
  pickAll: ["选择全部 {{count}} 项", "Select all {{count}}", "Chọn tất cả {{count}} mục"],
  selected: ["已选 {{count}} 项", "{{count}} selected", "Đã chọn {{count}} mục"],
  clear: ["取消选择", "Clear selection", "Bỏ chọn"],
  batch: ["批量补参考图（{{count}}）", "Prepare references ({{count}})", "Bổ sung ảnh tham chiếu ({{count}})"],
  batchHint: ["提交前可核对所选资产、模型和费用。", "Review assets, the model and the cost before submitting.", "Kiểm tra tư liệu, mô hình và chi phí trước khi gửi."],
};
for (const [index, language] of ["zh", "en", "vi"].entries()) {
  i18n.addResourceBundle(language, "episodeImages", Object.fromEntries(
    Object.entries(copy).map(([key, translations]) => [key, translations[index]])
  ), true, false);
}

const states = ["reuse", "priority", "optional", "review", "working", "attention", "ready"] as const;
type PlanState = typeof states[number];
type PlanRow = { need: EpisodeImageNeed; record?: ReviewRow; state: PlanState };
type PlanBrowse = { state: PlanState; offset: number; assetId?: string; shotId?: string };

function readPlanBrowse(key: string): PlanBrowse | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null") as Partial<PlanBrowse> | null;
    if (!value || !states.some(state => state === value.state)
      || typeof value.offset !== "number" || !Number.isSafeInteger(value.offset) || value.offset < 0) return;
    return {
      state: value.state!,
      offset: value.offset,
      assetId: typeof value.assetId === "string" ? value.assetId : undefined,
      shotId: typeof value.shotId === "string" ? value.shotId : undefined,
    };
  } catch { /* Browsing still works without storage. */ }
}

function planState(need: EpisodeImageNeed, record?: ReviewRow): PlanState {
  if (record?.asset.jointSpeech) return "attention";
  if (!need.missing.length && !need.attention.length) return "ready";
  if (need.attention.length || need.ready.length || !record || record.unavailable) return "attention";
  const progress = record.progress;
  if (progress?.order?.state === "active" || imageWorking.has(progress?.reference?.state ?? "")) return "working";
  if (reviewCandidates(record).some(item => item.phase === "reference" && !item.used)) return "review";
  if (currentImage(record.asset, "reference") || ["checking", "waiting_stopped"].includes(progress?.reference?.state ?? "")) return "attention";
  if (need.reuseOptions?.length) return "reuse";
  return need.priority === "optional" ? "optional" : "priority";
}

export function EpisodeImagePlan({ api, scope, query, storageKey, refresh, manage, busy, pageSize, onPageSize, onRefresh, onOpen, onReview, onOpenShot, onBatchProduce }: {
  api: AssetsStoryboardPort; scope: WorkspaceProjectScope; query: AssetListQuery; refresh: number; manage: boolean; busy: boolean;
  storageKey: string; onRefresh: () => void;
  pageSize: number; onPageSize: (size: number) => void; onOpen: (asset: AssetItem, artwork?: "reference") => void; onReview: (asset: AssetItem) => void;
  onOpenShot?: (boardId: string, shotId: string, asset: AssetItem) => void; onBatchProduce: (assets: AssetItem[]) => void;
}) {
  const { t } = useTranslation("episodeImages");
  const { t: library } = useAssetLibraryTranslation();
  const [attempt, setAttempt] = useState(0);
  const [initialBrowse] = useState(() => readPlanBrowse(storageKey));
  const [browse, setBrowse] = useState(initialBrowse);
  const restored = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<{ key: string; plan?: EpisodeImageNeeds; rows?: PlanRow[] }>();
  const [reuseTarget, setReuseTarget] = useState<{ asset: AssetItem; need: EpisodeImageNeed }>();
  const [notice, setNotice] = useState<{ name: string; source: string }>();
  const { workspaceId, projectId, episodeId } = scope;
  const key = JSON.stringify([workspaceId, projectId, episodeId, refresh, attempt]);
  const current = loaded?.key === key ? loaded : undefined;
  useEffect(() => {
    if (!api.readEpisodeImageNeeds || !api.getLibraryProduction || !projectId || !episodeId) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const target = { workspaceId, projectId, episodeId };
    async function read() {
      try {
        const plan = await api.readEpisodeImageNeeds!(target, signal);
        const ids = new Set(plan.items.map(item => item.id));
        const refs = new Set(plan.items.filter(item => item.missing.length || item.attention.length).map(item => item.id));
        const assets = ids.size ? (await readReviewAssets(api, target, {}, signal)).filter(item => ids.has(item.id)) : [];
        const progress = new Map((await readReviewProgress(api, target, assets.filter(item => refs.has(item.id)), signal))
          .map(record => [record.asset.id, record]));
        const records = new Map(assets.map(asset => [asset.id, progress.get(asset.id) ?? { asset }]));
        const rows = plan.items.map(need => {
          const record = records.get(need.id);
          return { need, record, state: planState(need, record) };
        });
        if (!signal.aborted) setLoaded({ key, plan, rows });
      } catch {
        if (!signal.aborted) setLoaded({ key });
      }
    }
    void read();
    return () => controller.abort();
  }, [api, workspaceId, projectId, episodeId, key]);

  const plan = current?.plan;
  const rows = (current?.rows ?? []).filter(({ need, record }) =>
    (!query.assetType || need.type === query.assetType)
    && (!query.rightsStatus || record?.asset.rightsStatus === query.rightsStatus)
    && (!query.search || (record?.asset.name || need.name).toLocaleLowerCase().includes(query.search.toLocaleLowerCase()))
  );
  const state = browse?.state ?? (rows.some(row => row.state === "reuse") ? "reuse" : "priority");
  const offset = browse?.offset ?? 0;
  const visible = rows.filter(row => row.state === state)
    .sort((a, b) => b.need.missing.length - a.need.missing.length || (a.need.name || "").localeCompare(b.need.name));
  const editable = (asset?: AssetItem) => manage && asset?.projectId === projectId && Boolean(asset?.currentVersionId);
  const eligible = (row: PlanRow) => (row.state === "priority" || row.state === "optional") && editable(row.record?.asset);
  const targets = visible.filter(eligible);
  const selection = targets.filter(row => picked.includes(row.need.id));
  const page = Math.min(Math.floor(offset / pageSize) * pageSize, Math.max(0, Math.floor((visible.length - 1) / pageSize) * pageSize));
  useLayoutEffect(() => {
    if (!current?.rows || restored.current) return;
    restored.current = true;
    if (!initialBrowse?.assetId) return;
    const row = Array.from(panel.current?.querySelectorAll<HTMLElement>("[data-plan-asset]") ?? [])
      .find(element => element.dataset.planAsset === initialBrowse.assetId);
    if (initialBrowse.shotId) {
      const details = row?.querySelector("details");
      if (details) details.open = true;
    }
    const button = initialBrowse.shotId
      ? Array.from(row?.querySelectorAll<HTMLButtonElement>("[data-plan-shot]") ?? [])
        .find(element => element.dataset.planShot === initialBrowse.shotId)
      : row?.querySelector<HTMLButtonElement>("[data-plan-profile]");
    (button ?? row)?.focus({ preventScroll: true });
    (button ?? row)?.scrollIntoView?.({ block: "nearest" });
  }, [current, initialBrowse]);

  function remember(next: PlanBrowse) {
    setBrowse(next);
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Storage is optional. */ }
  }

  function chooseState(next: PlanState) {
    remember({ state: next, offset: 0 });
    setPicked([]);
  }

  const paging = (position: "top" | "bottom") => <AssetListPagination position={position} total={visible.length} offset={page}
    pageSize={pageSize} disabled={busy || !current} onOffsetChange={next => remember({ state, offset: next })} onPageSize={size => {
      remember({ state, offset: Math.floor(page / size) * size }); onPageSize(size);
    }}/>;
  return <section ref={panel} className="xj-image-review xj-episode-image-plan" aria-label={t("tab")}>
    <header className="xj-review-heading"><div><h3>{t("title")}</h3>
      {plan?.board && <p>{t("basis", { ...plan, version: plan.board.version })}</p>}</div>
      <button className="xj-lib-btn" type="button" disabled={busy || !current} onClick={() => setAttempt(value => value + 1)}><RefreshCw size={14}/>{t("refresh")}</button>
    </header>
    {notice && <p role="status">{t("reuseSaved", notice)}{" "}
      <button type="button" className="xj-lib-textbtn" onClick={() => { chooseState("ready"); setNotice(undefined); }}>{t("showReady")}</button>
    </p>}
    {!current ? <p role="status">{t("loading")}</p> : !plan ? <p role="alert">{t("failed")}</p> : !plan.board ? <p>{t("noBoard")}</p>
      : !plan.remaining ? <p>{t("covered")}</p> : !plan.items.length ? <p>{t("noLinks")}</p> : <>
      <div className="xj-review-filters" role="group" aria-label={t("tab")}>
        {states.map(status => <button key={status} type="button" disabled={busy} aria-pressed={status === state}
          onClick={() => chooseState(status)}>{t(status)} <span>{rows.filter(row => row.state === status).length}</span></button>)}
      </div>
      {targets.length > 0 && <div className="xj-review-selection">
        <div className="xj-review-actions">
          <button type="button" className="xj-lib-btn" disabled={busy || selection.length === targets.length}
            onClick={() => setPicked(targets.map(row => row.need.id))}>{t("pickAll", { count: targets.length })}</button>
          {!!selection.length && <button type="button" className="xj-lib-textbtn" disabled={busy} onClick={() => setPicked([])}>{t("clear")}</button>}
          <strong aria-live="polite">{t("selected", { count: selection.length })}</strong>
        </div>
        <button className="xj-lib-primary" type="button" disabled={busy || !selection.length}
          onClick={() => onBatchProduce(selection.flatMap(({ record }) => record ? [record.asset] : []))}>{t("batch", { count: selection.length })}</button>
        <p className="xj-review-selection-help">{t("batchHint")}</p>
      </div>}
      {visible.length > 0 ? <>
        {paging("top")}
        <ul className="xj-episode-image-rows">{visible.slice(page, page + pageSize).map(row => {
          const { need, record } = row;
          const asset = record?.asset;
          const name = asset?.name || need.name || t("unknown");
          const explanation = asset?.jointSpeech ? "joint" : row.state === "ready" ? "readyHint" : row.state === "review" ? "reviewHint"
            : row.state === "reuse" ? "reuseHint"
            : row.state === "working" ? "workingHint" : row.state === "attention" ? "attentionHint"
            : need.priority === "optional" ? "optionalHint" : need.priority;
          const links = [
            ...need.missing.map(shot => ({ ...shot, label: t("gap") })),
            ...need.attention.map(shot => ({ ...shot, label: t(shot.reason ?? "unavailable") })),
            ...need.ready.map(shot => ({ ...shot, label: shot.sourceName ? t("source", { name: shot.sourceName }) : t("available", { number: shot.version }) })),
          ];
          return <li key={need.id} className="xj-episode-image-row" data-plan-asset={need.id} tabIndex={-1}>
            <div>
              <div className="xj-episode-image-title">
                {eligible(row) && <input type="checkbox" checked={picked.includes(need.id)} aria-label={t("select", { name })} disabled={busy}
                  onChange={event => { const checked = event.target.checked; setPicked(items => checked ? [...items, need.id] : items.filter(id => id !== need.id)); }}/>}
                <span className="xj-review-kind">{library(need.type)}</span><h4>{name}</h4>
              </div>
              <p>{t(explanation)}</p>
              <details>
                <summary>{t("shots", { count: links.length })}</summary>
                <ul>{links.map(shot => <li key={shot.id}>
                  {asset && onOpenShot ? <button className="xj-lib-textbtn" type="button" disabled={busy} data-plan-shot={shot.id}
                    onClick={() => {
                      remember({ state, offset: page, assetId: asset.id, shotId: shot.id });
                      onOpenShot(plan.board!.id, shot.id, asset);
                    }}>{shot.number}</button> : <strong>{shot.number}</strong>}
                  <small>{shot.label}</small>
                </li>)}</ul>
              </details>
            </div>
            {asset && <div className="xj-episode-image-actions">
              {row.state === "reuse" && <button type="button" className="xj-lib-primary" disabled={busy}
                onClick={() => setReuseTarget({ asset, need })}>{t("reuseOpen", { count: need.reuseOptions?.length })}</button>}
              <button type="button" className="xj-lib-btn" disabled={busy} data-plan-profile
                onClick={() => {
                  remember({ state, offset: page, assetId: asset.id });
                  if (row.state === "review") onReview(asset);
                  else onOpen(asset);
                }}>{t(row.state === "review" ? "choose" : "profile")}</button>
            </div>}
          </li>;
        })}</ul>
        {paging("bottom")}
      </> : <p className="xj-review-empty">{t("noList")}</p>}
    </>}
    {reuseTarget && <EpisodeImageReuseDialog asset={reuseTarget.asset} need={reuseTarget.need} scope={scope} api={api}
      mayLink={editable(reuseTarget.asset)} onClose={() => setReuseTarget(undefined)}
      onLinked={source => {
        setNotice({ name: reuseTarget.asset.name, source: source.name });
        setReuseTarget(undefined);
        setAttempt(value => value + 1);
        onRefresh();
      }}
      onReload={() => { setReuseTarget(undefined); setAttempt(value => value + 1); }}
      onProduce={() => {
        remember({ state, offset: page, assetId: reuseTarget.asset.id });
        setReuseTarget(undefined);
        onOpen(reuseTarget.asset, "reference");
      }} />}
  </section>;
}
