# 02 语音输入

关联 FIX-04、VOICE-01、VOICE-02。依赖 01 提供身份、配置和仓储。

- 兼容 `/api/studio/stt/transcribe`、`/api/studio/stt/local-stream*`、Profile 转写代理、STT 设置、本地模型管理、MCU 语音入口及旧别名。TTS 作为独立输出接口。
- 分离录音解析、音频规范化、转写会话、供应商凭据和本地/远程适配器。先落一次性上传，再落分片会话和 Profile 代理。每个供应商对齐错误及超时语义。
- 定义创建、上传、结束、取消和过期的状态转移。在契约中逐条记录格式、上限、帧次序、重复请求、并发配额、错误结构和资源清理。

验收用现有客户端、真实服务进程及供应商沙箱覆盖合法和非法格式、无语音、取消后迟到结果、限流、跨 Profile 请求、分片和恢复。性能及 WER/CER 依照验收 spec。

## 已落地的契约

| 接口 | 行为 |
| --- | --- |
| `POST /api/studio/stt/transcribe` | 通过 multipart 接收一个 `audio` 文件和必填 `provider`，接受 `language`、`prompt`。返回 `text`、`provider`、`model`、`durationMs`，供应商提供语言时返回 `language`。 |
| `POST /api/studio/voice/proxy/{profile}/v1/audio/transcriptions` | 通过 multipart 接收 `file`，使用 URL 指定的 Profile 和该 Profile 的有效供应商。支持 `response_format=json` 和 `text`。配置缺失返回 409。 |
| `GET /api/studio/stt/profile-status` | 返回 `profile`、`configured`、`activeProvider` 和 `reason`。`missing-audio` 在已配置时返回 204，在未配置时跳转到设备提示音。 |
| `GET /api/studio/mcu/audio/{file}` | 提供固定提示音文件，格式为 24 kHz、单声道、16 位小端 PCM。文件名限定为内置清单，提示音由原创中文文案使用 eSpeak NG 1.51 离线生成。 |
| `POST /api/studio/mcu/voice-turn` | 用登录会话提交完整录音。按 Profile 和设备匹配已连接的网关，接受后返回 `interactionId`，回合进展通过 `/global-agent` 发送。语音回复使用短期 WAV 下载地址。 |
| `/api/studio/stt/settings*` | 按 Profile 保存配置。读取时凭据显示为 `[stored]`，管理操作使用管理员角色校验。 |
| `/api/studio/stt/local-model*` | 两种下载入口沿用 `cf`、`github` 的客户端值。`cf` 使用固定模型修订的 CDN 文件，`github` 使用固定发行包。两条路径均核对文件长度和 SHA-256，再从独立识别进程验证模型并发布。 |
| `/api/studio/stt/local-stream*` | 会话按登录会话与 Profile 绑定，允许依次上传 WAV 或 PCM。结束返回累计转写文稿，取消或到期时清理识别实例。 |

`/api/hermes/stt`、`/api/hermes/voice/proxy`、`/api/hermes/mcu` 沿用旧路径转发和弃用标头。当前 MCU 回合接入 Hermes Agent。设备注册、远程配对和 Ekko Agent 运行时仍分别由 Spec 04 和 Spec 05 提供。

MCU 网关使用登录 JWT 建立 `/global-agent` 连接并逐事件出示同一令牌。语音流按 16 kHz 单声道 HADP v1 接收，逐帧校验序号、字节偏移和 CRC-32，校验整次录音的字节总量。每个连接保留最近 64 个已接收的回合 ID，回复上下文保留最近 12 条消息。录音限时 120 秒，转写、Agent 调用和播放确认合计另有 120 秒。服务器同时最多处理四个活跃 MCU 回合。断线、注销、撤权和中断都会撤销当前回合及音频下载地址。播放完成事件需要匹配回合 ID 及音频分段 ID。

一次性录音上限 24 MiB。识别 WAV、WebM、MP4/M4A、MP3、Ogg 和 FLAC 的文件签名。一次性本地识别接受 16 kHz 单声道 s16le PCM 或同规格 WAV。显式选择 FFmpeg 转换时使用固定解复用器和管道协议，将音频规范化到该规格。本地识别用固定一秒的分析窗口补偿低电平，最高增益为 64 倍，数字静音和接近数字静音的输入保持原采样值。一次性上传和分片使用同一组窗口，结束时送入不足一秒的尾帧。格式、大小、配置和超时分别使用 400/415、413、409/503、504。供应商失败消息经过脱敏，限流使用 429。

同一进程同时处理最多 4 个语音请求，同一账户最多 2 个。单次请求最长 45 秒。最多同时保留 8 个本地流，同一登录会话最多 2 个。分片最长 3 秒、整段最长 120 秒，空闲 60 秒后到期。旧客户端按提交次序串行上传。支持 `X-Audio-Sequence` 的客户端从 0 编号，携带该标头的会话对最近 8 帧按序号和内容摘要识别重传。结束结果保留 60 秒供同一登录会话重试。并发写入、越序和终态写入返回 409。用户注销、权限变化或请求断开会中止相应供应商调用。

远程供应商通过固定的 HTTP 适配器调用。公网端点要求 HTTPS，连接使用已经过地址检查的 DNS 结果，禁止自动跟随重定向。自托管供应商所需的私有端点由部署进程的 `QUANT_STT_PRIVATE_ORIGINS` 指定精确源地址，多个地址用逗号分隔。请求只使用相应 Profile 保存的供应商凭据。

相关标准包括 [RFC 7578 multipart/form-data](https://www.rfc-editor.org/rfc/rfc7578.html)、[RFC 9110 HTTP 语义](https://www.rfc-editor.org/rfc/rfc9110.html)、[FFmpeg 输入协议限制](https://www.ffmpeg.org/ffmpeg-protocols.html) 和 [NIST SCTK 语音识别评分](https://github.com/usnistgov/SCTK)。本地模型文件来自 [Zipformer 固定修订](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20/tree/98590b7ed6443e77b714204da2757d75e1a642f4)。Monaco 的 DOMPurify 锁定至 3.5.1，覆盖本轮 npm 审计发现的问题。[DOMPurify 发布记录](https://github.com/cure53/DOMPurify/releases/tag/3.5.1)

## 2026-12-04 验证记录

- `VOICE-01` 在真实 HTTP 请求与本机 Zipformer 上验证一次性中英混合转写、WebM 转 WAV、静音、错误格式、超限、旧别名、Profile 代理、跨 Profile 拒绝、凭据掩码、供应商重定向、429 与注销取消。远程请求使用本机测试供应商，生产账号和沙箱留待实测。
- `VOICE-02` 用真实模型验证分片、尾帧、顺序错误、重复帧、结束重试、取消和跨会话拒绝。固定模型 ID 与冻结契约一致，使用 INT8 编码器和联接器，以及 FP32 解码器。在两个独立 Studio 进程中，经两个来源下载、校验、安装并成功识别公开示例。
- 在 FLEURS 固定修订 `70bb2e84b976b7e960aa89f1c648e09c59f894dd` 的测试集中抽取英文、中文各 12 条不同句子。评分先做 Unicode NFKC、小写与标点清理，按英语词或中文字符聚合编辑距离。对齐解码器后，中文 CER 从 54.50% 降到 17.30%。加入低电平处理后，英文 WER 从 80.38% 降到 26.04%，中文 CER 降到 16.35%，最终 HTTP 响应 p95 分别为 734 ms 和 944 ms。该抽测用于修复验证，客户场景语料、性能基线和批准的质量门槛仍待验收。 [Google FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd)
- 小智网关仓库原有 173 项回归通过，其端到端用例使用替身 Studio。现有 Hermes Agent 的原生命令用隔离配置及登录会话成功调用本机 Profile 代理。发布容器的 Agent 自动配置和实际 MCU 回合仍待联调。H618 的 SSH 严格校验连接返回 `No route to host`，本轮 ARM64 真机回归待恢复可达后执行。
- 相关 HTTP 用例连续三轮通过。一次高并发本机回归触发了旧安全边界测试的 5 秒超时，以固定 4 个测试工作进程完成复测。全量应用测试 415 项，冻结契约检查测试 5 项，npm 审计为零。语音后端分支覆盖率为 70.18%，低于方案要求的 90%。部署环境、客户语料质量和持续运行的验收仍待完成。
- x86_64 Studio 容器候选 `spec02-dev-r5` 的摘要为 `sha256:d1404eaa1209a153c61370e14548638bcef011e7d699e6fb9d1562b74068b7a5`。以 UID 1000、空能力集和 `NoNewPrivs=1` 通过本地转写、分片会话、Profile 代理和设备提示音验收，夹具退出码为 0。
- 早期候选 `spec02-dev-r2` 生成 SPDX 2.3 SBOM。Trivy 原始结果为高危 218、严重 5，Grype 为高危 280、严重 35。按严重性、包名和公告 ID 比对 Spec 01 r12，匹配集合无变化。最终语音模块的 Semgrep 扫描结果为 0 项。最终镜像复扫和独立复核留待放行验收。

## 收尾复测

- 本机分支覆盖门禁按语音模块和 STT、MCU 控制器测量。计入 MCU 代码后为 **92.25%**（750/813），通过 90% 门槛。六个测试文件通过 53 项，使用真实语音供应商的小智整回合用单独的验收命令运行。
- 现有小智网关使用 5 秒公开语音样本，连续三轮通过真实 WebSocket、Opus、HADP、Studio、Whisper HTTP、Hermes API 测试夹具、微软 Edge TTS 及设备播放确认的整回合测试。三轮从测试启动至播放确认耗时分别为 12.28 秒、12.27 秒和 12.93 秒。独立的 Whisper 服务采用 v1.8.3 和校验过的 `ggml-tiny.en.bin`。命名云端 ASR 供应商当前没有可用的测试凭据，联调仍待完成。 [Whisper.cpp v1.8.3](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.3)
- 全量应用回归通过 462 项，独立运行的小智整回合是套件中唯一跳过的用例。契约测试通过 5 项。npm 审计和 26 个语音代码目标的 Semgrep 扫描均无告警。
- Trivy 在 2026-12-04 的漏洞库下，上一候选 `spec02-dev-r5` 和 MCU 候选 `spec02-final` 均报告高危 226 条、严重 5 条，按严重性、包名和公告 ID 比对的匹配集合完全一致。新版库比上一版多出的 8 条高危匹配全部归属 `linux-libc-dev`。镜像中的该软件包有 2,558 个头文件，没有内核镜像或模块。H618 实际运行内核需独立核验。 [Debian 内核跟踪](https://security-tracker.debian.org/tracker/source-package/linux)
- 容器检查发现自定义数字 UID 缺少系统账户映射，OpenSSH 无法启动。发布候选构建时补齐相应 UID 和 GID。以 UID 1000 和空能力集复测，OpenSSH 10.6p2、一次性转写、分片会话、Profile 代理、旧路径 MCU HTTP 及 Socket.IO 状态回合均通过。候选摘要为 `sha256:5513373325a687449df90c36791aae2344a172164fbdd8b95574c4b9f9fc159b`。
- 已按上述镜像摘要生成 SPDX 2.3 SBOM，共 2,054 项软件包。Trivy 以 2026-12-04 同一漏洞库与 `spec02-dev-r5` 比对，原始结果为高危 226 条、严重 5 条。Grype 使用 2026-12-03 构建的 Anchore 漏洞库，原始结果为高危 280 条、严重 35 条。两套工具分别与各自同库的前序候选对比，按严重性、包名和公告 ID 的匹配及计数均一致。原始匹配留作安全放行复核证据。
- 本轮复查 H618 `6.6.6.39` 时，SSH 连接仍返回 `No route to host`，未进入主机密钥交换。ARM64 候选、真机录放、生产或沙箱云端 ASR、客户语料及持续运行门禁、候选安全独立复核均待放行证据。

## 2026-12-04 放行复查

### 供应商联调

已按 Mistral 的现行接口和 `voxtral-mini-latest` 兼容文档，修复启用说话人区分时缺少 `timestamp_granularities=segment` 的问题。真实 HTTP 夹具复验了两个 multipart 字段。检查了本机和 H618 的现有项目配置、进程凭据名及部署目录，未发现可用的指定云端转写测试凭据。授权沙箱或生产 API 的实际文本回执仍待验证。[Mistral 现行规范](https://docs.mistral.ai/studio/audio/speech-to-text/diarize-speakers) · [兼容模型规范](https://docs.mistral.ai/studio/audio/deprecated/speech-to-text/offline-transcription)

### 安全复核

修复供应商端点变更时沿用旧凭据的问题。事务内校验新旧有效源地址，变更协议、主机或端口时须提交对应凭据。同源路径和普通设置更新继续保留旧凭据。发生 409 时原设置保持原值。回归覆盖默认源、同源路径、掩码、替换凭据及删除后重设。

沿 ASVS 复核了出站地址与重定向、服务端会话校验、Profile 权限、音频凭证撤销，以及供应商凭据的存储与出站边界。独立运行的 Semgrep 对 26 个目标扫描，0 项告警、0 个解析错误。生产密钥管理、轮换和独立人员签核仍需交付环境证据。本机最终语音分支覆盖率为 **92.18%**（767/832），全量应用回归通过 463 项，冻结契约工具测试通过 5 项。[ASVS 出站控制](https://cornucopia.owasp.org/taxonomy/asvs-5.0/01-encoding-and-sanitization/03-sanitization) · [ASVS 会话管理](https://cornucopia.owasp.org/taxonomy/asvs-5.0/07-session-management/02-fundamental-session-management-security) · [ASVS 密钥管理](https://cornucopia.owasp.org/taxonomy/asvs-5.0/13-configuration/03-secret-management)

### H618 ARM64

`6.6.6.39` 恢复可达后，比对了实际 ED25519 指纹与受信记录 `SHA256:18iX9SlQlUFH3caM1eu079PrrfGL5ObU+Bcn+rIDC9w`，通过严格验证后登录。每次恢复后重复核验。候选使用 Node 24.22.3 和 SHA-512 与锁文件一致的 ARM64 Sherpa 1.13.3，从隔离目录以非特权 UID 运行。板上的服务端 SHA-256 为 `039fb452c6e060c6d41460e6efc32c2543471e5431511ff7e4b124558d08d08f`，与本地一致。

板上通过 `/livez`、模型完整性和本地识别、中英参考样本、Profile 代理与分片会话。ALSA `sunxii2s0` 输出了 5 秒、16 kHz 单声道的录音文件，16 位 PCM，共 80,000 样本。录音经过实际识别接口返回空转写。板上使用公开语音样本和真实 Edge TTS，生成 121,388 字节的回复 WAV，使用模拟播放确认后验证回合完成及音频 URL 撤销。该轮参考样本的转写耗时 25.14 秒，纳入板卡性能记录。

在 `audiocodec` 开始播放时板子断连，恢复后 `uptime` 显示已重新启动。脱离 Studio 的 `aplay` 使用 1.5 秒固定 48 kHz 立体声样本，同样在打开板载 `audiocodec` 之后断连。播放实物确认、真机完整回合及连续运行仍计入放行门槛。

HDMI 显示设备的有效 EDID 声明支持音频。独立运行的 `aplay` 用板载 `ahubhdmi` 播放 48 kHz 立体声参考样本，退出码为 0，前后启动 ID 相同。这条路径用于规避模拟输出设备的断连问题。同一 ARM64 候选的两次全流程测试完成 Edge 合成、HDMI 播放、测试设备确认、回合完成与临时音频地址撤销。一轮在进入 `speaking` 后、音频入队前失败，随后板上单独运行同一 Edge 合成及 WAV 转换链路，三次均通过。Hermes 回复仍由隔离夹具提供。

以固定 5 秒公开样本追加三轮完整测试，前两轮退出码为 0，第三轮再次在 `speaking` 后、音频入队前终止，板卡未重启。整回合稳定性门槛仍待通过。单独的 Edge 合成与 WAV 转换没有复现整回合故障，现有证据无法确定失败组件。

HDMI 播放期间，板载 I2S 的单声道和立体声录音采集均以状态 0 退出。本地识别对单声道和拆分后的两个立体声通道均返回空转写，实物麦克风拾取测试短句的验收仍待完成。

### 修复后镜像

amd64 候选 `sha256:42894e1c3dec8d5aab3bad48aef02a7de1e263e4f4332f15dd3154921918f367` 通过无网络、UID 1000、空能力集和 `NoNewPrivs=1` 的容器复测，包括 OpenSSH、本地识别、分片、Profile 代理、旧路径 MCU HTTP 和 Socket.IO。镜像内服务端和识别进程的 SHA-256 与 H618 的对应产物一致。Trivy 同库比对为高危 226 条、严重 5 条，Grype 同库比对为高危 280 条、严重 35 条，两套报告匹配与上一候选一致。已为该摘要生成包含 2,054 项软件包的 SPDX 2.3 SBOM。

## H618 限流故障与录放复查

专用诊断构建记录合成和 WAV 转换阶段。第二组固定样本的第三轮在进入 `speaking` 后约 1.99 秒失败，该轮 Edge WebSocket 握手返回 HTTP 429，未取得 MP3 数据。第一个诊断组和一组原候选均有连续三轮通过记录，说明上游限流是间歇状态。

Edge 合成按实际握手响应应用 `Retry-After`。没有有效等待值时使用 30 秒。冷却在进程内共享，单次合成最多重试一次。超过 75 秒的等待预算时返回限流结果。MCU 轮次撤销会取消等待。回归使用真实本机 WebSocket 握手夹具验证数值与日期等待、重试上限、共享冷却、取消，以及 403 不重试。[HTTP 429](https://www.rfc-editor.org/rfc/rfc6585.html#section-4) · [Retry-After](https://www.rfc-editor.org/rfc/rfc9110.html#name-retry-after)

服务端产物 `sha256:2f7479e19cebbd6d15d2900db44c677f7ace0e661a8c66471e8cfe01a9c7d9c8` 作为非特权候选在 H618 使用同一 5 秒样本通过两组、每组三轮完整测试。每轮包括本地转写、真实 Edge 合成、WAV 生成、HDMI 播放、测试设备确认和临时音频地址撤销。第二组第二轮实际收到一次上游 429，退避后合成和播放成功，整个回合完成。测试前后板卡启动 ID 一致。Hermes 回复沿用隔离测试夹具。

重新核验 H618 主机密钥后，保持 I2S 和 HDMI 的数字回环关闭，以 HDMI 播放四个固定频率标记，并逐个检查 I2S 和 HDMI 的物理录音通道。软件阳性对照检出标记序列。I2S 两通道的最高匹配分数分别为 0.0244 和 0.0172，HDMI 录音两通道均为 0。板上未枚举出 USB 音频接口，设备树中的 `dmic@5095000` 处于禁用状态。PCM 采集可运行，实物麦克风拾音缺少阳性证据。

本轮 Groq 与 Mistral 转写入口均返回 HTTP 401，确认测试主机可达两个服务及其认证入口。仓库与进程配置仍缺可用测试凭据。独立运行的 Semgrep 对包含 Edge 限流处理在内的 27 个目标扫描，0 项告警、0 项解析错误。交付环境的密钥管理证据和独立签核继续计入门槛。[Groq 认证](https://console.groq.com/docs/quickstart) · [Mistral 转写认证](https://docs.mistral.ai/studio/audio/speech-to-text/quickstarts/transcribe-a-file)

本机应用回归通过 469 项，另有单独运行的小智网关与真实语音服务套件通过 7 项，契约工具通过 5 项。语音和 TTS 分支覆盖率为 92.47%（786/850），含新限流策略的 TTS 服务分支覆盖率为 100%（18/18）。amd64 镜像候选 `sha256:52cf5e9d2bde086ed6b29d217db77721d82e0198505bd1cbacf8c9667e1b02df` 通过非特权、空能力集和无网络容器冒烟，服务端产物与 H618 的 SHA-256 一致。已生成包含 2,054 个包的 SPDX 2.3 SBOM。Trivy 同库复扫为高危 226 条、严重 5 条，Grype 同库复扫为高危 280 条、严重 35 条，两套报告的匹配集合及计数各自与上一候选一致。

### 剩余放行项复核

2026-12-04 再次通过 H618 主机密钥严格比对。板上只枚举到既有的 I2S 和 HDMI 录音端点，数字麦克风控制器仍禁用，USB 音频接口及已连接的 Bluetooth 音频设备均为零。实物拾音仍缺可检测的输入。

以只读方式核对本机开发库、本机应用库和 H618 应用库的凭据记录计数，三个库中保存的命名云端转写供应商凭据均为零。当前项目配置及运行环境仍缺授权测试凭据，真实云端转写回执待取得。

重新核对候选服务端 SHA-256、镜像清单摘要、SPDX 包清单、Trivy 扫描目标和 Grype 漏洞库记录，均与候选验收记录一致。契约工具复跑通过 5 项。交付环境的独立安全签核待取得。

### HTTPS 浏览器手动验收

2026-12-04，用户确认 H618 现有部署的 HTTPS 浏览器实测通过，并批准开始下一轮。此次手动记录来自 `/hermes/meeting` 页面，具体浏览器版本及独立真机、云端和安全放行证据仍按各自验收项记录。
