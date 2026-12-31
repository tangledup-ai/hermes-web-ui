# Quant Studio 技术基线

2026-12-31 从 [Ekko Studio 上游提交 3c7ed1af8](https://github.com/EKKOLearnAI/ekko-studio/commit/3c7ed1af86305e2bcd6c434a16376215cb85c86e) 建立。该提交的包版本为 0.8.50，仓库根目录保留上游 MIT 许可与版权声明。该提交位于主分支，包含同项目内 BOT 名称校验和项目删除行为，版本号不能代替提交号。

Quant 迁移来源为本地提交 `63d4f79bf`，共同祖先为 `513d1a062`。后续升级在独立分支上按提交比较，避免直接覆盖以下本地差异。

- 内置助手对用户显示 Quant。单聊协议 ID 为 `ekko-agent`，群聊为 `ekko`。保留原有会话、模型命名空间与客户端兼容性。
- 桌面顶栏和移动侧栏共用导航选择。会议、USB 和已显式启用的本地插件按原有权限显示。旧导航列表移除上游中转入口并保留排序。
- 十款 Q BOT 使用本地透明素材和原有状态动画。项目、工作区和名称在同一创建流程中选择。删除项目会删除项目下的 BOT、对话、任务、计划和记忆，执行前须确认。
- 保留微信与本地密码登录、会议、知识库、批改、扫描、设备管理及设备端更新。Web UI 依次读取 `HERMES_WEB_UI_HOME`、`HERMES_WEBUI_STATE_DIR` 和 `~/.hermes-web-ui`。Hermes 数据目录独立。
- 直聊新建页面在支持询问的引擎上预选询问。既有会话保留原权限。模型网关导入保留原地址，禁止自动替换到第三方中转站。
- 保留设备端 source-deploy、回滚和手动推广流程。不得通过发布 Web UI 隐式升级 Hermes Agent。

## 验收

运行 npm ci --ignore-scripts、npm run harness:check、npm run build、npm run test 和 npm run test:e2e。重点复核 tests/e2e/person-workspace.spec.ts、navigation-settings.spec.ts、login-view.spec.ts 和 tests/client/quant-brand.test.ts。使用独立 HOME 与空数据目录启动预览。真实设备升级前使用脱敏副本演练账户、会话、知识库、模型及附件迁移，核对备份和回滚，再做硬件联调。

## 分发边界

构建包与源码包都应包含 LICENSE。上游 MIT 声明只说明上游对应版本的授权范围。发布前逐项复核从旧分支移入的代码、字体、模型、固件、品牌素材及第三方组件的来源与分发条件。
