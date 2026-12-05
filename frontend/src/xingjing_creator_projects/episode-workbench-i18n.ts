import i18n from "@/i18n";

const copy = {
  workbench: ["剧集工作台", "Episode workspace", "Không gian sản xuất tập"],
  openFreeCanvas: ["自由画布", "Free canvas", "Bảng vẽ tự do"],
  scriptConfirmed: ["剧本已定稿", "Script confirmed", "Kịch bản đã chốt"],
  cutReady: ["成片已选定", "Final cut selected", "Đã chọn bản dựng"],
  workbenchScene: ["未分场镜头", "Shots without a scene", "Cảnh quay chưa phân nhóm"],
  workbenchDirectory: ["场与镜头", "Scenes and shots", "Phân cảnh và cảnh quay"],
  workbenchAdopted: ["已采用", "Adopted", "Đã chọn"],
  workbenchRunning: ["制作中", "In progress", "Đang sản xuất"],
  workbenchCandidate: ["有候选", "Candidate ready", "Có bản đề xuất"],
  workbenchMissing: ["待制作", "To produce", "Cần sản xuất"],
  workbenchOpenShot: ["打开镜头制作", "Open shot workspace", "Mở bảng cảnh quay"],
  workbenchPreview: ["按场试看画面", "Preview scene visuals", "Xem thử hình ảnh theo phân cảnh"],
  workbenchClosePreview: ["收起试看", "Close preview", "Đóng bản xem thử"],
  workbenchEmptyShot: ["这一镜还没有画面。", "This shot has no visual yet.", "Cảnh quay này chưa có hình."],
  workbenchEmptyEpisode: ["本集的分场镜头和画面将在这里显示。", "The shots and visuals for this episode will appear here.", "Cảnh quay và hình ảnh của tập sẽ xuất hiện ở đây."],
  workbenchReading: ["正在读取本集镜头…", "Loading episode shots…", "Đang tải cảnh quay của tập…"],
  workbenchReadFailed: ["暂时未能读取本集镜头。", "Episode shots could not be loaded.", "Chưa thể tải cảnh quay của tập."],
  workbenchRetry: ["重新读取", "Load again", "Tải lại"],
  workbenchReturn: ["返回本集工作台", "Back to episode workspace", "Về không gian sản xuất tập"],
};

for (const [index, language] of ["zh", "en", "vi"].entries()) {
  i18n.addResourceBundle(language, "creatorJourney", Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[index]])), true, false);
}
