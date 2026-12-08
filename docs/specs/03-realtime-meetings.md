# 03 实时语音与会议

关联 MEET-01。依赖 02 及平台状态目录。

- 实现 `/ws/asr`、`/ws/diarize`、`/ws/omni-realtime`、实时模型和 Agent API、语音练习、会议转写、存储、字幕及报告。区分控制帧、音频帧、流式响应及终态。
- 把握手、ASR 调用、会议所有权、同意记录、设备录音与报告拆开。记录 Socket.IO 的订阅范围与重连后补发，并绑定 H618 设备身份与上传任务。
- 流式写入使用有界队列，录音完成与发布有明确边界，报告保留可核对的转写引用。

验收包含持续录音、语音打断、文件转写、真实 H618 录制回听、同意撤销、重连、连续字幕、所有者隔离和报告引用。

## MEET-01 首批实现

2026-12-04，H618 现有部署通过用户的 HTTPS 浏览器实测，用户批准在 `codex/quant-mit-baseline` 进入本轮开发。[浏览器实测记录](02-speech-input.md#https-浏览器手动验收)

| 接口 | 请求和结果 |
| --- | --- |
| `GET /api/studio/meeting-asr/device-consent` | 返回 `{ profile, provider, granted }`，初始为 `dashscope` 且 `granted: false` |
| `PUT /api/studio/meeting-asr/device-consent` | 接收 `provider`（`dashscope` 或 `minimax`）及布尔 `granted`，写入或撤销所选供应商的授权并返回当前状态 |
| `GET /api/studio/meeting-storage` | 返回 `{ meetings: string[] }`，最近更新的会议排在前面 |
| `GET /api/studio/meeting-storage/{meetingId}` | 返回该会议的元数据对象。当前账号和 Profile 下没有对应会议时返回 404 |
| `PUT /api/studio/meeting-storage/{meetingId}` | 保存 JSON 元数据。若提供对象 `id`，它须与路径一致。保存成功返回 `{ success: true }` |
| `DELETE /api/studio/meeting-storage/{meetingId}` | 删除当前账号和 Profile 下的元数据。重复删除返回 `{ success: true }` |

两组接口要求有效的 Studio 登录，以服务端识别的账号和授权 Profile 作为 SQLite 查询键。请求体内的 Profile 字段只作为业务数据。通过 `X-Hermes-Profile` 或查询参数选择 Profile，同时提供时两者必须一致。会议 ID 允许 1 至 128 个 ASCII 字母、数字、点、下划线或连字符，且以字母或数字开头，涵盖现有客户端的 `meeting-…` 格式。会议响应禁止缓存。授权记录只允许服务端写入当前账号和 Profile 的状态。[OWASP ASVS 操作级授权](https://cornucopia.owasp.org/taxonomy/asvs-5.0/08-authorization/03-operation-level-authorization)

候选回归覆盖真实登录、无登录和部署令牌拒绝、账号及 Profile 隔离、供应商变更和同意撤销、会议写入和删除重试、SQLite 重开、非法输入及数据库不可用时拒绝操作。新增控制器和会议模块的 V8 分支覆盖率为 98.03%（50/51），每个文件达到 90%。前端、服务端类型检查与构建通过。当前 OpenAPI 与冻结参考的路径及方法匹配 135/718 项，其中本轮新增匹配 6 项。现有参考服务的带登录会话联调仍待验证。[OpenAPI](../openapi.json)

全量应用回归通过 475 项，跳过需独立小智网关的 1 项，契约检查工具通过 5 项。Semgrep 以 OWASP Top Ten 和 Security Audit 规则扫描本批 8 个服务端文件，告警和解析错误均为 0。本机构建的服务端产物 SHA-256 为 `fad52ca8c35e5d8a37e3accaea72d394ef747d1e2361d120428eae29edcb241a`。产物留在本机供集成验证。

MEET-01 后续验收包括实时 WebSocket、供应商和设备身份绑定、把同意状态接入录音与转写链路、字幕订阅与重连、录音上传和回听、报告引用及 H618 端到端联调。交付继续按 Spec 02 记录麦克风拾音、云端转写和独立安全签核。

## MEET-01 实时转写接入

2026-12-04，当前分支新增 `GET /api/studio/meeting-asr/status`、`POST /api/studio/meeting-asr/start` 和 `GET /api/studio/models/meeting-transcription`。现有会议客户端可以查询配置并用空对象请求启动。启动接口确认服务已具备配置，真正的供应商握手在收到 WebSocket `start` 时发起。OpenAPI 与冻结参考匹配 138/718 项，本批新增 3 项。[OpenAPI](../openapi.json)

`/ws/asr` 接收同一连接上的 JSON `start`、16 kHz 单声道 PCM16 二进制帧以及 JSON `stop`。服务端返回 `ready`、`started`、`partial`、`final`、`stopped` 或 `error`。最终字幕保留供应商的毫秒时间戳，服务端收到供应商任务完成事件后才确认 `stopped`。浏览器重新连接会创建新转写任务，旧客户端继续用自己的录音时间偏移衔接字幕。[RFC 6455](https://www.rfc-editor.org/rfc/rfc6455.html) · [DashScope 客户端事件](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/paraformer-client-events) · [DashScope 服务端事件](https://www.alibabacloud.com/help/en/model-studio/paraformer-server-events)

浏览器沿用 `token` 和 `profile` 查询参数及 Origin 校验。原生客户端可使用 Bearer 会话凭据，无 Origin 的连接还须有同一账户和 Profile 对 DashScope 的有效设备转写同意。退出登录、失效会话或撤销相应同意会关闭连接。当前凭据体系仍以 Studio 会话为主体，H618 专用设备身份绑定留待对应联调。代理验收需核查浏览器握手的查询参数未进入访问日志。

部署从所选 Profile 的 `.env` 获取 `DASHSCOPE_API_KEY`，默认 Profile 可使用进程环境兜底。可通过 `DASHSCOPE_ASR_MODEL` 和 `DASHSCOPE_ASR_WS_URL` 调整官方模型及官方 TLS 端点，默认使用 `paraformer-realtime-v2`。配置查询只返回凭据是否可用。服务端限制每帧 32 KiB、启动队列及在途缓冲 128 KiB、每账号 3 条及进程 32 条连接，并对握手、启动、空闲和停止分别设置超时。[DashScope 实时语音识别](https://www.alibabacloud.com/help/en/model-studio/real-time-speech-recognition-user-guide)

本机 WebSocket 上游夹具验证了开始、连续 PCM、临时字幕、最后一句、停止与重连，以及配置隔离、连接限额、错误、注销和设备转写同意撤销。会议控制器与模块分支覆盖率为 93.30%（223/239），每个文件达到 90%。真实 DashScope 账号联调、MiniMax、说话人分离、H618 专用身份、`/meeting-live` 和录音回听仍属于后续验收。

全量应用回归通过 484 项，跳过需独立小智网关的 1 项，契约工具通过 5 项。前后端构建和类型检查通过，Semgrep 对 12 个服务端目标扫描得到 0 告警、0 解析错误。本机服务端产物 SHA-256 为 `8cdf43b93722224ea739ccd541fd10a690847ec12614ebdf4f8a60c5235db622`。在隔离网络命名空间启动该产物，通过 `/livez`、初始账户和登录、ASR 就绪接口、浏览器握手、无同意的原生连接拒绝、停止和注销后的连接拒绝。该启动检查使用隔离配置和测试凭据，实时音频帧由前述本机上游夹具验证。

## MEET-01 设备字幕和录音归档

2026-12-04，根据 H618 客户端的请求契约接入 Bearer 登录会话、`X-Keli-Device: h618`、Profile、`meetingId` 和 `startedAt`。设备启动转写缺少相应供应商授权时，HTTP 返回 403 和 `device_consent_required`，设备可以继续本地录音。WebSocket 接受设备在发送首帧前提交的 `capture_offset`。推给浏览器的字幕叠加断线前已录时长，返回设备的结果使用供应商原始时间戳，设备沿用现有的时间换算。

`/meeting-live` 首次订阅和重连都发送 `sessions` 快照，在线变化通过 `session` 的 `upsert`、`partial`、`final` 和 `remove` 事件更新。发出快照和增量前均校验登录及账号和 Profile。每场保留最近 120 条定稿，进程内最多维护 64 场会议信息，断线和已结束的会议缓存保留 30 分钟并在后续订阅或录制时清理。客户端重连从快照恢复已经错过的字幕，已保存会议由归档提供持久数据。[Socket.IO 消息传递语义](https://socket.io/docs/v4/delivery-guarantees/)

| 接口 | 发布条件与结果 |
| --- | --- |
| `PUT /api/studio/meeting-storage/{meetingId}` | 带 H618 标识的写入先暂存元数据，校验录音时长与标记位置。普通会议沿用现有保存行为 |
| `GET/PUT /api/studio/meeting-storage/{meetingId}/transcript` | H618 按设备顺序提交字幕，离线录音可提交空数组。网页只读取已发布会议 |
| `PUT /api/studio/meeting-storage/{meetingId}/device-recording` | 接收不超过 24 MiB 的完整 WebM。检查 EBML 文件与 Segment 长度、Tracks 和 Cluster 容器边界。录音、字幕和可见元数据在同一个 SQLite 事务提交，提交后才发出 `saved`。相同幂等键重试返回原字节数及 SHA-256 |
| `GET /api/studio/meeting-storage/{meetingId}/audio` | 按账号和 Profile 回放已发布录音，支持单段字节范围和 HEAD |

本机复核覆盖设备端和浏览器重连、跨账号与跨 Profile 隔离、注销时终止订阅、截断 WebM、并发重传、SQLite 提交或删除出错时回滚、数据库重开、逐字节回放、Range 与归档删除。使用 FFmpeg 生成的真实 Opus/WebM 静音样本，实际编码为单轨音频。会议控制器和模块的分支覆盖率为 93.77%（482/514），每个文件达到 90%。OpenAPI 与冻结参考匹配 142/718 项，本批新增 4 项。[RFC 8794](https://www.rfc-editor.org/rfc/rfc8794.html) · [OpenAPI](../openapi.json)

全量应用回归通过 488 项，跳过需独立小智网关的 1 项，契约工具通过 5 项。构建及类型检查通过，Semgrep 对 16 个服务端目标扫描得到 0 告警、0 解析错误。在隔离网络启动候选产物，验证登录、Socket.IO 初始快照、归档发布、`saved` 事件、逐字节回放及注销后断开。服务端产物 SHA-256 为 `112924af2a1a0575f861cab99049cb3f36d8a49208ef86451d5495aa9f120693`。

本机已检查的部署配置中缺少可用的 DashScope 测试凭据。真实云端联调、H618 真机录放和设备专用身份、说话人分离及带字幕引用的会议报告仍待验收。

## MEET-01 说话人分离

2026-12-04，接入现有客户端的 `/ws/diarize`。浏览器用 `token` 和 `profile` 建连，通过 `start` 提交 16 kHz 和 `speaker_count`，随后发送单声道 PCM16。支持自动与人数提示。服务端依次返回 `ready`、`started`、`chunk_queued`、`chunk_submitted`、`transcript` 和 `stopped`，应用错误返回 `error`。每条字幕使用片段内 `begin_ms`、`end_ms`，客户端用 `offset_sec` 换算为整场会议时间。停止时提交尾段，成功收到字幕结果后才发出 `stopped`。

当前按 60 秒切段，单个连接最多有一个处理中的任务与两个等待片段，同进程最多四条说话人分离连接。单个任务有 110 秒预算，停止后的整体收尾有 140 秒预算，对应现有客户端 150 秒等待。登录撤销、客户端断开、供应商异常和队列超额均终止相应连接及待处理任务。供应商的说话人编号按分段区分，本批暂未做跨段同一人匹配。[Paraformer 字段契约](https://www.alibabacloud.com/help/en/model-studio/paraformer-recorded-speech-recognition-restful-api)

供应商适配器使用所选 Profile 的 `DASHSCOPE_API_KEY`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`，可选 `OSS_ENDPOINT`、`OSS_PATH_PREFIX` 和 `OSS_SECURITY_TOKEN`。只向官方 TLS 端点发请求。片段以私有 WAV 对象上传，向 Paraformer 提供有效期五分钟的 OSS V4 签名链接。成功、错误或取消后均尝试删除临时对象。部署应为该前缀配置 OSS 生命周期兜底。配置查询仅返回路由和是否配置凭据。结果下载限制到 DashScope 的 OSS 域名，单份解析上限 1 MiB。[OSS V4 请求签名](https://www.alibabacloud.com/help/en/oss/developer-reference/recommend-to-use-signature-version-4) · [OSS V4 签名 URL](https://www.alibabacloud.com/help/en/oss/developer-reference/add-signatures-to-urls)

本机验证覆盖真实 WebSocket 帧顺序、尾段、时间偏移、隔离、注销取消、队列和响应上限、云端任务轮询及临时对象清理。OSS PUT、DELETE、GET 各用有无 STS 两组签名向量，与官方 Python SDK `oss2` 2.19.1 结果一致。会议控制器和模块分支覆盖率为 93.68%（683/729），每个文件达到 90%。本机环境缺 DashScope 与 OSS 测试凭据，客户语料的真实说话人准确率、长会延迟与跨段一致性继续待验收。

全量应用回归通过 502 项，跳过需独立小智网关的 1 项，契约工具通过 5 项。前后端构建和类型检查通过。Semgrep 扫描 16 个目标，0 告警、0 解析错误。在隔离网络启动构建产物，通过登录、OSS 配置脱敏、`/ws/diarize` 握手、开始和空音频停止检查。服务端产物 SHA-256 为 `fb987adfcaedb6f220342b6b15231d8f97c07c2eee16bf33782899d9bdf6fcb4`。

## MEET-01 文件转写

2026-12-05，接入现有客户端的 `POST /api/studio/meeting-asr/transcribe/file` 和 `GET /api/studio/meeting-asr/transcribe/status/{jobId}`。上传沿用原始音频请求体，支持 Qwen 和 MiniMax、说话人分离开关、人数提示、语言提示和会议编号。结果统一使用毫秒起止时间、句子编号、说话人标签和识别文本。24 MiB 上传上限，两个全局活动任务、每账号一个活动任务，最长执行 15 分钟，最多保留 32 条一小时内的任务状态。任务按账号和 Profile 隔离，取消会话会终止其在途任务，进程重启后的失效任务返回 404。[Qwen 文件转写](https://www.alibabacloud.com/help/en/model-studio/qwen-audio-asr-filetrans-http-api) · [MiniMax 文件转写](https://platform.minimax.cn/docs/api-reference/speech-to-text)

Qwen 默认使用 `qwen-audio-3.1-asr-flash-filetrans` 和私有 OSS 临时对象，可由 Profile 的 `DASHSCOPE_FILE_ASR_MODEL` 选择受支持模型。MiniMax 用 `verbose_json` 保留句段时间戳，单次文件受其 500 秒限制，人数由供应商自动估计。按供应商输入要求，WebM 等录音可通过 FFmpeg 转为 16 kHz 单声道 FLAC。部署需提供 FFmpeg 才能走转换路径。浏览器现有 `POST /api/studio/meeting-storage/{meetingId}/audio` 也已接入，可与首次元数据保存并发，按账号和 Profile 保存原文件供 `GET .../audio` 与 Range 回放。

## MEET-01 带时间戳引用的会议报告

`POST /api/studio/meeting-asr/report/stream` 沿用客户端的 SSE `text` 和 `[DONE]` 语义。H618 会议采用已保存的原始字幕，普通浏览器也可以用首次保存中的字幕快照生成报告。链接使用客户端识别的 `#meeting-source-N`，以原字幕编号定位。显示时间由字幕起始毫秒值换算，缺少起始时间时保留字幕编号。设置 `MEETING_REPORT_MODEL` 后，可由选定 Profile 的 DashScope 模型从字幕编号中选取要点。后端校验编号后用原句渲染会议摘要、决定、后续行动和待确认事项。未配置模型或模型输出不可用时本机按原字幕摘录。模型调用使用独立的无工具对话请求。[DashScope JSON 模式](https://www.alibabacloud.com/help/en/model-studio/json-mode)

报告附带原字幕快照 SHA-256 和带毫秒偏移的引用，匹配已保存字幕时持久化。通过 `GET /api/studio/meeting-storage/{meetingId}/json` 获取。生成期间字幕变更时结束流并返回结构化错误。已存报告在原字幕文字、编号或起始时间变化后失效，避免回放定位到错误句子。

## 本机验收与 H618 门槛

会议专项测试通过 53 项，覆盖真实 HTTP、上传与首次保存并发、音频范围回放、Qwen 与 MiniMax 请求字段、FFmpeg 转换、账号与 Profile 隔离、注销与任务超时、报告重读、字幕变更、伪造引用和有无时间戳。会议控制器与模块 V8 分支覆盖率为 93.87%（1012/1078），逐文件均达到 90%。全量应用回归通过 519 项，跳过需独立小智网关的 1 项，契约工具通过 5 项。Semgrep 扫描 26 个目标，0 告警、0 解析错误。OpenAPI 与冻结参考匹配 147/718 项，本批匹配新增 5 项。[OpenAPI](../openapi.json)

前后端构建与类型检查通过。在隔离网络启动当前候选，完成实际 WebM 到 FLAC 转换、MiniMax 协议夹具、字幕任务查询、SSE 引用、报告持久化和原音频校验。服务端产物 SHA-256 为 `4d2c2a83e853cb2c0713d0088bea28680f0f697c4900e3d3c46fd2f83b4f265f`。已检查的本机环境与 Profile 未配置可用的 DashScope、OSS 或 MiniMax 测试凭据，真实供应商转写和模型联调待取得回执。按本机全部通过后上机的顺序，当前候选留在本机，H618 部署及验收尚未开始。

### 2026-12-05 供应商放行复查

以只读方式核对本机终端环境、运行中的 Studio 和 XiaoZhi 服务环境、已配置的 Hermes Profile、会议配置文件和 Studio SQLite 设置。未检出可用于验证的 DashScope 或 MiniMax API key，也未检出完整的 OSS 测试桶和读写凭据。本机 LAN Studio 的语音配置使用本地识别。

DashScope 的实时 WebSocket 握手及任务 HTTP 入口均返回 401，MiniMax 语音识别入口返回 401，OSS 北京区域入口返回 403。这三项记录验证了网络和认证入口的可达性。真实联调尚缺 DashScope 转写回执、OSS 测试对象的写入／签名读取／删除回执，以及 MiniMax 文件转写回执。

会议专项复跑通过 53 项，契约检查工具通过 5 项。分支覆盖率为 93.87%（1012/1078），逐文件 90% 门槛通过。候选服务端 SHA-256 与前次相同。真实供应商门槛仍待放行，H618 的本轮 SSH 主机密钥核验、部署和真机验证均等待该门槛完成。

### 2026-12-05 会议供应商配置与实时联调准备

补齐现有客户端的 `PUT /api/studio/models/meeting-transcription`。超级管理员可在有权限的 Profile 保存部分字段。省略字段保留原值，提交空凭据会清除当前 Profile 的有效凭据。旧客户端可用 `migrateLegacy` 导入一次，部署已有值优先。现有 `GET` 仅返回可公开的模型、端点和凭据配置状态。OpenAPI 与冻结参考匹配 148/718 项，本批新增匹配 1 项。[OpenAPI](../openapi.json)

会议实时转写、说话人分离、文件转写和报告统一读取当前 Profile 的设置。优先级依次为已保存设置、Profile 的 `.env`、默认 Profile 的进程环境。设置在 SQLite 中以 AES-256-GCM 加密，按 Profile 和版本校验，包装密钥存于同一应用数据卷的 `meeting-settings.key`，文件权限为 `0600`。恢复备份时需配套恢复数据库和该密钥。替换 OSS 静态凭据时会停止沿用部署已有的 STS 令牌。

选择 MiniMax 后，`/ws/asr` 每十秒将 PCM 编码为 WAV，通过 MiniMax 文件识别接口流转，停止时提交尾段。字幕以连接录音起点计算毫秒偏移。H618 的浏览器订阅继续叠加设备提交的重连偏移。每个连接最多有一个在途请求和两个等待片段，单请求限时 45 秒，停止后最多等待 70 秒。设备需要对实际选定的供应商授权。配置版本变化后旧连接关闭，重连按当前配置重新验证授权。[MiniMax 语音识别](https://platform.minimax.cn/docs/api-reference/speech-to-text)

会议专项通过 61 项，V8 分支覆盖率为 94.33%（1166/1236），逐文件均达到 90%。全量应用回归通过 527 项，跳过依赖独立小智网关的 1 项。契约工具通过 5 项。Semgrep 发现的 GCM 标签长度告警已通过显式限定为 16 字节修复，复扫 21 个服务端目标为 0 告警、0 解析错误。前后端类型检查及构建通过。隔离网络启动构建产物，验证真实登录、配置保存、SQLite 密文、重启重读和清除凭据。服务端产物 SHA-256 为 `92e98f74509446b973d3db790960140f3c1e58c474727c0e7ed96b3755f5c9bd`。

本轮复查的进程环境、阿里云 CLI 和 OSS 配置位置仍缺可用的测试凭据。DashScope 和 MiniMax 转写、OSS 写入／签名读取／删除以及已配置的报告模型，仍需取得真实供应商回执。H618 的主机密钥核验、部署与会议录放、字幕重连和报告引用跳转，均待真实供应商验收通过后执行。

### 2026-12-05 可复跑的真实供应商验收

按 DashScope 文件转写协议的 `original_duration_in_milliseconds` 返回源录音时长，保留尾段静音。旧返回缺少该字段时继续用识别内容时长和末句时间兜底。回归用例同时验证显示时长和原字幕时间戳。[Qwen 文件转写结果](https://www.alibabacloud.com/help/en/model-studio/qwen-audio-asr-filetrans-http-api)

新增独立入口 `tests/integration/meeting-cloud.live.ts`。在临时 Studio 数据目录和本机随机端口创建测试账号，运行正常的 HTTP、WebSocket 和报告代码。七项验收覆盖 OSS 私有写入、签名读取和删除后 404，DashScope 的实时识别、说话人分离与 Qwen 文件转写，MiniMax 的文件和分段实时转写，以及 DashScope 模型生成报告后回读带时间戳的引用。报告检查要求返回 `selected`，用于识别本机摘录回退。[MiniMax 语音识别](https://platform.minimax.io/docs/api-reference/speech-to-text)

使用测试环境里的 `DASHSCOPE_API_KEY`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`、`MINIMAX_API_KEY` 和 `MEETING_REPORT_MODEL`。按需要配置供应商区域和 OSS STS。用 `QUANT_MEETING_CLOUD_WAV` 指定 1 至 15 秒、16 kHz 单声道 PCM WAV 测试语音，并用 `QUANT_MEETING_CLOUD_EXPECTED` 指定其中应识别的一段短句。本用例检查协议、时间戳、可辨识短句及说话人标签。长会延迟、跨段说话人一致性和真机拾音仍有单独验收。

```sh
node node_modules/vitest/vitest.mjs run --config tests/integration/vitest.meeting-cloud.config.ts
```

在隔离网络使用本机 TLS 协议夹具运行七项通过，临时对象全部删除。使用本机实际配置运行时，七项均在各自的输入配置检查处中止，缺少真实供应商凭据及报告模型配置。会议专项 61 项通过，V8 分支覆盖率 94.34%（1167/1237），逐文件达到 90%。全量回归 527 项通过、1 项因独立小智网关待联调而跳过。契约工具 5 项通过，Semgrep 复扫 21 个服务端目标为 0 告警。构建候选服务端 SHA-256 为 `6ed72bf9fe9b6f4feebb2106640548f934c4597b918154af9c72a042f1c439f4`。真实供应商回执与 H618 真机验收均待完成。

### 2026-12-05 实时模型与 Omni 会话

在 MIT 候选分支接入现有客户端的 `GET/PUT/DELETE /api/studio/realtime-model/settings` 和 `/ws/omni-realtime`。配置沿用现有客户端的 `settings`、`secrets` 对象。超级管理员可修改有权访问的 Profile。API 返回 `[stored]` 凭据标记，兼容客户端回传原标记的保存请求。实时模型与会议转写分别保存配置，共用加密存储。连接优先使用该 Profile 保存的实时密钥，部署可设置 `DASHSCOPE_REALTIME_API_KEY`、`DASHSCOPE_REALTIME_WS_URL`、`DASHSCOPE_REALTIME_MODEL` 和 `DASHSCOPE_REALTIME_VOICE`。OpenAPI 与冻结参考匹配 151/718 项，本批新增匹配 3 项。[OpenAPI](../openapi.json)

WebSocket 验证登录、Origin 和 Profile，使用当前 Profile 的密钥连接 DashScope 官方实时端点。按模型使用对应 PCM 配置，输入 16 kHz，输出 24 kHz。接入连续音频、服务器 VAD、手动提交、JPEG、文本追问、字幕、取消和已声明的工具结果。取消后的旧音频及字幕会丢弃，收尾文本可在上一轮完成后继续，工具调用编号在同一会话内去重。每账号最多两条连接，进程最多 16 条。登出、配置修改或删除会断开旧连接。服务端只传递工具事件，工具由调用客户端处理。此前会议说话人分离在快速重连时可能返回 429，已将并发额度释放绑定到应用会话结束，保留物理连接上限。[DashScope 实时音频 SDK](https://pypi.org/project/dashscope/2.1.5/)

会议及实时语音专项通过 92 项，V8 分支覆盖率 94.19%（1526/1620），逐文件达到 90%。全量回归 558 项通过、1 项因依赖独立小智网关跳过，契约工具 5 项通过。Semgrep 扫描 24 个服务端目标为 0 告警、0 解析错误。类型检查和前后端构建通过。隔离网络启动产物，使用 TLS 协议夹具验证真实登录、配置脱敏、WebSocket 文本与二进制音频顺序、注销后双端释放。服务端产物 SHA-256 为 `576cfb92532d9ef1233c0ecdaeff0b6529af2d3fb7db0a53cf47d5d188a2dbce`。

实时 Agent 调用和语音练习报告端点仍待实现与验收。真实 DashScope、OSS、MiniMax 测试凭据仍缺，真实供应商验收及之后的 H618 主机密钥核验和部署待完成。

### 2026-12-05 实时 Agent 与语音练习报告

接入现有客户端的 `POST /api/studio/realtime/agent-query`、`POST /api/studio/speech-practice/omni-analysis` 和 `POST /api/studio/speech-practice/report`。OpenAPI 与冻结参考匹配 154/718 项，本批新增匹配 3 项。[OpenAPI](../openapi.json)

实时查询沿用 `{ question }` 请求和 `{ ok, text }` 响应。服务端根据有效登录和授权 Profile 向对应 Hermes 网关提交一次 `/v1/responses` 请求，使用该 Profile 的网关凭据。问题最多 2000 字符，回答最多 16 KiB UTF-8。已授权的非默认 Profile 若与其他 Profile 共用同一网关地址，返回 503，避免把请求交给错误的 Agent。请求取消、超时和会话撤销会取消等待中的上游请求。

语音练习分析接收当前客户端的转写、逐轮反馈、练习要求、最多 12 段单声道 WAV 及最多 6 张 JPEG。校验体积、媒体格式和语音时长后，使用选定 Profile 的 DashScope 凭据请求 Qwen3.5-Omni 文本分析。客户端可选择聚合 JSON 响应或 `meta`、`delta`、`done`、`error` SSE。报告 Markdown 由现有保存接口写入 SQLite，并返回供 Studio 下载接口使用的标识。下载根据账号与 Profile 读取保存的原文，重启后仍可下载。[Qwen-Omni 混合媒体](https://www.alibabacloud.com/help/en/model-studio/qwen-omni) · [DashScope 流式响应](https://www.alibabacloud.com/help/en/model-studio/stream)

会议、实时语音和练习专项 105 项通过，V8 分支覆盖率 94.28%（1716/1820），逐文件达到 90%。全量回归 571 项通过，跳过依赖独立小智网关的一项，契约工具 5 项通过。Semgrep 复扫 11 个服务端目标为 0 告警、0 解析错误。前后端构建及类型检查通过。隔离网络启动产物，使用协议夹具通过登录、Profile Agent 查询、多模态流式分析和报告下载。服务端产物 SHA-256 为 `f89af03e7c93242ab953d6238f76a406fc3962cd96e81e1e7ab6a9e56f41badb`。

真实联调入口追加语音练习分析用例。当前本机配置的八项云端检查均停在缺少供应商凭据或模型配置的检查处。冻结文档中的历史 `POST /api/studio/realtime/terminal-command` 仍待兼容性复核。真实供应商回执、真实 Hermes 网关联调、H618 主机密钥核验及真机验收仍待完成。

### 2026-12-05 小智旧路径和真实 Hermes 网关

兼容现有 XiaoZhi 客户端的 `/api/hermes/realtime/agent-query` 和 `/api/hermes/realtime/terminal-command`。旧地址沿用 Studio 登录和 Profile 授权，响应附旧路径标记。Agent 查询接受客户端最多 4000 字符的问题和有界超时。终端诊断保留 `command`、`args` 及结构化输出，支持 `printf`、`echo`、`pwd`、`uname` 和 Profile 内受限目录的 `ls`。参数按字面处理，超出诊断范围返回 403。OpenAPI 与冻结参考匹配 155/718 项，并登记两条现有设备客户端使用的旧路径。[OpenAPI](../openapi.json)

实际安装的 Hermes 版本 `cfb9ae4f86e2` 支持共享网关。独立 Profile 网关继续走 `/v1/responses`。网关地址共享时，命名 Profile 走 `/p/<profile>/v1/responses` 并携带自己的独立凭据。缺少该凭据或共享了同一密钥时在 Studio 拒绝请求。网关返回失败后不会重试为默认 Profile。网关管理器同时读取新版 `gateway.api_server` 和旧版 `platforms.api_server.extra` 地址配置。[Hermes API Server](https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server)

使用已安装的 Hermes 运行环境和临时 Profile，在隔离网络分别跑通实际共享网关与独立监听。默认与命名 Profile 的请求分别进入指定模型连接，默认密钥请求命名 Profile 得到 401。现有 XiaoZhi 客户端实际调用旧 Agent 和诊断接口通过。模型回复由本机协议夹具提供。服务端产物 SHA-256 为 `c6223cfcdb33fcae8b0d830e5c5d534ac2318d74129d317bf85acc16442e05ad`。

本机专项验证通过 111 项，V8 分支覆盖率 94.21%（1824/1936），逐文件达到 90%。全量回归 576 项通过，依赖独立小智网关的一项跳过。契约工具 5 项及现有 XiaoZhi 客户端工具测试 6 项通过。类型检查与前后端构建通过，Semgrep 复扫 10 个目标为 0 告警、0 解析错误。真实 DashScope、OSS、MiniMax 的回执仍是本机放行条件，之后核验 H618 SSH 主机密钥并完成真机验收。

### 2026-12-05 H618 字幕重连与录音归档复核

H618 录音按有效 Studio 登录账号、授权 Profile、会议 ID 和原始开始时间在 SQLite 中绑定。重连和离线补传须沿用原始开始时间。重启后继续读取该绑定，同一个会议 ID 可在其他有权账号或 Profile 下独立使用。现有 H618 客户端沿用 Bearer JWT 和 `X-Keli-Device: h618`，后者为协议选择标记。单台物理设备的独立身份仍由设备绑定规格负责。

服务端固定本次上传使用的元数据、字幕和归档代次。上传期间如果快照变化，或会议被删除并重建，旧请求返回 409。相同幂等键只有在请求体 SHA-256 和字节数都匹配时才复用回执。既有已归档录音可以继续重试。浏览器保存后仍使用归档的原始来源、开始时间、标记和采集状态，并可编辑字幕、说话人和报告。字幕更新后，旧报告引用失效，重新生成时读取最新保存的字幕。

用 H618 客户端 `f832fd7` 的原版 Qt 网络、录音队列及转码模块在 x86_64 本机编译，另建测试驱动并送入 16 kHz 单声道 PCM。在隔离网络使用转写协议夹具，核验登录续签、两次转写连接的连续字幕、订阅重连快照、FFmpeg WebM、原字节及 Range 回放、重复上传回执和报告引用回读。测试沿用设备部署文档要求的私有录音队列目录 `0700`。真机拾音、播放及页面点击跳转属于 H618 阶段。

本机专项 111 项通过，V8 分支覆盖率 94.36%（1860/1971），逐文件均达到 90%。全量 576 项通过，跳过依赖独立小智网关的一项。H618 客户端原有录音队列测试通过。前后端构建和类型检查通过，契约工具 5 项通过，OpenAPI 与冻结参考匹配 155/718 项。Semgrep 扫描 6 个服务端文件得到 0 告警、0 解析错误。服务端候选产物 SHA-256 为 `e69e5bdcc4c6083aea7571f606901128898f14beab4041c78e09be4dbfd50930`。[OpenAPI](../openapi.json)

真实供应商入口重新运行八项检查，均停在配置预检。本机缺 DashScope 和 MiniMax 测试密钥、OSS 测试桶及其访问凭据，报告模型也未配置。H618 SSH 主机密钥核验与本轮真机验收等待真实供应商回执。

### 2026-12-05 实时会议点评

接入 `/api/studio/meeting-asr/assist/` 下的 `start`、`sentence`、`context`、`analyze` 和 `stop`。现有 H618 客户端通过 `/meeting-assist` 建立 Socket.IO 会话、加入会议并等待布尔确认。浏览器沿用同一个命名空间。服务端发送 `analyzing`、`analysis` 和 `error`，支持通用会议、演讲、商务、法律沟通、医疗记录和客户访谈场景。点评的引用必须能在提交的字幕中找到，场景字段在发送前按类型、长度和枚举校验。

房间、操作和订阅使用账号、授权 Profile 和会议 ID 三元组。请求可从账号有权访问的另一个 Profile 选择文本模型，房间归属仍采用请求的当前 Profile。文本配置支持直接的 Chat Completions 和 Messages 接口，使用已配置的模型与服务端凭据，模型请求只包含文本。未配置文本模型或供应商调用失败时，可返回字幕摘录。H618 需要当前供应商的设备同意。MiniMax 转写下，H618 点评在本机摘录字幕，避免把录音文本发送到另一家供应商。[DashScope Chat Completions](https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions) · [Messages API](https://platform.claude.com/docs/en/api/http/messages)

每进程最多 32 个活动房间、4 项进行中的分析，每账号最多 4 个房间。每个房间的待处理队列限 64 条及 24 KiB 字幕，语境限 16 KiB。分析限时 20 秒，无操作 10 分钟清理。主动停止、登录撤销、Profile 权限撤销和 H618 同意撤销会取消相关在途任务。真实供应商验收入口新增一项 DashScope 助手端到端验证，要求收到真实模型点评和完整的事件回包。

本机验证通过 121 项，V8 分支覆盖率 94.86%（2237/2358），逐文件均达到 90%。全量通过 586 项，跳过依赖独立小智网关的一项。契约工具通过 5 项，OpenAPI 与冻结参考匹配 160/718 项，本批增加 5 项。Semgrep 扫描 11 个服务端文件得到 0 告警、0 解析错误。前后端构建及类型检查通过。候选服务端 SHA-256 为 `12249d51ff98fe808504ef2cf07959196a16b7bbe60dcf9b198a7f7a5296dbdf`。[OpenAPI](../openapi.json)

H618 原版 Qt 字幕点评模块在 x86_64 本机连接隔离启动的候选构建，通过真实登录、原生 Socket.IO 握手、加入确认、点评状态及停止检查，输入为本机测试字幕，模型使用本机摘录。真实供应商验收入口九项检查仍停在凭据预检。本轮 SSH 主机密钥核验与真机验收继续等待真实供应商联调通过。

### 2026-12-05 浏览器会议与回放验收

MIT 客户端新增 `/#/hermes/meeting`。会议页按当前登录和 Profile 订阅 H618 实时字幕，断线重连以服务端快照恢复定稿。会议归档后，浏览器自动读入录音和完整字幕。H618 授权面板读取当前 Profile 的转写供应商，支持授权与撤销。

会议归档列表通过 `?view=summary` 读取同范围内的标题、来源和创建时间。录音在带 Bearer 的请求完成后交给浏览器本地对象 URL 播放，切换会议或 Profile 后释放。报告链接先校验原字幕号和起始时间，再移动录音播放位置并聚焦对应字幕。文件导入使用现有 Qwen 或 MiniMax 文件转写接口，任务完成后按当前 Profile 保存字幕与原音频。进行中的任务绑定发起时的 Studio 登录，切换账号后拒绝继续发送旧任务的写入。

隔离网络中的 Chromium 使用构建产物和本机协议夹具，验证了 H618 归档、网络断线后字幕快照、实际 Opus WebM 播放、录音标记、键盘激活报告引用、定位到 1.250 秒和对应字幕行、文件导入、切换账号及 Profile。检查了桌面浅色及移动端深色布局。前后端类型检查与构建通过。服务端候选 SHA-256 为 `0cab249fcf54d99d83daf570ff12ed93a6c3032b67fe70d4e0114efaa2f36314`。

本机专项 121 项通过，V8 分支覆盖率 94.87%（2239/2360），逐文件达到 90%。全量 590 项通过，跳过依赖独立小智网关的一项。契约工具 5 项通过，OpenAPI 与冻结参考匹配 160/718 项。Semgrep 扫描 7 个目标得到 0 告警、0 解析错误。使用本机实际配置复跑九项云端检查，均停在凭据预检。真机验收按先完成真实供应商联调、再核验 SSH 主机密钥的顺序执行。

### 2026-12-05 浏览器麦克风录音与实时字幕

会议页可使用浏览器麦克风即时转写、分段区分说话人或仅录音。麦克风入口要求 HTTPS 或 localhost。MediaRecorder 保留可归档的录音，AudioWorklet 生成 16 kHz 单声道 PCM16 供转写。浏览器通过 WebSocket 子协议传递登录会话，服务端结合 Origin 校验。原生客户端的 Bearer 握手和旧浏览器的查询参数仍可用。各次转写连接按实际首帧的录音时间校正偏移，检测到断线缺段时在归档字幕中标明。

停止后先整理录音，再尝试上传原件与字幕。归档失败时本页保留待保存的录音，用户可以下载，或用同一个会议 ID 重试。切换登录或 Profile 会停止录音并清理该会话的草稿。Chromium 流式 WebM 缺少时长时，在可识别的容器头中补入实录时长，保留原音频帧，使播放器显示进度并可按报告引用定位。

在隔离网络用 Chromium、本机转写协议夹具及模拟麦克风验证了录音、字幕断线重连、说话人标签和纯录音。播放验证覆盖有限时长、报告链接跳转并聚焦原字幕。上传返回 503 后下载和复用会议 ID 重试成功。前后端类型检查及构建通过。会议和实时语音专项通过 122 项，V8 分支覆盖率 94.87%（2259/2381），每个纳入文件达到 90%。全量回归通过 595 项，包含真实本机 Whisper 和现有小智网关的往返音频测试。契约工具 5 项通过，Semgrep 扫描本轮 8 个目标得到 0 告警、0 解析错误。

同一构建复测了 H618 协议夹具的字幕快照、归档回放、键盘激活报告引用和移动端布局。本机无头 WebKit 不提供 MediaRecorder，验证了移动尺寸下的录音不可用提示。Safari 真机录音尚未验证。

服务端候选 SHA-256 为 `3364e6dff47e1abb41cacf7db6f432bebc4afa04f6d2b50849c0744ee6e2dc0d`，会议页面构建块 SHA-256 为 `d814f1f43ba7b1ef414538782a2daebcf578e50b7bae1246cdbf42487c7753bf`。九项真实供应商测试缺少配置，仍在凭据预检。待配置项为 `DASHSCOPE_API_KEY`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`、`MINIMAX_API_KEY` 和 `MEETING_REPORT_MODEL`。拿到真实供应商回执后再核验 H618 SSH 主机密钥并上机。

### 2026-12-05 浏览器录音与字幕同时归档

浏览器录音和文件转写改用 `/api/studio/meeting-storage/{meetingId}/audio` 的 multipart 提交，由一个 SQLite 事务发布原音频、字幕和会议元数据。音频最多 24 MiB，元数据字段最多 1 MiB。上传或事务失败时，归档列表不出现缺少音频的会议。文件导入保留已完成的转写结果，同一页面可用原会议 ID 重试保存。旧客户端继续使用先提交元数据再传原始音频的协议，H618 沿用设备归档协议。[OpenAPI](../openapi.json)

服务端按账号、Profile 和会议 ID 保存首次发布的指纹。重复提交相同音频与元数据复用回执，后续编辑继续保留。相同 ID 的其他内容返回 409，删除期间已开始的旧重试也返回 409。HTTP 回归验证了并发重试、SQLite 写入失败回滚、删除与重试、重开数据库、账号和 Profile 隔离、字幕读取及 Range 回放。

隔离网络的 Chromium 验证了浏览器录音及文件导入遇到上传 503 后，列表中无半成品，同 ID 重试成功，文件导入只调用一次转写。转写及 H618 采集使用本机协议夹具。会议和实时语音专项 127 项通过，V8 分支覆盖率 94.89%（2287/2410），逐文件达到 90%。全量回归 599 项通过，其中包含本机 Whisper 和原版小智网关音频往返。契约工具 5 项通过，冻结参考匹配数为 160/718。前后端类型检查和构建通过，Semgrep 对本轮 8 个目标报告 0 告警、0 解析错误。

服务端候选 SHA-256 为 `b89120f3f92d1275a9a26f09dfd412768ade5adea03bd1235a0d739e872cc03f`，会议页面构建块 SHA-256 为 `5d265c576c140f656a1ba03e244a4613762dcd5d4b0426cdd78926ea8263a050`。九项真实联调复跑均因缺少供应商配置停在预检。真实联调通过后执行 SSH 主机密钥核验及 H618 真机验收。

### 2026-12-05 本机交付镜像验收

在本机隔离 KVM 虚机由 Docker Engine 29.9.3 按项目 Dockerfile 构建 `quant-studio:spec03-local`。Linux amd64 镜像索引为 `sha256:55fb2dc6aa67ff6dc36f68ded5144ce1801c57c32587463f686600583d4c0f42`，平台清单为 `sha256:ae03b038b00825449c5b5db5acd111818b8465585eeac3030d1dfcbc336bd5fd`。镜像内服务端和会议页面构建块与上述本机产物逐字节一致。

以默认 UID 10000、只读根文件系统、无网络、空 capability 和 `NoNewPrivs=1` 运行成品。通过实际 FFmpeg 生成的 Opus WebM、登录、归档与重复提交、失败后无归档、冲突拒绝、Range 按字节回放、旧客户端原始音频上传和 H618 设备归档协议。重启后回读 H618 原录音及包含 1.250 秒字幕引用的会议报告。

Trivy 0.77.0 使用 2026-12-05 07:03 UTC 漏洞库复扫本轮和前一 `spec02-edge-backoff` 镜像。两者均为高危 307 条和严重 6 条，按来源、软件包及版本、公告和级别比较，匹配集合与计数相同。由漏洞库更新带入的严重项涉及 `linux-libc-dev`。检查该软件包只有用户态头文件等构建材料，镜像不含其对应的内核镜像或模块。交付环境内核另行核验。[Debian Linux 跟踪](https://security-tracker.debian.org/tracker/source-package/linux)

Syft 从两套镜像生成 SPDX 2.3 清单，对比的 3,906 条组件记录相同。Grype 使用同一份 2026-12-03 漏洞库，两套镜像的原始结果均为高危 304 条、严重 36 条。对软件包类型、名称、版本、公告和级别去重后均为高危 303 条、严重 36 条，集合相同。

新增的 Python 归档命令公告 CVE-2026-115791 同样匹配前一镜像。核对实际 Debian Python 3.13.5 和 Hermes Python 3.14.10 的标准库后，确认上游局部修复尚未包含在成品内。两套解释器的 `-P` 模式均验证了安全导入路径以及 gzip、tarfile 和 zipfile 命令的参数入口，成品常规入口的修复和兼容性待验证。[CPython 安全公告](https://mail.python.org/archives/list/security-announce@python.org/thread/ZKKA4Q7B35JEHSDIJNZ6TYKRDQJUHDAG/) · [Debian 安全跟踪](https://security-tracker.debian.org/tracker/CVE-2026-115791)

### Python 归档命令回移修复

构建定义固定了上游补丁提交和 SHA-256。系统 Python 使用 CPython 的 3.13 回移提案中的运行时改动，Hermes Python 使用已合并到上游 3.14 分支的补丁。两个版本都通过了原发行源码上的补丁应用检查。Debian 软件包与 Hermes Python 归档各升至 `quant2`，镜像复验须同时检查两个解释器。正式构建、正常归档读写与镜像复扫的结果待记录。静态扫描复比无新增匹配，原匹配指向已有的固定 npm 仓库下载及其 SHA-256 校验。[CPython 3.13 修复提案](https://github.com/python/cpython/pull/161726) · [CPython 3.14 修复提交](https://github.com/python/cpython/commit/8aa5d657e4d3f1a4cca5ff6c976e2e868e0a9056)

本机直接编译的 Python 3.14.10 已验证三个常规归档命令的导入路径处理、普通模块导入和 gzip、TAR、ZIP 读写。选取的四个上游测试文件运行 1,272 项、跳过 8 项。首次运行记录到 ZIP 测试在进程内直接调用命令入口后改变 `sys.path`，测试进程以成功结束。使用 `-P` 启动测试进程复测时，四个测试文件全部通过，未出现环境变更记录。命令读写验证使用正常入口，未附加 `-P`。[Python 安全导入路径选项](https://docs.python.org/3.14/using/cmdline.html#cmdoption-P)

2026-12-08，用同一份 Debian Python 3.13.5 发行源码和已核对的回移补丁直接编译，三个归档命令的常规入口均通过路径隔离及读写往返测试。四个上游测试文件在隔离测试执行器中运行 1,077 项、跳过 8 项，四个文件全部通过。暂停后复查虚机镜像清单及构建缓存，只有上一版已验收镜像和旧版 Debian Python 缓存，带本轮修复的正式镜像仍需重建并复扫。当天复跑的九项供应商用例均停在配置预检。

隔离虚机磁盘已迁移至空间充足的本机数据盘，迁移前后逐字节比较和 QCOW2 一致性检查通过。正式镜像重建已重新启动，构建成功后依次执行两套解释器的常规归档命令、会议归档回归和 Trivy 同库比对。

### 2026-12-08 H618 手动验收部署

按用户指示先部署手动测试候选。SSH ED25519 指纹与此前受信记录相符，通过严格主机密钥校验连接 H618。源代码节点为 `187e4bd5c`，部署目录为 `/opt/quant-studio-tests/187e4bd5c`。成品服务端 SHA-256 为 `b89120f3f92d1275a9a26f09dfd412768ade5adea03bd1235a0d739e872cc03f`。ARM64 依赖从锁文件安装，`node-pty` 在板端重编，候选以后端非特权账号和独立状态目录运行。页面由板上已有证书提供 HTTPS。现有 6060 服务与候选 6062 服务分别运行。[手动验收会议页](https://6.6.6.39:6062/#/hermes/meeting)

通过板上真实登录、原子归档、WAV 字节回读、带时间戳报告引用、主动登出以及局域网 HTTPS 页面和录音处理脚本检查。测试音频和会议由脚本生成并清理。真机麦克风拾音、HDMI 回听、字幕重连和真实云端回执仍待验收。此处是 ARM64 原生测试部署，Python 镜像回移的正式构建另行验证。

回滚时停止测试单元 `quant-studio-tls-187e4bd5c.service` 和 `quant-studio-187e4bd5c.service`。测试数据保存在部署目录的 `state`，账号凭据仅保存在操作者的本机私有文件中。测试单元是临时 systemd 服务，板端重启后须按此节点重新启动。

用户确认 H618 手动测试版本无问题并要求进入下一规格。本次确认以手动测试反馈记录，云端供应商及独立镜像复核沿用各自的验收记录。
