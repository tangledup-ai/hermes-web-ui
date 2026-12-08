# Spec 01 安全复核记录

复核日期为 2026-12-03。Semgrep 1.188.0 使用 `p/default` 和 `p/security-audit`，覆盖服务端、CLI、镜像构建与 Compose 的 112 个目标和 496 条规则。下表逐一覆盖复扫的 38 条匹配。重复匹配按同一行合并，保留原始数量。OWASP ASVS V1、V2、V5、V8 和 V13 用于核对命令、输入、文件、授权和部署边界。 [OWASP ASVS 5.0.0](https://asvs.owasp.org/)

路径以仓库根目录为基准。服务端文件省略公共前缀 `packages/server/src/`。

| 扫描位置 | 数量 | 核对结果 |
| --- | ---: | --- |
| `bin/hermes-web-ui.mjs:66` | 1 | 进程由本机 CLI 调用。调用方使用预设程序和参数，重启端口由数字解析产生。Linux 使用参数数组。Windows 的 `cmd.exe` 分支做了代码复核，尚缺 Windows 环境实测。 |
| `config.ts:17` | 1 | 路径来自启动进程的状态目录环境变量，允许操作员指定绝对路径。HTTP 请求无法覆盖该配置。 |
| `controllers/hermes/config.ts:59` | 1 | `setNested` 的字段路径来自代码内固定的平台映射。通用配置更新另外递归拒绝对象保留键，合并仅读取自有属性。配置正常更新和保留键拒绝已通过真实 HTTP 测试。 |
| `controllers/hermes/cron-history.ts:280,281` | 3 | 作业和文件名先拒绝目录分隔符、空字节及父目录引用，再分别对真实路径核对输出目录和当前作业目录。实测授权目录文件可读，越界符号链接被拒绝。 |
| `controllers/hermes/kanban.ts:206` | 1 | 查询参数允许提供工件路径。`resolveExistingChild` 在读取前分别核对输入路径与真实路径，根目录是看板工作区。回归覆盖正常工件、相邻目录和越界符号链接。 |
| `controllers/hermes/profiles.ts:255` | 1 | 导出名称受 Profile 命名规则约束。每次导出拥有独立私有临时目录，成功关闭文件流或失败均清理。已验证并发导出生成不同路径。 |
| `controllers/hermes/skills.ts:65` | 2 | 哈希内容只读取枚举出的文件，再核对实际路径及普通文件类型。目录外符号链接不会被读取。 |
| `controllers/hermes/skills.ts:123,124,125` | 4 | 顶层分类名来自目录项，排除隐藏目录和顶层符号链接。描述文件与技能元数据经 `readOptionalSkillText` 校验实际路径。 |
| `controllers/hermes/skills.ts:150,155,162` | 5 | 二级目录和技能名来自已枚举的真实目录项。元数据和哈希仍逐个校验实际路径。 |
| `controllers/hermes/skills.ts:291,293,321` | 4 | 文件列表入口验证分类和技能名。文件读取入口验证路径片段，再校验实际路径。已用普通文档、目录符号链接和元数据符号链接复测。 |
| `services/config-helpers.ts:195` | 2 | 递归只进入 `Dirent.isDirectory()` 的子项。调用方先检查技能目录，符号链接不会触发递归。内容读取由技能控制器完成实际路径核验。 |
| `services/hermes/file-provider.ts:83` | 1 | 上传目录判断使用 `path.relative`，只用于选择下载 Provider。旧绝对路径下载依赖超级管理员权限，保留该客户端契约。 |
| `services/hermes/file-provider.ts:176` | 2 | 文件名来自 `readdir`。本地文件列表跳过工作区外的符号链接，编辑操作核对实际路径和目标文件保护规则。回归覆盖正常写入、敏感目标禁止覆盖、悬挂链接和工作区根目录保护。 |
| `services/hermes/gateway-manager.ts:170,190,289,383,410` | 5 | 配置、PID 和 `.env` 路径经 `profilePath` 生成，Profile 名只能占一个目录片段。枚举回退同样使用本地 Profile 目录清单。 |
| `services/hermes/hermes-profile.ts:22` | 1 | Profile 名通过白名单匹配。根目录和 Profile 目录通过 `lstat` 排除符号链接，默认 Profile 使用操作员配置的 Hermes 根目录。 |
| `services/hermes/model-context.ts:51` | 1 | 只将固定配置文件名拼接到共享 `getProfileDir` 返回的目录。非有效 Profile 保持回退默认值。 |
| `services/hermes/profile-credentials.ts:177,179` | 2 | 只在经 `profilePath` 校验的目录中维护固定名称的配置文件和平台凭据。Profile 克隆、平台凭据清理与配置回归均通过。 |
| `scripts/container/refresh-hermes-runtime.py:79` | 1 | URL 由构建脚本内的 HTTPS 主机、包名和固定版本组成。下载的 tar 包在解包前核对固定 SHA-256。该入口仅由镜像构建调用。 |

上一轮的动态正则匹配已改用按行解析的环境变量赋值。日志调用使用固定格式字符串。SSH 文件后端现要求可信主机密钥，`TERMINAL_SSH_KNOWN_HOSTS` 指定已配置的密钥文件。删除文件的兼容路由已支持解析 DELETE 请求体。

## 镜像复扫补充

- 构建 quant2 的工作树已完成 Semgrep 复扫。规则 ID、文件和行号与上表逐项一致，本轮解析错误为零。原始匹配结果保留。
- Trivy 仍以 Debian 稳定分支匹配本地重编的 libxml2 和 OpenSSH。已用实际安装版本、源码来源和运行回归核对高危及严重记录。Grype 的 libxml2 中危匹配仍包含 CVE-2026-76781，未纳入本轮高危及严重项的补丁集合。 [Debian libxml2 跟踪](https://security-tracker.debian.org/tracker/source-package/libxml2) · [OpenSSH 发行记录](https://www.openssh.org/releasenotes.html)
- 每镜像的 Grype 严重匹配中，curl 工具和两个 libcurl 包共 24 条，对应 8 个 CVE。curl 官方公告将这 8 项列为 3 项中危、5 项低危。Debian 稳定版仍有开放项。官方 Trixie backports 当前为 8.21.0，仍处于部分公告的受影响版本区间。Debian 8.23.0-2 的二进制要求 glibc 2.43，镜像使用 glibc 2.41，直接换包不兼容。 [curl 官方安全公告](https://curl.se/docs/security.html) · [Debian curl 跟踪](https://security-tracker.debian.org/tracker/source-package/curl)
- 每镜像有 8 条 Grype 严重匹配来自系统 Python 3.13 的拆分包，对应 CVE-2026-19445。Hermes 虚拟环境已使用 CPython 3.14.10。系统 Python 3.13 仍处于 Debian 跟踪器的受影响版本，需核对客户部署中由它启动的 TLS 服务。Trivy 的两条严重内核匹配来自 `linux-libc-dev` 头文件，目标设备的运行内核需单独核验。 [Debian CVE-2026-19445](https://security-tracker.debian.org/tracker/CVE-2026-19445)

本页记录本地源码复核和工具证据。候选的独立人员签核尚未取得。

## 后续构建及运行权限

- Semgrep 扩展复扫包含未入索引的文件，共覆盖 118 个目标和 496 条规则。匹配仍为上表的 38 条，解析错误为零。随构建脚本迁移的 tar 下载入口现位于第 79 行。
- 同时为 Studio 和 Agent 配置 `no-new-privileges`。隔离 Compose 实测 Agent 网关进程使用 UID 1000，`CapEff=0` 且 `NoNewPrivs=1`。根入口仍由 s6 负责启动和数据目录初始化，之后以配置用户运行网关。Compose 没有启用特权模式，也没有挂载 Docker 套接字。本机环境中的 util-linux 重复匹配涉及特权挂载或以 root 进入 cgroup 的路径。设备运行内核及其实际配置另待真机核验。 [Debian util-linux 跟踪](https://security-tracker.debian.org/tracker/source-package/util-linux)
- 现有镜像上的两项系统 OpenSSL 匹配，CVE-2026-107494 与 CVE-2026-124709，涉及 QUIC。OpenSSL 上游定级为低危并已于 3.5.10 修复。容器扫出的系统库版本及产品部署中的实际 QUIC 使用仍需逐项核对。 [OpenSSL 3.5 安全公告](https://openssl-library.org/news/vulnerabilities-3.5/)
- Semgrep 对合并候选的源码及部署配置复扫覆盖 121 个目标，仍有同一组 38 条匹配，解析错误为零。以规则标识、路径和行号核对差异。
- CVE-2026-19931 的原始 Grype 记录列为严重，curl 上游和 Ubuntu 均按中危评估。Ubuntu 核实上游撤回了改变连接复用行为的代码，实际风险仍取决于使用空用户名启动 Negotiate 的环境凭据。隔离基线未发现 Kerberos 配置、票据缓存或 keytab。交付环境仍需核对接入方的实际配置。 [curl 安全公告](https://curl.se/docs/CVE-2026-19931.html) · [Ubuntu 评估](https://ubuntu.com/security/CVE-2026-19931)
- Agent 中间候选的 setuptools 70.3.0 匹配定位到 CPython `ensurepip` 内的 pip 26.3 wheel。wheel 的第三方版本清单列出 70.3.0，实际只包含相应的 `pkg_resources` 子集。已检查安装文件和 wheel 文件清单，CVE-2025-47273 涉及的 `setuptools.package_index` 未被打包。Debian 独立提供的 setuptools wheel 另按其实际安装版本复核。 [setuptools 安全公告](https://github.com/pypa/setuptools/security/advisories/GHSA-5rjg-fvgr-3xxf)

## ASVS 5.0.0 条文和证据

下表记录已走查的条文。适用 L3 的完整清单及候选签核仍待完成。 [OWASP ASVS 5.0.0](https://github.com/OWASP/ASVS/tree/v5.0.0)

| 条文 | 当前证据 | 状态 |
| --- | --- | --- |
| 6.2.1–6.2.3 | 设置及更改密码采用 8 字符下限。本人修改须校验当前密码，已保存的凭据继续验证。 | 本机回归 |
| 6.2.4、6.2.11–6.2.12 | 新设、更改和管理员重设均以固定版本的离线常用泄露密码集和本产品上下文词校验。回归验证常用密码、账号变体及品牌变体被拒绝。已有密码的校验保留原输入。 | 本机通过 |
| 6.3.3 | 现有 Qt 客户端使用密码换取 JWT。交付部署须具备满足 L3 的硬件因子，或按条文记录经复核的补偿方案。 | 阻塞 |
| 7.2.4、7.4.1–7.4.3 | HTTP 回归覆盖重新认证的会话轮换、登录失败保留及独立会话，已有测试覆盖登出、停用、删除、改密和实时连接撤销。 | 本机通过 |
| 7.3.1–7.3.2 | 新会话绝对有效期 12 小时，15 分钟无有效活动要求重新认证。SQLite 的活动时间经重启保留。回归覆盖旧表迁移、旧与新轮询路径、有效 HTTP 和实时活动、空闲断开以及过期后不能恢复。 | 本机通过 |
| 8.2.1–8.2.2、8.3.1 | 服务端集中判断身份、角色和 Profile。回归覆盖未登录、委派账号与管理员的入口权限及跨 Profile 访问。资源级业务权限由各后续模块补齐。 | Spec 01 本机入口通过 |
| 9.1.1–9.1.2、9.2.1–9.2.3 | 对照真实 JWT 和 SQLite 会话验证算法、签名、有效期、发行者、受众、用途及账户版本。 | 本机通过 |
| 12.1.1–12.1.5 | r8 经过本机 Nginx 代理验证 TLS 1.2 和 1.3、证书链校验、拒绝 TLS 1.1、WebSocket 来源和登出断开。验证使用测试证书，交付证书吊销、ECH 及实际客户端链路仍待验证。 | 部分通过 |

## 合并镜像的原始高危及严重匹配

两套 amd64 镜像各有 224 条 Trivy 匹配，包含 217 条 Debian 高危、5 条 Debian 严重和 2 条 Python 高危。npm 内置 tar 的 18 条匹配均已消除。Debian 稳定分支的匹配结果保留在原始报告中。

| 组件 | 合并候选中的核对依据 |
| --- | --- |
| OpenSSH 和 libxml2 | OpenSSH 10.6p2 是镜像实际 SSH 客户端，保留严格主机密钥验证。libxml2 quant3 应用 GNOME 和 Ubuntu 回移补丁，含 CVE-2026-6653，实测原有 ABI 的 XAR 与 LLVM 调用。 [OpenSSH 发行记录](https://www.openssh.org/releasenotes.html) · [Debian libxml2 跟踪](https://security-tracker.debian.org/tracker/source-package/libxml2) |
| 系统 Python、curl、Git 和 Expat | 按安全补丁、实际安装版本与对应原生测试核对。系统 Python 3.13.5+quant1、curl 8.14.1+quant2、Git 2.55.1 和 Expat 2.11.0+quant1 已在容器内验证。curl Negotiate 的剩余项见上文。 [Debian Python 跟踪](https://security-tracker.debian.org/tracker/source-package/python3.13) · [curl 安全公告](https://curl.se/docs/security.html) · [Git 安全发布](https://blog.github.com/open-source/git/git-security-vulnerabilities-announced-7/) · [Debian Expat 跟踪](https://security-tracker.debian.org/tracker/source-package/expat) |
| SQLite、CUPS、ACL 和 X11 | SQLite 3.54.1-2 覆盖 CVE-2026-119373、119374、119379，Node 与两个 Python 运行时的实际 SQLite 均验证为 3.54.1。CUPS 客户端库 2.4.20-3、ACL 2.4.0、libX11 1.8.14、libXi 1.8.4、libXrender 0.9.13 达到 Debian 跟踪的对应修复版本。 [Debian SQLite 跟踪](https://security-tracker.debian.org/tracker/source-package/sqlite3) · [Debian CUPS 跟踪](https://security-tracker.debian.org/tracker/source-package/cups) · [Debian ACL 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-54369) · [X.Org 安全发布](https://lists.x.org/archives/xorg-announce/2026-October/003752.html) |
| Linux、util-linux 和 systemd | 容器中的 Linux 匹配来自头文件，实际内核仍待设备核验。util-linux 的风险与特权挂载和 cgroup 相关，运行权限复验单独记录。镜像没有 `systemd-homed`，CVE-2026-16742 对应的程序未随镜像运行。 [Debian util-linux 跟踪](https://security-tracker.debian.org/tracker/source-package/util-linux) · [Debian systemd 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-16742) |
| Perl、ncurses 和系统 OpenSSL | Debian 将 `Archive::Tar` 的 CVE-2026-9538 和 `infocmp` 的 CVE-2025-69720 按较低风险处理。产品服务端没有直接调用相应入口。系统 OpenSSL 的两条 QUIC 匹配见上文。原始匹配仍保留，部署适用性及处置须独立复核。 [Debian Perl 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-9538) · [Debian ncurses 跟踪](https://security-tracker.debian.org/tracker/CVE-2025-69720) · [OpenSSL 3.5 安全公告](https://openssl-library.org/news/vulnerabilities-3.5/) |

## 新增运行时告警核对

2026-12-03 的 Grype 对比使用同一数据库重新扫描 quant2 和 r6。r6 的两个原始报告各有 36 条严重和 305 条高危匹配。Grype 基于目录 SBOM 会保留声明依赖。以下记录新增严重项和高危项的实际文件来源。

| 组件 | 当前处置 |
| --- | --- |
| `cross-spawn` 7.0.6 | `/opt/hermes/pnpm-lock.yaml` 声明了该版本。GHSA-ghv9-86vm-4v8m 需要 Windows 的 `cmd.exe` 和批处理转发。已核对候选的操作系统为 Linux，镜像文件系统没有该已安装模块。若以后交付 Windows 的 Hermes 工具链，须在对应构建中升至 7.1.0。 [维护者安全公告](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) |
| React Router 8.4.0 | 两项来自同一份 Hermes `pnpm-lock.yaml`。已检查 `/opt/hermes/node_modules`，在此运行镜像中只有 TypeScript 构建工具。Studio 使用 Vue 路由。后续交付构建 Hermes 的独立 React 前端时，须按维护者公告核验新产物的依赖和 SSR 路径。 [路由清单公告](https://github.com/advisories/GHSA-2rq8-3rm6-2w8f) · [反序列化公告](https://github.com/advisories/GHSA-qhgm-jj2j-75wj) |
| Python `semver` 3.1.0 | 匹配来自 `/opt/hermes/uv.lock`，Hermes 的实际 `.venv` 未安装该包。将来交付安装该可选依赖的形态须对照修复版本。 [维护者安全公告](https://github.com/advisories/GHSA-3qgw-g8j9-rcg4) |
| `tar` 7.5.22 | 匹配来自 Hermes 的 `pnpm-lock.yaml`。镜像内供 npm 使用的已安装版本为 tar 8.1.0，声明依赖仍按锁文件原样记录。 [tar 安全公告](https://github.com/advisories/GHSA-ph3c-p786-j4rp) |
| WhatsApp `ws` 8.22.0 | 发现于可选桥接服务的发布锁文件，服务首次启用时会安装该依赖。构建固定到已修复的 8.23.0，锁文件差异只更新这一依赖。按锁重新安装后，桥接原生、权限和真实 Chrome 的离线 WebAuthn 测试共 49 项通过。Studio 的 WebSocket 依赖也为 8.23.0 及以上。 [维护者安全公告](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) |

## Studio 会话与密码策略

常用泄露密码来自 `@zxcvbn-ts/language-common` 4.2.0 中的密码字典。该发布包含 49,233 项，其中 17,950 项满足当前的 8 字符下限。应用保留该 npm 包的声明文件，全程在本机进行比较。上下文词包含用户账号、Quant、Quant Studio、Hermes、Hermes Studio 和 Hermes Web UI，以及仅追加数字或符号的变体。大小写、Unicode 规范化和上下文比较只用于拒绝检查。 [密码字典项目](https://github.com/zxcvbn-ts/zxcvbn) · [OWASP 密码条文](https://cornucopia.owasp.org/taxonomy/asvs-5.0/06-authentication/02-password-security)

身份服务在接受实际 HTTP 操作和已登记的实时交互时记录活动。健康检查、会话与看板轮询、WebSocket 心跳和自动重连不续期。旧数据库的活动记录保存在新增的表中，原会话表的列及格式保持兼容。首次升级给尚未达到签名有效期的旧会话 15 分钟活动窗口，旧 JWT 原有签名有效期继续生效。12 小时的绝对有效期从新签发会话开始。 [OWASP 会话管理](https://cornucopia.owasp.org/taxonomy/asvs-5.0/07-session-management/03-session-timeout) · [NIST 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/aal/)

## r8 复扫与放行状态

Syft 同时保留锁文件登记和已安装 JavaScript 包。Grype 使用 2026-12-03 06:27 UTC 数据库复扫两套镜像，均报告 304 条高危、36 条严重。相较 r6，WhatsApp 桥接锁文件的 `ws` 高危匹配消失。Hermes 前端的 `pnpm-lock.yaml` 仍记录 `ws` 8.22.0。实际运行层的 npm 使用 tar 8.1.0，Studio 的生产 `ws` 为 8.23.0 及以上。 [Syft 组件识别](https://oss.anchore.com/docs/guides/sbom/catalogers/) · [ws 修复公告](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)

系统安装的 OpenSSL、libssl 3.5.9 仍被 Grype 匹配。除两项 QUIC 公告外，原始报告还覆盖 CMS、PEM、DANE 及 AEAD 路径。上游 3.5.10 在本维护系列提供补丁，Debian 13 当前提供 3.5.9。系统库仍需对照实际安装版本、公开 ABI、发行版测试及 curl、SSH、Python 消费方复测。 [OpenSSL 3.5.10 发行说明](https://openssl-library.org/news/openssl-3.5-notes/) · [Debian OpenSSL 跟踪](https://security-tracker.debian.org/tracker/source-package/openssl)

独立人员签核和交付环境的 ASVS 6.3.3 证明仍待取得。现有 Qt 客户端使用原有密码换 JWT 契约。r8 的隔离回滚、原始扫描、单项处置和实际客户端证据可供复核。设备和后续规格沿用总方案的放行顺序。

## r9 镜像复扫

两套镜像分别有 219 条 Trivy 高危、5 条严重和 304 条 Grype 高危、36 条严重原始匹配。Grype 的 OpenSSL、libssl 和 legacy provider 仍按 Debian Trixie 源记录各匹配 9 项。三个已安装包的版本均为 `3.5.10-0+deb13u1+quant1`。对应 9 个 CVE 均记载于已验证签名的 3.5.10 发行说明。通过实际成品的 ABI、TLS、CMS、Python 和 SSH 复验确认安装结果，原始报告保留。 [OpenSSL 3.5.10 发布说明](https://openssl-library.org/news/openssl-3.5-notes/) · [Debian OpenSSL 跟踪](https://security-tracker.debian.org/tracker/source-package/openssl)

| 其他组件 | r9 的适用性核对 |
| --- | --- |
| Expat 2.11.0 | CVE-2026-141595 与 CVE-2026-141596 的修复已上游合并，Debian 当前记录尚未发布修订。系统 Python 3.13 动态使用 `libexpat.so.1`。Hermes 自带 Python 3.14.10 仍嵌入 Expat，系统库升级后需另行更新该份运行时。两条补丁已进入系统包的隔离构建复验。 [DTD 属性修复](https://github.com/libexpat/libexpat/pull/1535) · [解析暂停修复](https://github.com/libexpat/libexpat/pull/1545) |
| Python 3.14.10 | CVE-2026-119170 仅适用于启用 FIPS 的 OpenSSL。实测 Hermes 自带 Python 的 FIPS 模式为 0。交付启用 FIPS 时须核验实际解释器和经过验证的 provider。 [CPython 安全公告](https://mail.python.org/archives/list/security-announce%40python.org/thread/PXVTTOBPUMFJSSUXN6XCS7FC5DZOSZXK/) |
| Cyrus SASL 与 Kerberos | `libdigestmd5` 和 GSSAPI 插件在 r9 文件系统中均无匹配，部署夹具也没有 Kerberos keytab 或票据配置。仍需核对交付环境的 GSS-API 接受端或额外安装的插件。 [Cyrus SASL 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-107161) · [Kerberos 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-107778) |
| glibc、libarchive 和 GCC | 分别跟踪 locale 环境传递、RAR5 解压和 C++ 标准库两项调用路径。Debian 将这些问题按当前稳定版的较低优先级跟踪。r9 的 Studio 源码未发现 RAR5 调用，Agent 镜像未安装 `bsdtar` 或 `bsdcpio` CLI，Node 仍实际链接 `libstdc++.so.6`。镜像及实际部署的可达性结论待独立签核。 [glibc 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-84243) · [libarchive 跟踪](https://security-tracker.debian.org/tracker/CVE-2026-14164) · [GCC 跟踪](https://security-tracker.debian.org/tracker/source-package/gcc-14) |

## r10 源码与运行时验证

Semgrep 1.188.0 对 119 个服务端、CLI 和构建目标运行 496 条规则，仍为上表所列的 38 条匹配，解析错误为零。npm tar 下载匹配位于 `scripts/container/refresh-hermes-runtime.py:78`，固定 Registry、包名、版本和摘要。对 340 个目标的凭据扫描报告零匹配，npm 审计报告 0 项。原始结果保留。

CPython 3.14.10 的候选使用已核对 SHA-256 并用官方签名身份通过 Sigstore 验证的发行源码，回移 `hashlib` 的上游修复，并动态链接已修补的系统 Expat。隔离原型通过 10 个 CPython 测试模块，共执行 1,588 项，跳过 74 项。实测动态加载 `libexpat.so.1`、OpenSSL 3.5.10 与 SQLite 3.54.1。原型证据和正式镜像验证分别保留。FIPS 证据与实际交付部署的独立复核仍待取得。 [CPython 3.14.10 源码发布](https://www.python.org/downloads/release/python-31410/) · [Python 签名核对](https://www.python.org/downloads/metadata/sigstore/) · [hashlib 上游回移](https://github.com/python/cpython/pull/160984)

扩展扫描将 GitHub Actions 纳入范围，识别出 7 处可变标签。已用上游相同主版本发行的官方完整提交 SHA 固定构建和镜像发布工作流，并在本机验证 YAML 和全部引用。 [GitHub Actions 安全使用参考](https://docs.github.com/en/actions/reference/security/secure-use#using-third-party-actions)

r11 源码复扫覆盖 127 个目标，保留已记录的 38 条匹配，工作流匹配和解析错误均为零。Hermes 的部署虚拟环境用内置 uv 对照冻结锁文件及已声明的 extras 离线核对 154 个已安装包。验证通过后由上游工具记录新解释器的选择，并用与容器相同的运行时目录复验依赖状态。

### r11 成品镜像报告

Syft 为 Agent 和 Studio 输出 SPDX 2.3 和 Syft JSON，分别包含 1,973 和 2,047 个镜像记录。两套 Trivy 报告均为 218 条高危和 5 条严重原始匹配，较 r9 少一条 `setuptools` 匹配。通过实际安装的 Expat `2.11.0-2+quant2` 和 CPython 3.14.10 回移源码核对后续 Expat 与 `hashlib` 修复。

Grype 基于这两份镜像 SBOM 分别记录 280 条高危、35 条严重匹配。r9 的扫描目标是镜像解包目录，还包含来自锁文件的声明。两轮镜像内 `pnpm-lock.yaml` 和 `uv.lock` 的 SHA-256 一致，声明性匹配继续沿用上文的适用性核对。Debian 源匹配保留，已按签名源码、实际版本和原生复验记录处置依据。 [Syft 目录与镜像识别范围](https://oss.anchore.com/docs/guides/sbom/catalogers/)

r12 复核确认，服务账号启动时无法读取构建生成的 `pm/lock.json`，导致虚拟环境漂移提示。已修正该包管理元数据的文件权限。实际网关账号通过冻结依赖检查及进程权限复验。上游仍提示 JS 工作区构建工具 pnpm 的状态，Spec 01 的预构建镜像和已验网关路径可以正常运行。Hermes 的前端构建与可选工作区能力在对应的产品运行时规格验收。

两套 r12 成品重建后再次生成 SPDX、Syft JSON，并运行 Trivy、Grype。每套镜像仍为 Trivy 高危 218、严重 5，Grype 高危 280、严重 35。按严重度、包名和公告编号对照 r11，两套镜像的高危、严重原始匹配均一致。独立复核需签核这些匹配的交付适用性，并核验实际部署的 TLS 和硬件多因素控制证据。
