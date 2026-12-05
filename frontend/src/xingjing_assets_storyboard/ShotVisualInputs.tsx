import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import { getShotVisualChoices, type PreferredShotVisual, type ShotVisualChoice } from "@/xingjing_creative_assistant/api";
import { getSessionEpoch } from "@/utils/auth";
import type { ShotItem, WorkspaceProjectScope } from "./contracts";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import "./shot-visual-inputs.css";
import { inputRoles, useShotMediaText } from "./shot-media-i18n";

const copy = {
  title: ["本次生成的素材参考", "Asset images for this generation", "Ảnh tư liệu dùng cho lần tạo này"],
  textOnly: ["本次仅使用镜头描述。", "Use the shot description only.", "Chỉ dùng mô tả cảnh quay."],
  notLinked: ["从素材库选中的素材未绑定到本镜。", "The asset selected in the library is not linked to this shot.", "Tư liệu đã chọn trong thư viện chưa được liên kết với cảnh quay này."],
  description: ["本次使用镜头描述。另行添加的参考图会在提交前列出。", "Use the shot description. Any separately attached images appear in the final review.", "Dùng mô tả cảnh quay. Ảnh đính kèm riêng sẽ xuất hiện khi xác nhận."],
  unsupported: ["当前模型不接收参考图。", "The current model does not accept reference images.", "Mô hình hiện tại không nhận ảnh tham chiếu."],
  loading: ["正在核对绑定版本和图片…", "Checking linked versions and images…", "Đang kiểm tra phiên bản liên kết và hình ảnh…"],
  error: ["暂时无法核对参考图。", "Reference images could not be verified.", "Chưa thể xác minh ảnh tham chiếu."],
  summary: ["{{assets}} 项出镜素材 · {{available}} 张参考图可用", "{{assets}} assets in shot · {{available}} reference images available", "{{assets}} tư liệu trong cảnh · {{available}} ảnh tham chiếu dùng được"],
  assetCount: ["{{assets}} 项出镜素材", "{{assets}} assets in shot", "{{assets}} tư liệu trong cảnh"],
  selected: ["本次已选 {{count}} 张", "{{count}} selected for this run", "Đã chọn {{count}} ảnh cho lần này"],
  details: ["查看素材版本与缺图原因", "Review asset versions and missing images", "Xem phiên bản tư liệu và lý do thiếu ảnh"],
  require: ["本次必须使用此参考", "Require this reference for this run", "Bắt buộc dùng ảnh này cho lần tạo này"],
  requireNamed: ["本次必须使用「{{name}}」", "Require {{name}} for this run", "Bắt buộc dùng {{name}} cho lần tạo này"],
  requiredMissing: ["请先补齐本次必须使用的参考。", "Provide the references required for this run.", "Hãy bổ sung ảnh tham chiếu bắt buộc cho lần tạo này."],
  removedRequired: ["本镜已解除关联部分必用素材。", "Some required assets are no longer linked to this shot.", "Một số tư liệu bắt buộc không còn liên kết với cảnh quay."],
  clearRemoved: ["移除已解除关联的要求", "Clear removed reference requirements", "Xóa yêu cầu cho tư liệu đã bỏ liên kết"],
  openAsset: ["打开素材档案", "Open asset profile", "Mở hồ sơ tư liệu"],
  chooseImage: ["至少选择一张参考图，或切换画面依据。", "Select at least one image or change the visual basis.", "Chọn ít nhất một ảnh hoặc đổi nguồn hình ảnh."],
  draftAction: ["仅用描述制作草稿", "Draft from description only", "Tạo bản nháp chỉ từ mô tả"],
  draftReview: ["本次发送 0 张参考图，出图后可预览再采用。", "This draft sends 0 reference images. Review the result before adopting it.", "Bản nháp này gửi 0 ảnh tham chiếu. Xem kết quả trước khi chọn dùng."],
  draftConfirm: ["确认制作草稿", "Confirm draft generation", "Xác nhận tạo bản nháp"],
  textBasisExtra: ["本次使用镜头描述和下方选定的视频参考图。", "This run uses the shot description and the video reference selected below.", "Lần này dùng mô tả cảnh quay và ảnh tham chiếu video đã chọn bên dưới."],
  bound: ["镜头绑定 V{{n}}", "Shot linked to V{{n}}", "Cảnh liên kết V{{n}}"],
  adopted: ["本次用定稿 V{{n}}", "Use adopted V{{n}} for this generation", "Dùng bản đã chọn V{{n}} cho lần tạo này"],
  boundImage: ["绑定图", "Linked image", "Ảnh liên kết"],
  adoptedImage: ["已采用", "Adopted", "Đã chọn"],
  historical: ["历史用图", "Earlier adopted image", "Ảnh từng dùng"],
  shared: ["沿用「{{name}}」", "Reused from {{name}}", "Dùng lại từ {{name}}"],
  imageChoice: ["本镜用图", "Image for this shot", "Ảnh cho cảnh này"],
  auto: ["自动选用", "Automatic", "Tự động chọn"],
  image_generation: ["参考图", "Reference image", "Ảnh tham chiếu"],
  character_turnaround: ["三视图", "Turnaround", "Ba góc nhìn"],
  character_expressions: ["表情图", "Expression sheet", "Bảng biểu cảm"],
  chosenUnavailable: ["这张用图已无法核对，请重选或切回自动。", "This image could not be verified. Pick another or switch to automatic.", "Không thể xác minh ảnh này. Hãy chọn ảnh khác hoặc chuyển về tự động."],
  reselect: ["参考图或授权已变更。请在更新后的素材中重新勾选，再核对生成。", "Images or access changed. Select the images again, then review the generation.", "Ảnh hoặc quyền đã thay đổi. Chọn lại ảnh rồi kiểm tra trước khi tạo."],
  conflict: ["本镜同时绑定了该素材的不同版本，已排除。", "This shot links conflicting versions of the asset. It is excluded.", "Cảnh quay liên kết nhiều phiên bản khác nhau của tư liệu này nên đã loại khỏi lần tạo."],
  missing: ["该版本没有可用的图片", "This version has no usable image", "Phiên bản này không có ảnh dùng được"],
  voice: ["声音素材不作为画面参考", "Voice assets are excluded", "Không dùng tư liệu âm thanh làm ảnh tham chiếu"],
  permission: ["当前权限无法核对这张图", "Your permissions do not allow image review", "Quyền hiện tại không cho phép xem ảnh này"],
  changed: ["所选定稿已更换，请返回素材重新选择", "The adopted version changed. Return to the asset to choose again.", "Bản đã chọn đã thay đổi. Hãy quay lại tư liệu để chọn lại."],
  unavailable: ["无法验证授权或图片文件", "Image file or access could not be verified", "Không thể xác minh quyền hoặc tệp ảnh"],
  retry: ["重新检查", "Check again", "Kiểm tra lại"],
  unnamed: ["关联素材", "Linked asset", "Tư liệu liên kết"],
};
for (const [i, language] of ["zh", "en", "vi"].entries()) {
  i18n.addResourceBundle(language, "shotVisualInputs", Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[i]])), true, false);
}
export type PreferredAsset = PreferredShotVisual;
export type PinnedReference = { assetId: string; versionId?: string; sourceAssetId?: string; role: string };

function readVersions(key: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    }
  } catch { /* The current shot can be edited without saved browsing choices. */ }
  return {};
}

export function useVisualInputs(scope: WorkspaceProjectScope, shot: ShotItem, active: boolean, preferred?: PreferredAsset,
  pinned?: readonly PinnedReference[], sourceKey?: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{key: string; rows?: ShotVisualChoice[]}>();
  const [needsReview, setNeedsReview] = useState(false);
  const [selection, setSelection] = useState<{ key: string; order?: string[]; roles?: Record<string, string>; versions?: Record<string, string> }>();
  const { workspaceId, projectId } = scope;
  const { id, version, storyboardId } = shot;
  const selectionKey = JSON.stringify([workspaceId, projectId, storyboardId, id, sourceKey, pinned]);
  const storageKey = "shotArtwork:" + getSessionEpoch() + ":" + selectionKey;
  const choices = selection?.key === selectionKey ? selection : undefined;
  const versions = pinned ? {} : choices?.versions ?? readVersions(storageKey);
  const setExplicitOrder = (order: string[]) => setSelection({ ...choices, key: selectionKey, order });
  const preferences = JSON.stringify(pinned ? [...new Map(pinned.flatMap(ref =>
    ref.versionId ? [[ref.assetId, { id: ref.assetId, versionId: ref.versionId, sourceAssetId: ref.sourceAssetId }] as const] : [])).values()] : preferred ? [preferred] : []);
  const key = JSON.stringify([workspaceId, projectId, storyboardId, id, version, preferences, revision]);
  useEffect(() => {
    if (!active || !projectId) return;
    const controller = new AbortController();
    void getShotVisualChoices({ workspaceId, projectId }, storyboardId, id, version,
      JSON.parse(preferences) as PreferredAsset[], controller.signal)
      .then(rows => { if (!controller.signal.aborted) setResult({ key, rows }); })
      .catch(() => { if (!controller.signal.aborted) setResult({ key }); });
    return () => controller.abort();
  }, [active, projectId, workspaceId, storyboardId, id, version, key, preferences]);
  const fresh = result?.key === key ? result : undefined;
  const state = fresh ? { ...fresh, rows: fresh.rows?.map(row => {
    const version = versions[row.id];
    if (!version) return row;
    const option = row.options?.find(item => item.selection.versionId === version);
    return option ? { ...row, ...option, reason: undefined }
      : { id: row.id, name: row.name, boundVersion: row.boundVersion, options: row.options, reason: "changed" as const };
  }) } : undefined;
  const rows = state?.rows ?? [];
  const order = choices?.order ?? [...new Set(pinned?.map(ref => ref.assetId) ?? rows.filter(row => row.selection).map(row => row.id))];
  const excluded = rows.filter(row => !order.includes(row.id)).map(row => row.id);
  const selected = order.flatMap(id => {
    const row = rows.find(item => item.id === id);
    const selection = row?.selection;
    const original = pinned?.find(ref => ref.assetId === id);
    if (!selection || original?.versionId && (original.versionId !== selection.versionId || original.sourceAssetId !== selection.sourceAssetId)) return [];
    const kind = shot.assetReferences.find(ref => ref.id === id)?.type;
    const defaultRole = row.artworkKind === "character_expressions" ? "expression"
      : kind === "character" ? "identity" : kind === "scene" ? "layout" : kind === "prop" ? "appearance" : undefined;
    const role = choices?.roles?.[id] ?? original?.role ?? defaultRole;
    return [role ? { ...selection, role } : selection];
  });
  const missing = pinned?.filter(ref => order.includes(ref.assetId) && !selected.some(item => item.id === ref.assetId)) ?? [];
  const finalIds = selected.map(input => input.sourceAssetId ?? input.id);
  const duplicateVisuals = new Set(finalIds).size !== finalIds.length;
  const duplicates = (pinned ?? []).some(ref => order.includes(ref.assetId) && pinned!.filter(item => item.assetId === ref.assetId).length > 1);
  const missingChoices = rows.filter(row => versions[row.id] && !row.selection).map(row => row.id);
  return { state, retry: () => setRevision(n => n + 1), excluded, needsReview, selected, missing, duplicates, duplicateVisuals, missingChoices, versions,
    invalidate: () => {
      setNeedsReview(true);
      if (!pinned) setExplicitOrder([]);
      setRevision(n => n + 1);
    },
    toggle: (id: string) => {
      setNeedsReview(false);
      setExplicitOrder(order.includes(id) ? order.filter(item => item !== id) : [...order, id]);
    },
    role: (id: string, role: string) => setSelection({ ...choices, key: selectionKey, roles: { ...choices?.roles, [id]: role } }),
    chooseVersion: (id: string, version: string) => {
      const next = { ...versions };
      if (version) next[id] = version; else delete next[id];
      try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep the current selection in memory. */ }
      setNeedsReview(false);
      setSelection({ ...choices, key: selectionKey, versions: next,
        order: order.includes(id) || !version ? order : [...order, id] });
    },
    move: (id: string, delta: number) => {
      const index = order.indexOf(id);
      if (index < 0 || index + delta < 0 || index + delta >= order.length) return;
      const next = [...order]; next.splice(index, 1); next.splice(index + delta, 0, id); setExplicitOrder(next);
    },
  };
}

function Thumbnail({ row, workspaceId, name }: { row: ShotVisualChoice; workspaceId: string; name: string }) {
  const projectId = row.sourceProject!;
  const media = useAuthenticatedMedia({ workspaceId, projectId, source: `/api/v1/generation-assets/${encodeURIComponent(row.outputId!)}/content?projectId=${encodeURIComponent(projectId)}` });
  const { t } = useTranslation("shotVisualInputs");
  return media.url ? <img src={media.url} alt={name} onError={media.decodeFailed}/> :
    media.error ? <button type="button" onClick={media.retry}>{t("retry")}</button> : <span role="status">{t("loading")}</span>;
}

export function ShotReferenceList({ inputs, shot, scope, supports, disabled, required, onRequire, onClearRemoved, allowRequirements = true }: {
  inputs: ReturnType<typeof useVisualInputs>; shot: ShotItem; scope: WorkspaceProjectScope; supports?: boolean; disabled: boolean;
  required: readonly string[]; onRequire: (id: string) => void; onClearRemoved?: () => void;
  allowRequirements?: boolean;
}) {
  const { t } = useTranslation("shotVisualInputs");
  const { state, selected } = inputs;
  const { t: media } = useShotMediaText();
  const [expanded, setExpanded] = useState(false);
  const { workspaceId, projectId } = scope;
  const episodeId = shot.episodeId ?? scope.episodeId;
  const profileBase = projectId ? `/app/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/assets/` : undefined;
  const rows = state?.rows;
  const assets = new Set(shot.assetReferences.filter(ref => ref.type !== "voice").map(ref => ref.id)).size;
  const available = supports === true ? rows?.filter(row => row.selection).length : undefined;
  const missingRequired = required.some(id => !selected.some(item => item.id === id));
  return <section className="xj-shot-inputs" aria-label={t("title")}>
    <div className="xj-shot-input-summary" aria-live="polite">
      <strong>{available === undefined && assets ? t("assetCount", { assets }) : t("summary", { assets, available: available ?? 0 })}</strong>
      {!!selected.length && supports === true && <span>{t("selected", { count: selected.length })}</span>}
    </div>
    {inputs.needsReview && <p role="alert">{t("reselect")}</p>}
    {!!selected.length && supports === true && <div className="xj-canvas-input-chips">{selected.map(item => {
      const row = rows?.find(candidate => candidate.id === item.id);
      return <span key={item.id}>{[row?.name || t("unnamed"), row?.artworkKind && t(row.artworkKind), row?.version && `V${row.version}`,
        item.role && media(item.role, { defaultValue: item.role })].filter(Boolean).join(" · ")}</span>;
    })}</div>}
    {inputs.duplicates && <p role="alert">{media("duplicated")}</p>}
    {inputs.duplicateVisuals && <p role="alert">{media("sameVisual")}</p>}
    {inputs.missing.map((ref, index) => <p key={ref.assetId + index} role="status">
      {shot.assetReferences.find(item => item.id === ref.assetId)?.name || t("unnamed")} · {media("fixReference")}{" "}
      {profileBase && <a className="xj-board-link" href={profileBase + encodeURIComponent(ref.assetId)}>{t("openAsset")}</a>}{" "}
      <button type="button" className="xj-board-link" disabled={disabled} onClick={() => inputs.toggle(ref.assetId)}>{media("remove")}</button>
    </p>)}
    {missingRequired && <p role="status">{t("requiredMissing")}</p>}
    {onClearRemoved && <p role="status">{t("removedRequired")}{" "}
      <button type="button" className="xj-board-link" onClick={onClearRemoved} disabled={disabled}>{t("clearRemoved")}</button>
    </p>}
    {supports === false && <p role="status">{t("unsupported")}</p>}
    {!assets || available === 0 ? null : !state ? <p role="status">{t("loading")}</p> :
      !rows ? <p role="status">{t("error")} <button type="button" className="xj-board-link" onClick={inputs.retry} disabled={disabled}>{t("retry")}</button></p> :
        supports === true && !selected.length && !missingRequired ? <p>{t("chooseImage")}</p> : null}
    {!!rows?.length && <details className="xj-shot-input-detail" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>{t("details")}</summary>
      {expanded && <><ul>{rows.map(row => {
          const ref = shot.assetReferences.find(item => item.id === row.id);
          const name = row.name || (ref?.name !== ref?.id && ref?.name) || t("unnamed");
          const checked = selected.some(item => item.id === row.id);
          const mustUse = required.includes(row.id);
          const selectedIndex = selected.findIndex(item => item.id === row.id);
          const purpose = selected[selectedIndex]?.role ?? "";
          const profileLink = profileBase && row.boundVersion != null && !row.selection && row.reason !== "permission"
            ? profileBase + encodeURIComponent(row.id) + (episodeId ? `?episodeId=${encodeURIComponent(episodeId)}` : "")
            : undefined;
          return <li key={row.id}>
            {row.outputId && row.sourceProject && <Thumbnail row={row} workspaceId={workspaceId} name={name}/>}
            <div>{row.selection ? <label><input type="checkbox" checked={supports === true && checked}
              onChange={() => inputs.toggle(row.id)} disabled={disabled || supports !== true || (checked && mustUse)}/> {name}</label> : <strong>{name}</strong>}
              <small>{[row.boundVersion && t("bound", { n: row.boundVersion }), row.version && labelOption(row, t),
                row.reason && t(row.reason)].filter(Boolean).join(" · ")}</small>
              {allowRequirements && supports === true && (Boolean(row.options?.length && (row.options.length > 1 || !row.selection)) || inputs.versions[row.id]) &&
                <label>{t("imageChoice")} <select aria-label={name + " · " + t("imageChoice")} value={inputs.versions[row.id] ?? ""}
                  disabled={disabled} onChange={event => inputs.chooseVersion(row.id, event.target.value)}>
                  <option value="">{t("auto")}</option>
                  {inputs.missingChoices.includes(row.id) && <option value={inputs.versions[row.id]} disabled>{t("chosenUnavailable")}</option>}
                  {row.options?.map(option => <option key={option.selection.versionId} value={option.selection.versionId}>{labelOption(option, t)}</option>)}
                </select></label>}
              {allowRequirements && row.reason !== "voice" && supports === true && <label><input aria-label={t("requireNamed", { name })} type="checkbox"
                checked={mustUse} onChange={() => onRequire(row.id)} disabled={disabled}/> {t("require")}</label>}
              {checked && <div className="xj-board-options">
                <label>{media("purpose")} <select disabled={disabled} value={purpose} onChange={event => inputs.role(row.id, event.target.value)}>
                  <option value="">{t("unnamed")}</option>
                  {!!purpose && !inputRoles.some(item => item === purpose) && <option value={purpose}>{purpose}</option>}
                  {inputRoles.map(value => <option key={value} value={value}>{media(value)}</option>)}
                </select></label>
                <button type="button" disabled={disabled || selectedIndex < 1} onClick={() => inputs.move(row.id, -1)}>{media("earlier")}</button>
                <button type="button" disabled={disabled || selectedIndex >= selected.length - 1} onClick={() => inputs.move(row.id, 1)}>{media("later")}</button>
              </div>}
              {profileLink && <a className="xj-board-link" href={profileLink}>{t("openAsset")}</a>}
            </div>
          </li>;
      })}</ul>
      <button type="button" className="xj-board-link" onClick={inputs.retry} disabled={disabled}>{t("retry")}</button></>}
    </details>}
  </section>;
}

export function ReviewedShotImages({ rows, workspaceId }: { rows: ShotVisualChoice[]; workspaceId: string }) {
  const { t } = useTranslation("shotVisualInputs");
  return <section className="xj-shot-inputs"><strong>{t("title")}</strong><ul>{rows.map(row => <li key={row.id}>
    <Thumbnail row={row} workspaceId={workspaceId} name={row.name || t("unnamed")}/>
    <div>{row.name || t("unnamed")} · {labelOption(row, t)}{row.boundVersion != null && row.boundVersion !== row.version && <small>{t("bound", { n: row.boundVersion })}</small>}</div>
  </li>)}</ul></section>;
}

function labelOption(row: Pick<ShotVisualChoice, "artworkKind" | "version" | "basis" | "sourceName">,
  t: ReturnType<typeof useTranslation<"shotVisualInputs">>["t"]) {
  const basis = row.basis === "bound" ? t("boundImage") : row.basis === "historical" ? t("historical")
    : row.basis === "shared" ? t("shared", { name: row.sourceName }) : t("adoptedImage");
  return [row.artworkKind && t(row.artworkKind), row.version != null && `V${row.version}`, basis].filter(Boolean).join(" · ");
}
