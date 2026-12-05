import i18n from "@/i18n";
import { useTranslation } from "react-i18next";

const messages = {
  "zh": {
    "GENERATION_HIGGSFIELD_MODEL_UNAVAILABLE": "该 Higgsfield 型号暂不可用，请稍后重试或选择其他型号。",
    "GENERATION_HIGGSFIELD_CREDENTIAL_UNAVAILABLE": "视频服务的密钥尚未配置，请联系管理员处理。",
    "GENERATION_HIGGSFIELD_CREDENTIAL_CHANGED": "视频服务密钥已变更，请联系管理员核对原任务。",
    "GENERATION_HIGGSFIELD_PARAMETERS_INVALID": "当前参数不适用于所选 Higgsfield 型号，请检查时长、画质、比例和参考图片。",
    "GENERATION_HIGGSFIELD_PRICE_UNAVAILABLE": "当前视频规格超出已配置的费用预留范围，请联系管理员调整。",
    "GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN": "正在核对视频服务是否收到请求，请保留原任务，避免重复生成和扣费。",
    "GENERATION_HIGGSFIELD_AUTH_FAILED": "Higgsfield 拒绝了当前密钥，请联系管理员检查密钥及视频模型权限。",
    "GENERATION_HIGGSFIELD_BALANCE_INSUFFICIENT": "Higgsfield 账户余额不足，本次视频未开始生成。请为 Higgsfield 账户充值后重试。",
    "GENERATION_HIGGSFIELD_CONTENT_REJECTED": "Higgsfield 未接受这次制作要求或素材，请调整后重试。",
    "GENERATION_HIGGSFIELD_RATE_LIMITED": "Higgsfield 当前请求较多，请稍后重试。",
    "GENERATION_HIGGSFIELD_GENERATION_FAILED": "Higgsfield 视频生成失败，预留费用已释放。可调整要求后重新生成。",
    "GENERATION_HIGGSFIELD_CANCELLED": "视频生成已在 Higgsfield 取消。",
    "GENERATION_HIGGSFIELD_GATEWAY_CONFLICT": "视频服务配置冲突，请联系管理员检查生成通道。",
    "GENERATION_HIGGSFIELD_INVALID_RESULT": "视频结果需要核对，请保留原任务并联系管理员。"
  },
  "en": {
    "GENERATION_HIGGSFIELD_MODEL_UNAVAILABLE": "This Higgsfield model is currently unavailable. Try later or choose another model.",
    "GENERATION_HIGGSFIELD_CREDENTIAL_UNAVAILABLE": "The video service credential is unavailable. Ask an administrator to configure it.",
    "GENERATION_HIGGSFIELD_CREDENTIAL_CHANGED": "The video credential changed. Ask an administrator to reconcile the original task.",
    "GENERATION_HIGGSFIELD_PARAMETERS_INVALID": "These settings are not supported by the selected Higgsfield model. Check duration, resolution, aspect ratio and images.",
    "GENERATION_HIGGSFIELD_PRICE_UNAVAILABLE": "The video settings exceed the configured cost reservation. Ask an administrator to review it.",
    "GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN": "The submission is being reconciled. Keep the original task to avoid duplicate generation and charges.",
    "GENERATION_HIGGSFIELD_AUTH_FAILED": "Higgsfield rejected the credential. Ask an administrator to check the key and video model access.",
    "GENERATION_HIGGSFIELD_BALANCE_INSUFFICIENT": "The Higgsfield account has insufficient balance. Generation did not start. Top up Higgsfield before retrying.",
    "GENERATION_HIGGSFIELD_CONTENT_REJECTED": "Higgsfield did not accept these instructions or media. Revise them before retrying.",
    "GENERATION_HIGGSFIELD_RATE_LIMITED": "Higgsfield is rate limiting requests. Try again later.",
    "GENERATION_HIGGSFIELD_GENERATION_FAILED": "Higgsfield video generation failed and the reservation was released. Revise your request and try again.",
    "GENERATION_HIGGSFIELD_CANCELLED": "Video generation was cancelled at Higgsfield.",
    "GENERATION_HIGGSFIELD_GATEWAY_CONFLICT": "Video provider configurations conflict. Ask an administrator to check the generation channel.",
    "GENERATION_HIGGSFIELD_INVALID_RESULT": "The video result needs reconciliation. Keep the original task and contact an administrator."
  },
  "vi": {
    "GENERATION_HIGGSFIELD_MODEL_UNAVAILABLE": "Mô hình Higgsfield này hiện không khả dụng. Thử lại sau hoặc chọn mô hình khác.",
    "GENERATION_HIGGSFIELD_CREDENTIAL_UNAVAILABLE": "Thông tin xác thực video chưa khả dụng. Hãy liên hệ quản trị viên.",
    "GENERATION_HIGGSFIELD_CREDENTIAL_CHANGED": "Thông tin xác thực video đã thay đổi. Nhờ quản trị viên kiểm tra tác vụ gốc.",
    "GENERATION_HIGGSFIELD_PARAMETERS_INVALID": "Cấu hình không phù hợp với mô hình Higgsfield đã chọn. Kiểm tra thời lượng, độ phân giải, tỷ lệ và ảnh.",
    "GENERATION_HIGGSFIELD_PRICE_UNAVAILABLE": "Cấu hình video vượt mức chi phí được giữ trước. Nhờ quản trị viên kiểm tra.",
    "GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN": "Đang xác minh yêu cầu. Giữ tác vụ gốc để tránh tạo trùng và tính phí trùng.",
    "GENERATION_HIGGSFIELD_AUTH_FAILED": "Higgsfield từ chối thông tin xác thực. Nhờ quản trị viên kiểm tra khóa và quyền truy cập mô hình video.",
    "GENERATION_HIGGSFIELD_BALANCE_INSUFFICIENT": "Tài khoản Higgsfield không đủ số dư. Video chưa được tạo. Nạp tiền Higgsfield trước khi thử lại.",
    "GENERATION_HIGGSFIELD_CONTENT_REJECTED": "Higgsfield không chấp nhận yêu cầu hoặc tư liệu này. Hãy chỉnh sửa rồi thử lại.",
    "GENERATION_HIGGSFIELD_RATE_LIMITED": "Higgsfield đang giới hạn yêu cầu. Vui lòng thử lại sau.",
    "GENERATION_HIGGSFIELD_GENERATION_FAILED": "Tạo video Higgsfield thất bại; khoản giữ trước đã được hoàn lại. Chỉnh sửa yêu cầu rồi thử lại.",
    "GENERATION_HIGGSFIELD_CANCELLED": "Tác vụ video đã được hủy tại Higgsfield.",
    "GENERATION_HIGGSFIELD_GATEWAY_CONFLICT": "Cấu hình dịch vụ video bị xung đột. Nhờ quản trị viên kiểm tra.",
    "GENERATION_HIGGSFIELD_INVALID_RESULT": "Kết quả video cần được xác minh. Giữ tác vụ gốc và liên hệ quản trị viên."
  }
};
for (const [language, copy] of Object.entries(messages)) i18n.addResourceBundle(language, "higgsfieldVideo", copy, true, false);
export const useHiggsfieldText = () => useTranslation("higgsfieldVideo");
