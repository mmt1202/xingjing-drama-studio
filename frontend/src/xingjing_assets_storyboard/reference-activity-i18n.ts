import i18n from "@/i18n";
import { useTranslation } from "react-i18next";

const copy = {
  title: ["{{name}} · 参考图制作", "{{name}} · Reference image", "{{name}} · Tạo ảnh tham chiếu"],
  version: ["使用设定 v{{number}}", "Using design v{{number}}", "Dùng thiết kế v{{number}}"],
  unknownVersion: ["未取得此次设定的版本号", "The design version is unavailable", "Chưa có số phiên bản thiết kế"],
  earlierVersion: ["这次使用的是较早版本的设定。", "This image uses an earlier design version.", "Ảnh này dùng phiên bản thiết kế trước đó."],
  sending: ["正在发送已确认的出图要求", "Sending the reviewed image brief", "Đang gửi yêu cầu tạo ảnh đã xác nhận"],
  unconfirmed: ["正在核对平台是否收到这次要求", "Checking whether the request was received", "Đang kiểm tra nền tảng đã nhận yêu cầu chưa"],
  received: ["平台已收到出图要求", "Image request received", "Nền tảng đã nhận yêu cầu tạo ảnh"],
  preparing: ["正在准备绘图输入", "Preparing drawing inputs", "Đang chuẩn bị đầu vào để tạo ảnh"],
  waiting: ["等待图像服务返回候选图", "Waiting for the image service to return candidates", "Đang chờ dịch vụ ảnh trả về ảnh ứng viên"],
  noProgress: ["图像服务尚未报告中间进度。", "The image service has not reported intermediate progress.", "Dịch vụ ảnh chưa báo tiến độ trung gian."],
  checking: ["已发出制作请求，图像服务的结果仍待核对", "The request was sent. The image service’s result is unconfirmed.", "Đã gửi yêu cầu. Kết quả từ dịch vụ ảnh vẫn đang chờ xác minh."],
  publishing: ["图像已返回，正在保存候选图", "Image returned. Saving the candidates.", "Đã nhận ảnh. Đang lưu các ảnh ứng viên."],
  returned: ["候选图已就绪", "Candidates ready", "Ảnh ứng viên đã sẵn sàng"],
  choose: ["可预览候选图，再选择要采用的版本。", "Preview the candidates and choose a version to adopt.", "Xem trước ảnh ứng viên rồi chọn phiên bản muốn dùng."],
  adopted: ["已采用本次候选图", "A candidate from this request was adopted", "Đã sử dụng ảnh ứng viên từ lần tạo này"],
  loadingOutputs: ["制作已完成，正在读取候选图", "Production finished. Loading the candidates.", "Đã tạo xong. Đang tải ảnh ứng viên."],
  noOutputs: ["制作已结束，记录中没有可预览的候选图", "Production finished without a candidate available to preview", "Đã hoàn tất nhưng bản ghi chưa có ảnh ứng viên để xem trước"],
  unavailable: ["暂时无法读取最新进度，正在重新连接", "Latest progress is unavailable. Reconnecting…", "Chưa tải được tiến độ mới nhất. Đang kết nối lại…"],
  unknown: ["正在核对制作进度", "Checking production status", "Đang kiểm tra tiến độ"],
  basis: ["画面依据", "Design used for this image", "Mô tả dùng để tạo ảnh"],
  brief: ["本次画面要求", "Image brief", "Yêu cầu hình ảnh"],
  prompt: ["查看本次出图要求", "View this image brief", "Xem yêu cầu của lần tạo ảnh này"],
  return: ["回到素材查看参考图", "Return to the asset", "Quay lại tư liệu để xem ảnh"],
  confirm: ["确认生成参考图", "Confirm reference image generation", "Xác nhận tạo ảnh tham chiếu"],
} satisfies Record<string, [string, string, string]>;

for (const [index, language] of ["zh", "en", "vi"].entries()) {
  i18n.addResourceBundle(language, "referenceActivity", Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[index]])), true, false);
}
export const useReferenceActivityText = () => useTranslation("referenceActivity");
