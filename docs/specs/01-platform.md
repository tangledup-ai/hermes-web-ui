# 01 平台与权限

关联 FIX-02、AUTH-01。输入为 00 固定的接口索引及旧版调用方。

- 在 `bootstrap` 明确 HTTP(S) 和 loopback、关闭顺序、路由与实时入口优先级。在模块内把路由、控制器、领域服务和仓储分开。
- 统一认证上下文，逐入口记录公开条件、JWT、管理员权限、用户、Profile、设备和资源所有权。定义旧 URL 映射的鉴权顺序、配置优先级和按部署形态开放的监听面。
- 建立 SQLite 和文件存储适配入口，分离 Studio 与运行时目录。错误响应、脱敏日志、健康及就绪检查从第一批纳入。

验收包含本地路由与通配代理互不截获、无凭据与跨主体拒绝、显式端口/目录/来源、双实例隔离以及启动、重启和关闭。后续服务通过同一认证边界注册。

## 首批实现与验证范围

- HTTP 应用可独立组装。公开路由、身份校验、受保护的本地路由、网关代理、静态页依次注册。新增公开 `GET /livez`，只报告 Studio HTTP 进程是否可达，旧 `/health` 继续报告 Hermes 网关状态。API 路径不会回退到静态页。
- HTTP、聊天和群聊 Socket.IO、终端 WebSocket 的旧版共享令牌使用同一套校验。`AUTH_DISABLED=false` 和 `AUTH_DISABLED=0` 在启用侧处理；空令牌文件与读取错误会中止令牌加载。服务启动日志只记录认证已启用。现有 HTTP 和终端查询参数令牌仍可用于旧客户端，其迁移随认证设备协议一起排期。
- `HERMES_WEB_UI_HOME` 优先于 `HERMES_WEBUI_STATE_DIR`，显式指定后 SQLite、上传（可由 `UPLOAD_DIR` 单独覆盖）、凭据、令牌、用户配置、日志和 CLI PID 使用对应实例目录。生产的默认目录仍是 `~/.hermes-web-ui`；未指定变量的旧开发环境保留项目内 SQLite 路径。
- HTTP 跨站调用需要配置 `CORS_ORIGINS` 为逗号分隔的来源，显式 `*` 用于需要原有通配行为的部署。同源页面可直接调用。原生 WebSocket 与 Socket.IO 的 Origin 策略另按客户端和设备的握手契约验收。

使用真实 Koa 监听器、Socket.IO 客户端以及两个独立配置的 SQLite 实例验证首批行为。当前 API 索引比对为 62 项匹配、656 项缺少、57 项仅候选出现。JWT、会话撤销、用户/Profile/管理员授权、完整旧路径映射、生产进程的生命周期和部署形态仍处于本 spec 的后续批次。接口保护通过本地共享令牌测试，不等同于 ASVS L3 验收。

本地生产构建通过。62 个测试文件中 395 项通过、2 项跳过；5 项 HTTP 清单校验器测试通过。

## 账户、撤销与路由兼容

- 旧 `.credentials` 首次启动账户功能时迁移为首个超级管理员；首次登录时以更高 scrypt 成本重算旧密码哈希。空数据库仍可用部署令牌初始化。管理员创建后，部署令牌不能代替用户登录。密码及哈希不随 API 返回。 [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt)
- `POST /api/auth/login` 签发带固定算法、发行者、受众、用途和 24 小时有效期的 JWT。每次授权同时核对 SQLite 中的登录记录和账户版本。`POST /api/auth/logout` 撤销单个会话；改密、改名、管理员修改授权以及删除账号使相关旧会话失效。实时入口重新核验，已登录的 Socket.IO、终端和网关代理连接随撤销关闭。 [RFC 8725](https://www.rfc-editor.org/rfc/rfc8725)
- `/api/auth/users` 只允许超级管理员操作，并防止失去最后一个有效超级管理员。被委派账号可以获取或选择已授权的 Profile，以及管理自己的凭据和登录。实例级会话、文件、网关和终端在完成资源所有权迁移前只对超级管理员开放。
- 已实现的 Studio 接口通过统一映射处理规范路径和历史路径，保留方法、查询参数及鉴权结果，历史响应返回规范地址。尚未移植的 STT、设备、部分更新及其他 Studio 路径保持 404，不转发到 Hermes 网关。App 配对和设备登录归入外接服务实施。

本轮使用真实 HTTP 和 Socket.IO 客户端及独立 SQLite 夹具，验证签名篡改、错误发行者/受众/用途、过期、旧凭据升级、跨 Profile、保留最后一个管理员、撤销后重开数据库、主动断开网关流和新旧路由一致性。更新的 OpenAPI 索引与参考版匹配 109 项，余 609 项参考操作缺少，另有 60 项仅候选出现。索引匹配仍只衡量方法及路径。

本地验收记录：生产构建、服务端类型检查和 5 项 HTTP 清单测试通过。全量测试 397 项通过、2 项跳过，关键权限和状态用例连续 3 次通过。Linux x64 重建 node-pty 后，真终端 WebSocket 成功登录，登出断开连接，撤销后的握手返回 401。npm 审计本轮无高危或严重项，仍有 8 个中危和 3 个低危报告。

本地测试门槛之外，仍需完成发布标准要求的独立安全复核、既有客户客户端和部署环境上的验证。实例级业务的资源归属按模块迁移，未验证的历史端点不标记为兼容。语音模块按 Spec 01 的验收结果推进。

## 2026-12-03 客户端与部署复验

本轮使用 MIT 工作树候选、Linux x86_64、Node.js 24.22.3、npm 11.6.2、Chrome 157 和系统已有的 systemd 用户管理器。候选使用临时 Studio、Hermes 数据目录和独立端口。Hermes 网关和 CLI 使用本地夹具。原有 systemd 服务保持运行。

| 验收 | 实测结果 | 状态 |
| --- | --- | --- |
| AUTH-01 · Web 登录与权限 | 在生产构建上验证部署令牌请求失败、密码登录、两实例 JWT 隔离。HTTP 回归覆盖改密、改名、停用、登出、角色和 Profile 越权拒绝。浏览器同时复测 Mermaid 渲染和 Monaco 编辑器加载。 | 通过 |
| AUTH-01 · 实时连接和会话撤销 | Socket.IO 轮询和 WebSocket 校验 Origin。真实 PTY 校验同源、允许来源和外部来源拒绝。登出主动断开，撤销后的握手返回 401。重启后已撤销会话仍无效，其他有效会话继续可用。 | 通过 |
| API-01 · 现有 H618 客户端 | 用 `f832fd7` 的 Qt 网络模块编译并运行 Linux 主机侧客户端。用其密码换取 JWT 后，成功读取 Profile 列表、网关状态、会话计数、会话首页及 30 天用量。会话计数和 Profile 状态只返回授权范围。Web 旧 Profile 切换路径为委派管理员保存个人选择。 | 主机侧通过 |
| 部署 · Linux systemd 和 CLI | 临时实例通过 `/livez`、网关 `/health`、正常重启及关闭。CLI 等待自己启动的进程确认就绪，端口冲突时原监听器仍可访问。`HERMES_HOME_DIR` 兼容旧部署配置，两个实例的数据库、JWT 和运行目录相互隔离。干净安装、构建、裁剪开发依赖后重复通过。 | 通过 |
| 部署 · Docker 和 H618 真机 | Compose 配置解析通过。当前用户无法访问 Docker 守护进程。已有 H618 设备的 SSH 主机密钥与受信记录不符，实际板卡上的部署和兼容验证未完成。 | 阻塞 |
| 设备接入 · 依赖项 | 现有小智客户端握手返回 `Invalid namespace`，无凭据的 H618 设备登录请求返回 401。这两个接入入口在 Spec 04 实施，当前可验证的是 H618 密码登录和上述只读操作。 | 待 Spec 04 |
| 安全复核 · 放行 | 本轮验证了 JWT 完整性与声明、实时撤销、权限授权和握手来源。发布门槛仍要求独立复核和实际交付环境证据。 | 待复核 |

关闭的缺陷包括浏览器登录前发请求耗尽限流配额、失效 JWT 请求阻塞密码登录、匿名初始化、实时连接接受未配置来源、运行目录错用、端口冲突时终止其他进程，以及看板工件读取未校验实际所在目录。核验依据包括 ASVS v5.0.0 V4.4、V6–V9 和 RFC 8725。对经反向代理终止 TLS 的部署，`CORS_ORIGINS` 应包括浏览器的公开 HTTPS 来源。 [OWASP ASVS](https://cornucopia.owasp.org/taxonomy/asvs-5.0) · [OWASP WebSocket Security](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html#origin-header-validation) · [RFC 8725](https://www.rfc-editor.org/rfc/rfc8725)

生产构建与类型检查通过。全量 Vitest 399 项通过、2 项跳过，HTTP 契约工具 5 项通过，关键回归连续三次通过。认证控制器、HTTP 组合层、认证服务及 Studio 权限模块合计分支覆盖率 **93.13%**，本次纳入的文件均超过 90%。完整 npm 审计报告 0 项漏洞。候选 OpenAPI 和冻结基准匹配 111 项，尚有 607 项缺少，新增 61 项。

本地与干净构建产物逐文件一致。锁文件 SHA-256 为 `60505f175e05b71d85115857ca3e7a0c28392bf7b854839ceed4dca21f27fe65`，服务端产物 SHA-256 为 `5b5aebafa443985c033230b2a0982a52505c822cba4e5561124b1dbd27ef742d`。Spec 01 暂缓放行，Spec 02 继续等待前置验收。

## 2026-12-03 隔离容器与安全复验

- **H618 真机仍阻塞。** 对照现有受信 SSH 记录、备份和部署文档，再次采集设备地址通告的公钥。ED25519 指纹由 `SHA256:18iX9SlQlUFH3caM1eu079PrrfGL5ObU+Bcn+rIDC9w` 变为 `SHA256:2HdIGaUFoyFQuzPmS55mvYJ2jZxCZb9jOOchaqb6UiE`。尚无可信设备控制台或签名清点记录可确认新指纹的归属。 [OpenSSH 主机密钥核对](https://man.openbsd.org/ssh-keyscan.1)
- **Docker 验收环境可用。** 宿主套接字只授权 `docker` 组，当前进程带有 `NoNewPrivs`。使用独立 KVM 虚机内的 Docker Engine 29.9.3 和 Compose 5.7.2 运行候选，使用虚机自己的守护进程、数据目录和测试账号。容器验收使用固定摘要的真实 Hermes 上游镜像及其 Debian 安全更新层。 [Docker 套接字权限](https://docs.docker.com/engine/install/linux-postinstall)
- **部署改动。** Studio 镜像以非特权 UID/GID 运行，数据保留在原宿主挂载目录。构建上下文排除本地密钥和状态。Agent 管理容器内网关，Studio 通过 Compose 网络查询 HTTP 健康状态，以相同的 API 密钥代理网关请求。网关宿主端口默认只发布到 loopback。Qt Profile 查询超时已用共享缓存和后台刷新修复，Profile 列表从远程网关获取运行状态。镜像内更新沿用同一 HTTP 路径，提示通过替换镜像更新并返回 409。
- **最终容器功能通过。** 在真实 Hermes 网关上验证 `/livez`、`/health`、JWT 和受保护的 `/v1/models` 代理，用 Chrome 和现有 H618 Qt 网络客户端验证旧接口。实际 PTY 连接验证了来源拒绝、登出断开和重启后仍拒绝撤销会话。替换镜像并重用原数据目录后，之前有效的会话仍有效，之前撤销的会话仍被拒绝。Studio 镜像 ID 为 `sha256:6b85d06115fe010f18fe72663cd7b7f962a699a3b5b345680958e1e1693670f3`，Agent 镜像 ID 为 `sha256:67ff609e6bcf8b49b57f594cb9eb607e7b4a61296c8a282f8d3202c6227dcecd`。
- **安全复验进展。** Semgrep 1.188.0 对 256 个目标应用 142 条规则。修复以 root 运行的告警后，最终静态和凭据扫描报告 0 项。Trivy 0.77.0 显示 Debian 高危及严重告警由 406 条降至 217 条，189 条有可用 Debian 修复的告警已消除。多阶段构建移出了 Studio 镜像自带的构建 npm，额外的 25 条 Node 构建工具告警已消除。两个最终镜像各有 217 条 Debian、44 条上游 Node 工具、6 条上游 Python 组件告警，Debian 告警包括 4 条严重项且扫描库未列出修复版本。镜像级安全放行仍需核对告警适用性、上游修复和独立复核签核。 [Trivy 镜像扫描](https://trivy.dev/docs/latest/guide/target/container_image/) · [OWASP ASVS 5.0.0](https://asvs.owasp.org/)

全量 Vitest 402 项通过、2 项跳过，HTTP 契约工具 5 项通过，关键的 11 项回归连续三轮通过。项目 npm 依赖审计报告 0 项漏洞。H618 真机与安全放行继续阻塞 Spec 01，Spec 02 仍等待前置验收。

## 本机验收与真机部署顺序

先通过可信记录核验 H618 的 SSH 主机密钥。开发机的隔离构建和回归可与本机验证并行。正式部署和放行仍须满足总方案的验收条件。

2026-12-03 用当前工作树在本机重新构建，测试实例通过 systemd 在独立目录和端口运行，Hermes 网关使用本地夹具。Chrome 密码登录、现有 Qt 客户端五项只读接口、Linux PTY、双实例隔离、登出撤销和重启后的会话状态均通过。全量 Vitest 402 项通过、2 项跳过，HTTP 契约工具 5 项通过。服务端产物 SHA-256 为 `42b698ebd67d963f4ed767cdea543a4f452cf0e5e7e524d7f2ec381671fa2b59`。镜像安全告警复核和独立签核仍计入放行门槛。

## 2026-12-03 本机镜像与安全复核

- Studio 丢弃全部 Linux capabilities 并启用 `no-new-privileges`。服务以原子方式发布首次启动的部署令牌，CLI 等进程就绪后读取。12 路并发初始化只生成一份有效令牌。
- 配置更新拒绝保留属性名。技能、定时任务输出和看板工件验证解析后的实际文件路径。Profile 导出和导入使用各自的私有临时目录，导入总请求上限为 50 MiB。回归覆盖正常读取、跨目录符号链接拒绝、同时导出和导入后的临时文件清理。
- 两个镜像共用的上游 Node.js 发行包移除重复 npm，将其 `npm` 和 `npx` 命令指向已有的独立发行包。全局入口和随 Node 提供的入口均验证为 npm 12.2.2。Trivy Node 告警每镜像由 44 条降为 19 条，剩余均涉及独立 npm 内置的 `tar` 7.5.22。已核对 npm 12.2.3 的发行包仍使用该版本。 [npm CLI 发布记录](https://github.com/npm/cli/blob/latest/CHANGELOG.md)

| 复核项 | 证据与结论 |
| --- | --- |
| Debian · 217 条高危或严重报告 | 74 条归属 `linux-libc-dev`。镜像包清单包含 2,558 个头文件，包内没有内核镜像或模块。运行内核的补丁状态留在实际宿主验收。余下的组件含 `openssh-client` 和 `libxml2`，Debian 13 稳定源暂缺当前严重告警的修复。测试版 OpenSSH 需要 glibc 2.42，当前镜像为 2.41。`libxml2` 的 backports 修复用新的共享库主版本，镜像内 `libarchive13t64` 和 `libllvm19` 仍依赖旧库。 [Debian OpenSSH 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-60002) · [Debian libxml2 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-6653) |
| Trivy · 6 条 Python 包报告 | Syft 文件清单和虚拟环境实测确认 `msgpack` 1.2.3、`urllib3` 2.8.0，均达到这几条告警的修复版本。虚拟环境未安装 `setuptools`，缓存版本 84.2.1。Hermes 的 Python 安装元数据为 `0.0.0`，固定镜像实际运行 v0.23.6 (`a6d60eda`)，对应公告修复版本为 v0.16.0。保留扫描器原始报告。 [Hermes v0.23.6](https://github.com/NousResearch/hermes-agent/releases/tag/v0.23.6) · [Hermes 安全公告](https://github.com/advisories/GHSA-4pqm-j46f-795x) |
| 独立扫描器 · Grype 0.122.1 | Studio 有 305 条高危和 38 条严重匹配，Agent 有 312 条高危和 38 条严重匹配。结果确认 Debian 的 OpenSSH 和 libxml2 告警，并补充匹配 Hermes 包内 Node 26.12.1、CPython 3.14.9 以及 `/usr/bin/docker` 内的 Go 1.24.4 标准库。Go 告警截至模块匹配，仍需核对实际二进制调用范围。现有 Hermes 镜像固定工具版本，需要验证上游更新或兼容替换后再放行。 [Node 发布归档](https://nodejs.org/en/download/archive/v26.13.1) · [CPython 3.14.10 发布说明](https://www.python.org/downloads/release/python-31410/) |
| 源码 · Semgrep 1.188.0 | 用扩展规则组检查 108 个服务端、CLI 和部署目标，触发 45 条规则匹配，包含文件路径、对象属性写入、子进程和正则。上述实质缺陷已修复并通过 HTTP 回归，剩余匹配仍需逐项复核。 |

本机生产构建和类型检查通过，Vitest 404 项通过、2 项跳过，HTTP 契约 5 项通过。并行构建和扫描期间一次 15 秒的权限用例超时，随后全量通过，25 项关键回归连续三轮通过。项目 npm 审计报告 0 项漏洞。独立 KVM 容器中的真实网关、Chrome、现有 Qt 客户端五条旧接口、PTY、重启前后的撤销均复测通过。容器现场核对 `CapEff=0`、`CapBnd=0`、`NoNewPrivs=1`；用安装的 Hermes CLI 导出 Profile，上传超过 50 MiB 时收到 413。Linux CLI 首次启动的正常认证和空令牌文件拒绝启动均通过。

Studio 镜像 ID 为 `sha256:790ee5899fc73b8995bba9b269c770c8d65619060b7c693bff2eed96def77977`，Agent 镜像 ID 为 `sha256:6aa659b86f3d3d3be45e31a5e44d7b06a39eb87ba004653100621ace7930e986`。本机与 Studio 容器内服务端产物的 SHA-256 均为 `53760077773fb910ef319cfe6a199fe2cf8ac318ecb110c30660204f3d314f2c`。

安全放行仍阻塞。待处理项包括运行镜像中确认受影响的组件、剩余静态审查项及独立复核签核。按验收顺序在本机放行后再核验 H618 的 SSH 主机密钥，随后进行真机验收。 [OWASP ASVS 5.0.0](https://asvs.owasp.org/)

## 2026-12-03 运行时兼容方案与逐项复核

- **OpenSSH。** 从 Debian 签名源重编 10.6p2 的客户端和公共组件，保留 Debian 配置、系统级信任文件和软件包元数据，在现有 glibc 2.41 上安装。上游单元测试及独立虚机的可信主机密钥连接测试通过。缺少已信任密钥时连接被拒绝。Studio SSH 文件后端也改为严格主机密钥校验。 [Debian OpenSSH 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-60002) · [OpenSSH 发行记录](https://www.openssh.org/releasenotes.html)
- **libxml2。** Debian 13 的 `libxml2.so.2` 原包加入 GNOME 的 CVE-2026-86138 和 CVE-2026-86140 修复。保留原 ABI。严重项 CVE-2026-6653 的上游修复涉及解析器和实体结构，无法原样应用到该分支。`libarchive` 已在隔离构建中成功重编至 `libxml2.so.16`。现有 `libllvm19` 和适用的 Trixie Mesa backports 仍要求旧库，测试源 Mesa 又依赖 glibc 2.43。完整替换需要重建剩余依赖并验证 Chromium 和容器运行时。 [Debian libxml2 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-6653) · [Debian libxml2 backports](https://packages.debian.org/trixie-backports/libxml2-16)
- **上游工具。** Hermes PM 使用固定 URL 和 SHA-256 安装 Node 26.13.1 与 CPython 3.14.10，更新密封环境和工具校验记录。Docker CLI 使用发布方签名索引核验过的 29.9.3 包，内置 Go 1.26.10。npm 内置 tar 试验升级至 8.1.0 时，`npm pack` 因上游改用 Web Streams 而失败。候选采用通过打包及离线安装验证的 7.5.24，镜像构建重复检查这两个操作。 [Node 发布归档](https://nodejs.org/en/download/archive/v26.13.1) · [CPython 发布说明](https://www.python.org/downloads/release/python-31410/) · [Docker Debian 包](https://docs.docker.com/engine/install/debian/)
- **源码。** 逐项核对扩展规则匹配，修复文件工作区的符号链接和写入目标检查、Profile 路径边界、环境变量动态正则及 DELETE 请求体兼容。现行剩余静态匹配的位置和结论见[安全复核记录](01-security-review.md)。

libxml2 的 amd64 重编包保留 1,786 个动态导出符号。使用 GNOME 官方发行归档补齐 Debian 源包缺少的测试夹具后，隔离环境的上游 `make check` 返回 0。XML 回归 3,360 项、递归测试 9 项以及 API 检查 280,912 项均无错误。实际镜像中的 XML 解析、CPython SQLite 和 TLS 初始化检查通过。 [GNOME libxml2 发行归档](https://download.gnome.org/sources/libxml2/2.9/)

Grype 仍报告 CPython 3.14.10 的 CVE-2026-119170。官方公告限定于启用 OpenSSL FIPS 模式。候选镜像实测 `_hashlib.get_fips_mode()` 为 0，结论仅适用于此本机配置。 [Python 安全公告](https://mail.python.org/archives/list/security-announce%40python.org/message/PXVTTOBPUMFJSSUXN6XCS7FC5DZOSZXK/)

| 本机 amd64 镜像 | 镜像 ID | Trivy 高危及严重匹配 | Grype 高危及严重匹配 |
| --- | --- | --- | --- |
| Agent | `sha256:7b5e0ba9b70796d9ee64bc87a5c4e62de31409fcd6866fca87d74eed8623841b` | Debian 222，npm 内置 tar 18，Python 包 2，Go 0 | 高危 277，严重 35 |
| Studio | `sha256:fd1ff02182e9064d9bfb7ec63954efb7f7fe2d675151c1c4a2c3fc35e0f3a107` | Debian 222，npm 内置 tar 18，Python 包 2，Go 0 | 高危 277，严重 35 |

原始扫描结果保留。本地重编的 OpenSSH 和 libxml2 仍会命中部分 Debian 稳定源的匹配规则。OpenSSH 修复证据来自 Debian 源版本、实际安装包和运行测试。libxml2 已核对两份补丁的内容和构建日志，CVE-2026-6653 仍然适用。npm 项目依赖审计为零，镜像内独立 npm 的 tar 仍有 18 条匹配。剩余镜像风险及独立人员签核继续阻塞放行，H618 未接入。

重建候选的服务端产物与本机的 SHA-256 均为 `29ab1754e4eeb02ef653d74fa82945c9adc50796635a08b76b0d4af72520b6f3`。Studio 的运行依赖从同一锁文件单独离线安装，共 50 个包，`node-pty` 重新构建。类型检查通过，Vitest 404 项通过、2 项跳过，HTTP 契约测试 5 项通过，25 项关键回归连续三轮通过。扫描并行期间容器夹具出现一次 HTTP 超时，扫描结束后真实 Hermes 网关、Chrome、现有 Qt 五条接口、PTY、JWT 撤销及重启回归全部通过。候选容器中的工作区读写、DELETE 和目标保护也已通过。

## 2026-12-03 libxml2 安全补丁及镜像复验

Debian 重编包升至 `2.12.7+dfsg+really2.9.14-2.1+deb13u3+quant2`。从同为 2.9.14 基线的 Ubuntu Noble 安全更新提取五份源码补丁，修复 CVE-2026-6653、CVE-2026-74860、CVE-2026-86142、CVE-2026-86143 和 CVE-2026-86144。前一轮的 CVE-2026-86138 和 CVE-2026-86140 补丁继续应用。已验证 `noble-security` 签名和源包索引的 SHA-256，构建固定 `1.3ubuntu3.10` 补丁归档的 SHA-256 并要求补丁无模糊匹配。镜像安装按 Debian 打包方式重编的产物。 [Ubuntu USN-8787-1](https://ubuntu.com/security/notices/USN-8787-1) · [Ubuntu USN-8910-1](https://lists.ubuntu.com/archives/ubuntu-security-announce/2026-October/011386.html)

amd64 候选保留 `libxml2.so.2` 的全部 1,786 个动态导出符号。新增字段使 `xmlEntity` 从 136 字节变为 152 字节、`xmlParserInput` 从 104 字节变为 120 字节。实测现有 `libarchive` 和 LLVM 可以正常重定位及加载，XAR 通过实际归档和解包验证。Agent 自带的 Chromium 通过离线渲染测试。其他自行分配这两种结构的二进制需要单独验证。GNOME 上游 `make check` 返回 0，覆盖 3,360 项 XML 回归、9 项递归测试和 280,912 项 API 检查。

| 本机 amd64 候选 | 镜像 ID | Trivy 高危及严重匹配 | Grype 高危及严重匹配 |
| --- | --- | --- | --- |
| Agent | `sha256:102af4573b29c7ec845956cbf45e59a9af168e1ed4ea73639e90790848636ee3` | Debian 222，npm 内置 tar 18，Python 包 2，Go 0 | 高危 277，严重 35 |
| Studio | `sha256:2677fb6146b6e6022b04b0d2d413231295d42f6e16b612a40a602ded2407e2cf` | Debian 222，npm 内置 tar 18，Python 包 2，Go 0 | 高危 277，严重 35 |

两套原始扫描报告和 SPDX 2.3 SBOM 均已保留。Trivy 仍按 Debian 稳定分支匹配本地重编包，七项 libxml2 匹配已对照实际安装版本及源码补丁，OpenSSH 按 10.6p2 的修复证据复核。扩展 Semgrep 复扫覆盖 112 个目标、496 条规则，仍为同一组 38 项匹配，逐项结论见[安全复核记录](01-security-review.md)。

类型检查、5 项 HTTP 契约及全量 Vitest 复测通过，Vitest 为 404 项通过、2 项跳过。容器和本机的服务端构建 SHA-256 均为 `29ab1754e4eeb02ef653d74fa82945c9adc50796635a08b76b0d4af72520b6f3`。Compose 连续三轮通过现有 Qt 客户端五条旧接口、Chrome 密码登录、真实 Hermes 网关、会话撤销、重启后的状态恢复和 PTY 来源校验。Studio 运行进程的 `CapEff` 与 `CapBnd` 为 0，`NoNewPrivs` 为 1。

安全放行继续阻塞。npm CLI 11.21.3、12.2.3 和 pacote 22.0.2 的官方包仍声明 tar 7。镜像上的正常打包测试分别换用 tar 8.0.0、8.0.2、8.0.3、8.0.4 和 8.1.0，均因流接口变更失败。候选保留通过打包和离线安装的 tar 7.5.24，18 项高危匹配待兼容修复。Debian curl 和系统 Python 3.13 的告警处置见[安全复核记录](01-security-review.md)。独立人员签核待完成。H618 主机密钥核验和真机验证继续等待本机放行。 [tar 迁移说明](https://github.com/isaacs/node-tar/blob/v8.1.0/README.md#migration-from-version-7)

## 2026-12-03 npm 归档兼容验证

Hermes 镜像继续使用 npm CLI 12.2.2。构建按固定 SHA-256 安装 tar 8.1.0，并将 npm CLI、pacote、node-gyp 和 libnpmdiff 的归档操作迁移到 tar 8 的流与异步接口。归档的符号链接筛选、权限和完整性检查继续由 tar 和对应调用方执行。构建校验真实打包、离线安装、锁文件重装和安装后的可执行入口。独立本地夹具另外通过旧版 npm 打包的归档、旧锁文件、`npm diff`、`npm stage download`，以及 node-gyp 从本地和下载的官方归档安装头文件。 [tar 迁移说明](https://github.com/isaacs/node-tar/blob/v8.1.0/README.md#migration-from-version-7)

Agent 中间候选镜像 `sha256:23b4908a3ef519c67155a9b4efe8756643657ae1698c0597fb1dd12b9a34c47a` 的 npm 实际加载 tar 8.1.0。Trivy 复扫的 Node 高危及严重匹配从 18 降至 0。该轮仍有 Debian 222 条、Python 包 2 条和 Go 0 条高危及严重匹配。Studio 和其他运行时补丁的合并候选需重新构建并复扫。

本机服务端类型检查和 5 项 HTTP 契约测试通过。会话测试补齐 FTS5 索引夹具，并覆盖最接近压缩时间的续接分支及按 ID 查询其他分支。Copilot 单元测试隔离了日志初始化的文件操作。控制并行度复跑后，Vitest 66 个文件共 406 项全部通过。

独立 Compose 使用 tar 8 的 Agent 中间候选复测，旧 Qt 客户端五条接口、Chrome 登录、真实 Hermes 网关、PTY 及重启后的会话有效性均通过。Agent 网关在 `NoNewPrivs=1` 和零有效 capability 的状态下运行。libxml2 quant3 加入 CVE-2026-76781 修复，上游测试返回 0。Debian system Python 的首轮两组失败来自镜像预设的 `PYTHONUNBUFFERED`、`PYTHONDONTWRITEBYTECODE`。构建脚本在打包时清除这两个预设，使用相同解释器的两组复测共运行 204 项，结果通过。

## 2026-12-03 运行时合并候选

- **curl。** 以 Debian 13 的 `8.14.1-2+deb13u7` 为基线，使用 Ubuntu 签名源码的修复和对稳定版 API 的补丁适配。quant2 额外纳入 CVE-2026-8458 和 CVE-2026-12064，完成 OpenSSL 和 GnuTLS 两套 Debian 构建测试及打包。构建阶段的镜像摘要为 `sha256:c9d15a39a245232fd5154e2b84e5dc9ff8d4629117ea52e2c422d57bdb9c892a`。 [curl 安全公告](https://curl.se/docs/security.html) · [Debian 安全跟踪](https://security-tracker.debian.org/tracker/source-package/curl)
- **系统 Python。** 从 Debian 签名的 3.13.5 源码构建，回移 CPython 的 TLS、HTML、Expat 和 tarfile 修复。合并构建包含 PGO 和发行版测试。Hermes 虚拟环境使用独立升级的 CPython 3.14.10。 [Debian Python 跟踪](https://security-tracker.debian.org/tracker/source-package/python3.13) · [CPython 3.14.10](https://www.python.org/downloads/release/python-31410/)
- **Expat 与 Git。** Expat 使用签名的 Debian 2.11.0-2 源码及固定摘要的上游安全修订，完整原生测试及 Debian 13 中的 Python XML 解析通过。Git 使用已核验发布签名的 2.55.1 源码、Debian 打包规则和稳定版工具链。首轮原生测试确认新版 Linux 内置监控进程的目录移动缺陷，后续构建沿用 Debian 13 原有的监控能力。调整后的发行版测试和打包通过，内置监控用例按实际构建能力标记跳过。 [Debian Expat 跟踪](https://security-tracker.debian.org/tracker/source-package/expat) · [Git 安全发布](https://blog.github.com/open-source/git/git-security-vulnerabilities-announced-7/) · [Git 上游测试报告](https://gitlist.dev/t/66916)
- **SQLite、CUPS、X11、ACL 与 setuptools。** 构建根据架构校验 Debian 签名索引中的固定包摘要，只升级已安装的组件，APT 源继续使用 Trixie。SQLite 运行时从 3.53.4 升至 3.54.1，移除了先于发行版库加载的旧副本。隔离环境中的旧 FTS5 数据库可读写并通过完整性检查。CUPS IPP、X11 库加载、ACL、Chrome 离线渲染及 Python venv 离线安装均通过。 [Debian SQLite 跟踪](https://security-tracker.debian.org/tracker/source-package/sqlite3) · [Debian CUPS 跟踪](https://security-tracker.debian.org/tracker/source-package/cups)
- **会话轮换。** 同一客户端重新发起密码登录时可携带现有 JWT。凭据通过后，SQLite 在同一事务中创建新会话并撤销该客户端原会话，其他客户端会话继续有效。登录失败保留原会话，旧客户端可继续发送原有请求。新建与更改密码至少需要 8 个 Unicode 字符，已保存的旧密码仍可用于登录。 [OWASP ASVS 5.0.0](https://github.com/OWASP/ASVS/tree/v5.0.0)

本机生产构建、服务端类型检查和 5 项契约校验通过。Vitest 66 个文件共 406 项全部通过，13 项关键回归连续三轮通过。认证、权限和 HTTP 组合层纳入覆盖的模块共覆盖 358/385 个分支，为 92.98%。单文件分支覆盖均达到 90%。构建产物的服务端 SHA-256 为 `04d8dbcb37f8b250a5aecc02fcba75eee5a8e5dbb98169e1ee77029feab2772e`。

Debian 的 Python 调试版和静态版各有 421 个测试文件通过，原始结果各有一个失败的 `test_smtpnet` 文件。外部 SMTP 服务提前关闭连接。通过 CPython 的 `CPYTHON_TEST_SMTP_SERVER` 配置，调试版、静态版和共享库版均在同一隔离夹具通过 5 项测试，覆盖隐式 TLS、STARTTLS 和证书校验。静态版单独执行 `test_ssl`，记录运行计数 193、跳过计数 17，测试文件通过。

共享库版原始结果有 419 个测试文件通过，另有 SMTP、DTrace 及 `Tools/freeze` 三个测试文件失败。DTrace 用例在启动器中寻找探针，CPython 新版用例会检查共享库。实测 `libpython3.13.so.1.0` 包含用例要求的五个 ELF 探针。Freeze 的共享库用例在链接时缺少仅由扩展模块提供的初始化符号，静态版的相同用例通过。原始报告、隔离复测以及共享库上的探针检查均保留供独立复核。 [CPython DTrace 测试](https://github.com/python/cpython/blob/main/Lib/test/test_dtrace.py) · [CPython Freeze 实现](https://github.com/python/cpython/blob/main/Tools/freeze/freeze.py)

## 2026-12-03 amd64 合并镜像

| 镜像 | 摘要 |
| --- | --- |
| Agent | `sha256:3d4d5e1ffad83083907603d34b6274f63a5ac2a1351dda8fead0f7a086edec53` |
| Studio | `sha256:da1bc5d0758d20c7637ed60187ac53938c74076da0fe5647d94e72ff749e7694` |

安装事务替换了基础镜像的 Docker CLI，并成功升级 26 个软件包。Studio 容器内的服务端产物与本机构建的 SHA-256 一致。使用实际 Agent 镜像复验系统 Python 的 TLS、SNI、SMTP、HTML、XML、tarfile 和 FTS5。共享库嵌入可以加载原生扩展，五个 DTrace 探针均存在于实际安装的共享库。libarchive 的 XAR 写入及读取和 LLVM 加载成功。Hermes 的独立虚拟环境继续使用经验证的 CPython 3.14.10 和 SQLite 3.54.1。

两份 SPDX 2.3 SBOM 及 Syft JSON 直接从只读候选容器的文件系统生成，来源字段关联镜像名称及上述摘要。Trivy 使用镜像入口复扫，每镜像报告 Debian 222 条、Python 2 条、Node 0 条及 Go 0 条高危或严重匹配。原始报告保留，修复状态按实际安装包及上游证据核对。

## 2026-12-03 会话策略候选 r8

| 本机 Linux amd64 镜像 | Docker 镜像摘要 | Syft 组件记录 |
| --- | --- | ---: |
| Agent | `sha256:f7a289de0d57663ee48b445cb1ca32abd6b3f0d0d2010d742768ddec6d9e8813` | 3,825 |
| Studio | `sha256:6320999d802718e247dc0dcc401957416a76efa3eef6380530a21d2023604712` | 3,899 |

生产构建和类型检查通过。容器与本机服务端 SHA-256 均为 `4a314926a1e6a6a1f95dfffd0791fb929938d6b60c4a75ec13f495097d35615a`。406 项全量测试、5 项 HTTP 清单校验及 23 项关键用例连续三轮通过。对认证、账户仓储和会话控制的测试覆盖 312/337 个分支，纳入统计的单文件均达到 90%。项目 npm 审计报告 0 项。实际 npm 包通过缓存准备后的离线安装、CLI 启停、密码策略、旧路径和登出复测，且显式允许 `node-pty` 安装脚本后通过本地原生终端夹具。

在隔离虚机中对相同镜像连续复验三轮，现有 Qt 客户端的五条接口、Chrome、真实 Hermes 网关和 PTY 均通过。同一测试卷经历 r8、r6 再到 r8 的实际切换，两个版本均可签发会话，有效会话继续有效，已撤销会话仍被拒绝。Studio 与网关工作进程均使用 UID 1000、零有效 capability 和 `NoNewPrivs=1`。测试证书的 Nginx 代理接受 TLS 1.2 和 1.3，拒绝 TLS 1.1，WSS 来源及登出断开通过。

按镜像摘要归档 SPDX 2.3、Syft JSON、Trivy 和 Grype。两套镜像分别有相同的 Trivy 高危 219 条、严重 5 条，以及 Grype 高危 304 条、严重 36 条原始匹配。锁文件声明依赖和实际安装包的证据见[安全复核记录](01-security-review.md)。Semgrep 复扫 123 个目标，38 条匹配、0 个解析错误，凭据扫描在 276 个目标中报告 0 项。原始结果及证据 SHA-256 随本机报告保存。

本轮完成本机功能复验和报告归档。系统 OpenSSL 告警的兼容修复与复测、兼容现有客户端的多因素控制证据及独立人员签核仍计入放行。H618 主机密钥核验、真机验收及后续 Spec 等待本机放行。

## 2026-12-03 OpenSSL 3.5.10 兼容修复

核验上游 3.5.10 发布签名及 SHA-256 后，沿用 Debian 13 的 3.5.9 打包规则和七份发行版补丁构建。原生套件共 349 个测试文件和 4,944 项，结果通过。补丁包版本为 `3.5.10-0+deb13u1+quant1`，后续同版本的正式 Debian 修订可接续升级。 [OpenSSL 发布签名](https://openssl-library.org/source/) · [OpenSSL 3.5 发行说明](https://openssl-library.org/news/openssl-3.5-notes/)

在 r8 的隔离安装环境中替换系统 OpenSSL、libssl 和 legacy provider，验证 `libcrypto.so.3`、`libssl.so.3` 的 SONAME 以及 6,477 个原有导出符号和版本标签。SSH 和系统 Python 实际加载 3.5.10，curl 的 TLS 1.2、1.3、Python HTTPS 证书校验和 CMS 签名均通过。系统 Python 的构建期 API 仍来自 3.5.9 头文件，镜像安装门禁使用运行库版本。运行镜像沿用默认及 legacy provider，FIPS 140-3 认证留待交付环境核验。 [OpenSSL FIPS 提供程序范围](https://openssl-library.org/source/)

原生与安装复测的报告已按摘要保存。按正式 Dockerfile 重新构建 Agent 和 Studio 后，继续核对镜像摘要、组件报告、现有客户端及 TLS 回归。

| r9 本机 Linux amd64 镜像 | Docker 镜像摘要 | Syft 组件记录 |
| --- | --- | ---: |
| Agent | `sha256:73b9ca599fef7fff7de998a6c6fd44088f8a9a6110bfd0704f1f2ede8012ad8e` | 3,825 |
| Studio | `sha256:d244c481980f5b7240c8eb6416e26f05e7527f468aca508833da1a84eb7ca1e9` | 3,899 |

在两套正式构建的镜像上完成复扫。Studio 服务端 SHA-256 和 r8 已验收的本地构建一致，复跑 406 项全量及 5 项 HTTP 契约，均通过。隔离容器连续三轮通过现有 Qt 五条接口、Chrome 登录、真实 Hermes 网关、PTY、来源限制、登出和重启撤销。三轮 Compose 重启命令耗时约 2.33、1.71、2.38 秒。测试夹具同时运行扫描时的超时原样归档，独立复跑期间停止了扫描。Nginx 测试证书下的 TLS 和 WSS 校验通过。Agent 成品实测 SSH 正常连接预先登记密钥的本机测试服务，并拒绝未受信主机密钥。

Trivy 和 Grype 保留 Debian 源告警。全部 9 个 OpenSSL 高危匹配的上游修复均可在 3.5.10 的签名发布归档中逐项核对。当前版本仍需解决 Expat 的后续匹配和交付环境的多因素控制、证书及独立签核。H618 与后续 Spec 继续遵循本机先放行的顺序。 [安全复核记录](01-security-review.md)

### H618 开发机与本机并行验证

按新的开发顺序，2026-12-03 对 `6.6.6.39` 重新采集 ED25519 公钥。本次指纹 `SHA256:18iX9SlQlUFH3caM1eu079PrrfGL5ObU+Bcn+rIDC9w` 与原受信 SSH 备份匹配。用备份中的公钥建立专用信任文件，通过 OpenSSH 严格主机密钥校验后登录。实际设备为 H618、Linux aarch64、Ubuntu 22.04 LTS 和内核 5.4.125。开发验证采用独立工作目录和非特权账号，现有 Studio 服务继续运行。 [OpenSSH 主机密钥核对](https://man.openbsd.org/ssh-keyscan.1)

本机原生构建的 Expat `2.11.0-2+quant2` 纳入三个已合并的上游修复。对应软件包在断网的 r9 Agent 容器中安装通过，系统 CPython 3.13 确认由 `libexpat.so.1` 提供解析，常规 XML 读取和 DTD 默认属性行为通过。Hermes 独立 CPython 的 Expat 仍需单独验证。

H618 用 Node.js 24.22.3 和锁文件离线安装，原生重编 node-pty 和现有 Qt 网络模块 `f832fd7`。生产构建与本机的初始服务端产物 SHA-256 一致。通过板上实际 Hermes 网关验证 `/livez`、`/health`、JWT 代理、旧路径、Qt 客户端五条现有请求、PTY 来源限制、登出断开与重启后撤销。

真机首轮的 `/health` 受 Hermes CLI 冷启动时间影响。候选合并并发版本查询，成功结果缓存 60 秒，短暂不可用结果缓存 5 秒。网关状态继续逐次读取，与版本查询并行。修改后的服务端产物在本机和 H618 均为 `1ad3adad85c7bcf430b6b702a3e583a4b7e98a924ce81f7900264227126de708`，H618 的实际网关、Qt、PTY 和撤销流程复测通过。

H618 在同时构建和跑回归时有 2 个用例超时。串行重跑恢复了文件与归档用例。账户用例含多次真实 scrypt 和会话空闲清理，诊断复验运行约 26.15 秒，16 次耗时至少 150 毫秒的认证请求中最慢为 900 毫秒。保留原失败证据，把该串行场景的整体测试期限定为 45 秒，每次 HTTP 请求设 8 秒期限。认证参数、授权断言、实际客户端契约及性能放行标准保持原规格。

修订后的 H618 原生服务端与本机 SHA-256 均为 `f1d4332eda41cc247afe8346c4fce2ca8e1414faac5fa1ecb72cd138296d794c`。409 项应用测试通过，三轮关键用例及板上真实服务回归均通过。Compose 重启后的远端 Profile 探测采用与 `/health` 一致的 5 秒期限，并释放探测响应体。健康控制器分支覆盖 96.77%。

### r11 候选验收与放行状态

两套 amd64 镜像的实际 Hermes 解释器通过动态 Expat、OpenSSL、SQLite、Tcl 与原生依赖复验。容器内确认冻结环境与解释器 pin 一致。Studio 服务端产物与本机和 H618 摘要一致。本机与 H618 各通过 409 项应用测试和 5 项契约工具测试。

隔离 Compose 连续三轮通过旧会话保留、已撤销会话拒绝、真实代理、Chrome 登录、Qt 五条既有接口、PTY 来源控制和重启。三轮重启耗时约 1.63、2.03 和 1.94 秒。Nginx 测试证书环境的 TLS 1.2、TLS 1.3 和 WSS 通过，TLS 1.1 被拒绝。镜像和 H618 验证证据已归档。

| 镜像 | 验收摘要 |
| --- | --- |
| Agent | `sha256:9d94bd16d1202a1b43d5c659bb816bcd161200077ad470b58cb1ae6776425ab3` |
| Studio | `sha256:f9a144c2eead06255e70895be67ef5a79cbb730938bf3ec23152704d9ff69a5e` |

安全放行待独立复核签核和实际交付环境的 TLS、ASVS 6.3.3 多因素控制证明。后续规格进入条件与局域网手动验收顺序见总方案。

### r12 服务账号复验

上游工具在 root 构建阶段原子写入 `pm/lock.json` 后，该文件只有 root 可读。容器网关账号因此读不到 Python pin，并在启动时报告虚拟环境与锁文件不同步。构建将这份包含版本、地址和摘要的包管理元数据设置为 `0644`。实际网关进程以 UID 1000 运行，`CapEff=0`、`NoNewPrivs=1`，并以该账号通过上游的冻结环境状态检查。

两套 r12 候选复跑三轮 Compose、升级会话复验和 TLS/WSS 夹具均通过。候选的服务端产物继续对照本机和 H618 的相同 SHA-256。

| 镜像 | r12 验收摘要 |
| --- | --- |
| Agent | `sha256:53a51abc82b01dbc0adae16d19118a680aa97f9e1c6814814bb25a828cb8f180` |
| Studio | `sha256:1f25c7b044d31fd067ca6d2889ca0914ed9608efc118bf643b50501c5db0948f` |
