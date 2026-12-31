# Quant Studio 手机端调研记录

2026-12-31 暂停迁移。已保留 Quant Web 端设备互联代码，尚未生成 Quant 手机安装包。下载卡片和购买入口仍指向第三方，不能作为自有 App 对外发布。

## 已核实的范围

- [上游主分支快照](https://github.com/EKKOLearnAI/ekko-studio/tree/47003a3c8b48e05314b6a62fe9ef43cccee2f298) 和 [v1.1.4](https://github.com/EKKOLearnAI/ekko-studio/tree/95e0194390967362f81160bf1d6f236630676dcc) 均未找到 Android、iOS 或 uni-app 客户端工程。仓库提供 Web 端配对及服务端接口。
- [发布说明](https://github.com/EKKOLearnAI/ekko-studio/releases/tag/v1.1.4) 将标签描述为存放 Android APK 的技术锚点。包名 com.ekkostudio.ai，版本代码 186。APK 中有 uni-app 资源，检查到的 MIT 声明涉及 xterm.js、noble-ciphers 等依赖。
- [许可范围](https://github.com/EKKOLearnAI/ekko-studio/blob/v1.1.4/README.md#license) 提及仓库发布产物，[MIT 正文](https://github.com/EKKOLearnAI/ekko-studio/blob/v1.1.4/LICENSE) 要求保留版权及许可声明。公开下载本身不能证明整个移动客户端适用 MIT。Android APK 的适用范围和 iOS 源码授权仍待核实。

## 恢复条件

取得对应版本的可构建源码及许可依据，核对第三方组件、素材、签名与云服务条款。再按局域网配对、云连接、会话共享、语音、文件、终端和通知建立功能对照，验证后替换品牌、包名和分发渠道。
