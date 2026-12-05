# MiniMax H3 视频接入

创作者入口：项目 → 图片 / 视频 → 文字生成视频、图片生成视频、首尾帧视频或参考图视频。生成结果通过现有任务、预算和素材流程保存，视频 API Key 只保存在后端加密凭据表中。

## 支持范围

- 模型：`MiniMax-H3`，使用中国站 V2 API。
- 时长：4–15 秒整数；画质：768P / 2K；支持音轨开关。
- 文生和参考图路线支持 9:16、16:9、1:1、4:3、3:4、21:9；首帧和首尾帧路线使用 `adaptive`，按输入图片确定比例。
- 图生视频使用一张首帧；首尾帧使用两张图片；参考图路线最多九张图片。沿用平台输入文件上限，并限制单图不超过 30 MiB、原始图片合计不超过 45 MiB，以容纳 Base64 编码开销。
- 本适配器不提供 H3 Highspeed / Lite / Max、视频延长或参考视频、参考音频输入；这些能力不能通过修改模型名称直接启用。

## 部署配置

1. 执行 `uv run alembic upgrade head`，迁移 `3ed7648fa225` 创建 `xingjing_minimax_video_jobs`。此表保存上游作业身份、固定凭据版本及结算信息，回滚不得删除这些证据。
2. 在供应商凭据管理中保存 `provider=minimax` 的有效凭据，Base URL 使用 `https://api.minimax.cn/v2`。凭据使用已有数据库加密机制；不要写入前端配置、源码或模型参数。
3. 将凭据引用 `secret://provider-credential/<id>` 授予实际工作区，在 `XINGJING_M06_NATIVE_CREDENTIAL_GRANTS` 中保留已有授权并添加该引用。无通配授权，也不自动选择其他密钥。
4. 模型管理登记 `providerId=minimax`、`providerModelName=MiniMax-H3`，媒体类型为 `video`，能力为 `video_generation` / `text_to_video` / `image_to_video` / `first_last_video`，绑定该凭据引用并启用。参数声明需与上述时长、分辨率、比例及 `generate_audio` 布尔值一致。
5. 启用 `XINGJING_M06_MINIMAX_ENABLED=true`。`DATABASE_URL`、`XINGJING_GENERATION_DATABASE_URL`、`XINGJING_MODEL_DATABASE_URL` 必须指向同一异步 SQLAlchemy URL；还须配置现有 `XINGJING_M06_ARTIFACT_ROOT`、`XINGJING_M06_PROVIDER_PROJECT_ROOT` 和 `XINGJING_M06_PROVIDER_CALLBACK_SECRET`。不要同时配置外部 M06 供应商网关。原生图片通道可以继续启用。
6. 配置 CNY 价格版本与预留额度。覆盖所有允许参数的上限为 1280 分：15 秒 × 0.80 元，加第 6–9 张参考图共 0.80 元。实际成功费用按固定请求计算：768P 0.50 元/秒，2K 0.80 元/秒；前五张参考图免费，其余每张 0.20 元。失败或确认取消释放预留。平台计算金额不等于供应商账户账单核验。
7. 重启后端后，已授权工作区的视频表单会显示时长、画质、比例和声音选项；未配置有效凭据的工作区不会显示可提交服务。

## 执行与恢复

`server/xingjing_generation_runtime/minimax_gateway.py` 在同一事务内保存平台任务、预算预留、路由占用和 MiniMax 作业。付费 POST 之前先原子认领任务；上游作业 ID 一旦收到立即持久化。相同平台任务不会重复 POST。

后台每十秒查询已有作业。后端重启后从数据库恢复轮询；成功视频下载到供应商结果目录，再经现有签名回调处理写入正式素材、结算及审计。查询和下载可以重试，生成 POST 不自动重试。确定的拒绝会结束原任务并释放预留。

如果 POST 超时或响应不确定，任务保留为待核对并保留冻结金额，不自动重发。需使用供应商可核对的真实记录处理原任务，不能以“查无记录”推定未受理。已有核验操作约定见 [生成任务核验接入](generation-recovery-integration.md)；MiniMax 的未知提交没有自动发现作业 ID 的能力。变更凭据后，旧作业也需核对原凭据版本，不能静默换密钥查询或重发。

取消前查询上游状态；只有仍排队的任务会调用取消端点。运行中的任务继续等候上游终态，已经完成的作业不主动调用删除端点。

## 官方契约

- [创建视频任务](https://platform.minimax.cn/docs/api-reference/video-generation-v2-create)
- [查询视频任务](https://platform.minimax.cn/docs/api-reference/video-generation-v2-query)
- [价格说明](https://platform.minimax.cn/docs/pricing/overview)

价格与供应商能力发生变化时，需同步更新注册表、模型管理参数和价格版本；不通过前端填写未声明规格绕过后端校验。
