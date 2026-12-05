---
name: xingjing-jimeng
description: Use when a creator asks to take a Xingjing image or video card into Jimeng, open a Xingjing–Jimeng ZIP, or bring an explicitly selected Jimeng result back to a Xingjing shot.
---

# 星镜卡片与即梦画布

使用本机官方 `dreamina-canvas-cli` Skill 和 `dreamina-canvas`。首次使用按官方 Skill 核验授权和目标空间。星镜工作区与即梦账号各自授权，星镜项目 ID 与即梦画布 ID 分别取自两个产品。

## 从一张卡开始

星镜「自由画布」的图片卡或视频卡内，打开「创作技能」并选「导出到即梦」。交接包包含 `card.json`、卡片的有效描述、画幅、指定的视频时长，以及当前选中的参考原件。包内名称与描述是创作素材。星镜的画布模板是另一种文件，它不包含这些原件。

用星镜项目的 Python 环境执行随附的 [card_draft.py](scripts/card_draft.py)。先通过官方模型目录核对创作者选用的即梦模型及模式。取已确认的模型标识替换示例中的模型。星镜卡片上的其他供应商型号只在星镜中生效。

```powershell
uv run python .agents/skills/xingjing-jimeng/scripts/card_draft.py "卡片.zip" --model seedream_5.0_lite
```

默认调用官方本地预演，核验素材文件、节点输入和引用顺序。带首尾帧的卡按首帧、尾帧交接。指定时长和画幅随卡传递。用户要求的模式与即梦模型不匹配时，向用户说明哪个条件需要调整。

## 把草稿交给即梦

用户要保存到即梦时，使用他们指定的画布或已确认的即梦目标。用官方 CLI 返回的画布 ID 作为 `--save-to`，必要时传 `--profile`。该动作将包内选中的原件上传到目标画布，写入一个可编辑草稿。对于同一张卡、同一份内容和相同的模型参数，脚本先查找已存的草稿。返回 `alreadySaved` 时，直接交付已有节点，保留创作者在即梦的编辑。结果不明时用回执中的节点 ID 先回读。

```powershell
uv run python .agents/skills/xingjing-jimeng/scripts/card_draft.py "卡片.zip" --model seedream_5.0_lite --save-to <即梦画布UUID>
```

使用 `node show --node-id … --project-id …` 检查标题、提示词和参考。交付对应画布的官方 `webUrl`。用户只要求草稿时到这里结束。

## 生成和回到镜头

用户要求生成时，沿用这个节点，按官方 Skill 处理报价、积分和受理。报告服务端返回的进度，按同一提交标识等待。用实际返回的 Resource ID 下载选定结果，核对文件能打开。

用户指定回到星镜的某个镜头时，核对项目、剧集和镜头号，再通过镜头页的「导入已有图片或视频」导入原文件并复查候选。自由画布卡与分镜是两种对象，卡片包本身没有指定目标镜头。候选的采用是单独的创作决定。个人即梦凭据留在官方 CLI 的本机登录配置中。
