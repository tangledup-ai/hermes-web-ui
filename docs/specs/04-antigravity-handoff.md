# Quant Studio 迁移交接给反重力

## 从哪里接手

| 项目 | 位置或状态 |
| --- | --- |
| 开发工作树 | `/home/ai/.codex/worktrees/quant-mit-baseline/hermes-web-ui` |
| 分支与已验证基线 | `codex/quant-mit-baseline`，`cba6bd3de` |
| 对照仓库 | `/home/ai/dev/hermes-web-ui`，只读查接口、事件和客户端行为 |
| 小智网关 | `/home/ai/dev/xiaozhi_hermes/integrations/xiaozhi-gateway` |
| 当前任务 | Spec 04 的远程设备登录、录音分片、回复音频和播放回执 |

从现有 MIT 工作树继续开发，保留自有品牌和模块化实现。按现有客户端的 API 和行为做兼容，独立实现功能。商业交付不应引入后续 BSL 版本的源码或受限素材。

## 已交付与待验证

- `187e4bd5c` 是截至 Spec 03 的代码检查点。`0dea1d304` 记录 H618 会议候选部署。用户已确认会议页面手动测试，DashScope、OSS、MiniMax 真实供应商联调与独立镜像复核各自以验收记录为准。[Spec 03](03-realtime-meetings.md)
- `1bdaccc45` 实现账号隔离的 MCU 名录。`441ff13b4` 接入小智局域网在线状态，覆盖多网关、跨账号隔离和撤销清理。
- `cba6bd3de` 实现 `remote-connect`、`remote-disconnect` 和 `remote_connected`。本机 Socket.IO 中继夹具验证连接生命周期。该提交的全量测试为 603 项通过，相关模块分支覆盖率 96.84%，Relay 服务 94.82%，六个服务端文件 Semgrep 0 告警。冻结参考匹配 166/718 个 HTTP 操作，属于迁移进度。[Spec 04](04-integrations.md)
- 当前工作树有一笔**未提交、未验证**的 `packages/server/src/modules/speech/mcu-turns.ts` 改动。它导出 MCU 入站事件列表，为远程 Peer 增加标识，将远程 Peer 排除在局域网状态和本地 HTTP 投递之外，并给播放事件传递取消信号。远程入口尚未接线。先用 `git diff` 评估这些改动，再继续实现。

## 代码入口和下一步

1. `packages/server/src/modules/studio/services/mcu-relay.ts` 管理按账号与设备码绑定的出站 Socket.IO 连接。`packages/server/src/routes/mcu-devices.ts` 提供管理 API，`docs/openapi.json` 记录 HTTP 契约。部署通过 `QUANT_MCU_RELAY_ORIGIN` 和 `QUANT_MCU_RELAY_BINDINGS` 注入 HTTPS 地址、账号绑定和专用凭据。上轮本机未发现正式 Relay 配置，接手后核实配置是否已补齐，只检查存在性。
2. 按参考客户端和服务端核对中继转发的 `http.request` 与 `POST /api/auth/mcu-login`。限定方法、路径和输入大小。按既有账号与设备绑定验证设备，复用密码验证与限流，签发仅能用于该中继语音连接的短期授权。Studio 登录会话令牌留在本地。
3. 复用 `packages/server/src/modules/speech/mcu-turns.ts` 和 `mcu-socket.ts` 的事件与语音状态机，覆盖 `voice.stream.start/chunk/end/abort`、HADP 长度和 CRC 校验、转写与回复。播放走 Relay 的音频上传和 `audio.enqueue`，回执走 `audio.done/interrupted/dropped`。验证中继上传地址、失败回收和撤销时取消在途上传。
4. 在本机用 Socket.IO 中继夹具跑登录、语音往返和回执。覆盖跨账号、错误授权、断线后旧授权失效、重新连接、会话撤销及局域网回归。现有测试使用临时 SQLite，新增夹具必须在导入数据库模块前设置隔离路径。
5. 本机通过后联调正式 Relay，再严格核验 H618 的 SSH 主机密钥。H618 地址为 `6.6.6.39`。既有 `6062` 是会议候选端口，部署与证据见 Spec 03。用 H618 和现有 App 完成远程录放、断线及撤销验收后再进入 Spec 05。保留测试证据和 Git 节点。

## 本机检查入口

```bash
git status --short --branch
git diff --check
node node_modules/typescript/bin/tsc --noEmit -p packages/server/tsconfig.json
node node_modules/vitest/vitest.mjs run --maxWorkers 2 tests/server/mcu-relay.test.ts tests/server/mcu-devices.test.ts tests/server/mcu-state.test.ts tests/server/mcu-voice.test.ts
node --test tests/contracts/check-http-contracts.test.mjs
node scripts/build-server.mjs
```

专项通过后跑全量、有实际小智网关与本机 Whisper 的录放回归、V8 覆盖率和安全扫描。覆盖率按既有 90% 门槛复核。测试报告注明夹具、正式供应商和 H618 各自实际通过的项目。[整体规格和验收入口](README.md)
