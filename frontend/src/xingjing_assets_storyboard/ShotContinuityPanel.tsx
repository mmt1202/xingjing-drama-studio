import { useState } from "react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import { CreativeError, type ContinuityChange, type ContinuityFact } from "@/xingjing_creative_assistant/api";
import type { ShotItem } from "./contracts";

const copy = {
  title: ["本镜连戏", "Continuity for this shot", "Liên tục trong cảnh này"],
  count: ["{{count}} 项状态", "{{count}} story states", "{{count}} trạng thái"],
  empty: ["本镜没有已记录的状态。", "No story states are recorded for this shot.", "Chưa ghi trạng thái cho cảnh này."],
  pending: ["正在核对本镜状态…", "Checking story states…", "Đang kiểm tra trạng thái…"],
  failed: ["暂时无法读取本镜状态。", "Could not load story states.", "Chưa đọc được trạng thái."],
  reload: ["重新读取", "Reload", "Tải lại"],
  fromScript: ["剧本动作", "Script action", "Hành động trong kịch bản"],
  fromShot: ["本镜描述", "Shot description", "Mô tả cảnh"],
  fromCreator: ["创作者设定", "Creator direction", "Chỉ dẫn của người tạo"],
  sourceShot: ["第 {{episode}} 集 · {{number}}", "Episode {{episode}} · {{number}}", "Tập {{episode}} · {{number}}"],
  wardrobe: ["服装", "Wardrobe", "Trang phục"],
  lid: ["开合", "Open or closed", "Mở hay đóng"],
  lighting: ["光线与时段", "Lighting and time", "Ánh sáng và thời điểm"],
  condition: ["物件状态", "Object condition", "Tình trạng đồ vật"],
  add: ["记录状态", "Record a state", "Ghi trạng thái"],
  edit: ["修改这一项", "Edit this state", "Sửa trạng thái này"],
  cancel: ["收起编辑", "Close editor", "Đóng trình sửa"],
  subject: ["哪项素材", "Asset", "Tư liệu"],
  selectAsset: ["选择本镜素材", "Choose an asset in this shot", "Chọn tư liệu trong cảnh"],
  attribute: ["变化的内容", "What changed", "Nội dung thay đổi"],
  value: ["现在是什么状态", "Current state", "Trạng thái hiện tại"],
  timing: ["从哪里开始使用", "When to use it", "Thời điểm áp dụng"],
  thisShot: ["本镜起，持续到再次变化", "From this shot until it changes", "Từ cảnh này đến khi thay đổi"],
  afterShot: ["下一镜起，持续到再次变化", "From the next shot until it changes", "Từ cảnh sau đến khi thay đổi"],
  onlyThisShot: ["仅这一镜", "This shot only", "Chỉ cảnh này"],
  save: ["保存状态", "Save state", "Lưu trạng thái"],
  saving: ["正在保存…", "Saving…", "Đang lưu…"],
  saved: ["已保存 · {{range}}", "Saved · {{range}}", "Đã lưu · {{range}}"],
  saveFailed: ["未能确认保存结果，请重试。", "The save could not be confirmed. Retry.", "Chưa xác nhận đã lưu. Hãy thử lại."],
  stale: ["分镜已更新，请重新读取后保存。", "The storyboard changed. Reload it before saving.", "Bảng phân cảnh đã đổi. Hãy tải lại trước khi lưu."],
};
for (const [index, language] of ["zh", "en", "vi"].entries()) {
  i18n.addResourceBundle(language, "shotContinuity", Object.fromEntries(
    Object.entries(copy).map(([key, translations]) => [key, translations[index]])
  ), true, false);
}

export function ContinuityFacts({ facts, onEdit }: { facts: readonly ContinuityFact[]; onEdit?: (fact: ContinuityFact) => void }) {
  const { t } = useTranslation("shotContinuity");
  return <ul className="xj-shot-continuity-facts">{facts.map(fact => {
    const source = t(fact.source === "creator" ? "fromCreator" : fact.source === "shot" ? "fromShot" : "fromScript");
    const label = ["wardrobe", "lid", "lighting", "condition"].includes(fact.attribute) ? t(fact.attribute) : fact.attribute;
    return <li key={fact.id}>
      <div><strong>{fact.subject} · {label}</strong><span>{fact.value}</span></div>
      <small>{[source, fact.episodeId && fact.shotNumber && t("sourceShot", { episode: fact.episodeId, number: fact.shotNumber }),
        fact.effectiveFrom && t(fact.effectiveFrom)].filter(Boolean).join(" · ")}</small>
      {fact.evidence && <blockquote>{fact.evidence}</blockquote>}
      {onEdit && <button type="button" className="xj-board-link justify-self-start" onClick={() => onEdit(fact)}>{t("edit")}</button>}
    </li>;
  })}</ul>;
}

export function ShotContinuityPanel({ shot, facts, failed, onRetry, onSave }: {
  shot: ShotItem; facts?: ContinuityFact[]; failed: boolean; onRetry: () => void;
  onSave?: (change: ContinuityChange) => Promise<void>;
}) {
  const { t } = useTranslation("shotContinuity");
  const assets = [...new Map(shot.assetReferences.filter(ref => ref.type !== "voice" && ref.name !== ref.id).map(ref => [ref.id, ref])).values()];
  const [editing, setEditing] = useState(false);
  const [assetId, setAssetId] = useState("");
  const [attribute, setAttribute] = useState("");
  const [value, setValue] = useState("");
  const [timing, setTiming] = useState<ContinuityChange["effectiveFrom"]>("thisShot");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<"saved" | "stale" | "saveFailed">();
  const subject = assets.find(ref => ref.id === assetId);
  const defaultAttribute = subject?.type === "character" ? "wardrobe" : subject?.type === "scene" ? "lighting" : "condition";
  const chosenAttribute = attribute.trim() || defaultAttribute;
  async function save() {
    if (saving || !onSave || !subject || !value.trim()) return;
    setSaving(true);
    setNotice(undefined);
    try {
      await onSave({ subject: subject.name, subjectId: subject.id, attribute: chosenAttribute, value: value.trim(), effectiveFrom: timing });
      setValue("");
      setEditing(false);
      setNotice("saved");
    } catch (error) {
      setNotice(error instanceof CreativeError && error.status === 409 ? "stale" : "saveFailed");
    } finally {
      setSaving(false);
    }
  }
  return <details className="xj-shot-input-detail xj-shot-continuity">
    <summary>{t("title")}{facts?.length ? ` · ${t("count", { count: facts.length })}` : ""}</summary>
    {!facts ? <p role="status">{t(failed ? "failed" : "pending")}{failed && <> <button type="button" className="xj-board-link" onClick={onRetry}>{t("reload")}</button></>}</p>
      : facts.length ? <ContinuityFacts facts={facts} onEdit={onSave && !saving && assets.length ? fact => {
        setAssetId(assets.find(ref => ref.id === fact.assetId || ref.name === fact.subject)?.id ?? "");
        setAttribute(fact.attribute);
        setValue(fact.value);
        setTiming(fact.effectiveFrom === "onlyThisShot" ? "onlyThisShot" : "thisShot");
        setEditing(true);
        setNotice(undefined);
      } : undefined}/> : <p>{t("empty")}</p>}
    {notice && <p role="status">{t(notice, { range: t(timing) })}{notice === "stale" && <> <button type="button" className="xj-board-link" onClick={onRetry}>{t("reload")}</button></>}</p>}
    {onSave && assets.length > 0 && <button type="button" className="xj-board-link" disabled={saving} onClick={() => setEditing(value => !value)}>{t(editing ? "cancel" : "add")}</button>}
    {onSave && editing && <form className="xj-shot-continuity-editor" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label>{t("subject")}<select required value={assetId} disabled={saving} onChange={event => { setAssetId(event.target.value); setAttribute(""); }}>
        <option value="" disabled>{t("selectAsset")}</option>
        {assets.map(ref => <option key={ref.id} value={ref.id}>{ref.name}</option>)}
      </select></label>
      <label>{t("attribute")}<input maxLength={64} value={attribute} placeholder={t(defaultAttribute)} disabled={saving} onChange={event => setAttribute(event.target.value)}/></label>
      <label>{t("value")}<input required maxLength={600} value={value} disabled={saving} onChange={event => setValue(event.target.value)}/></label>
      <label>{t("timing")}<select value={timing} disabled={saving} onChange={event => setTiming(event.target.value as ContinuityChange["effectiveFrom"])}>
        {(["thisShot", "afterShot", "onlyThisShot"] as const).map(range => <option key={range} value={range}>{t(range)}</option>)}
      </select></label>
      <button type="submit" className="xj-board-action" disabled={saving || !subject || !value.trim()}>{t(saving ? "saving" : "save")}</button>
    </form>}
  </details>;
}
