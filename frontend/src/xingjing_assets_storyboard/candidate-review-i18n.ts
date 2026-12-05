import { useTranslation } from "react-i18next";
import i18n from "@/i18n";

const items = {
  review: ["审看这条视频", "Review this clip", "Duyệt video này"],
  strip: ["视频取帧", "Clip frames", "Khung hình video"],
  reading: ["正在读取候选帧…", "Reading frames…", "Đang đọc khung hình…"],
  noFrames: ["此浏览器未能提取缩略帧，可用播放器定位。", "Frame previews are unavailable. Seek in the player.", "Không đọc được ảnh khung hình. Hãy tua trong trình phát."],
  at: ["定位到 {{time}}", "Seek to {{time}}", "Tới {{time}}"],
  seekExact: ["输入秒数定位", "Seek to an exact time", "Tới thời điểm chính xác"],
  seconds: ["播放位置（秒）", "Playhead in seconds", "Vị trí phát (giây)"],
  go: ["定位", "Go", "Đi tới"],
  mark: ["标记此刻", "Mark this moment", "Đánh dấu lúc này"],
  issue: ["哪里需要改", "What needs to change?", "Điểm cần sửa"],
  placeholder: ["例如，转身时右手突然消失", "For example, the right hand disappears during the turn", "Ví dụ, tay phải biến mất khi xoay người"],
  keep: ["需要保留的细节", "Details to preserve", "Chi tiết cần giữ"],
  keepExample: ["例如，保留走位、服装和侧光", "For example, keep the blocking, wardrobe and side light", "Ví dụ, giữ vị trí, trang phục và ánh sáng bên"],
  end: ["以播放位置为终点", "End at playhead", "Kết thúc tại vị trí phát"],
  point: ["改为单个时间点", "Use a single point", "Dùng một thời điểm"],
  invalidEnd: ["先把视频移到标记之后，再设终点。", "Seek past the mark to set an end.", "Tua qua điểm đánh dấu để đặt điểm cuối."],
  save: ["保存批注", "Save note", "Lưu ghi chú"],
  cancel: ["取消", "Cancel", "Hủy"],
  records: ["本条视频的批注", "Notes on this clip", "Ghi chú của video"],
  retry: ["重试", "Retry", "Thử lại"],
  loadFailed: ["批注读取失败。", "Could not load notes.", "Không tải được ghi chú."],
  saveFailed: ["批注未保存，可重试。", "Could not save this change. Retry.", "Không lưu được thay đổi. Hãy thử lại."],
  revise: ["按批注修改片段", "Revise this interval", "Sửa đoạn theo ghi chú"],
  compare: ["对比此刻", "Compare at this moment", "So sánh tại thời điểm này"],
  fixed: ["标为已解决", "Mark resolved", "Đánh dấu đã xử lý"],
  reopen: ["重新打开", "Reopen", "Mở lại"],
  resolved: ["已解决", "Resolved", "Đã xử lý"],
  revision: ["批注 · {{time}}", "Review note · {{time}}", "Ghi chú · {{time}}"],
  editingRange: ["在原视频 {{time}} 处修改：{{change}}", "Change at {{time}} in the source clip: {{change}}", "Sửa tại {{time}} trong video nguồn: {{change}}"],
  lineUp: ["已按原片的修改区间对齐", "Aligned to the edit interval in the source", "Đã đồng bộ theo đoạn sửa trong video nguồn"],
  origin: ["回看原批注并对比 · {{time}}", "Compare with the original note · {{time}}", "Đối chiếu với ghi chú gốc · {{time}}"],
  noOverlap: ["两条片段没有重合的时间，可分别播放查看。", "These clips do not overlap. Play them independently.", "Hai đoạn không trùng thời gian. Có thể phát riêng từng đoạn."],
  other: ["对比候选", "Compare with", "So sánh với"],
  loadingNotes: ["正在读取批注…", "Loading notes…", "Đang tải ghi chú…"],
};
for (const [index, language] of ["zh", "en", "vi"].entries()) {
  i18n.addResourceBundle(language, "candidateReview", Object.fromEntries(Object.entries(items).map(([key, translations]) => [key, translations[index]])), true, false);
}
export const useCandidateReviewText = () => useTranslation("candidateReview").t;
