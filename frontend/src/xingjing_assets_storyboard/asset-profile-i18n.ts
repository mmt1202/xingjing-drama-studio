import i18n from "@/i18n";
import { useTranslation } from "react-i18next";
import type { AssetItem, AssetType } from "./contracts";

export const profileDetails = {
  character: ["appearance", "personality", "speakingStyle"],
  scene: ["environment", "lighting", "timeOfDay"],
  prop: ["purpose", "material", "continuity"],
  costume: ["setting", "material", "continuity"],
  voice: ["timbre", "language", "emotion"],
} as const satisfies Record<AssetType, readonly string[]>;

export function profileLabel(type: AssetType, key: string) {
  return type === "costume" && key === "material" ? "fabric" : key;
}

const zh = {
  draftAttachments: "这份档案使用的附件 · {{files}}",
  visionRequired: "当前起草模型不能读取图片。请在档案的模型设置中选择支持图片的模型，或移除附件后再起草。",
  attachmentUnavailable: "无法读取本次起草的附件。请移除失效的文件，或重新添加图片、视频后再起草。",
  visualWorkflow: "{{name}}的制作提示词", profileWorkflow: "{{name}}的档案提示词", draftWithBrief: "按提示词起草档案",
  briefSources: "创作资料 · {{sources}}", scriptSource: "剧本摘录", projectStyle: "项目画风",
  characterStart: "为「{{name}}」画一张角色参考图。让全身入画，看清体态和标志性外观，用表情和姿势表现性格。",
  sceneStart: "为「{{name}}」画一张场景参考图。画清空间布局，让光线和时段体现这个地方的氛围。",
  propStart: "为「{{name}}」画一张道具参考图。让物件完整入画，画清轮廓、材质和使用时能看见的细节。",
  costumeStart: "为「{{name}}」画一张服装参考图，画清轮廓、配色、面料和穿着方式。",
  voiceStart: "描述{{name}}的音色、语言、语速和情绪变化。",
  shape: "外形", atmosphere: "氛围", sceneSetting: "内外景", sourceDetail: "相关设定", fromAdopted: "沿用已采用的造型",
  replyRecord: "回复记录编号",
  draftScope: "这次要写的内容包括{{fields}}。", fieldSeparator: "、",
  name: "资产名称", description: "资产说明", appearance: "角色外观", personality: "角色性格", speakingStyle: "说话方式",
  environment: "场景环境", lighting: "场景光线", timeOfDay: "场景时段", purpose: "道具用途", material: "道具材质", fabric: "服装面料",
  continuity: "镜头间要保持的细节", setting: "服装设定", timbre: "声音音色", language: "声音语言", emotion: "情绪范围",
  title: "用 AI 写初稿", intro: "起草时可以看到 AI 参考了哪些资料、为什么这样写，再挑选要填入的建议。",
  characterAiIntro: "让 AI 起草人物设定，查看它采用的依据和写法。也可以聊外观、性格或说话方式，到了角色画板还能接着聊。",
  replyTitle: "AI 创作回复", requesting: "正在提交起草请求", recovering: "正在查找上次回复", reading: "已读取创作资料",
  draftBody: "草稿正文", fullDraft: "查看完整草稿", writing: "正在起草", replying: "正在写正文", ready: "回复已完成", interrupted: "回复未完整收到", stillRunning: "仍在起草",
  yourDirection: "你的要求", sourceScript: "已参考「{{name}}」的资料和相关剧本。", sourceAsset: "本次依据「{{name}}」的现有资料起草。",
  viewExcerpt: "查看引用的剧本片段", retrieve: "查看上次回复", previousReply: "你在这个版本起草过。可以取回那次回复，继续挑选建议。", newDraft: "结束查看，准备一份新初稿",
  unavailable: "这次起草没有可取回的结果。可以重新起草。", lostConnection: "与这次回复的连接已中断。点「查看上次回复」可以查询原来的请求。",
  generate: "帮我起草", again: "换一版建议", working: "正在起草…", direction: "告诉 AI 你的想法（选填）",
  directionHint: "例如，希望画面保留年代感，光线更柔和",
  review: "选择要填入的建议", fromScript: "已参考这项资产对应的剧本片段。", fromAsset: "本次依据资产名称、已有设定和你的创作想法起草。",
  reviewHint: "已为你勾选空白项。勾选有内容的字段，会替换该项文字。",
  current: "当前内容", empty: "尚未填写", apply: "填入所选 {{count}} 项", dismiss: "收起建议", same: "现有设定与建议一致，可以直接继续编辑。",
  applied: "已填入 {{count}} 项。可以继续修改，满意后点「保存资料」。",
  form: "基本资料", saving: "正在保存…", save: "保存资料", unsaved: "有未保存的修改",
  fail: "这次没能取得完整建议。可以重新起草，也可以继续编辑资料。", progress: "这次初稿还在生成。稍后点「查看上次回复」即可查询结果。",
  denied: "当前账号无法为这项资产生成建议。", stale: "这项资产已有新版本。请先处理当前修改，再重新打开资产获取建议。",
  invalid: "填写的内容较长，请缩短创作想法或设定后再试。", voiceLink: "关联声音（选填）", characterLink: "关联角色（选填）",
  linksHint: "从项目已有资产中选择。", choose: "选择资产", none: "暂不关联", existing: "已关联的资产", remove: "移除关联",
  more: "加载更多", loading: "正在读取可选资产…", noLinks: "项目里还没有此类资产。", linkFailed: "暂时无法读取可选资产。", retry: "重试",
};
const en: typeof zh = {
  draftAttachments: "Attachments used for this draft · {{files}}",
  visionRequired: "This drafting model cannot read images. Choose a vision-capable model in the profile model settings, or remove the attachments and draft again.",
  attachmentUnavailable: "A draft attachment could not be read. Remove the unavailable file or attach the image or video again, then retry.",
  visualWorkflow: "Production brief for {{name}}", profileWorkflow: "Profile brief for {{name}}", draftWithBrief: "Draft a profile from this brief",
  briefSources: "Source material · {{sources}}", scriptSource: "Script excerpt", projectStyle: "Project art direction",
  characterStart: "Draw a character reference for {{name}}. Show the full figure and its distinguishing features. Let expression and posture convey personality.",
  sceneStart: "Draw a location reference for {{name}}. Show the layout and use the light and time of day to convey the atmosphere.",
  propStart: "Draw a prop reference for {{name}}. Show the whole object, its shape and material, and the details visible when it is used.",
  costumeStart: "Draw a costume reference for {{name}} showing the silhouette, colors, fabric and how it is worn.",
  voiceStart: "Describe the timbre, language, pace and emotional range of {{name}}.",
  shape: "Shape", atmosphere: "Atmosphere", sceneSetting: "Interior or exterior", sourceDetail: "Source detail", fromAdopted: "Keep from the adopted design",
  replyRecord: "Reply record ID",
  draftScope: "This draft covers {{fields}}.", fieldSeparator: ", ",
  name: "Asset name", description: "Description", appearance: "Appearance", personality: "Personality", speakingStyle: "Speaking style",
  environment: "Setting", lighting: "Lighting", timeOfDay: "Time of day", purpose: "Prop use", material: "Prop material", fabric: "Fabric",
  continuity: "Details to keep between shots", setting: "Costume design", timbre: "Timbre", language: "Language and accent", emotion: "Emotional range",
  title: "Draft with AI", intro: "Follow the sources and creative choices behind the draft, then choose which suggestions to use.",
  characterAiIntro: "Follow the sources and choices behind a character draft, or discuss appearance, personality and speech with AI and continue on the drawing board.",
  replyTitle: "AI creative reply", requesting: "Sending draft request", recovering: "Looking up your last reply", reading: "Source material reviewed",
  draftBody: "Draft", fullDraft: "View the full draft", writing: "Drafting", replying: "Writing the draft", ready: "Reply complete", interrupted: "Reply incomplete", stillRunning: "Still drafting",
  yourDirection: "Your direction", sourceScript: "Used the profile for “{{name}}” and its related script.", sourceAsset: "Used the current profile for “{{name}}”.",
  viewExcerpt: "Read the script excerpt", retrieve: "View previous reply", previousReply: "You requested a draft for this version. Retrieve the reply to continue reviewing suggestions.", newDraft: "Leave this reply and prepare a new draft",
  unavailable: "There is no completed reply to retrieve. You can start a new draft.", lostConnection: "The connection was interrupted. Select View previous reply to check the original request.",
  generate: "Generate suggestions", again: "Generate again", working: "Drafting suggestions…", direction: "Add creative direction (optional)",
  directionHint: "For example, keep the period details and soften the lighting",
  review: "Choose suggestions to use", fromScript: "Based on the script excerpt linked to this asset.", fromAsset: "Based on the asset name, current details and your direction.",
  reviewHint: "Empty fields are selected. Selecting a filled field will replace its current text.",
  current: "Current text", empty: "Empty", apply: "Apply {{count}} suggestions", dismiss: "Dismiss suggestions", same: "The suggestions match your current details. You can continue editing.",
  applied: "Applied {{count}} suggestions. Make any edits, then select Save profile.",
  form: "Profile details", saving: "Saving…", save: "Save profile", unsaved: "Unsaved changes",
  fail: "The full reply could not be retrieved. Start a new draft or keep editing your profile.", progress: "The draft is still in progress. Select View previous reply again in a moment.",
  denied: "Your account cannot generate suggestions for this asset.", stale: "A newer asset version is available. Finish your edits and reopen the asset before requesting suggestions.",
  invalid: "The input is too long. Shorten the direction or asset details and try again.", voiceLink: "Linked voice (optional)", characterLink: "Linked characters (optional)",
  linksHint: "Choose from existing project assets.", choose: "Choose an asset", none: "No link", existing: "Previously linked asset", remove: "Remove link",
  more: "Load more", loading: "Loading available assets…", noLinks: "This project has no assets of this type yet.", linkFailed: "Available assets could not be loaded.", retry: "Retry",
};
const vi: typeof zh = {
  draftAttachments: "Tệp đã dùng cho bản nháp · {{files}}",
  visionRequired: "Mô hình viết hồ sơ này không đọc được ảnh. Hãy chọn mô hình hỗ trợ ảnh trong cài đặt mô hình của hồ sơ hoặc gỡ tệp đính kèm rồi soạn lại.",
  attachmentUnavailable: "Không đọc được tệp đính kèm dùng để soạn hồ sơ. Hãy gỡ tệp đó hoặc thêm lại ảnh, video rồi thử lại.",
  visualWorkflow: "Yêu cầu sáng tác cho {{name}}", profileWorkflow: "Yêu cầu viết hồ sơ cho {{name}}", draftWithBrief: "Soạn hồ sơ theo yêu cầu này",
  briefSources: "Tư liệu sáng tác · {{sources}}", scriptSource: "Trích đoạn kịch bản", projectStyle: "Phong cách hình ảnh của dự án",
  characterStart: "Vẽ ảnh tham khảo cho nhân vật {{name}}. Thể hiện toàn thân và các nét ngoại hình đặc trưng. Dùng nét mặt và tư thế để thể hiện tính cách.",
  sceneStart: "Vẽ ảnh tham khảo cho bối cảnh {{name}}. Thể hiện rõ bố cục không gian, dùng ánh sáng và thời điểm để gợi bầu không khí ở đây.",
  propStart: "Vẽ ảnh tham khảo cho đạo cụ {{name}}. Thể hiện trọn vật thể, hình dáng, chất liệu và những chi tiết nhìn thấy khi sử dụng.",
  costumeStart: "Vẽ ảnh tham khảo cho trang phục {{name}}, thể hiện rõ phom dáng, màu sắc, chất vải và cách mặc.",
  voiceStart: "Mô tả âm sắc, ngôn ngữ, tốc độ nói và sắc thái cảm xúc của {{name}}.",
  shape: "Hình dáng", atmosphere: "Không khí", sceneSetting: "Nội cảnh hoặc ngoại cảnh", sourceDetail: "Chi tiết từ tư liệu", fromAdopted: "Giữ từ tạo hình đã chọn",
  replyRecord: "Mã bản ghi phản hồi",
  draftScope: "Bản nháp này gồm {{fields}}.", fieldSeparator: ", ",
  name: "Tên tài sản", description: "Mô tả", appearance: "Ngoại hình", personality: "Tính cách", speakingStyle: "Cách nói",
  environment: "Bối cảnh", lighting: "Ánh sáng", timeOfDay: "Thời điểm", purpose: "Công dụng đạo cụ", material: "Chất liệu đạo cụ", fabric: "Chất liệu vải",
  continuity: "Chi tiết cần giữ giữa các cảnh quay", setting: "Kiểu trang phục", timbre: "Âm sắc", language: "Ngôn ngữ và giọng vùng miền", emotion: "Dải cảm xúc",
  title: "Nhờ AI viết nháp", intro: "Xem AI dựa vào tài liệu nào và vì sao chọn cách viết đó, rồi chọn gợi ý để điền vào hồ sơ.",
  characterAiIntro: "Xem nguồn tham khảo và cách AI viết bản nháp nhân vật. Bạn cũng có thể trao đổi về ngoại hình, tính cách hoặc cách nói, rồi tiếp tục trên bảng vẽ.",
  replyTitle: "Phản hồi sáng tạo của AI", requesting: "Đang gửi yêu cầu viết nháp", recovering: "Đang tìm phản hồi trước", reading: "Đã đọc tài liệu tham khảo",
  draftBody: "Nội dung bản nháp", fullDraft: "Xem toàn bộ bản nháp", writing: "Đang soạn thảo", replying: "Đang viết bản nháp", ready: "Đã trả lời xong", interrupted: "Phản hồi chưa đầy đủ", stillRunning: "Vẫn đang soạn thảo",
  yourDirection: "Yêu cầu của bạn", sourceScript: "Đã tham khảo hồ sơ “{{name}}” và kịch bản liên quan.", sourceAsset: "Đã sử dụng hồ sơ hiện tại của “{{name}}”.",
  viewExcerpt: "Xem trích đoạn kịch bản", retrieve: "Xem phản hồi trước", previousReply: "Bạn đã yêu cầu bản nháp cho phiên bản này. Hãy mở lại phản hồi để tiếp tục chọn gợi ý.", newDraft: "Đóng phản hồi này và chuẩn bị bản nháp mới",
  unavailable: "Chưa có phản hồi hoàn chỉnh để lấy lại. Bạn có thể yêu cầu bản nháp mới.", lostConnection: "Kết nối đã bị gián đoạn. Chọn Xem phản hồi trước để kiểm tra yêu cầu ban đầu.",
  generate: "Tạo gợi ý", again: "Tạo lại gợi ý", working: "Đang soạn gợi ý…", direction: "Thêm ý tưởng sáng tạo (tùy chọn)",
  directionHint: "Ví dụ, giữ nét đặc trưng của thời kỳ và dùng ánh sáng dịu hơn",
  review: "Chọn gợi ý để điền", fromScript: "Đã tham khảo đoạn kịch bản gắn với tài sản này.", fromAsset: "Dựa trên tên tài sản, thông tin hiện có và ý tưởng của bạn.",
  reviewHint: "Các ô trống đã được chọn. Chọn ô đang có nội dung sẽ thay phần chữ trong ô đó.",
  current: "Nội dung hiện tại", empty: "Chưa điền", apply: "Điền {{count}} gợi ý", dismiss: "Đóng gợi ý", same: "Gợi ý trùng với thông tin hiện có. Bạn có thể tiếp tục chỉnh sửa.",
  applied: "Đã điền {{count}} gợi ý. Bạn có thể chỉnh sửa rồi chọn Lưu hồ sơ.",
  form: "Thông tin cơ bản", saving: "Đang lưu…", save: "Lưu hồ sơ", unsaved: "Có thay đổi chưa lưu",
  fail: "Chưa nhận được toàn bộ phản hồi. Bạn có thể yêu cầu bản nháp mới hoặc tiếp tục chỉnh sửa hồ sơ.", progress: "AI vẫn đang viết nháp. Lát nữa hãy chọn Xem phản hồi trước để lấy kết quả.",
  denied: "Tài khoản của bạn không thể tạo gợi ý cho tài sản này.", stale: "Đã có phiên bản mới. Hãy xử lý các chỉnh sửa và mở lại tài sản trước khi tạo gợi ý.",
  invalid: "Nội dung quá dài. Hãy rút gọn ý tưởng hoặc thông tin tài sản rồi thử lại.", voiceLink: "Giọng nói liên kết (tùy chọn)", characterLink: "Nhân vật liên kết (tùy chọn)",
  linksHint: "Chọn từ các tài sản hiện có của dự án.", choose: "Chọn tài sản", none: "Không liên kết", existing: "Tài sản đã liên kết", remove: "Bỏ liên kết",
  more: "Tải thêm", loading: "Đang tải tài sản…", noLinks: "Dự án chưa có tài sản thuộc loại này.", linkFailed: "Chưa tải được danh sách tài sản.", retry: "Thử lại",
};
for (const [language, resource] of Object.entries({ zh, en, vi })) i18n.addResourceBundle(language, "assetProfile", resource, true, false);
const briefFields = {
  character: ["appearance", "personality"], scene: ["environment", "setting", "timeOfDay", "lighting", "atmosphere"],
  prop: ["shape", "material", "purpose", "continuity"], costume: ["setting", "material", "continuity"],
  voice: ["timbre", "language", "emotion"],
} as const satisfies Record<AssetType, readonly string[]>;

function briefExcerpt(value: string) {
  const text = value.trim().replace(/\s+/gu, " ");
  if (text.length <= 240) return text;
  const leading = text.slice(0, 240);
  const boundary = Math.max(...["。", "！", "？", ". ", "! ", "? "].map(mark => leading.lastIndexOf(mark)));
  return boundary >= 45 ? leading.slice(0, boundary + 1) : leading.trimEnd() + "…";
}

export function initialAssetBrief(asset: AssetItem, edited: Readonly<Record<string, string>> = {}) {
  const name = edited.name?.trim() || asset.name;
  const opening = i18n.t(`assetProfile:${asset.type}Start`, { name });
  const metadata = { ...asset.metadata, ...edited };
  const fields = briefFields[asset.type];
  const details = new Map<string, string>();
  const line = (label: string, value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return;
    const detail = briefExcerpt(value);
    if (!details.has(detail)) details.set(detail, i18n.t("assetProfile:" + label) + " · " + detail);
  };
  const firstField = metadata[fields[0]];
  if (typeof firstField !== "string" || !firstField.trim()) {
    const excerpt = asset.creativeSource?.scriptExcerpt?.split(/\n|(?<=[。！？!?])|(?<=\.)\s+/u)
      .find(part => part.includes(name) && !part.trimStart().startsWith(name + "：") && !part.trimStart().startsWith(name + ":"));
    line("sourceDetail", (edited.description ?? asset.description)?.trim() || excerpt);
  }
  for (const key of fields) {
    line(asset.type === "scene" && key === "setting" ? "sceneSetting" : profileLabel(asset.type, key), metadata[key]);
  }
  const prior = asset.adoptedArtwork?.image_generation?.creatorDirection?.trim() || asset.creativeSource?.referenceDirection?.trim();
  const current = [opening, ...details.values()].join("\n");
  if (prior === current || prior?.startsWith(current + "\n")) return prior;
  if (prior && !details.size) line("fromAdopted", prior);
  return [opening, ...details.values()].join("\n");
}
export function useAssetProfileTranslation() { return useTranslation("assetProfile"); }
