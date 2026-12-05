import { Pagination } from "@/components/ui/Pagination";
import { useAssetReviewText } from "./asset-review-i18n";

export const ASSET_PAGE_SIZES = [12, 24, 48, 96];
export const DEFAULT_ASSET_PAGE_SIZE = 12;

export function AssetListPagination({ total, offset, pageSize, disabled, position, onPageSize, onOffsetChange }: {
  total: number; offset: number; pageSize: number; disabled: boolean; position: "top" | "bottom";
  onPageSize: (size: number) => void; onOffsetChange: (offset: number) => void;
}) {
  const { t } = useAssetReviewText();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return <div className="xj-asset-paging" role="group" aria-label={t(position === "top" ? "pagingTop" : "pagingBottom")}>
    <div className="xj-asset-page-size">
      <label>{t("pageSize")}<select value={pageSize} disabled={disabled} onChange={(event) => onPageSize(Number(event.target.value))}>
        {ASSET_PAGE_SIZES.map((size) => <option key={size} value={size}>{t("pageSizeOption", { count: size })}</option>)}
      </select></label>
      <span>{t("pagePosition", { page: total ? Math.floor(offset / pageSize) + 1 : 1, pages })}</span>
    </div>
    {total <= pageSize ? <span role="status" className="xj-asset-single-range">{t("pageRange", { start: total ? 1 : 0, end: total, total })}</span> :
      <Pagination label={t(position === "top" ? "pagingTop" : "pagingBottom")} total={total} offset={offset} pageSize={pageSize} disabled={disabled} onOffsetChange={onOffsetChange}/>}
  </div>;
}
