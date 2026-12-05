import i18n from "@/i18n";
import { useTranslation } from "react-i18next";

const messages = {
  "zh": {
    "GENERATION_MINIMAX_CREDENTIAL_UNAVAILABLE": "视频服务的密钥尚未配置，请联系管理员处理。",
    "GENERATION_MINIMAX_CREDENTIAL_CHANGED": "视频服务密钥已变更，请联系管理员核对原任务。",
    "GENERATION_MINIMAX_PARAMETERS_INVALID": "请使用 4～15 秒、768P 或 2K，并检查参考图片和画面比例。",
    "GENERATION_MINIMAX_PRICE_UNAVAILABLE": "当前视频规格超出已配置的费用预留范围，请联系管理员调整。",
    "GENERATION_MINIMAX_SUBMISSION_UNKNOWN": "正在核对视频服务是否收到请求，请保留原任务，避免重复生成和扣费。",
    "GENERATION_MINIMAX_AUTH_FAILED": "MiniMax 拒绝了当前密钥，请联系管理员检查密钥及视频模型权限。",
    "GENERATION_MINIMAX_BALANCE_INSUFFICIENT": "MiniMax 账户余额不足，本次视频未开始生成。请为 MiniMax 账户充值后重试。",
    "GENERATION_MINIMAX_CONTENT_REJECTED": "MiniMax 未接受这次制作要求或素材，请调整后重试。",
    "GENERATION_MINIMAX_RATE_LIMITED": "MiniMax 当前请求较多，请稍后重试。",
    "GENERATION_MINIMAX_GENERATION_FAILED": "MiniMax 视频生成失败，预留费用已释放。可调整要求后重新生成。",
    "GENERATION_MINIMAX_CANCELLED": "视频生成已在 MiniMax 取消。",
    "GENERATION_MINIMAX_GATEWAY_CONFLICT": "视频服务配置冲突，请联系管理员检查生成通道。",
    "GENERATION_MINIMAX_INVALID_RESULT": "视频结果需要核对，请保留原任务并联系管理员。"
  },
  "en": {
    "GENERATION_MINIMAX_CREDENTIAL_UNAVAILABLE": "The video service credential is unavailable. Ask an administrator to configure it.",
    "GENERATION_MINIMAX_CREDENTIAL_CHANGED": "The video credential changed. Ask an administrator to reconcile the original task.",
    "GENERATION_MINIMAX_PARAMETERS_INVALID": "Use 4–15 seconds at 768P or 2K and check your reference images and aspect ratio.",
    "GENERATION_MINIMAX_PRICE_UNAVAILABLE": "The video settings exceed the configured cost reservation. Ask an administrator to review it.",
    "GENERATION_MINIMAX_SUBMISSION_UNKNOWN": "The submission is being reconciled. Keep the original task to avoid duplicate generation and charges.",
    "GENERATION_MINIMAX_AUTH_FAILED": "MiniMax rejected the credential. Ask an administrator to check the key and video model access.",
    "GENERATION_MINIMAX_BALANCE_INSUFFICIENT": "The MiniMax account has insufficient balance. Generation did not start. Top up MiniMax before retrying.",
    "GENERATION_MINIMAX_CONTENT_REJECTED": "MiniMax did not accept these instructions or media. Revise them before retrying.",
    "GENERATION_MINIMAX_RATE_LIMITED": "MiniMax is rate limiting requests. Try again later.",
    "GENERATION_MINIMAX_GENERATION_FAILED": "MiniMax video generation failed and the reservation was released. Revise your request and try again.",
    "GENERATION_MINIMAX_CANCELLED": "Video generation was cancelled at MiniMax.",
    "GENERATION_MINIMAX_GATEWAY_CONFLICT": "Video provider configurations conflict. Ask an administrator to check the generation channel.",
    "GENERATION_MINIMAX_INVALID_RESULT": "The video result needs reconciliation. Keep the original task and contact an administrator."
  },
  "vi": {
    "GENERATION_MINIMAX_CREDENTIAL_UNAVAILABLE": "Thông tin xác thực video chưa khả dụng. Hãy liên hệ quản trị viên.",
    "GENERATION_MINIMAX_CREDENTIAL_CHANGED": "Thông tin xác thực video đã thay đổi. Nhờ quản trị viên kiểm tra tác vụ gốc.",
    "GENERATION_MINIMAX_PARAMETERS_INVALID": "Chọn 4–15 giây, 768P hoặc 2K và kiểm tra ảnh tham chiếu cùng tỷ lệ khung hình.",
    "GENERATION_MINIMAX_PRICE_UNAVAILABLE": "Cấu hình video vượt mức chi phí được giữ trước. Nhờ quản trị viên kiểm tra.",
    "GENERATION_MINIMAX_SUBMISSION_UNKNOWN": "Đang xác minh yêu cầu. Giữ tác vụ gốc để tránh tạo trùng và tính phí trùng.",
    "GENERATION_MINIMAX_AUTH_FAILED": "MiniMax từ chối thông tin xác thực. Nhờ quản trị viên kiểm tra khóa và quyền truy cập mô hình video.",
    "GENERATION_MINIMAX_BALANCE_INSUFFICIENT": "Tài khoản MiniMax không đủ số dư. Video chưa được tạo. Nạp tiền MiniMax trước khi thử lại.",
    "GENERATION_MINIMAX_CONTENT_REJECTED": "MiniMax không chấp nhận yêu cầu hoặc tư liệu này. Hãy chỉnh sửa rồi thử lại.",
    "GENERATION_MINIMAX_RATE_LIMITED": "MiniMax đang giới hạn yêu cầu. Vui lòng thử lại sau.",
    "GENERATION_MINIMAX_GENERATION_FAILED": "Tạo video MiniMax thất bại; khoản giữ trước đã được hoàn lại. Chỉnh sửa yêu cầu rồi thử lại.",
    "GENERATION_MINIMAX_CANCELLED": "Tác vụ video đã được hủy tại MiniMax.",
    "GENERATION_MINIMAX_GATEWAY_CONFLICT": "Cấu hình dịch vụ video bị xung đột. Nhờ quản trị viên kiểm tra.",
    "GENERATION_MINIMAX_INVALID_RESULT": "Kết quả video cần được xác minh. Giữ tác vụ gốc và liên hệ quản trị viên."
  }
};
for (const [language, copy] of Object.entries(messages)) i18n.addResourceBundle(language, "minimaxVideo", copy, true, false);
export const useMiniMaxText = () => useTranslation("minimaxVideo");
