import i18n from "@/i18n";
import { useTranslation } from "react-i18next";

const zh = {
  checkingList: "核对本集清单…", useList: "使用本集素材，去做画面", emptyList: "这集还没有提取素材。先从定稿剧本整理出角色和场景。", chooseList: "这集有多份可选清单，请先选定制作版本。", changedList: "本集资料已更新或读取失败，请重新核对。", bindPermission: "请项目负责人确认本集使用的素材清单。", extractList: "提取本集素材", chooseEpisodeList: "选择本集清单",
  journey: "本集制作步骤", script: "写剧本", assets: "定角色、场景和道具", shots: "做分镜与画面", pictures: "做画面", film: "配音与剪辑", delivery: "预览与导出",
  tools: "全剧工作区", overview: "全剧进度", episodes: "分集目录与批量制作", shared: "全剧素材与美术方向", history: "历史版本", tasks: "制作记录",
  choose: "切换剧集", find: "输入集数或标题", empty: "没有找到这集", all: "全剧", close: "关闭", episode: "第 {{n}} 集", library: "项目库",
  current: "当前步骤", summary: "请有此权限的项目成员协助，或切换到你可以查看的步骤。", diagnostic: "客服查询编号",
  sourceGate: "本集需要先确认剧本，才能整理对应的角色、场景和道具。", toScript: "打开本集剧本", toEdit: "打开本集剪辑",
  exportGate: "本集还没有选定成片。请先在剪辑里渲染成片，再回来试看和下载。", bindFinal: "选择本集成片", ready: "已准备好",
  continue: "继续制作", shotsReady: "已采用画面 {{done}} / {{total}} 镜", materialsReady: "本集素材已准备好", import: "导入小说或剧本",
};
const en: typeof zh = {
  checkingList: "Checking episode assets…", useList: "Use these assets and make visuals", emptyList: "Extract the cast and settings from the confirmed script first.", chooseList: "Choose the material set to use for this episode.", changedList: "The list changed or could not be read. Check it again.", bindPermission: "Ask a project manager to choose the material set.", extractList: "Extract episode assets", chooseEpisodeList: "Choose an asset set",
  journey: "Episode production steps", script: "Write script", assets: "Cast, settings & props", shots: "Shots & visuals", pictures: "Make visuals", film: "Sound & edit", delivery: "Preview & export",
  tools: "Project workspace", overview: "Project progress", episodes: "Episodes & batch production", shared: "Shared assets & art direction", history: "Version history", tasks: "Production history",
  choose: "Switch episode", find: "Find by episode or title", empty: "No matching episodes", all: "All episodes", close: "Close", episode: "Episode {{n}}", library: "Projects",
  current: "Current step", summary: "Ask a project member with access for help, or open a step available to you.", diagnostic: "Support reference",
  sourceGate: "Confirm this episode’s script to prepare its cast, settings and props.", toScript: "Open episode script", toEdit: "Open episode edit",
  exportGate: "Choose a finished cut for this episode. Render it in the editor, then return to preview and download it.", bindFinal: "Choose episode cut", ready: "Ready",
  continue: "Continue production", shotsReady: "{{done}} of {{total}} shots have selected visuals", materialsReady: "Episode assets are ready", import: "Import a novel or script",
};
const vi: typeof zh = {
  checkingList: "Đang kiểm tra tài sản…", useList: "Dùng tài sản này và tạo hình ảnh", emptyList: "Hãy trích nhân vật và bối cảnh từ kịch bản đã chốt.", chooseList: "Hãy chọn bộ tài sản dùng cho tập này.", changedList: "Danh sách đã đổi hoặc chưa tải được. Hãy kiểm tra lại.", bindPermission: "Nhờ người quản lý chọn bộ tài sản của tập.", extractList: "Trích tài sản của tập", chooseEpisodeList: "Chọn bộ tài sản",
  journey: "Các bước sản xuất tập", script: "Viết kịch bản", assets: "Nhân vật, bối cảnh và đạo cụ", shots: "Cảnh quay và hình ảnh", pictures: "Tạo hình ảnh", film: "Âm thanh và dựng phim", delivery: "Xem và xuất phim",
  tools: "Không gian toàn phim", overview: "Tiến độ toàn phim", episodes: "Danh mục tập và sản xuất hàng loạt", shared: "Tư liệu chung và mỹ thuật", history: "Lịch sử phiên bản", tasks: "Lịch sử sản xuất",
  choose: "Chuyển tập", find: "Nhập số tập hoặc tên", empty: "Không tìm thấy tập phù hợp", all: "Toàn phim", close: "Đóng", episode: "Tập {{n}}", library: "Dự án",
  current: "Bước hiện tại", summary: "Nhờ thành viên có quyền hỗ trợ hoặc mở một bước bạn có thể xem.", diagnostic: "Mã hỗ trợ",
  sourceGate: "Xác nhận kịch bản tập này để chuẩn bị nhân vật, bối cảnh và đạo cụ.", toScript: "Mở kịch bản tập", toEdit: "Mở bàn dựng của tập",
  exportGate: "Tập này chưa chọn bản phim hoàn chỉnh. Hãy kết xuất ở bàn dựng rồi quay lại để xem và tải xuống.", bindFinal: "Chọn bản phim của tập", ready: "Đã sẵn sàng",
  continue: "Tiếp tục sản xuất", shotsReady: "Đã chọn hình cho {{done}} / {{total}} cảnh quay", materialsReady: "Tư liệu của tập đã sẵn sàng", import: "Nhập tiểu thuyết hoặc kịch bản",
};
for (const [language, values] of Object.entries({ zh, en, vi })) i18n.addResourceBundle(language, "creatorJourney", values, true, false);
export const useJourneyText = () => useTranslation("creatorJourney");
