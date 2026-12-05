import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import type { AssetItem, AssetsStoryboardPort } from "./contracts";
import { profileInput } from "./AssetProfileSuggestions";

const copy = {
  title: ["连戏与复用", "Continuity & reuse", "Liên tục và dùng lại"],
  aliases: ["剧本里的其他称呼", "Other names in the script", "Tên gọi khác trong kịch bản"],
  aliasHelp: ["每行一个称呼，最多 16 个。提取剧本时会据此查找已有资产。", "One name per line, up to 16. Script extraction checks these names against existing assets.", "Mỗi dòng một tên, tối đa 16 tên. Khi trích xuất, hệ thống dùng các tên này để tìm tư liệu đã có."],
  parent: ["关联已有资产", "Link an existing asset", "Liên kết tư liệu có sẵn"],
  parentHelp: ["确认是同一人物、地点或物品时再关联。做分镜时可以沿用已关联资产的图。", "Link this only when it is the same character, place or object. Its images can then be reused in shots.", "Chỉ liên kết khi là cùng nhân vật, địa điểm hoặc vật thể. Sau đó có thể dùng lại ảnh trong cảnh."],
  linked: ["当前关联", "Linked asset", "Tư liệu đã liên kết"],
  find: ["按名称查找可关联资产", "Find an asset by name", "Tìm tư liệu theo tên"],
  choose: ["选择同一个资产", "Choose the matching asset", "Chọn tư liệu trùng khớp"],
  pending: ["正在读取可关联资产…", "Loading assets…", "Đang tải tư liệu…"],
  failed: ["未能读取资产。", "Could not load assets.", "Không tải được tư liệu."],
  empty: ["当前范围没有匹配的独立资产。", "There are no matching standalone assets here.", "Không có tư liệu độc lập phù hợp."],
  retry: ["重试", "Retry", "Thử lại"],
  next: ["下一批", "Next results", "Kết quả tiếp theo"],
  start: ["返回首批", "First results", "Kết quả đầu"],
  clear: ["解除关联", "Unlink", "Bỏ liên kết"],
  sameImage: ["分镜优先沿用关联资产的参考图", "Prefer the linked asset’s reference in shots", "Ưu tiên ảnh tham chiếu của tư liệu liên kết trong cảnh"],
  keepOwn: ["关掉后会优先用本档案的图，适合保留内外景或不同剧情造型。", "Turn this off to prefer this profile’s image, for example for a separate interior, exterior or outfit.", "Tắt để ưu tiên ảnh trong hồ sơ này, chẳng hạn nội cảnh, ngoại cảnh hoặc trang phục riêng."],
};
for (const [index, language] of ["zh", "en", "vi"].entries()) {
  i18n.addResourceBundle(language, "assetContinuity", Object.fromEntries(
    Object.entries(copy).map(([key, translations]) => [key, translations[index]])
  ), true, false);
}

export function AssetContinuitySettings({ asset, workspaceId, projectId, api, metadata, onChange }: {
  asset: AssetItem; workspaceId: string; projectId: string; api: AssetsStoryboardPort;
  metadata: Readonly<Record<string, unknown>>; onChange: (key: string, value: unknown) => void;
}) {
  const { t } = useTranslation("assetContinuity");
  const aliasValue = Array.isArray(metadata.continuityAliases) ? metadata.continuityAliases.filter(value => typeof value === "string").join("\n") : "";
  const anchorId = typeof metadata.continuityAnchorId === "string" ? metadata.continuityAnchorId : "";
  const [open, setOpen] = useState(false);
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; assets?: readonly AssetItem[]; next?: string | null }>();
  const [loadedAnchor, setLoadedAnchor] = useState<AssetItem>();
  const key = JSON.stringify([search, offset, attempt]);
  const view = result?.key === key ? result : undefined;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void api.listAssets({ workspaceId, projectId }, { assetType: asset.type, search: search || undefined, pageToken: offset, pageSize: 24 }, controller.signal)
      .then(page => { if (!controller.signal.aborted) setResult({ key, assets: page.items, next: page.nextToken }); })
      .catch(() => { if (!controller.signal.aborted) setResult({ key }); });
    return () => controller.abort();
  }, [api, asset.type, key, open, offset, projectId, search, workspaceId]);
  useEffect(() => {
    if (!open || !anchorId || !api.getAsset) return;
    const controller = new AbortController();
    void api.getAsset({ workspaceId, projectId }, anchorId, controller.signal).then(item => {
      if (!controller.signal.aborted) setLoadedAnchor(item);
    }).catch(() => {});
    return () => controller.abort();
  }, [anchorId, api, open, projectId, workspaceId]);
  const choices = view?.assets?.filter(item => item.projectId === projectId && item.id !== asset.id
    && !item.metadata.continuityAnchorId && !item.jointSpeech);
  const anchor = choices?.find(item => item.id === anchorId) ?? (loadedAnchor?.id === anchorId ? loadedAnchor : undefined);
  return <details className="xj-profile-more" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("title")}</summary>
    {open && <div className="grid gap-3 pt-3">
      <label>{t("aliases")}<textarea aria-label={t("aliases")} rows={3} className={profileInput} value={aliasValue}
        maxLength={1296} onChange={event => onChange("continuityAliases",
          event.target.value.split("\n"))}/></label>
      <p className="text-xs text-slate-300">{t("aliasHelp")}</p>
      <div className="grid gap-2">
        <span className="text-sm font-semibold">{t("parent")}</span>
        <p className="text-xs text-slate-300">{t("parentHelp")}</p>
        {anchorId && <p className="text-sm">{t("linked")}{anchor && ` · ${anchor.name}`}{" "}
          <button className="xj-lib-textbtn" type="button" onClick={() => onChange("continuityAnchorId", null)}>{t("clear")}</button>
        </p>}
        {anchorId && <div>
          <label><input type="checkbox" checked={metadata.continuityImagePolicy !== "local"}
            onChange={event => onChange("continuityImagePolicy", event.target.checked ? "shared" : "local")}/> {t("sameImage")}</label>
          <p className="text-xs text-slate-300">{t("keepOwn")}</p>
        </div>}
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-40 flex-1">{t("find")}<input type="search" className={profileInput} value={searchDraft} maxLength={128}
            onChange={event => setSearchDraft(event.target.value)} onKeyDown={event => {
              if (event.key === "Enter") { event.preventDefault(); setOffset(undefined); setSearch(searchDraft.trim()); }
            }}/></label>
          <button type="button" className="xj-lib-btn" onClick={() => { setOffset(undefined); setSearch(searchDraft.trim()); }}>{t("find")}</button>
        </div>
        {choices?.length ? <select aria-label={t("choose")} className={profileInput} value="" onChange={event => onChange("continuityAnchorId", event.target.value)}>
          <option value="" disabled>{t("choose")}</option>
          {choices.map(item => <option key={item.id} value={item.id}>{item.name}{item.description ? ` · ${item.description.slice(0, 68)}` : ""}</option>)}
        </select> : <p role="status" className="text-xs">{t(!view ? "pending" : view.assets ? "empty" : "failed")}</p>}
        <div className="flex flex-wrap gap-2">
          {view && !view.assets && <button className="xj-lib-btn" type="button" onClick={() => setAttempt(value => value + 1)}>{t("retry")}</button>}
          {offset && <button className="xj-lib-btn" type="button" onClick={() => setOffset(undefined)}>{t("start")}</button>}
          {view?.next && <button className="xj-lib-btn" type="button" onClick={() => setOffset(view.next ?? undefined)}>{t("next")}</button>}
        </div>
      </div>
    </div>}
  </details>;
}
