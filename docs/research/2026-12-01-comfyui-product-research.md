# ComfyUI 产品功能与交互研究

2026 年 12 月 1 日 · 关注创作者怎样开始、修改、复用和交付，以及星镜剧创能借鉴什么。

## 核心结论

ComfyUI 把**制作方法**做成可以保存、运行、重新打开的工作流。一个做角色设定图的流程可以开放成简单表单，也可以在节点画布上调整。用户先看样例和结果，想查生成细节时再打开原流程。新版 Comfy Desktop 又把去背景、扩图、角色替换等成熟任务做成独立工具，用同一个引擎运行。把复杂度留在需要它的地方，是这套产品设计最值得借鉴的部分。 [工作流概念](https://docs.comfy.org/basic-concepts/workflow) · [App Mode](https://docs.comfy.org/interface/app-mode) · [Comfy Desktop 1.2](https://blog.comfy.org/p/comfy-desktop-becomes-your-front)

Comfy Agent 已经把对话连进这套工作方式。用户指定一张图、一个节点或一条工作流，AI 在同一画布实际修改、检查并运行，作品回到聊天与原工作面。星镜已有角色画板、故事板和制作记录，可以把相同的交互原则用在这些页面上。对漫剧来说，星镜还要自己管理角色的已采用造型、场景版本和剧情时间，这些决定下一次制作究竟用什么。 [Comfy Agent 官方指南](https://docs.comfy.org/agent-tools/in-app-agent)

## 1. 用户是怎么使用 ComfyUI 的

| 产品入口 | 用户看到和能操作什么 | 解决的问题 |
| --- | --- | --- |
| **模板库** | 浏览已有流程和示例，把选中的模板打开到编辑器。Desktop 能在运行前指出缺少的模型、文件大小、放置位置，以及相应的下载或手动处理方式。受支持的官方模板还可带示例输入。 | 先用可运行的例子理解用途，再换自己的素材。 [模板指南](https://docs.comfy.org/interface/features/template) |
| **节点画布** | 左侧是素材、节点、模型和工作流。中央是可连线的流程，右侧可查参数和问题，顶部可以运行。选中预览或保存节点，可以仅运行得到那个输出所需的分支。 | 给需要调整参考、输出或流程的人保留足够的控制，也能定位问题。 [界面概览](https://docs.comfy.org/interface/overview) · [局部执行](https://docs.comfy.org/interface/features/partial-execution) |
| **App Mode** | 流程作者选定要暴露的输入和输出，例如上传角色图、输入改动要求、显示预览或保存结果。预览后可设默认打开方式。使用者填写这些字段、运行、看结果，也可以取消本次运行。 | 技术同事调好流程后，创作者可在固定表单上反复生产。表单与画布是同一条流程的不同界面。 [App Mode 指南](https://docs.comfy.org/interface/app-mode) |
| **Comfy Desktop 的 Apps** | 官方预做的一组单用途工具。打开如去背景、扩图的卡片，先用样例或上传自己的文件，再按工具支持的方式选本机或 Cloud，直接处理。支持从成品工具打开底层 Workflow。 | 从「我要扩图」这类任务开始。编辑器侧栏的 Apps 则用于管理已保存的 .app.json 工作流，两处入口的用途不同。 [Desktop Apps](https://docs.comfy.org/installation/desktop/usage/apps) · [编辑器 Apps 侧栏](https://docs.comfy.org/interface/apps) |
| **Comfy Agent** | 一边聊天一边看 AI 编辑选中的流程，指定已有媒体、节点和其他流程作为参考，检查缺少的材料或错误，运行后回看产物。 | 让不会搭流程的人能通过对话开始，让熟练用户可以随时检查和接手。 [Agent 指南](https://docs.comfy.org/agent-tools/in-app-agent) |

同一制作方法可以服务不同熟练程度的用户。完整图适合搭建和排查，子图把常用的节点组合收进一个可复用组件，表单只开放这项工作需要的字段。一个被复用的子图或模板能带来相同的步骤，是否沿用同一个角色、同一张图，由当次绑定的输入决定。 [子图指南](https://docs.comfy.org/interface/features/subgraph) · [工作流侧栏](https://docs.comfy.org/interface/workflows)

从能力覆盖看，同一套工作流产品承载图片生成、换装、局部重绘、扩图、放大，也能接到图生视频、视频编辑、音频或三维模型生成。不同能力由流程选择相应的模型和节点实现。缺少自定义节点时，安装环境里的 Manager 可以按缺失项筛选、查版本和补装。对星镜而言，普通用户更需要看清「这个模板现在能不能运行、缺什么、去哪里补」。 [ComfyUI 官方能力](https://github.com/Comfy-Org/ComfyUI#features) · [节点包管理](https://docs.comfy.org/manager/pack-management)

## 2. 一次提交和生成的素材是两回事

ComfyUI 的工作流负责保存**如何做**，任务记录回答**这次跑得怎么样**，素材库负责**打开、下载和复用做出来的文件**。在支持的 Job History 界面，用户可以看运行或排队进度，打开某次任务对应的工作流。完成任务可查看缩略图、预览或把输出送进当前工作流，失败任务能打开原流程回到问题现场。侧栏版本受实验开关影响，未开启时还有浮动队列界面。 [Job History](https://docs.comfy.org/interface/job-history)

素材库把已生成与导入分开，多产出可按同一次生成归组。素材能拖入画布成为相应的加载节点，也能拖到 Agent 输入框。带工作流元数据的原文件可打开生成它的图或导出流程。作为产品能力，这是在**结果中保留可回查的来源**。严格重跑仍取决于原输入、模型和节点版本等依赖是否可用，转码或分享后的文件也可能丢失元数据。 [素材库](https://docs.comfy.org/interface/assets) · [工作流元数据](https://docs.comfy.org/development/api-development/workflow-metadata) · [依赖说明](https://docs.comfy.org/basic-concepts/dependencies)

**保存自己的流程、分享给他人和公开发布是三种操作。** 工作流可在编辑器保存、搜索和复制。Cloud 分享链接还可能包含流程引用的素材，公开发布到 Comfy Workflows 则会有面向社区的页面。团队制作时，应让人看清分享的是制作方法、已选成品还是连参考素材也一起分享。 [工作流侧栏](https://docs.comfy.org/interface/workflows) · [Cloud 分享](https://docs.comfy.org/cloud/share-workflow) · [发布工作流](https://docs.comfy.org/cloud/publish-workflow)

迭代时有三种具体操作。**改一处**时，改参数或指定输出分支先看效果。**比较几种**时，固定其他条件，只改种子、提示词或模型等某一项，再并排选结果。**做新的尝试**时，复制原工作流，保留当前可用版本再继续改。星镜可以借鉴这三种操作，把「只补这一镜」「试两个运镜」「以此版本另做一版」做成创作者看得懂的动作。 [批量与对照生成](https://docs.comfy.org/tutorials/basic/batch-generation) · [局部执行](https://docs.comfy.org/interface/features/partial-execution) · [工作流侧栏](https://docs.comfy.org/interface/workflows)

## 3. Comfy Agent 为什么比独立聊天更容易理解

**聊天有明确的工作对象。** 用户可以先选定要编辑的工作流，用 @ 引用节点、素材或另一条工作流。引用另一条工作流用于阅读和取配置，当前正在编辑的对象仍然能看到。素材可以从资产区直接拖进输入框，减少来回解释「用上次那张」的成本。 [Comfy Agent · 引用和工作流选择](https://docs.comfy.org/agent-tools/in-app-agent#reference-nodes-workflows-and-assets)

**AI 的行动落到用户看得见的东西上。** 官方入门的交互是先让 Agent 搭好并检查流程，暂缓运行。用户能看到画布实际出现节点、连线和参数。允许执行后，成品同时出现在对话和相应的输出节点。下一轮可要求只改背景，继续沿用已经看过的配置来比较。它给用户看的过程主要是当前工作对象、真实改动、校验和实际输出。 [Comfy Agent 入门](https://docs.comfy.org/agent-tools/in-app-agent-installation)

**编辑、运行和停止各管一件事。** Ask 模式让用户在每次运行前确认，Auto 允许直接运行。这两种模式都允许 Agent 修改当前流程。删除节点会单独询问；停止回复只停对话里的当前响应，已提交的生成由队列管理。对星镜而言，可以分别定义「允许修改当前工作稿」「允许提交生成」「采用结果并更新正式版本」。 [运行权限、停止及删除确认](https://docs.comfy.org/agent-tools/in-app-agent#run-permissions)

**会话历史、可复用指令和正式资产解决不同问题。** Comfy Agent 每个会话有自己的历史和上下文，Skills 能保存创作指令，工作流和素材能被明确引用。多集漫剧仍要回答「后来哪一集开始换服装」「哪张是已采用的造型」「这镜只参考运镜还是也参考人物」等业务问题。星镜可用 Agent 读取这些已有决定，把新决定保存到明确的角色、场或镜头范围。 [Agent 会话和能力](https://docs.comfy.org/agent-tools/in-app-agent) · [Agent Skills](https://docs.comfy.org/agent-tools/in-app-agent-skills)

官方目前确认 Cloud 可用内嵌 Comfy Agent，Desktop 上面向本地环境的支持在官方指南中仍列为即将推出。Comfy MCP 是另一个入口，可以让外部 Agent 操作 Comfy Cloud 或自托管 ComfyUI。选用本机节点、Cloud 算力或 MCP，改变的是运行位置和入口。 [内嵌 Agent 可用性](https://docs.comfy.org/agent-tools/in-app-agent-installation) · [Comfy MCP](https://docs.comfy.org/agent-tools/mcp)

## 4. 三个真实模板的产品拆解

### 角色设定图和场景多机位都从已知图片开始

官网「Create a character turnaround」只要求提供角色参考图。公开示例把同一张图传给头像特写和全身多角度两个分支，分别保存，种子收进高级设置。场景模板同样只要求一张场景图，公开流程按机位设独立输出，例如大全景、低角度、侧拍等。**创作者首先选对象和结果，具体的模型调用由模板承担。** 两份示例都输出二维图像，人物背面细节、同一个场景的门窗位置与空间关系仍需逐张校对。 [角色设定图模板](https://comfy.org/hub/workflows/character-turnaround/) · [场景多角度模板](https://comfy.org/hub/workflows/1-click-multiple-scene-angles-017694778c62/)

星镜可以沿用这个分法。「补一个背面」时从角色档案带入已采用图，生成的背面作为当前造型的候选视角。用户要求「换大衣」时，先明确沿用哪张底图、是否限定编辑区域，生成后并排看脸、服装和构图。已有图片需要局部调整时，ComfyUI 的蒙版工作流允许先圈定区域再重绘，验收时还要对照蒙版外是否发生意外变化。 [局部重绘教程](https://docs.comfy.org/tutorials/basic/inpaint)

### 分镜转视频留出一个能被重新选择的关键帧

官网「Quick Ideate to Storyboard to Animated Video」模板先用场景提示形成分镜画面，再选关键帧，把它和角色参考交给视频分支，最后保存视频。产品上真正有用的地方是中间的选择点。构图不对就回到图片，动作不自然就保留关键帧再调整动作、长度等允许修改的字段。模板名称和实际节点名称可能不同，官方样例也解释过这种差异。面向创作者应显示实际流程和模型信息。 [分镜转视频工作流](https://comfy.org/hub/workflows/quick-ideate-to-storyboard-to-animated-video-gpt-image-2-seedance-2-0-d124e24eca67/)

星镜在镜头里可区分「参考构图」「用作实际首帧」「仅参考动作」。用图片做首帧、同时给首末帧、用参考视频迁移动作，是不同输入契约和工作流。用户在生成前应看到本次究竟使用哪种方式。 [Wan 图生视频与首末帧示例](https://docs.comfy.org/tutorials/video/wan/wan2_2) · [Wan Animate 官方工作流](https://docs.comfy.org/tutorials/video/wan/wan2-2-animate)

Comfy 官方发布的动画短片《YUI》案例也采用了逐镜重做、对比模型、参照正式角色表和用草图指导构图的做法。案例是团队共同发布的制作复盘，能说明这些功能怎样进入真实创作流程。多角色镜头的一致性在案例中仍是创作者明确指出的难点。 [《YUI》制作复盘](https://blog.comfy.org/p/creating-the-story-of-yui-with-852)

## 5. 星镜可以先借鉴哪些功能

星镜的入口以剧集和镜头为单位。源码里已有进度续接、角色和镜头候选、采用动作、生成前核对，以及制作记录。建议把「制作方法」放进现有工作面，先让创作者在角色、场景或镜头详情里做完一件事。专业用户再展开流程细节。 [创作进度](../../frontend/src/xingjing_creator_projects/creator-journey.ts) · [角色画板](../../frontend/src/xingjing_assets_storyboard/CharacterTurnaroundStudio.tsx) · [镜头画面](../../frontend/src/xingjing_assets_storyboard/ShotVisuals.tsx) · [生成前核对](../../frontend/src/xingjing_creative_assistant/CreativeInputInspector.tsx)

| 优先级 | 星镜的产品功能 | 创作者怎样确认它真的有用 |
| --- | --- | --- |
| **P0 · 选制作方法并自动带入资料** | 从画板或故事板选「补角色视角」「从分镜做视频」等制作方法。默认带入已采用角色、场景和故事板版本，在各自的素材位标明身份、空间、起始画面或动作等用途。允许替换本次参考，缺资料时能从原处去补。 | 在同一场戏的另一个镜头打开表单，看得到同一角色和场景的已采用版；临时替换只作用于这次请求。 |
| **P0 · 在作品上回查并重新编辑** | 作品详情提供「本次用了什么」「查看任务」「以此再做一版」。同时记录实际发送的参考、方法版本、提示和候选归属。生成完成后等素材入库才显示可采用。 | 从已采用的成品找到实际使用的关键帧和角色图，复制后只改运镜，原片段仍可用。多个候选能逐个预览、比较和采用。 |
| **P1 · 对话直接修改当前工作面** | 对话跟随当前选中的角色、场或镜头。用户可以引用已有作品，说「保留人物和店内布局，只把镜头拉近」。AI 把可核对的修改写到本次草稿，用户在原处可接着编辑，带着修改和引用进入任务。 | 输入「只改运镜」后，画面上确实只改目标字段，用户从同一轮能打开任务和最终候选；停止回复与取消任务有各自状态。 |
| **P1 · 局部重做和批量对照** | 输出缺项可单独补，多个镜头可一起提交并逐项看状态，比较模式显示各候选究竟改了什么。 | 做十个镜头时一个失败，已完成的可照常采用。只重试失败项，保留已采用的工作与来源。 |

这套借鉴的第一步可验证两个现有场景。**火锅店双人镜头**用两个人的已采用图和同一场景参考，换一个机位后检查两人身份和空间关系。**从分镜做视频**锁定一张已采用的关键帧，只调整运镜后另存候选，刷新仍能回查两个版本。前者验证跨镜复用，后者验证用户能控制影响范围。两条都通过后，再考虑批量自定义模板和开放节点编辑。

## 6. 当前接入与调研边界

Comfy Cloud 提供托管运行和团队工作区，标准 Cloud 环境对自定义节点有支持范围，需要其他节点可考虑自定义 Build 或自托管。按当前官方说明，Cloud 编辑器提交的额外作业进入队列，付费 API 的并发是另一种能力。产品里的「可批量提交」和「底层同时运行」应各自说明。 [Comfy Cloud](https://docs.comfy.org/get_started/cloud) · [Cloud 工作区](https://docs.comfy.org/cloud/workspace)

本地仓库已有独立 Comfy 网关和部署配置，流程目录目前只有清单示例。此次在源码中未发现串通模板选择、结果入库和采用的创作者路径。上面的功能顺序是产品建议。调研采用官方文档、公开模板页面及源码对照，没有在 Comfy Cloud 提交生成，也没有因此测量速度、画面一致性或实际费用。 [现有网关](../../server/xingjing_comfy_gateway/app.py) · [部署配置](../../deploy/production/docker-compose.yml) · [工作流清单示例](../../deploy/production/comfy-workflows/manifest.example.json)
