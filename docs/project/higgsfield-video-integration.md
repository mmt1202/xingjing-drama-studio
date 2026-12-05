# Higgsfield 视频接入

Higgsfield 与 MiniMax 可以同时启用。工作区 / 项目默认模型、自由画布视频卡和图片 / 视频生成表单共用模型目录，切换模型不会修改另一供应商的凭据。

## 接入范围

| 型号 | 输出时长 | 分辨率 | 输入 |
| --- | --- | --- | --- |
| Seedance 2.0 | 4–15 秒，整数 | 480P、720P、1080P、4K | 文字、首帧、首尾帧、参考图片 |
| Seedance 2.5 | 4–30 秒，整数 | 480P、720P、1080P | 文字、首帧、首尾帧、参考图片 |

默认 5 秒、720P、有声；文字 / 参考图支持 9:16、16:9、1:1、4:3、3:4、21:9，首帧路线跟随图片比例。参考图集成上限为 9 张，每张 JPEG / PNG / WebP 不超过 20 MiB，合计不超过 100 MiB。视频、音频参考、视频延长、草稿精修及平台其他型号没有在此适配器中开放。

`lib/config/registry.py` 保存型号时长、分辨率和美元单价；`lib/video_backends/higgsfield.py` 保存能力和实际接口构造。应用中的型号 ID 是 `bytedance/seedance-2.0` / `bytedance/seedance-2.5`，适配器根据输入选择官方 `text-to-video`、`image-to-video` 或 `reference-to-video` 端点。

## 本地配置

1. 使用已有的本地平台启动配置，执行数据库迁移。`9ef27b5c1842` 创建独立的 Higgsfield 视频作业表。
2. 执行 `uv run python scripts/configure_higgsfield.py --workspace-id <workspace>`，在隐藏输入中填写 `KEY_ID:KEY_SECRET`。也可用当前进程的 `HF_KEY` 传入，不要写进源码。脚本保存加密凭据、工作区授权、两个模型和价格版本，保留现有默认模型。
3. 人民币钱包必须显式配置换算，例如 `--settlement-currency CNY --usd-exchange-rate 6.7052 --pricing-version hf-20261203-cny-6_7052`。脚本将版本对应系数保存到 `XINGJING_M06_HIGGSFIELD_EXCHANGE_RATES`，启用 `XINGJING_M06_HIGGSFIELD_ENABLED=true`，随后重启后端。
4. 在「全剧工作区 → 项目默认模型 → 图像与音视频 → 视频生成」或自由画布的视频卡选择 Higgsfield 型号。表单参数来自模型目录，Seedance 2.5 可选到 30 秒。

当前本地人民币版本使用 2026-12-03 公布的 USD/CNY 中间价 6.7052 作为固定内部换算系数（[当日公布值](https://news.yunnan.cn/system/2026/12/03/034208773.shtml)）。这是内部费用估算，不是信用卡结算汇率、自动更新汇率或供应商账单核验。调整系数时必须发布新价格版本，不覆盖旧版本。供应商仍从 Higgsfield API 账户扣美元。

平台预留覆盖该型号允许规格的最高费用；成功后按本次请求的时长、画质及固定换算版本结算，失败 / 确认取消释放预留。USD 单价分别为：Seedance 2.0 的 480P / 720P / 1080P / 4K 为 0.0804 / 0.1735 / 0.4293 / 0.8907 美元每秒；Seedance 2.5 的 480P / 720P / 1080P 为 0.1177 / 0.2647 / 0.6518 美元每秒。

## 请求、恢复与错误

平台任务、路由占用、预算预留和 Higgsfield 作业在同一事务中保存。媒体先通过项目权限及完整性校验，再上传到 Higgsfield。API 密钥仅发送到 `https://api.higgsfield.ai`；文件存储上传不携带 API 密钥。

付费提交前原子认领任务并保存确切的 endpoint、JSON 请求体（包括上传后的固定 URL）和平台任务 ID。该 ID 同时作为 `Idempotency-Key`。提交不确定时，每两分钟用原端点、原请求体、原键恢复，截止于任务期限；不重新上传生成另一组 URL，也不自动换一个幂等键。收到的 request ID、status URL、cancel URL 立即保存。服务重启可恢复查询，轮询每十秒进行一次。

只在上游仍排队时发起取消。成功视频下载到本地供应商结果目录，再通过已有签名回调写入素材与结算记录。`401` 显示凭据错误，`403` 显示 Higgsfield API 余额不足，`404` / `423` 显示型号不可用，`429` 显示限流，内容审核终态使用独立提示。无法确认提交或结果时保留原任务，避免重复生成。

## 本地验证记录（2026-12-03）

已在「后端接通验证」项目通过自由画布提交 4 秒、720P、9:16 的 Seedance 2.0 文生视频请求。上游首次未返回明确结果，原任务用相同幂等键恢复后收到 HTTP 403。按照 Higgsfield 官方错误定义，这是 API 账户余额不足；任务进入失败状态，人民币预留 89.59 全额释放、实收 0。页面刷新后仍显示余额不足原因和退款记录。

工作区及项目模型目录可同时选择 MiniMax H3、Seedance 2.0、Seedance 2.5；视频卡切换型号会联动时长范围，刷新保持所选型号。已有相关检查 126 项通过，三语 key 一致性复查 12 项通过；前端生产构建、改动文件 ESLint、Python Ruff、目标文件类型检查、导入分层检查通过。没有新增或修改测试文件。

另尝试收集 `tests/xingjing_generation/test_runtime.py`，其中 2 项现有用例未声明仓库要求的 unit / integration / e2e 分类标记，被收集钩子拒绝，因此未计入通过数。

余额不足使成功生成、视频下载与回填、上游取消及图片上传路线尚未完成付费实测；这些流程已经实现，不能把编译通过或失败路径通过视为出片成功。

## 官方依据

- [Seedance 2.0 接口](https://open.higgsfield.ai/models/bytedance/seedance-2.0/text-to-video/api-reference)
- [Seedance 2.5 接口](https://open.higgsfield.ai/models/bytedance/seedance-2.5/text-to-video/api-reference)
- [Seedance 2.0 价格](https://open.higgsfield.ai/models/bytedance/seedance-2.0/text-to-video)
- [Seedance 2.5 价格](https://open.higgsfield.ai/models/bytedance/seedance-2.5/text-to-video)
- [请求生命周期](https://docs.higgsfield.ai/docs/concepts/requests)
- [幂等提交](https://docs.higgsfield.ai/docs/concepts/idempotency)
- [错误与余额状态](https://docs.higgsfield.ai/docs/concepts/errors)
