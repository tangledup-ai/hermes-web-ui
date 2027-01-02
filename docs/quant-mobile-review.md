# Quant Studio 手机端调研记录

## 2027-01-01 决定沿用官方 App

现阶段使用 Ekko Studio 官方渠道发布的原版客户端连接 Quant Studio，暂停自研手机端、重打包和自建中继计划。保留 Quant Web、服务端及品牌资源。此决定未涉及购买服务、修改下载入口或部署。

- 已核对上游 Studio 0.8.51（3037a25）与 [Android v1.1.5](https://github.com/EKKOLearnAI/ekko-studio/releases/tag/v1.1.5)。未找到完整手机工程。配对、中继、上传、分享四个服务端路由文件与 Quant 当前分支一致，尚未实测官方客户端兼容性。
- 已完成 APK 静态分析、功能对照、十款 BOT 的交互原型与开发难度评估。原型只使用模拟数据。本机资料保存在 `/data/quant-mobile-research/`，包括 `Quant-Mobile-review.md`、`Quant-Mobile.html` 和 `Quant-Mobile.png`。
- 后续验收先测试官方 App 与 6.6.6.111 的局域网扫码、会话同步、断线重连和设备解绑。外网中继另行核实账号权限、费用及数据流向。发布前应将 Web 下载卡片中的第三方应用和购买服务明确标为 Ekko Studio。

## 2026-12-31 初次调研

暂停迁移。已保留 Quant Web 端设备互联代码，尚未生成 Quant 手机安装包。下载卡片和购买入口仍指向第三方，不能作为自有 App 对外发布。

## 已核实的范围

- [上游主分支快照](https://github.com/EKKOLearnAI/ekko-studio/tree/47003a3c8b48e05314b6a62fe9ef43cccee2f298) 和 [v1.1.4](https://github.com/EKKOLearnAI/ekko-studio/tree/95e0194390967362f81160bf1d6f236630676dcc) 均未找到 Android、iOS 或 uni-app 客户端工程。仓库提供 Web 端配对及服务端接口。
- [发布说明](https://github.com/EKKOLearnAI/ekko-studio/releases/tag/v1.1.4) 将标签描述为存放 Android APK 的技术锚点。包名 com.ekkostudio.ai，版本代码 186。APK 中有 uni-app 资源，检查到的 MIT 声明涉及 xterm.js、noble-ciphers 等依赖。
- [许可范围](https://github.com/EKKOLearnAI/ekko-studio/blob/v1.1.4/README.md#license) 提及仓库发布产物，[MIT 正文](https://github.com/EKKOLearnAI/ekko-studio/blob/v1.1.4/LICENSE) 要求保留版权及许可声明。公开下载本身不能证明整个移动客户端适用 MIT。Android APK 的适用范围和 iOS 源码授权仍待核实。

## 如需恢复源码迁移

取得对应版本的可构建源码及许可依据，核对第三方组件、素材、签名与云服务条款。再按局域网配对、云连接、会话共享、语音、文件、终端和通知建立功能对照，验证后替换品牌、包名和分发渠道。
