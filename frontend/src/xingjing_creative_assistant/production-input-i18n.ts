import i18n from "@/i18n";
import { useTranslation } from "react-i18next";

const copy = {
  generationPrompt: ["将用于生成的提示词", "Prompt for generation", "Lời nhắc dùng để tạo"],
  reviewDetails: ["参考与生成参数", "References and settings", "Tư liệu và thông số"],
  referenceCount: ["{{count}} 项参考", "{{count}} references", "{{count}} tư liệu"],
  referenceCount_one: ["{{count}} 项参考", "{{count}} reference", "{{count}} tư liệu"],
  summary: ["本次制作规格", "Output settings", "Thiết lập đầu ra"],
  ratio: ["输出画幅", "Aspect ratio", "Tỷ lệ khung hình"],
  size: ["分辨率", "Resolution", "Độ phân giải"],
  count: ["候选数量", "Candidates", "Số bản đề xuất"],
  duration: ["时长", "Duration", "Thời lượng"],
  seconds: ["{{value}} 秒", "{{value}} sec", "{{value}} giây"],
  conflict: ["提示词要求 {{ratios}}，输出画幅为 {{output}}。请调整画幅或提示词，再核对提交。", "The prompt asks for {{ratios}} and the output is set to {{output}}. Choose a matching ratio or edit the prompt, then review it again.", "Lời nhắc yêu cầu {{ratios}}, còn đầu ra là {{output}}. Chọn tỷ lệ phù hợp hoặc sửa lời nhắc rồi kiểm tra lại."],
  sent: ["实际发送的视觉参考", "Visual references sent", "Tư liệu hình ảnh được gửi"],
  noReferences: ["这次只用文字生成。", "This generation uses text input.", "Lần tạo này dùng đầu vào văn bản."],
  version: ["第 {{version}} 版", "Version {{version}}", "Phiên bản {{version}}"],
  character: ["人物造型", "Character appearance", "Tạo hình nhân vật"],
  scene: ["场景参考", "Location reference", "Tham chiếu bối cảnh"],
  prop: ["道具参考", "Prop reference", "Tham chiếu đạo cụ"],
  attachment: ["上传参考", "Uploaded reference", "Tư liệu tải lên"],
  candidate: ["已有画面", "Existing visual", "Hình ảnh có sẵn"],
  image_generation: ["参考图", "Reference image", "Ảnh tham chiếu"],
  character_turnaround: ["三视图", "Turnaround", "Ba góc nhìn"],
  character_expressions: ["表情图", "Expression sheet", "Bảng biểu cảm"],
  reuseSource: ["沿用「{{name}}」", "Reused from {{name}}", "Dùng lại từ {{name}}"],
  continuity: ["本次参考的连戏状态", "Story states for this generation", "Trạng thái dùng cho lần tạo này"],
};

for (const [index, language] of ["zh", "en", "vi"].entries()) {
  i18n.addResourceBundle(language, "productionInput", Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[index]])), true, false);
}

export function useProductionInputText() {
  return useTranslation("productionInput");
}
