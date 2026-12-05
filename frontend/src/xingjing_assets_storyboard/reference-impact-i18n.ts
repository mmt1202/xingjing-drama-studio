import i18n from "@/i18n";
import { useTranslation } from "react-i18next";

const labels = {
  title: ["这张参考图用在哪些镜头", "Shots using this reference", "Các cảnh đã dùng ảnh tham khảo"],
  show: ["查看镜头", "View shots", "Xem cảnh"], close: ["收起", "Collapse", "Thu gọn"],
  loading: ["正在核对生成记录…", "Checking generation records…", "Đang kiểm tra lịch sử tạo…"],
  empty: ["还没有可以核实的镜头候选使用过这张图。", "No shot candidates have a verified use of this image yet.", "Chưa có phương án cảnh nào được xác minh đã dùng ảnh này."],
  unavailable: ["暂时读取不到生成记录。", "Generation records could not be loaded.", "Chưa thể đọc lịch sử tạo."],
  refresh: ["重新核对", "Check again", "Kiểm tra lại"],
  missing: ["{{n}} 个镜头的旧任务缺少实际输入记录，需到镜头查看。", "{{n}} shots have older tasks without verified input records.", "{{n}} cảnh có tác vụ cũ thiếu bản ghi đầu vào đã xác minh."],
  summary: ["{{total}} 项制作记录 · {{changed}} 项可用新参考重做", "{{total}} production records · {{changed}} can use updated references", "{{total}} mục sản xuất · {{changed}} mục có thể dùng ảnh mới"],
  episode: ["第 {{n}} 集", "Episode {{n}}", "Tập {{n}}"],
  image: ["图片", "Image", "Ảnh"], video: ["视频", "Video", "Video"],
  direct: ["直接参考", "Direct reference", "Tham khảo trực tiếp"], derived: ["来自上游候选", "Uses an earlier candidate", "Dùng phương án từ bước trước"],
  from: ["用过第 {{n}} 版", "Used v{{n}}", "Đã dùng bản {{n}}"], to: ["现采用第 {{n}} 版", "Now uses v{{n}}", "Hiện dùng bản {{n}}"],
  changed: ["可更新", "Update available", "Có thể cập nhật"], current: ["已用当前画面", "Uses the current artwork", "Đang dùng ảnh hiện tại"],
  parent: ["先在上游镜头采用使用新参考的候选，再回来核对。", "Adopt a candidate made with the new reference in its source shot, then check again.", "Chọn phương án dùng ảnh mới tại cảnh nguồn rồi kiểm tra lại."],
  review: ["原输入缺失或已解绑，需在镜头里重新选参考。", "An original input is missing or unlinked. Select references in the shot.", "Đầu vào gốc bị thiếu hoặc đã ngắt liên kết. Hãy chọn lại trong cảnh."],
  adopted: ["已采用", "Adopted", "Đã chọn"],
  history: ["查看候选（{{n}}）", "View candidates ({{n}})", "Xem phương án ({{n}})"],
  quoteLoading: ["正在核价…", "Checking price…", "Đang kiểm tra giá…"], priceUnavailable: ["当前模型无法报价", "A quote is unavailable for this model", "Không thể báo giá cho mô hình này"],
  price: ["预留 {{hold}}", "Reserve {{hold}}", "Tạm giữ {{hold}}"], charge: ["成功结算 {{charge}}", "On success {{charge}}", "Khi thành công {{charge}}"],
  run: ["重做所选 {{n}} 项", "Regenerate {{n}} selected", "Tạo lại {{n}} mục đã chọn"],
  preserve: ["新结果会加入镜头候选，采用哪个画面由你决定。", "New results are added as candidates. Choose which to adopt in the shot.", "Kết quả mới được thêm vào danh sách phương án để bạn chọn trong cảnh."],
  progress: ["已处理 {{done}} / {{total}} 项", "Processed {{done}} / {{total}}", "Đã xử lý {{done}} / {{total}}"],
  accepted: ["任务已接收", "Task received", "Đã nhận tác vụ"], active: ["已有制作在进行，稍后再核对。", "Production is in progress. Check again later.", "Đang sản xuất. Hãy kiểm tra lại sau."],
  stale: ["参考、镜头或权限已变，请重新核对。", "References, access or the shot changed. Check again.", "Cảnh, quyền hoặc ảnh tham khảo đã đổi. Hãy kiểm tra lại."],
  priceChanged: ["报价已变化，请重新核价。", "The quote changed. Check again.", "Báo giá đã thay đổi. Hãy kiểm tra lại."],
  denied: ["缺少制作权限", "Production permission required", "Cần quyền sản xuất"],
  unknown: ["接收状态待核实，再次检查会找回原任务。", "Receipt unconfirmed. Check again to recover the original task.", "Chưa xác nhận tác vụ. Kiểm tra lại để tìm tác vụ ban đầu."],
  failed: ["提交失败，可单独重试。", "Submission failed. You can retry this item.", "Gửi thất bại. Có thể thử lại mục này."],
  storage: ["浏览器未能保存回执，请允许此站点保存数据后重试。", "Allow this site to store its receipt and try again.", "Hãy cho phép trang lưu biên nhận rồi thử lại."],
  recover: ["核实原任务", "Recover task", "Kiểm tra tác vụ cũ"],
  detail: ["原提示词", "Original prompt", "Lời nhắc ban đầu"],
  awaitingAdoption: ["新版候选待挑选", "Updated candidate ready to review", "Phương án mới chờ chọn"],
  openShot: ["查看镜头", "Open shot", "Mở cảnh"],
  openSource: ["查看来源镜头 {{name}}", "Open source shot {{name}}", "Mở cảnh nguồn {{name}}"],
  total: ["合计预留 {{amount}}", "Total reservation {{amount}}", "Tổng tạm giữ {{amount}}"],
  totalCharge: ["成功结算合计 {{amount}}", "Total on success {{amount}}", "Tổng khi thành công {{amount}}"],
  partialCharge: ["已知成功结算 {{amount}}（{{n}} 项待定）", "Known success charge {{amount}} ({{n}} unquoted)", "Tổng đã biết khi thành công {{amount}} ({{n}} mục chưa báo giá)"],
  pendingCharge: ["{{n}} 项成功结算额待定", "Success charge pending for {{n}} items", "Phí thành công chưa có cho {{n}} mục"],
};
for (const [i, lang] of ["zh", "en", "vi"].entries()) {
  i18n.addResourceBundle(lang, "referenceImpact", Object.fromEntries(Object.entries(labels).map(([key, values]) => [key, values[i]])), true, false);
}
export const useImpactText = () => useTranslation("referenceImpact");
