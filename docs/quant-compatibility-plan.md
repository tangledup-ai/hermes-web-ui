# Quant 后端架构与 API 兼容方案

## 1. 仓库与基准

本项目继续在 `tangledup-ai/hermes-web-ui` 仓库内演进。此次核验的远端 `main` 为 `749408d8aba879612340680ed2c86ab362bd8480`，参考版本为 `0.8.21`。本方案以该提交的功能、对外接口和模块归属为目标。产品实现起点仍是同仓库的 MIT 提交 `5c3e9edd1927459bf6383e58a72b9323b3050dc4`，工作分支为 `codex/quant-mit-baseline`。此处记录的是目标架构与待验证契约。

在产品分支独立编写实现、测试和品牌素材，保留 MIT 版权与许可声明。以客户可观察行为、公开协议和获准使用的资料定义规格。交付前逐项核查接口说明、依赖、运行时、字体、图标和固件的授权及随包声明。引用提交发生变化时，明确更新基准并记录契约差异。

参考入口包括 `packages/server/src/bootstrap/http.ts`、`bootstrap/routes.ts`、四个模块的 `routes/`、`sockets/`、`docs/openapi.json` 和 `docs/harness/server-module-boundaries.md`。下文的路径以参考提交为准，分层与验收要求用于产品实现。

## 2. 入口与运行顺序

```text
浏览器 / 桌面 / App / 设备 / 第三方调用者
    HTTP(S)、SSE、WebSocket、Socket.IO
             ↓
bootstrap：监听、全局中间件、旧路径改写、路由与实时入口注册、生命周期
             ↓
routes / controllers / sockets：身份与上下文、校验、传输格式
             ↓
services：业务编排、会话和任务状态、重试与取消、权限范围
             ↓
contracts/public → 注入运行时、模型、设备、Relay、文件和存储适配器
repositories/infrastructure → Studio 持久化
```

1. HTTP 保持参考版本的入口优先级。全局安全头、CORS 和解析器在路由之前。路由内先处理旧 URL 映射，再挂载公开路由，随后解析用户 JWT 和 Profile，最后进入受保护的本地路由。静态资源和 SPA 回退位于 API 之后。任何通配代理只能处理其声明的路径与权限范围。
2. 公共路由逐条登记。健康检查、登录与恢复、分享链接、设备配网等入口各自采用参考接口的访问条件；公开注册顺序与是否需要业务凭据是两个字段。管理操作分别确认管理员要求、Profile 范围及资源所有者。
3. HTTP、SSE、原生 WebSocket 和 Socket.IO 各自保留握手、事件和错误语义。子进程、连接池、监听器和后台任务由组合层启动及关闭；业务取消与进程退出分别验证。
4. 历史 URL 与现有调用方一起登记，保留方法、查询参数和可观察结果。App 和 MCU 的旧路径映射单独放置；路由验收同时覆盖旧地址与规范地址。

## 3. 模块归属

| 模块 | HTTP 和实时业务面 | 持久化及外部依赖 |
| --- | --- | --- |
| `studio` | 平台认证、恢复、健康、主题、公告、版本更新、日志和监控；Agent 管理、会话及分享、聊天、群聊、工作流、Person、插件和模型代理；文件上传下载、媒体、USB、知识库、扫描与批改；STT/TTS、实时语音、会议与语音练习；设备、小智、MCU 固件、App 配对和推送、Relay、社交消息、Webhook、Petdex 和桌面浏览器 | Studio SQLite、上传及录音、转写、报告和插件数据；通过端口接入 Agent、供应商和设备 |
| `hermes` | Profile、配置、模型和供应商、外部供应商登录、技能和技能包、插件、记忆、微信配置、任务与 Cron、Kanban、Journey、MCP、终端、写入审批、运行时版本和旧数据迁移 | Hermes Profile、历史数据和运行时；CLI、Gateway、Python Bridge |
| `ekko` | Ekko 配置、MCP、记忆、技能及运行时接入 | Ekko Profile、模型、工具、审批及运行历史 |
| `coding-agents` | Coding Agent 管理及 Claude Code、Codex 代理；各引擎的执行、配置和模型接入 | 运行时适配器、本地 CLI、各引擎自己的配置和进程 |
| `bootstrap` | HTTP(S) 和 loopback 监听、路由和 Socket 注册、实例组装、启动与关闭 | 组合全部模块的具体实现，注入其公共契约 |

依赖方向固定为 `bootstrap → 各模块`。Studio 通过端口调用具体 Agent；Hermes、Ekko、Coding Agents 可依赖 `studio/contracts` 和 `studio/public`，各引擎模块之间保持独立。入口做协议转换，服务维护业务状态，仓储处理持久化。模块之间共享结构化请求和事件，调用方通过依赖注入替换具体模型、进程或外部系统。

Studio 数据与 Hermes、Ekko 运行时数据分别归属各自模块。用户、Profile、设备、会话与任务作为权限和状态边界。安装身份、数据目录和升级通道的品牌迁移须带旧版本升级测试。

## 4. HTTP 与实时契约

| 入口类型 | 参考版本入口 | 需要冻结的行为 |
| --- | --- | --- |
| HTTP | 附录覆盖 OpenAPI 中的全部路径和方法，包括 `/health`、`/livez`、`/api/…` 和 `/webhook-test/{token}` | 方法和路径、请求与响应结构、状态码、鉴权和授权范围、分页、文件上传下载、版本及兼容别名 |
| HTTP 流 | 会议分析与报告流，以及各模块按路由返回的流式响应 | 内容类型、事件结构、结束与错误信号、断开取消、超时及重连策略 |
| 原生 WebSocket | `/ws/asr`、`/ws/diarize`、`/ws/omni-realtime`、`/api/hermes/terminal`、`/api/hermes/kanban/events`；另有运行时注册的 LAN Peer 和 DSH 插件升级入口 | 握手头、凭据、子协议、二进制与文本帧、关闭码，以及 H618 从 `/ws/asr` 分流的行为 |
| Socket.IO | `/chat-run`、`/group-chat`、`/group-chat-agent-relay`、`/workflow`、`/global-agent`、`/person-presence`、`/meeting-live`、`/meeting-assist`、`/grading`、`/terminal`、`/desktop-browser`、`/pet-state` | 命名空间、事件方向、负载、确认回调、房间范围、重连补发、顺序和结束状态 |

HTTP 附录是 OpenAPI 的路径和方法索引。动态代理、运行时注册入口、升级路径、Socket 事件以及旧地址，以路由注册、客户端调用和实测结果补齐。逐条验收记录使用「入口、所有者、调用方、凭据、输入、输出、失败响应、生命周期、测试证据、状态」字段。

## 5. 语音、会议和外部集成

| 能力 | 兼容范围 | 实现与验收重点 |
| --- | --- | --- |
| 语音输入 | STT 设置和本地模型管理、单次上传、分片创建/上传/完成/取消、Profile 语音代理、MCU 语音轮次 | 独立的上传解析、音频规范化、转写会话及模型适配器。录音转码、格式或大小错误、空结果、供应商限流、取消后迟到结果和跨 Profile 访问均需验证 |
| 实时语音与语音练习 | 实时模型配置、Agent 调用、实时音频流、语音练习和报告 | 独立的会话生命周期、音频收发及 Agent 回合。验证首个事件、插话、顺序、断线、结束信号与状态清理 |
| 会议与 H618 | 实时 ASR、说话人区分、文件转写与任务查询、现场字幕、设备录音同步、会议存储、分析与报告 | 按用户和 Profile 校验权限。覆盖同意校验、设备断连、重复上传、录音完成后才可见、浏览器重连后的字幕同步及报告引用 |
| 小智与 MCU | OTA 配网、设备状态、相机、固件清单和下载、在线与远程连接、语音上传和回复 | 区分设备凭据与用户凭据。验证旧固件路径、设备实体在线状态、重连、上传结束、播报或静音语义与下载校验 |
| App、Relay 和 Webhook | 局域网和云端配对、连接撤销、推送和 Live Activities、Relay 路由、测试与回调 | 每种协议独立接入。按现有行为验证凭据过期、权限撤销、回调签名、重复事件、远端拒绝和服务不可用 |

## 6. 已核实的差距与修复顺序

以下为固定提交的静态核对结果。运行行为、根因和修复效果须由测试确认。

| 编号 | 已核实的事实 | 迁移或修复设计 | 关闭条件 |
| --- | --- | --- | --- |
| FIX-01 | MIT 基线未跟踪 npm 锁文件，也没有参考版本的统一检查、Playwright 或发布校验脚本 | 从 MIT 基线依赖声明独立解析和审查，锁定受支持的 Node、包管理器、依赖及构建镜像；首次生成的锁文件经过依赖、许可证及来源审查。把新增检查从产品需求独立实现 | 新环境以锁文件完成两次干净安装及构建；锁文件、运行时、包归档和 SBOM 一致；可重复构建与分发签名分开核对 |
| FIX-02 | MIT 版服务配置默认端口为 `8648`、监听 `0.0.0.0`、CORS 配置默认 `*`；参考版服务默认端口为 `6060`，按 Web UI home 解析状态目录 | 建立统一入口和显式部署配置。桌面及内部依赖优先 loopback；LAN/远程访问按配置开放，并限定允许的来源。迁移保留用户显式设置的端口及路径，对旧明文设备单独测试隔离和升级路线 | 同机多实例、发行版安装、浏览器同源与跨源、设备访问分别通过，错误凭据和跨账户请求被拒绝；未批准的监听面为零 |
| FIX-03 | 参考 OpenAPI 为 3.0.3。已核对的 718 个操作中，57 个操作的 2xx 响应声明了 `content`；这只是文档覆盖指标 | 导出端点清单，按调用方核实请求、响应、鉴权、错误和状态。为需要 JSON、二进制或流式正文的响应补齐契约语义；把无正文明确定义为无正文 | 两端契约比对和消费者测试通过；有获准来源和证据；规范与运行差异已处理 |
| FIX-04 | MIT 版可见 TTS 和 Webhook 入口，静态检索未发现完整的麦克风到服务端 STT 输入链路 | 从录音格式与一次性转写起构建语音模块，随后实现参考版的分片、Profile 代理、设备语音、实时会话和供应商配置；先通过同一适配器契约再接生产供应商 | 参考客户端发送现有请求即可跑通；所有配置、失败、取消和流式兼容场景均有证据 |
| FIX-05 | 参考设备发布配置的最低当前版本为 `0.6.15`，高于 MIT 起点 `0.5.16`；桌面配置仍有历史应用标识及 deep link | 把 MIT 源码起点与客户当前安装版本分别登记。跨线迁移使用独立安装包和数据导入器，按平台处理快捷方式、协议、服务名、证书、更新源及已安装客户端；设备固件更新独立验证 | 已支持的源版本和平台全部完成升级、重装及回滚演练；校验历史客户端和设备仍可接入；归档具有签名、许可和可追溯构建证据 |
| FIX-06 | 参考版本有独立路由、Socket.IO、原生升级和旧路径映射，HTTP 索引无法代表全部网络入口 | 以注册及客户端调用建立传输清单，补入 LAN Peer `/api/devices/peer-socket`、动态插件入口、旧地址及各命名空间消息。分离鉴权、协议适配和服务编排 | 运行时入口与清单可比对；未登记的外部入口为零；跨账户、重复、断线与资源耗尽测试均有结果 |

在缺陷单中区分已复现缺陷、静态观察和待验证风险。每次修复记录受影响版本、行为证据、根因、影响面、回归用例及修复后产物证据。对有可复现行为的缺陷，先在受控环境记录失败，再对候选包验证修复。许可不明、越权、凭据泄露、数据损坏、不可恢复的升级故障和关键路径中断属于发布阻断项。兼容行为与安全要求冲突时，记录旧行为、受影响调用方和安全替代路径，关联迁移说明与新旧客户端回归。

## 7. 迁移批次与退出条件

实施顺序、依赖和各模块的验收范围见 [Specs 索引](specs/README.md)。

| 批次 | 工作与交付物 | 退出条件 |
| --- | --- | --- |
| M0 · 基线与来源 | 固定 MIT 和参考提交、录入来源台账、审查仓库及打包组件、锁定工具链和产品状态目录。为 HTTP、Socket.IO、WebSocket、SSE、设备和旧地址建立可追踪清单。使用公开资料、获准的行为记录和脱敏数据；参考程序的运行限于授权范围 | 在隔离环境重现产品基线的构建；比较版本、许可、路由和已知差距；每个入口有归属、调用方和验收状态 |
| M1 · 平台和边界 | 组装监听和生命周期，建立认证上下文、权限、健康检查、路由、错误和日志；编写存储事务及备份/恢复工具；搭建模块依赖校验和契约测试入口 | 依赖边界与入口优先级检查通过；权限矩阵、状态目录隔离、停机重启和首轮恢复演练通过。之后各模块从同一入口接入 |
| M2 · 语音输入 | 实现 STT 配置、本地模型、一次性和分片转写、Profile 代理、MCU 轮次与现有 TTS 边界。接入可替换的本地/远程适配器并测量字幕延迟与准确度 | 所有模块契约、现有客户端和相应供应商沙箱通过第 9 节。保留每种供应商和音频格式的证据 |
| M3 · 实时与设备 | 实现实时会话、语音练习、会议文件与存储、报告、H618、MCU、小智、App、Relay、Webhook、局域网发现及已有配对能力 | 浏览器、现有 App 和所声明的真实设备型号按当前协议通过；验证配对撤销、丢线、续传、OTA 及结果引用 |
| M4 · 其余产品面 | 补齐会话/分享、聊天/群聊、Agent、工作流、Person、模型/Provider、配置、日志、插件/技能、文件/媒体/USB、知识/扫描/批改、运维与其他第 3 节模块 | 每个公开操作、已验明的动态入口和事件均有可追踪结果。所有受支持客户端和部署形态至少完成一条真实端到端路径；每条关键流程覆盖成功、拒绝和恢复 |
| M5 · 交付演练和切流 | 生成客户候选包，验证品牌、许可、安装和更新标识、签名及来源证明。用脱敏数据从每个支持来源跑两次迁移，完成回滚演练，再按小批量部署 | 第 9 节全部门槛有签核。部署后监测和回滚负责人明确；从同一已验候选产物交付 |

按模块登记完成度，部署和销售以实际过验收的合同范围为准。验收目标沿用最新版完整功能，暂缺的子系统及兼容项持续保留在清单中。

## 8. 数据、升级与回滚

**迁移单位。** 先盘点数据库及相应文件，分别登记 Studio 用户和 Profile 引用、会话及分享、会议和媒体、插件与任务状态、设备/App 注册、供应商密钥，以及 Hermes/Ekko 各自拥有的目录。每类记录来源、版本、所有者、映射规则、保留范围、回滚办法。凭据和签名材料按部署密钥策略保管；授权无法安全迁移时，以重新签发或重新配对替代，并在客户迁移手册中列明。使用合成或经脱敏的客户样本验证新安装、升级和恢复。

1. **预检**。核对源版本、目标产物的签名和摘要、平台、数据库版本、状态目录、可用空间和回滚介质。生成只读清单，记录关键业务对象标识、关联、计数和文件摘要。发现版本或 schema 未知时保留原实例，补独立迁移路线。
2. **备份与暂存**。冻结写入或按一致性快照方案协调数据库与附件；SQLite 在线备份使用官方备份接口，按产品格式保存配置、录音和附件摘要。新实例使用自己的数据目录和凭据，在暂存环境执行带版本、进度与幂等恢复点的导入。每次失败保留可归因的诊断。
3. **导入校验**。SQLite `integrity_check` 返回 `ok`，`foreign_key_check` 为空。比较映射前后对象、所有者、关联、会话顺序和附件/音频摘要。明确区分预期转换与数据丢失；意外缺失、重复和所有权变化均为零。二次导入保持一致，进程终止、磁盘不足、文件中断与重试都执行验证。
4. **切流**。安装候选包后验证登录、旧客户端、语音、会议、设备和更新身份。先进行受控小批量切换，观察访问失败、转写错误和数据差异。迁移验证窗口应有明确的写入策略；冻结期间未通过验收可直接切回。开放写入后，保留旧实例只读和新写入的可恢复记录。
5. **恢复**。如遇越权、数据差异、关键流程失败或服务恢复超限，停止扩大部署并切到已验过的旧实例或前进修复路径。后续写入需用经过测试的映射逐条重放或导出后前进修复，避免用旧备份直接覆盖。备份恢复演练验证应用可启动及真实业务读写。初始项目目标为受控切换期间已确认数据零丢失，标准测试数据集服务恢复不超过 15 分钟；大数据集和现场硬件另实测并纳入客户验收条件。

来源：[SQLite Online Backup API](https://www.sqlite.org/backup.html) · [SQLite PRAGMA](https://www.sqlite.org/pragma.html#pragma_integrity_check)

## 9. 标准与发布验收门槛

### 9.1 公认标准如何落到验收

| 领域 | 标准及适用范围 | 所需证据 |
| --- | --- | --- |
| 测试治理与产品质量 | ISO/IEC/IEEE 29119-2/-3/-4 用于测试流程、用例与记录，ISO/IEC 25010:2023 用于产品质量维度 | 风险、需求、测试、缺陷、修复和发布产物可双向追踪。用例覆盖等价类、边界、决策组合及状态转移。保留计划、结果与审查记录。[29119 系列](https://committee.iso.org/sites/jtc1sc7/home/projects/flagship-standards/isoiecieee-29119-series.html) · [25010](https://www.iso.org/standard/78176.html) |
| HTTP、实时消息和身份 | 参考 OpenAPI 3.0.3 保持原始版本语义，新维护的 HTTP 契约采用 OpenAPI 3.1.2；AsyncAPI 3.0.0 描述事件和消息；HTTP 与 WebSocket 分别采用 RFC 9110 和 RFC 6455；对 JWT 和受保护的 TLS 链路分别核查 RFC 8725、RFC 9325 | 双版本机器校验、契约差异、请求与响应样本、真实握手与客户端测试。Socket.IO 特有的确认、顺序和重投另有事件测试。 [OpenAPI](https://spec.openapis.org/oas/v3.1.2.html) · [AsyncAPI](https://www.asyncapi.com/docs/reference/specification/v3.0.0) · [HTTP](https://www.rfc-editor.org/rfc/rfc9110) · [WebSocket](https://www.rfc-editor.org/rfc/rfc6455) · [JWT](https://www.rfc-editor.org/rfc/rfc8725) · [TLS](https://www.rfc-editor.org/rfc/rfc9325) · [Socket.IO](https://socket.io/docs/v4/delivery-guarantees/) |
| 安全与权限 | 以 OWASP ASVS 5.0.0 的适用 L3 要求为交付目标，按条文编号记录适用性与证据。OWASP API Security Top 10 2023 补充风险排查；CVSS v4.0 记录严重度，结合部署暴露面和业务影响排序 | 权限矩阵、防护回归、代码/依赖/凭据扫描、授权环境的安全验证、独立复核；每项不适用有理由与证据。 [ASVS](https://asvs.owasp.org/) · [API Security Top 10](https://api-security.owasp.org/editions/2023/en/0x11-t10/) · [CVSS v4.0](https://www.first.org/cvss/v4.0/specification-document) |
| 供应链 | NIST SSDF 1.1 组织开发和漏洞响应。SLSA 1.2 Build L3 为生产构建目标，按发布形态验证隔离、来源证明生成和签名校验。SPDX SBOM 关联实际交付产物 | npm、桌面、容器及设备包分别保留组件清单和许可、构建记录、签名与摘要、来源证明及验证结果。缺少实际证据的构建不标记为 L3。 [SSDF 最终版](https://csrc.nist.gov/pubs/sp/800/218/final) · [SLSA 1.2](https://slsa.dev/spec/v1.2/build-requirements) · [SPDX](https://spdx.dev/use/specifications/) |
| 录音及字幕界面 | 浏览器和桌面 Web 界面按 WCAG 2.2 AA 核查；转写质量用固定参考语料衡量，英文采用 WER、中文采用 CER | 结合自动检查、键盘、读屏和界面放大人工复核。语音报告给出语言、音频条件、标注、评分规则和模型版本。 [WCAG 2.2](https://www.w3.org/TR/WCAG22/) · [NIST SCTK](https://github.com/usnistgov/SCTK) |

ISO 部分依据公开的标准适用范围设计流程，正式符合性声明需取得完整规范并逐项审查。下表数值是本项目的初始门槛，公认标准提供测试方法和要求类别。

### 9.2 发布门槛与度量

| 检查项 | 通过条件 |
| --- | --- |
| 功能和协议 | 发布范围内 HTTP 操作、动态入口和实时事件 100% 有负责人和证据；每项已支持功能有成功及适用的失败测试。契约检查无未解释的破坏性差异。对时间戳、随机 ID 或供应商生成结果，只归一化事先登记的字段 |
| 安全和隐私 | 无未修复的阻断缺陷、已确认高危/严重问题或可触达且已知被利用的依赖漏洞；无跨用户、Profile、设备或管理员边界的数据读写和事件串流。录音、字幕、鉴权头和配对令牌不进入普通日志及测试产物。安全控制执行人与复核人分离 |
| 稳定性与缺陷 | 关键业务用例连续三次独立运行全部通过；重试后通过的闪断纳入缺陷排查。新增和实质改动的后端业务模块分支覆盖率至少 90%，认证授权、数据迁移、更新与流式终态的关键状态和权限组合使用独立断言全覆盖。覆盖率和缺陷记录同时审查 |
| 性能和容量 | 固定产品承诺环境及最低支持配置，固定硬件、软件、语料、并发用户与设备、网络损耗、冷启动条件、采样窗口。分别报告 p50/p95/p99、错误率、RSS、CPU、磁盘与事件队列，区分供应商等待和自身耗时。可合法复测的同条件参考场景，候选 p95 相对回归不超过 10%，故障率不升高；缺少有效参考的场景先固定产品预算再验收。持续 24 小时检查无可复现的连接泄露、队列失控或无界内存增长 |
| 语音质量 | 固定真实场景脱敏语料，按语言、噪音、多人、时长和设备分组。报告 WER/CER、空白和误触发率、首个字幕及最终文本延迟、长会话断连恢复和音频帧丢失。使用相同供应商/模型/参数，候选整体及关键分组的错误率不得出现超出预先记录的可重复性容差的回归。供应商不可控的故障和分值另记 |
| 数据与升级 | 全部承诺的源版本、安装形态和平台通过导入、重复导入、中断恢复和实际回滚。数据一致性及恢复目标满足第 8 节。升级前后核实产品身份、旧配置、关键路径和版本允许范围 |
| 发布完整性 | 对同一候选提交及各平台产物摘要完成最终验收。签名、SBOM、许可和来源证明随产物可获取。二进制通过安装、重启、卸载、无外网/仅允许运营端点等适用场景；发版清单对应客户支持矩阵 |

### 9.3 测试矩阵和证据

- **提交检查**。类型、Lint、模块依赖和契约静态检查；受改模块单元测试；锁文件一致性、凭据及直接和传递依赖扫描。保留通过及失败结果。
- **合并检查**。真实服务进程、临时 SQLite、模拟供应商和 Socket 客户端集成。自动跑兼容差异、权限矩阵、状态转移及确定性故障注入。涉及冻结基准之外的差异需记录签核。
- **候选检查**。安装真实候选包，执行 Web/桌面/App/设备测试、高负载和 24 小时稳定性测试，完成安全、隐私及无障碍复核，按真实设备/供应商验证。环境覆盖标明浏览器、桌面 OS/架构、容器或系统部署类型、设备型号/固件与供应商版本。组合测试用于普通组合，安全、迁移、语音及客户指定关键组合完整运行。
- **持续运行**。对发布产物持续做依赖监测、合成健康检查和指标观察。锁定易变外部服务的测试日期和参数。记录升级监控窗口、停止扩批信号、回滚操作人及回滚耗时。

每条记录包含需求/标准条款编号、业务所有者、测试编号、环境与提交/包摘要、输入数据版本、预期与实际、证据地址、复核人及结论。状态使用「待验证」「通过」「失败」「阻塞」「不适用」。不适用须给理由，未知结果保留待验证，独立复核结果记录在候选放行单。当前文档只完成设计和静态核对，首批执行按 M0 的可重复环境与契约清单启动。

### 9.4 首轮验收用例

这些用例定义执行顺序及最小证据。只有完成第 4 节的逐项契约矩阵，才能声明完整兼容。

| 用例 | 执行方式 | 通过证据 |
| --- | --- | --- |
| API-01 · API 路由和版本 | 比对附录的 718 个操作与注册表，再使用对应客户端测试规范、旧路径、认证和回退行为。为实测的动态操作及消息追加条目 | 未登记入口为零；同一功能的新旧地址权限一致；响应及状态符合已冻结契约 |
| AUTH-01 · 身份隔离 | 使用至少两个账号及各自 Profile、访客、管理员和设备凭据，从资源创建到查询、变更、撤销与实时订阅逐步验证 | 跨主体读写或广播为零；凭据过期和撤销生效；日志可追踪但不暴露凭据 |
| VOICE-01 · 一次性转写 | 用现有客户端请求 `POST /api/studio/stt/transcribe` 和 Profile 语音代理。测试支持格式、零字节、接近大小限制、超限、模型不可用和用户取消 | 请求形状与权限已验证；每种转写结果和失败响应有契约证据；中断后临时资源释放 |
| VOICE-02 · 分片和恢复 | 使用 `/api/studio/stt/local-stream` 创建，按会话上传分片、完成或取消。测试并发、重复、末帧和断连，以及结束后到达的数据 | 已确认的帧完整度、终态、重试与重复行为都有断言。会话结束后队列和临时文件回到空闲水平 |
| MEET-01 · H618 与报告 | 真机通过 `/ws/asr` 接入，验证同意状态、`/meeting-live` 字幕订阅、设备录音上传、回听和报告生成。切换账号并重连 | 正确账号看到连续字幕；完成前录音可见性符合契约；最终文件摘要、字幕与报告引用匹配 |
| EXT-01 · MCU、小智和 App | 用受支持固件验证发现、配网、在线、短时断线、播报/静音、OTA；用现有 App 验证 LAN/云配对、Relay、凭据撤销、推送目标 | 固件、设备和 App 版本有记录；配对和断线边界有业务证据；OTA 完成后设备身份和连接可恢复 |
| EXT-02 · 外接服务故障 | 用可控供应商和 Webhook 接收方验证正常结果、超时、限流、拒绝、重复通知和重启恢复。对已支持的事件发送或回收流程验证重试次数与副作用 | 重试符合各协议；终态与通知可追溯；重复消息不造成重复业务提交 |
| AGENT-01 · 命令与运行状态 | 对实际交付的 Hermes、Ekko、Coding Agent 和插件运行方式按客户端跑启动、问答、工具调用、终止、重启恢复和持久化 | 运行时归属及权限正确。使用测试替身的结果与真实运行时结果分别保留 |
| DATA-01 · 正式候选迁移 | 从每个声明支持的客户版本导入代表性数据；重复导入、中断恢复、跨平台重新安装及实际切回 | 按第 8 节提供校验与计数、恢复耗时、写入去向，以及所有迁移状态的日志 |
| REL-01 · 品牌与产物 | 对实际安装包检查品牌、关于页、许可入口、安装与卸载身份、CLI、服务、协议、更新通道和包签名 | 产品标识一致；MIT 和第三方声明可访问；产物摘要与已验构建匹配；升级不会混装或落入另一发布源 |

### 9.5 缺陷处置与放行记录

严重级别按客户影响判定，安全项同时记录 CVSS。P0 包括已证实的越权、密钥泄露、不可逆损坏及发布完整性失效，立即停发或停止扩批。P1 包括已承诺关键业务中断、安装升级失效和可恢复的数据错误，候选退回修复。P2 为有可验证替代路径且不触发发布门槛的缺陷，保留责任人、明确处置、影响说明和关闭条件。每个阻断项都要用最小回归用例锁定，修复后重新验证受影响契约和使用该模块的候选产物。

候选放行单至少包含交付范围及版本、适用标准和测试计划、可核对的覆盖分母、未通过与不适用清单、数据及恢复演练、每个发行产物的签名/来源与 SBOM、独立复核记录。必验项待验证、失败或阻塞时，继续修复并产出新的候选证据；尚无实际证据的标准级别不写入对外验收结果。

## 附录 · 参考版本 HTTP 路径和方法

以下索引取自固定提交的 OpenAPI `paths`，按 URL 前缀分组。一个路径可能承载多个操作。鉴权与请求响应的细节由后续逐接口验收记录承载。

共 604 个路径、718 个操作。

<details>
<summary>/api/agents（2 个路径）</summary>

- `GET /api/agents/availability`
- `GET /api/agents/status`

</details>

<details>
<summary>/api/app（1 个路径）</summary>

- `GET /api/app/profiles`

</details>

<details>
<summary>/api/app-connections（4 个路径）</summary>

- `GET /api/app-connections`
- `POST /api/app-connections/authorization-codes/cloud`
- `POST /api/app-connections/authorization-codes/lan`
- `DELETE /api/app-connections/{id}`

</details>

<details>
<summary>/api/app-relay（5 个路径）</summary>

- `POST /api/app-relay/connect`
- `POST /api/app-relay/disconnect`
- `POST /api/app-relay/pairing-code`
- `PUT /api/app-relay/route`
- `GET /api/app-relay/status`

</details>

<details>
<summary>/api/auth（23 个路径）</summary>

- `POST /api/auth/app-login`
- `GET, PUT /api/auth/avatar`
- `POST /api/auth/bind-phone`
- `POST /api/auth/change-password`
- `POST /api/auth/change-username`
- `GET, DELETE /api/auth/device-binding`
- `POST /api/auth/device-login`
- `POST /api/auth/device-login/bind-by-credentials`
- `POST /api/auth/device-login/bind-super-admin`
- `POST /api/auth/device-login/create-user`
- `GET, DELETE /api/auth/locked-ips`
- `POST /api/auth/login`
- `POST /api/auth/mcu-login`
- `GET /api/auth/me`
- `POST /api/auth/model-guide`
- `DELETE /api/auth/password`
- `DELETE /api/auth/phone`
- `POST /api/auth/set-password`
- `POST /api/auth/setup`
- `GET /api/auth/status`
- `GET, POST /api/auth/users`
- `PUT, DELETE /api/auth/users/{id}`
- `GET /api/auth/users/{id}/export`

</details>

<details>
<summary>/api/coding-agents（25 个路径）</summary>

- `GET /api/coding-agents`
- `GET, POST /api/coding-agents/dsh/agent-presets`
- `GET, DELETE /api/coding-agents/dsh/agent-presets/{presetId}`
- `PUT /api/coding-agents/dsh/agent-presets/{presetId}/default`
- `POST /api/coding-agents/dsh/agent-presets/{presetId}/location`
- `GET /api/coding-agents/dsh/plugin-inventory`
- `GET /api/coding-agents/dsh/session-presets`
- `POST /api/coding-agents/dsh/ui-session`
- `DELETE /api/coding-agents/dsh/ui-session/{id}`
- `POST /api/coding-agents/dsh/web-plugins`
- `GET /api/coding-agents/models`
- `DELETE /api/coding-agents/runs/{sessionId}`
- `POST /api/coding-agents/runs/{sessionId}/input`
- `GET /api/coding-agents/update-policies`
- `DELETE /api/coding-agents/{id}`
- `POST /api/coding-agents/{id}/check-update`
- `GET, PUT /api/coding-agents/{id}/config-files/{key}`
- `POST /api/coding-agents/{id}/install`
- `POST /api/coding-agents/{id}/launch/native`
- `POST /api/coding-agents/{id}/launch/prepare`
- `GET, POST /api/coding-agents/{id}/mcp/servers`
- `PATCH, DELETE /api/coding-agents/{id}/mcp/servers/{name}`
- `POST /api/coding-agents/{id}/mcp/servers/{name}/test`
- `POST /api/coding-agents/{id}/runs`
- `PUT /api/coding-agents/{id}/update-policy`

</details>

<details>
<summary>/api/cron-history（2 个路径）</summary>

- `GET /api/cron-history`
- `GET /api/cron-history/{jobId}/{fileName}`

</details>

<details>
<summary>/api/devices（3 个路径）</summary>

- `GET /api/devices/link-info`
- `POST /api/devices/link-request`
- `POST /api/devices/link-status`

</details>

<details>
<summary>/api/ekko-studio（2 个路径）</summary>

- `GET /api/ekko-studio/models/v1/models`
- `POST /api/ekko-studio/models/v1/responses`

</details>

<details>
<summary>/api/ekko/config（1 个路径）</summary>

- `GET, PUT /api/ekko/config`

</details>

<details>
<summary>/api/ekko/mcp（3 个路径）</summary>

- `GET, POST /api/ekko/mcp/servers`
- `PATCH, DELETE /api/ekko/mcp/servers/{name}`
- `POST /api/ekko/mcp/servers/{name}/test`

</details>

<details>
<summary>/api/ekko/memory（2 个路径）</summary>

- `GET /api/ekko/memory`
- `PATCH, DELETE /api/ekko/memory/{id}`

</details>

<details>
<summary>/api/ekko/skills（7 个路径）</summary>

- `GET, POST /api/ekko/skills`
- `GET, PUT /api/ekko/skills/external-directories`
- `POST /api/ekko/skills/import`
- `GET, PUT, DELETE /api/ekko/skills/{name}`
- `GET /api/ekko/skills/{name}/file`
- `GET /api/ekko/skills/{name}/files`
- `PUT /api/ekko/skills/{name}/toggle`

</details>

<details>
<summary>/api/hermes/auth（20 个路径）</summary>

- `POST /api/hermes/auth/anthropic/start`
- `GET /api/hermes/auth/anthropic/status`
- `POST /api/hermes/auth/anthropic/submit/{sessionId}`
- `GET /api/hermes/auth/codex/poll/{sessionId}`
- `POST /api/hermes/auth/codex/start`
- `GET /api/hermes/auth/codex/status`
- `GET /api/hermes/auth/copilot/check-token`
- `POST /api/hermes/auth/copilot/disable`
- `POST /api/hermes/auth/copilot/enable`
- `GET /api/hermes/auth/copilot/poll/{sessionId}`
- `POST /api/hermes/auth/copilot/start`
- `GET /api/hermes/auth/minimax/poll/{sessionId}`
- `POST /api/hermes/auth/minimax/start`
- `GET /api/hermes/auth/minimax/status`
- `GET /api/hermes/auth/nous/poll/{sessionId}`
- `POST /api/hermes/auth/nous/start`
- `GET /api/hermes/auth/nous/status`
- `GET /api/hermes/auth/xai/poll/{sessionId}`
- `POST /api/hermes/auth/xai/start`
- `GET /api/hermes/auth/xai/status`

</details>

<details>
<summary>/api/hermes/available-models（1 个路径）</summary>

- `GET /api/hermes/available-models`

</details>

<details>
<summary>/api/hermes/bundles（2 个路径）</summary>

- `GET, POST /api/hermes/bundles`
- `DELETE /api/hermes/bundles/{commandName}`

</details>

<details>
<summary>/api/hermes/config（16 个路径）</summary>

- `GET, PUT /api/hermes/config`
- `GET, PUT /api/hermes/config/auxiliary-models`
- `PUT /api/hermes/config/credentials`
- `DELETE /api/hermes/config/credentials/{platform}`
- `GET, PUT /api/hermes/config/delegation-model`
- `GET, PUT /api/hermes/config/fallback-providers`
- `GET, PUT /api/hermes/config/moa`
- `PUT /api/hermes/config/model`
- `GET /api/hermes/config/models`
- `POST /api/hermes/config/providers`
- `PUT, DELETE /api/hermes/config/providers/{poolKey}`
- `GET, PATCH /api/hermes/config/providers/{poolKey}/editor`
- `PATCH /api/hermes/config/providers/{poolKey}/editor/contexts`
- `POST /api/hermes/config/providers/{poolKey}/editor/test`
- `POST /api/hermes/config/providers/{poolKey}/models/refresh`
- `POST /api/hermes/config/providers/{poolKey}/models/restore`

</details>

<details>
<summary>/api/hermes/custom-model（1 个路径）</summary>

- `PUT, DELETE /api/hermes/custom-model`

</details>

<details>
<summary>/api/hermes/data-migrations（1 个路径）</summary>

- `GET, POST /api/hermes/data-migrations/windows-appdata`

</details>

<details>
<summary>/api/hermes/jobs（6 个路径）</summary>

- `GET, POST /api/hermes/jobs`
- `GET /api/hermes/jobs/delivery-targets`
- `GET, PATCH, DELETE /api/hermes/jobs/{id}`
- `POST /api/hermes/jobs/{id}/pause`
- `POST /api/hermes/jobs/{id}/resume`
- `POST /api/hermes/jobs/{id}/run`

</details>

<details>
<summary>/api/hermes/journey（1 个路径）</summary>

- `GET /api/hermes/journey`

</details>

<details>
<summary>/api/hermes/kanban（24 个路径）</summary>

- `GET, POST /api/hermes/kanban`
- `GET /api/hermes/kanban/artifact`
- `GET /api/hermes/kanban/assignees`
- `GET, POST /api/hermes/kanban/boards`
- `DELETE /api/hermes/kanban/boards/{slug}`
- `GET /api/hermes/kanban/capabilities`
- `POST /api/hermes/kanban/complete`
- `GET /api/hermes/kanban/diagnostics`
- `POST /api/hermes/kanban/dispatch`
- `POST, DELETE /api/hermes/kanban/links`
- `GET /api/hermes/kanban/search-sessions`
- `GET /api/hermes/kanban/stats`
- `POST /api/hermes/kanban/tasks/bulk`
- `POST /api/hermes/kanban/unblock`
- `GET /api/hermes/kanban/{id}`
- `POST /api/hermes/kanban/{id}/assign`
- `GET /api/hermes/kanban/{id}/attachments`
- `GET /api/hermes/kanban/{id}/attachments/{attachmentId}`
- `POST /api/hermes/kanban/{id}/block`
- `POST /api/hermes/kanban/{id}/comments`
- `GET /api/hermes/kanban/{id}/log`
- `POST /api/hermes/kanban/{id}/reassign`
- `POST /api/hermes/kanban/{id}/reclaim`
- `POST /api/hermes/kanban/{id}/specify`

</details>

<details>
<summary>/api/hermes/mcp（5 个路径）</summary>

- `POST /api/hermes/mcp/reload`
- `GET, POST /api/hermes/mcp/servers`
- `PATCH, DELETE /api/hermes/mcp/servers/{name}`
- `POST /api/hermes/mcp/servers/{name}/test`
- `GET /api/hermes/mcp/tools`

</details>

<details>
<summary>/api/hermes/memory（1 个路径）</summary>

- `GET, POST /api/hermes/memory`

</details>

<details>
<summary>/api/hermes/model-alias（1 个路径）</summary>

- `PUT /api/hermes/model-alias`

</details>

<details>
<summary>/api/hermes/model-context（2 个路径）</summary>

- `GET, PUT /api/hermes/model-context`
- `GET, PUT /api/hermes/model-context/{provider}/{model}`

</details>

<details>
<summary>/api/hermes/model-visibility（1 个路径）</summary>

- `PUT /api/hermes/model-visibility`

</details>

<details>
<summary>/api/hermes/plugins（3 个路径）</summary>

- `GET /api/hermes/plugins`
- `POST /api/hermes/plugins/{key}/disable`
- `POST /api/hermes/plugins/{key}/enable`

</details>

<details>
<summary>/api/hermes/profiles（12 个路径）</summary>

- `GET, POST /api/hermes/profiles`
- `PUT /api/hermes/profiles/active`
- `POST /api/hermes/profiles/import`
- `GET /api/hermes/profiles/runtime-statuses`
- `GET, DELETE /api/hermes/profiles/{name}`
- `PUT, DELETE /api/hermes/profiles/{name}/avatar`
- `PUT /api/hermes/profiles/{name}/display-name`
- `POST /api/hermes/profiles/{name}/export`
- `POST /api/hermes/profiles/{name}/gateway/restart`
- `POST /api/hermes/profiles/{name}/rename`
- `POST /api/hermes/profiles/{name}/restart`
- `GET /api/hermes/profiles/{name}/runtime-status`

</details>

<details>
<summary>/api/hermes/provider-models（2 个路径）</summary>

- `GET, POST /api/hermes/provider-models`
- `POST /api/hermes/provider-models/cache/refresh`

</details>

<details>
<summary>/api/hermes/runtime-versions（11 个路径）</summary>

- `GET /api/hermes/runtime-versions`
- `POST /api/hermes/runtime-versions/active-runtime`
- `POST /api/hermes/runtime-versions/active-webui`
- `GET /api/hermes/runtime-versions/jobs`
- `GET /api/hermes/runtime-versions/jobs/{id}`
- `POST /api/hermes/runtime-versions/restart-webui`
- `POST /api/hermes/runtime-versions/runtime-root`
- `POST /api/hermes/runtime-versions/runtime/download`
- `DELETE /api/hermes/runtime-versions/runtime/{version}`
- `POST /api/hermes/runtime-versions/webui/download`
- `DELETE /api/hermes/runtime-versions/webui/{version}`

</details>

<details>
<summary>/api/hermes/skills（10 个路径）</summary>

- `GET /api/hermes/skills`
- `GET, PUT /api/hermes/skills/external-dirs`
- `POST /api/hermes/skills/import`
- `PUT /api/hermes/skills/pin`
- `GET /api/hermes/skills/practice`
- `PUT /api/hermes/skills/toggle`
- `GET /api/hermes/skills/usage/stats`
- `PUT, DELETE /api/hermes/skills/{category}/{skill}`
- `GET /api/hermes/skills/{category}/{skill}/files`
- `GET /api/hermes/skills/{path}`

</details>

<details>
<summary>/api/hermes/terminal（1 个路径）</summary>

- `GET /api/hermes/terminal`

</details>

<details>
<summary>/api/hermes/weixin（3 个路径）</summary>

- `GET /api/hermes/weixin/qrcode`
- `GET /api/hermes/weixin/qrcode/status`
- `POST /api/hermes/weixin/save`

</details>

<details>
<summary>/api/hermes/write-gate（4 个路径）</summary>

- `GET /api/hermes/write-gate/pending`
- `POST /api/hermes/write-gate/pending/{subsystem}/{id}/approve`
- `GET /api/hermes/write-gate/pending/{subsystem}/{id}/diff`
- `POST /api/hermes/write-gate/pending/{subsystem}/{id}/reject`

</details>

<details>
<summary>/api/mcu-devices（4 个路径）</summary>

- `GET, POST /api/mcu-devices`
- `PATCH, DELETE /api/mcu-devices/{id}`
- `POST /api/mcu-devices/{id}/remote-connect`
- `POST /api/mcu-devices/{id}/remote-disconnect`

</details>

<details>
<summary>/api/openapi.json（1 个路径）</summary>

- `GET /api/openapi.json`

</details>

<details>
<summary>/api/social-messages（13 个路径）</summary>

- `PUT /api/social-messages/active/{platform}`
- `PUT, DELETE /api/social-messages/credentials/{platform}`
- `GET /api/social-messages/feishu/qrcode`
- `GET /api/social-messages/feishu/qrcode/status`
- `GET /api/social-messages/feishu/recipients`
- `PUT /api/social-messages/locale/{platform}`
- `GET /api/social-messages/platforms`
- `POST /api/social-messages/send`
- `GET /api/social-messages/telegram/recipients`
- `POST /api/social-messages/weixin/credentials`
- `GET /api/social-messages/weixin/qrcode`
- `GET /api/social-messages/weixin/qrcode/status`
- `GET /api/social-messages/weixin/recipients`

</details>

<details>
<summary>/api/studio/agents（8 个路径）</summary>

- `GET /api/studio/agents`
- `POST /api/studio/agents/{id}/check-update`
- `GET /api/studio/agents/{id}/models`
- `POST /api/studio/agents/{id}/remove`
- `POST /api/studio/agents/{id}/settings`
- `GET /api/studio/agents/{id}/status`
- `GET, PUT /api/studio/agents/{id}/update-policy`
- `POST /api/studio/agents/{id}/upgrade`

</details>

<details>
<summary>/api/studio/announcements（1 个路径）</summary>

- `GET /api/studio/announcements`

</details>

<details>
<summary>/api/studio/app-connections（1 个路径）</summary>

- `PATCH /api/studio/app-connections/{id}/push`

</details>

<details>
<summary>/api/studio/app-uploads（4 个路径）</summary>

- `POST /api/studio/app-uploads`
- `DELETE /api/studio/app-uploads/{id}`
- `PUT /api/studio/app-uploads/{id}/chunks`
- `POST /api/studio/app-uploads/{id}/complete`

</details>

<details>
<summary>/api/studio/chat-run（1 个路径）</summary>

- `POST /api/studio/chat-run/runs`

</details>

<details>
<summary>/api/studio/clarifications（1 个路径）</summary>

- `POST /api/studio/clarifications/request`

</details>

<details>
<summary>/api/studio/desktop-browser（1 个路径）</summary>

- `POST /api/studio/desktop-browser/request`

</details>

<details>
<summary>/api/studio/devices（25 个路径）</summary>

- `GET /api/studio/devices`
- `GET /api/studio/devices/link-info`
- `POST /api/studio/devices/link-request`
- `POST /api/studio/devices/link-status`
- `POST /api/studio/devices/manual-request`
- `GET /api/studio/devices/pairing-link`
- `GET /api/studio/devices/peer-connections`
- `POST /api/studio/devices/peer-connections/{connectionId}/disconnect`
- `POST /api/studio/devices/peer-connections/{connectionId}/download`
- `POST /api/studio/devices/peer-connections/{connectionId}/exec`
- `POST /api/studio/devices/peer-connections/{connectionId}/terminal`
- `POST /api/studio/devices/peer-connections/{connectionId}/terminal/{terminalId}/close`
- `POST /api/studio/devices/peer-connections/{connectionId}/terminal/{terminalId}/input`
- `GET /api/studio/devices/peer-connections/{connectionId}/terminal/{terminalId}/read`
- `POST /api/studio/devices/peer-connections/{connectionId}/terminal/{terminalId}/resize`
- `GET /api/studio/devices/peer-connections/{connectionId}/terminals`
- `POST /api/studio/devices/peer-connections/{connectionId}/upload`
- `POST /api/studio/devices/scan`
- `POST /api/studio/devices/{id}/approve`
- `POST /api/studio/devices/{id}/block`
- `POST /api/studio/devices/{id}/connect`
- `POST /api/studio/devices/{id}/reject`
- `POST /api/studio/devices/{id}/request`
- `DELETE /api/studio/devices/{id}/request-history`
- `POST /api/studio/devices/{id}/unblock`

</details>

<details>
<summary>/api/studio/files（11 个路径）</summary>

- `POST /api/studio/files/copy`
- `DELETE /api/studio/files/delete`
- `GET /api/studio/files/download`
- `GET /api/studio/files/list`
- `POST /api/studio/files/mkdir`
- `GET /api/studio/files/preview`
- `GET /api/studio/files/read`
- `POST /api/studio/files/rename`
- `GET /api/studio/files/stat`
- `POST /api/studio/files/upload`
- `PUT /api/studio/files/write`

</details>

<details>
<summary>/api/studio/group-chat（55 个路径）</summary>

- `GET, POST /api/studio/group-chat/agent-presets`
- `PUT, DELETE /api/studio/group-chat/agent-presets/{presetId}`
- `POST /api/studio/group-chat/invites/{code}/agent-link-handoffs`
- `POST /api/studio/group-chat/invites/{code}/agent-links`
- `GET /api/studio/group-chat/invites/{code}/agent-links/{requestId}`
- `POST /api/studio/group-chat/invites/{code}/agent-links/{requestId}/failure`
- `POST /api/studio/group-chat/invites/{code}/agent-links/{requestId}/submit`
- `POST /api/studio/group-chat/invites/{code}/attachments`
- `GET /api/studio/group-chat/invites/{code}/attachments/{file}`
- `POST /api/studio/group-chat/remote-workspace/v1`
- `GET, PUT /api/studio/group-chat/remote-workspace/v1/file`
- `GET, POST /api/studio/group-chat/rooms`
- `GET /api/studio/group-chat/rooms/join/{code}`
- `GET, DELETE /api/studio/group-chat/rooms/{roomId}`
- `DELETE /api/studio/group-chat/rooms/{roomId}/agent-connectors/{connectorId}`
- `GET /api/studio/group-chat/rooms/{roomId}/agent-link-requests`
- `POST /api/studio/group-chat/rooms/{roomId}/agent-link-requests/{requestId}/decision`
- `GET, POST /api/studio/group-chat/rooms/{roomId}/agents`
- `PUT, DELETE /api/studio/group-chat/rooms/{roomId}/agents/{agentId}`
- `POST /api/studio/group-chat/rooms/{roomId}/attachment-uploads`
- `DELETE /api/studio/group-chat/rooms/{roomId}/attachment-uploads/{id}`
- `PUT /api/studio/group-chat/rooms/{roomId}/attachment-uploads/{id}/chunks`
- `POST /api/studio/group-chat/rooms/{roomId}/attachment-uploads/{id}/complete`
- `POST /api/studio/group-chat/rooms/{roomId}/attachments`
- `GET /api/studio/group-chat/rooms/{roomId}/attachments/{file}`
- `POST /api/studio/group-chat/rooms/{roomId}/clear-context`
- `POST /api/studio/group-chat/rooms/{roomId}/clone`
- `PUT /api/studio/group-chat/rooms/{roomId}/config`
- `POST /api/studio/group-chat/rooms/{roomId}/delivery-cleanup`
- `GET /api/studio/group-chat/rooms/{roomId}/delivery-usage`
- `GET, POST /api/studio/group-chat/rooms/{roomId}/discussion`
- `POST /api/studio/group-chat/rooms/{roomId}/discussion/stop`
- `GET, POST /api/studio/group-chat/rooms/{roomId}/documents`
- `GET /api/studio/group-chat/rooms/{roomId}/documents/{fileId}`
- `POST /api/studio/group-chat/rooms/{roomId}/documents/{fileId}/start`
- `PUT /api/studio/group-chat/rooms/{roomId}/guest-agent-policy`
- `GET /api/studio/group-chat/rooms/{roomId}/handoffs`
- `POST /api/studio/group-chat/rooms/{roomId}/handoffs/{chainId}/continue`
- `PUT /api/studio/group-chat/rooms/{roomId}/invite-code`
- `DELETE /api/studio/group-chat/rooms/{roomId}/members/{userId}`
- `GET /api/studio/group-chat/rooms/{roomId}/message-selection`
- `GET, POST /api/studio/group-chat/rooms/{roomId}/messages`
- `POST /api/studio/group-chat/rooms/{roomId}/messages/delete`
- `POST /api/studio/group-chat/rooms/{roomId}/stop`
- `GET, PUT /api/studio/group-chat/rooms/{roomId}/summary`
- `PUT /api/studio/group-chat/rooms/{roomId}/workspace`
- `GET /api/studio/group-chat/rooms/{roomId}/workspace-file/content`
- `POST /api/studio/group-chat/rooms/{roomId}/workspace-file/copy`
- `DELETE /api/studio/group-chat/rooms/{roomId}/workspace-file/delete`
- `GET /api/studio/group-chat/rooms/{roomId}/workspace-file/diff`
- `POST /api/studio/group-chat/rooms/{roomId}/workspace-file/mkdir`
- `GET /api/studio/group-chat/rooms/{roomId}/workspace-file/read`
- `POST /api/studio/group-chat/rooms/{roomId}/workspace-file/rename`
- `PUT /api/studio/group-chat/rooms/{roomId}/workspace-file/write`
- `GET /api/studio/group-chat/rooms/{roomId}/workspace-files/list`

</details>

<details>
<summary>/api/studio/group-chat-link（9 个路径）</summary>

- `GET /api/studio/group-chat-link/v1/agents`
- `GET /api/studio/group-chat-link/v1/capabilities`
- `POST /api/studio/group-chat-link/v1/connect`
- `POST /api/studio/group-chat-link/v1/connect-handoff`
- `GET /api/studio/group-chat-link/v1/connections`
- `PUT /api/studio/group-chat-link/v1/connections/{connectorId}`
- `POST /api/studio/group-chat-link/v1/connections/{connectorId}/leave-room`
- `PUT /api/studio/group-chat-link/v1/connections/{connectorId}/room-alias`
- `POST /api/studio/group-chat-link/v1/disconnect`

</details>

<details>
<summary>/api/studio/jev（5 个路径）</summary>

- `POST /api/studio/jev/browser/match`
- `POST /api/studio/jev/browser/verify`
- `POST /api/studio/jev/evaluate`
- `GET, PUT, DELETE /api/studio/jev/settings`
- `POST /api/studio/jev/test`

</details>

<details>
<summary>/api/studio/knowledge（18 个路径）</summary>

- `GET /api/studio/knowledge/dirs`
- `GET /api/studio/knowledge/documents`
- `GET, DELETE /api/studio/knowledge/documents/{id}`
- `GET /api/studio/knowledge/documents/{id}/chunks`
- `POST /api/studio/knowledge/documents/{id}/index`
- `GET /api/studio/knowledge/documents/{id}/references`
- `GET /api/studio/knowledge/drives`
- `GET /api/studio/knowledge/health`
- `GET /api/studio/knowledge/quota`
- `POST /api/studio/knowledge/reindex`
- `POST /api/studio/knowledge/search`
- `GET, POST /api/studio/knowledge/settings`
- `POST /api/studio/knowledge/task-archive/{sessionId}`
- `GET /api/studio/knowledge/usb-volumes`
- `POST /api/studio/knowledge/usb-volumes/{uuid}/scan`
- `GET, POST /api/studio/knowledge/vaults`
- `POST /api/studio/knowledge/vaults/bootstrap-defaults`
- `DELETE /api/studio/knowledge/vaults/{id}`

</details>

<details>
<summary>/api/studio/live-activities（1 个路径）</summary>

- `PUT, DELETE /api/studio/live-activities/registration`

</details>

<details>
<summary>/api/studio/logs（2 个路径）</summary>

- `GET /api/studio/logs`
- `GET /api/studio/logs/{name}`

</details>

<details>
<summary>/api/studio/mcu（6 个路径）</summary>

- `GET /api/studio/mcu/audio/{file}`
- `GET /api/studio/mcu/firmware.bin`
- `GET /api/studio/mcu/firmware/manifest`
- `GET /api/studio/mcu/firmware/{version}/firmware.bin`
- `GET /api/studio/mcu/firmware/{version}/manifest`
- `POST /api/studio/mcu/voice-turn`

</details>

<details>
<summary>/api/studio/media（3 个路径）</summary>

- `POST /api/studio/media/apikey-image-generate`
- `POST /api/studio/media/grok-image-to-video`
- `POST /api/studio/media/minimax-image-to-video`

</details>

<details>
<summary>/api/studio/meeting-asr（24 个路径）</summary>

- `GET /api/studio/meeting-asr/analysis/html`
- `GET /api/studio/meeting-asr/analysis/result`
- `POST /api/studio/meeting-asr/analysis/start`
- `GET /api/studio/meeting-asr/analysis/status`
- `POST /api/studio/meeting-asr/analysis/stop`
- `GET /api/studio/meeting-asr/analysis/stream`
- `POST /api/studio/meeting-asr/analysis/trigger`
- `POST /api/studio/meeting-asr/assist/analyze`
- `POST /api/studio/meeting-asr/assist/context`
- `POST /api/studio/meeting-asr/assist/sentence`
- `POST /api/studio/meeting-asr/assist/start`
- `POST /api/studio/meeting-asr/assist/stop`
- `POST /api/studio/meeting-asr/config`
- `GET, POST /api/studio/meeting-asr/config/current`
- `GET, PUT /api/studio/meeting-asr/device-consent`
- `GET /api/studio/meeting-asr/healthz`
- `POST /api/studio/meeting-asr/report/stream`
- `GET /api/studio/meeting-asr/scenes`
- `POST /api/studio/meeting-asr/start`
- `GET /api/studio/meeting-asr/status`
- `POST /api/studio/meeting-asr/stop`
- `POST /api/studio/meeting-asr/title`
- `POST /api/studio/meeting-asr/transcribe/file`
- `GET /api/studio/meeting-asr/transcribe/status/{jobId}`

</details>

<details>
<summary>/api/studio/meeting-storage（7 个路径）</summary>

- `GET /api/studio/meeting-storage`
- `GET, PUT, DELETE /api/studio/meeting-storage/{meetingId}`
- `GET, POST /api/studio/meeting-storage/{meetingId}/audio`
- `PUT /api/studio/meeting-storage/{meetingId}/device-recording`
- `GET, PUT /api/studio/meeting-storage/{meetingId}/html`
- `GET, PUT /api/studio/meeting-storage/{meetingId}/json`
- `GET, PUT /api/studio/meeting-storage/{meetingId}/transcript`

</details>

<details>
<summary>/api/studio/mobile-calendar（1 个路径）</summary>

- `POST /api/studio/mobile-calendar/request`

</details>

<details>
<summary>/api/studio/mobile-health（1 个路径）</summary>

- `POST /api/studio/mobile-health/request`

</details>

<details>
<summary>/api/studio/mobile-location（1 个路径）</summary>

- `POST /api/studio/mobile-location/request`

</details>

<details>
<summary>/api/studio/models（4 个路径）</summary>

- `GET, POST /api/studio/models/api-keys`
- `PATCH, DELETE /api/studio/models/api-keys/{id}`
- `GET, POST, DELETE /api/studio/models/cloud-link`
- `GET, PUT /api/studio/models/meeting-transcription`

</details>

<details>
<summary>/api/studio/performance（1 个路径）</summary>

- `GET /api/studio/performance/runtime`

</details>

<details>
<summary>/api/studio/person（21 个路径）</summary>

- `GET /api/studio/person`
- `GET /api/studio/person/agent-models`
- `GET /api/studio/person/capabilities`
- `POST /api/studio/person/clear`
- `GET, POST /api/studio/person/conversations`
- `DELETE /api/studio/person/conversations/{id}`
- `GET /api/studio/person/executions/{id}/events`
- `POST /api/studio/person/flows/apply`
- `POST /api/studio/person/flows/query`
- `GET /api/studio/person/flows/{id}/messages`
- `POST /api/studio/person/interactions/{id}/answer`
- `POST /api/studio/person/memory`
- `GET /api/studio/person/models`
- `POST /api/studio/person/schedules/apply`
- `PUT /api/studio/person/settings`
- `POST /api/studio/person/tasks/apply`
- `POST /api/studio/person/tasks/query`
- `GET, POST /api/studio/person/tasks/{id}/chat`
- `GET /api/studio/person/tasks/{id}/executions`
- `POST /api/studio/person/tasks/{id}/queue/insert`
- `POST /api/studio/person/tasks/{id}/queue/remove`

</details>

<details>
<summary>/api/studio/petdex（2 个路径）</summary>

- `GET /api/studio/petdex/asset`
- `GET /api/studio/petdex/manifest`

</details>

<details>
<summary>/api/studio/pets（2 个路径）</summary>

- `GET, PATCH /api/studio/pets/active`
- `POST /api/studio/pets/adopt`

</details>

<details>
<summary>/api/studio/plugins（11 个路径）</summary>

- `GET /api/studio/plugins`
- `GET /api/studio/plugins/development`
- `GET /api/studio/plugins/events`
- `POST /api/studio/plugins/install`
- `PATCH /api/studio/plugins/{id}`
- `POST /api/studio/plugins/{id}/api`
- `GET /api/studio/plugins/{id}/client`
- `POST, DELETE /api/studio/plugins/{id}/development`
- `POST /api/studio/plugins/{id}/invoke`
- `GET /api/studio/plugins/{id}/logs`
- `POST /api/studio/plugins/{id}/storage`

</details>

<details>
<summary>/api/studio/push（1 个路径）</summary>

- `PUT, DELETE /api/studio/push/registration`

</details>

<details>
<summary>/api/studio/realtime（2 个路径）</summary>

- `POST /api/studio/realtime/agent-query`
- `POST /api/studio/realtime/terminal-command`

</details>

<details>
<summary>/api/studio/realtime-model（1 个路径）</summary>

- `GET, PUT, DELETE /api/studio/realtime-model/settings`

</details>

<details>
<summary>/api/studio/scanner（3 个路径）</summary>

- `POST /api/studio/scanner/ocr`
- `POST /api/studio/scanner/pdf`
- `POST /api/studio/scanner/save`

</details>

<details>
<summary>/api/studio/search（1 个路径）</summary>

- `GET /api/studio/search/sessions`

</details>

<details>
<summary>/api/studio/session-categories（2 个路径）</summary>

- `GET, POST /api/studio/session-categories`
- `PATCH, DELETE /api/studio/session-categories/{id}`

</details>

<details>
<summary>/api/studio/session-shares（3 个路径）</summary>

- `GET /api/studio/session-shares/access`
- `POST /api/studio/session-shares/check`
- `POST /api/studio/session-shares/claim`

</details>

<details>
<summary>/api/studio/session-tasks（3 个路径）</summary>

- `GET /api/studio/session-tasks`
- `POST /api/studio/session-tasks/list`
- `POST /api/studio/session-tasks/update`

</details>

<details>
<summary>/api/studio/sessions（49 个路径）</summary>

- `GET, POST /api/studio/sessions`
- `POST /api/studio/sessions/batch-delete`
- `GET /api/studio/sessions/context-length`
- `GET /api/studio/sessions/conversations`
- `GET /api/studio/sessions/conversations/{id}/messages`
- `GET /api/studio/sessions/conversations/{id}/messages/paginated`
- `GET /api/studio/sessions/count`
- `GET /api/studio/sessions/hermes`
- `GET /api/studio/sessions/hermes/groups`
- `GET /api/studio/sessions/hermes/{id}`
- `POST /api/studio/sessions/hermes/{id}/import`
- `GET /api/studio/sessions/search`
- `GET /api/studio/sessions/usage`
- `GET, DELETE /api/studio/sessions/{id}`
- `POST /api/studio/sessions/{id}/archive`
- `POST /api/studio/sessions/{id}/category`
- `GET /api/studio/sessions/{id}/context`
- `GET /api/studio/sessions/{id}/export`
- `GET /api/studio/sessions/{id}/message-selection`
- `POST /api/studio/sessions/{id}/messages/batch-delete`
- `POST /api/studio/sessions/{id}/model`
- `POST /api/studio/sessions/{id}/pin`
- `POST /api/studio/sessions/{id}/push-enabled`
- `POST /api/studio/sessions/{id}/reasoning-effort`
- `POST /api/studio/sessions/{id}/rename`
- `GET, PUT /api/studio/sessions/{id}/share-context-length`
- `GET /api/studio/sessions/{id}/share-models`
- `POST /api/studio/sessions/{id}/share-voice/synthesize`
- `POST /api/studio/sessions/{id}/share-voice/transcribe`
- `GET /api/studio/sessions/{id}/share-workspaces`
- `POST /api/studio/sessions/{id}/stop`
- `GET /api/studio/sessions/{id}/tasks`
- `PATCH /api/studio/sessions/{id}/tasks/{taskId}/status`
- `POST /api/studio/sessions/{id}/unarchive`
- `GET /api/studio/sessions/{id}/usage`
- `POST /api/studio/sessions/{id}/workspace`
- `GET /api/studio/sessions/{id}/workspace-file/content`
- `POST /api/studio/sessions/{id}/workspace-file/copy`
- `DELETE /api/studio/sessions/{id}/workspace-file/delete`
- `GET /api/studio/sessions/{id}/workspace-file/diff`
- `POST /api/studio/sessions/{id}/workspace-file/mkdir`
- `GET /api/studio/sessions/{id}/workspace-file/read`
- `POST /api/studio/sessions/{id}/workspace-file/rename`
- `PUT /api/studio/sessions/{id}/workspace-file/write`
- `GET /api/studio/sessions/{id}/workspace-files/list`
- `GET /api/studio/sessions/{id}/workspace-run-changes`
- `GET /api/studio/sessions/{id}/workspace-run-changes/{changeId}/files/{fileId}`
- `GET, POST /api/studio/sessions/{sessionId}/shares`
- `PATCH, DELETE /api/studio/sessions/{sessionId}/shares/{shareId}`

</details>

<details>
<summary>/api/studio/speech-practice（2 个路径）</summary>

- `POST /api/studio/speech-practice/omni-analysis`
- `POST /api/studio/speech-practice/report`

</details>

<details>
<summary>/api/studio/stt（14 个路径）</summary>

- `GET /api/studio/stt/local-model`
- `POST /api/studio/stt/local-model/download`
- `POST /api/studio/stt/local-stream`
- `DELETE /api/studio/stt/local-stream/{sessionId}`
- `POST /api/studio/stt/local-stream/{sessionId}/chunk`
- `POST /api/studio/stt/local-stream/{sessionId}/finish`
- `GET /api/studio/stt/profile-status`
- `GET /api/studio/stt/profile-status/missing-audio`
- `GET /api/studio/stt/settings`
- `PUT /api/studio/stt/settings/active`
- `PUT, DELETE /api/studio/stt/settings/{provider}`
- `DELETE /api/studio/stt/settings/{provider}/base-url-preset`
- `DELETE /api/studio/stt/settings/{provider}/secret/{secretName}`
- `POST /api/studio/stt/transcribe`

</details>

<details>
<summary>/api/studio/task-plans（1 个路径）</summary>

- `POST /api/studio/task-plans/update`

</details>

<details>
<summary>/api/studio/tts（7 个路径）</summary>

- `POST /api/studio/tts`
- `GET /api/studio/tts/settings`
- `PUT /api/studio/tts/settings/active`
- `PUT, DELETE /api/studio/tts/settings/{provider}`
- `DELETE /api/studio/tts/settings/{provider}/base-url-preset`
- `DELETE /api/studio/tts/settings/{provider}/secret/{secretName}`
- `POST /api/studio/tts/synthesize`

</details>

<details>
<summary>/api/studio/update（14 个路径）</summary>

- `POST /api/studio/update`
- `GET /api/studio/update/capabilities`
- `GET /api/studio/update/environment`
- `GET /api/studio/update/identity`
- `POST /api/studio/update/identity/repair`
- `GET /api/studio/update/preview`
- `POST /api/studio/update/preview/install`
- `POST /api/studio/update/preview/prepare`
- `POST /api/studio/update/preview/start`
- `POST /api/studio/update/preview/stop`
- `GET /api/studio/update/preview/tags`
- `POST /api/studio/update/reconcile`
- `GET /api/studio/update/status`
- `POST /api/studio/update/status/clear-stale`

</details>

<details>
<summary>/api/studio/uploads（1 个路径）</summary>

- `POST /api/studio/uploads`

</details>

<details>
<summary>/api/studio/usage（2 个路径）</summary>

- `GET, PUT /api/studio/usage/pricing`
- `GET /api/studio/usage/stats`

</details>

<details>
<summary>/api/studio/usb（7 个路径）</summary>

- `GET /api/studio/usb/devices`
- `POST /api/studio/usb/devices/{uuid}/copy-to-workspace`
- `GET /api/studio/usb/devices/{uuid}/disk-usage`
- `GET /api/studio/usb/devices/{uuid}/ls`
- `GET /api/studio/usb/devices/{uuid}/read`
- `GET /api/studio/usb/devices/{uuid}/stat`
- `GET /api/studio/usb/history`

</details>

<details>
<summary>/api/studio/voice（3 个路径）</summary>

- `POST /api/studio/voice/proxy/{profile}/v1/audio/speech`
- `POST /api/studio/voice/proxy/{profile}/v1/audio/transcriptions`
- `POST /api/studio/voice/proxy/{profile}/v1/tts`

</details>

<details>
<summary>/api/studio/webhooks（5 个路径）</summary>

- `GET, POST /api/studio/webhooks/endpoints`
- `PATCH, DELETE /api/studio/webhooks/endpoints/{id}`
- `POST /api/studio/webhooks/endpoints/{id}/test`
- `GET, DELETE /api/studio/webhooks/local-test-events`
- `GET /api/studio/webhooks/local-test-target`

</details>

<details>
<summary>/api/studio/workflows（15 个路径）</summary>

- `GET, POST /api/studio/workflows`
- `POST /api/studio/workflows/batch-delete`
- `POST /api/studio/workflows/import/cancel`
- `POST /api/studio/workflows/import/confirm`
- `POST /api/studio/workflows/import/preview`
- `GET, PATCH, DELETE /api/studio/workflows/{id}`
- `GET /api/studio/workflows/{id}/export`
- `POST /api/studio/workflows/{id}/run`
- `GET /api/studio/workflows/{id}/runs`
- `GET, DELETE /api/studio/workflows/{id}/runs/{runId}`
- `POST /api/studio/workflows/{id}/runs/{runId}/nodes/{nodeId}/approval`
- `POST /api/studio/workflows/{id}/runs/{runId}/rerun-from-node`
- `POST /api/studio/workflows/{id}/runs/{runId}/stop`
- `GET, POST /api/studio/workflows/{id}/schedules`
- `PATCH, DELETE /api/studio/workflows/{id}/schedules/{scheduleId}`

</details>

<details>
<summary>/api/studio/workspace（3 个路径）</summary>

- `GET, POST, PATCH /api/studio/workspace/directories`
- `GET, POST, DELETE /api/studio/workspace/folders`
- `POST /api/studio/workspace/folders/rename`

</details>

<details>
<summary>/api/theme（7 个路径）</summary>

- `GET, PUT /api/theme`
- `GET, POST, DELETE /api/theme/background`
- `GET, POST /api/theme/presets`
- `POST /api/theme/presets/import`
- `PATCH, DELETE /api/theme/presets/{id}`
- `POST /api/theme/presets/{id}/activate`
- `GET /api/theme/presets/{id}/export`

</details>

<details>
<summary>/api/tts（1 个路径）</summary>

- `POST /api/tts/proxy/audio/speech`

</details>

<details>
<summary>/api/voice（1 个路径）</summary>

- `POST /api/voice/providers/probe`

</details>

<details>
<summary>根路径（3 个路径）</summary>

- `GET /health`
- `GET /livez`
- `POST /webhook-test/{token}`

</details>
