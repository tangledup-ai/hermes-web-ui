# 04 外部接口与设备

关联 EXT-01、EXT-02。依赖 01；语音和会议行为分别依赖 02、03。

- **设备**。登记 MCU、H618、小智、局域网发现和 Peer 接口的设备型号、握手、业务凭据及版本兼容。覆盖配网、在线、相机、OTA、固件、连接撤销和设备语音。
- **App 与外部服务**。登记 App 局域网/云端配对、Relay、推送、Live Activities、社交消息、Webhook 和旧地址。为每种协议定义接入适配器、持久化与副作用边界、重试及去重，不在入口实例内隐藏任务状态。
- 区分服务自身错误、适配层重试及外部供应商错误。访问范围、确认事件、队列、长连接、生命周期及日志脱敏分别验收。

先用可控服务完成协议测试，再按支持矩阵用真机、现有 App 和正式供应商沙箱验收。记录固件、App、服务端和协议版本。

## EXT-01 MCU 设备名录

沿用现有客户端的 `GET/POST /api/mcu-devices` 和 `PATCH/DELETE /api/mcu-devices/{id}`，成功返回当前账号的 `devices` 列表。新增需要设备码，设备名称可由用户留空，重命名保留原设备码。SQLite 在账号内按设备码去重。重复提交复用原记录，重复删除返回当前列表。仅 Studio 登录会话可操作，跨账号查询、编辑和删除均受限。[OpenAPI](../openapi.json)

本机 HTTP 回归通过持久化、数据库重开、重复操作、非法输入、部署令牌拒绝和跨账号隔离。名录路由和仓储 V8 分支覆盖率为 100%（27/27）。全量 600 项通过，包括本机 Whisper 和现有小智网关回合。类型检查、服务端打包及 5 项契约工具测试通过，Semgrep 扫描本批 3 个服务端文件得出 0 项告警。冻结参考当前匹配 164/718 项，本批新增 4 项。候选服务端 SHA-256 为 `827f715072e04b4464b1be6cfb074d817dc1b41c5af331ff7a746cccd5a82e76`。

### 局域网在线状态

名录响应增加布尔字段 `lan_connected`。服务端从小智网关在 `/global-agent` 上的已认证连接接收 `mcu.ready` 和 `mcu.status`，用握手绑定的账号和设备码关联名录。旧网关省略 `deviceConnected` 的 `mcu.ready` 继续表示上线。一个账号有多个网关同时报告同一设备时，任一有效网关在线，名录即显示在线。设备下线、网关断开、会话撤销或 Profile 权限失效后，对应连接贡献的在线状态随之清除。在线状态随当前服务进程生命周期维护。

本机全量 601 项通过。实际小智网关进程收到设备协议测试客户端的握手后上线，使用本机 Whisper 完成 Opus 语音往返，客户端断开后名录恢复离线。独立 HTTP 与 Socket.IO 协议测试覆盖同设备码跨账号隔离、双网关状态合并、旧握手格式和撤销清理。四个改动的服务端文件 V8 分支覆盖率为 95.87%（186/194），单文件最低 90.19%。类型检查、服务端打包及 5 项契约工具测试通过，Semgrep 扫描这四个文件报告 0 项告警。冻结参考的 HTTP 操作匹配仍为 164/718。候选服务端 SHA-256 为 `718d98e4e3056dbd27e87d4820412985e5463025f580c2ff45a4a22fd27e16f0`。

### Relay 远程连接和撤销

沿用现有客户端的 `POST /api/mcu-devices/{id}/remote-connect` 和 `POST /api/mcu-devices/{id}/remote-disconnect`。成功时返回当前设备和账号名录。`remote_connected` 表示出站 Relay socket 已建立，设备侧局域网状态仍由 `lan_connected` 表示。名录按部署端的账号与设备码绑定返回 `is_official`，控制现有客户端是否显示可用的远程连接操作。建立连接前还会向 Relay 查询设备码。跨账号按 ID 操作返回 404，登记同一设备码不会获得远程权限。[OpenAPI](../openapi.json)

Studio 进程读取 `QUANT_MCU_RELAY_ORIGIN` 和 `QUANT_MCU_RELAY_BINDINGS`。前者为部署端指定的 HTTPS 源地址，后者为按设备码索引的 JSON 对象，每项包含 Studio 账号的数字 `userId` 和 Relay 专用 `token`。由部署端通过服务环境注入，禁止把真实凭据写入仓库。验证请求拒绝重定向，连接和设备码验证各有 4 秒超时，Studio 登录凭据留在本地。未配置 Relay 时连接接口返回 503。

重复连接请求复用同一设备的待完成请求或当前连接。显式断开、删除设备、登录会话撤销、Relay 替换连接和 Studio 停机后关闭对应连接。网络断开后状态恢复离线，可通过相同接口重新连接。本轮覆盖远程连接管理，Relay 转发的设备登录、音频和播放事件仍需接入和联调。

本机 Socket.IO 中继夹具验证了拒绝跨账号操作、设备码校验、重定向拒绝、握手失败后重试、并发请求合并、取消待建连接、主动断开和撤销清理。全量 603 项通过，包括小智网关及本机 Whisper 的局域网回归。名录、路由和 Relay 服务 V8 分支覆盖率为 96.84%（92/95），Relay 服务为 94.82%。类型检查、服务端构建、5 项契约工具测试通过，Semgrep 扫描 6 个服务端文件报告 0 项告警。冻结 HTTP 参考匹配数增至 166/718。候选服务端 SHA-256 为 `c5933032855ce7d7d2610c3250979382c6a042e5fcd0491c03e1bbe92d8d064f`。正式 Relay 凭据和 H618 远程链路待联调。

### Relay 远程语音、MCU 登录与 Web 管理界面

- **远程认证与语音闭环**：`POST /api/auth/mcu-login`（[OpenAPI](../openapi.json)）与 `McuRelay` 的 `http.request` 转发仅放行该路径，复用账号密码校验、限流与设备绑定，签发仅限当前 Relay 连接使用的短期语音令牌（Studio 会话令牌留在本地）。`McuRelay` 将远程 `McuPeer`（`remote: true`，排除在 `lan_connected` 和本地 HTTP 投递之外）接入 `McuTurns`，覆盖 `voice.stream.start/chunk/end/abort`、HADP 校验、同源校验的 Relay 音频上传、`audio.enqueue` 及 `audio.done/interrupted/dropped` 回执，并在上传失败时回收回合缓冲、在会话撤销/中断时取消在途上传。
- **Web 管理界面**：新增 `/hermes/devices`（`DevicesView.vue`、`api/hermes/mcu-devices.ts`、侧边栏入口及 `en`/`zh` 文案），支持 MCU 设备增删改名、通道/局域网/远程状态展示与远程连接控制。
- **验证状态**：本机 Socket.IO 中继夹具测试（`tests/server/mcu-relay-voice.test.ts`）、前端 API 单测（`tests/client/mcu-devices-api.test.ts`）、`tsc`、`vue-tsc`、服务端与客户端构建、5 项契约工具测试及全量 Vitest（90 文件，599 passed / 6 skipped）通过；正式 Relay 凭据与 H618 真机联调待部署环境配置后验收。

### 小智局域网网关配网与摄像头接口

- **配网与状态**：新增 `/api/studio/xiaozhi/ota/:code`（及固件兼容别名 `/api/xiaozhi/ota/:code`）与 `GET /api/studio/xiaozhi/status`，从 `$HERMES_WEB_UI_HOME/devices/xiaozhi.json` 读取配网凭据，使用 `timingSafeEqual` 校验 `setupCode` 并自动选择局域网 IPv4 地址。
- **摄像头拍照与视觉分析**：新增 `/api/studio/xiaozhi/camera/upload`、`.../analyze`（及 `/api/xiaozhi/*` 别名）、`POST /api/studio/xiaozhi/camera/capture` 与 `GET /api/studio/xiaozhi/photos/:id`，内置纯 Buffer JPEG 头部与分辨率校验（上限 3MB / 400 万像素），管理接口受 `requireSuperAdmin` 保护；前端在 [DevicesView.vue](../../packages/client/src/views/hermes/DevicesView.vue) 集成 [XiaozhiConnection.vue](../../packages/client/src/components/hermes/XiaozhiConnection.vue)。
- **验证状态**：新增 [xiaozhi.test.ts](../../tests/server/xiaozhi.test.ts) 覆盖 OTA 配网、状态权限隔离、JPEG 上传读取与视觉 SSE 解析，并与全量测试及构建一并验证通过。
