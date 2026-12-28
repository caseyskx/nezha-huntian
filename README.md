# 混天 · 哪吒监控前台主题

深色毛玻璃风格的 [哪吒监控](https://nezha.wiki/) 用户前台。原生 JS，没有构建步骤。

- 实时总览、服务器详情、服务监控、线路延迟、周期流量
- 卡片、紧凑、列表三种视图，`Ctrl K` 快速搜索
- 四种背景，可换成自己的图片，可调玻璃效果

配套后台主题：[nezha-huntian-admin](https://github.com/caseyskx/nezha-huntian-admin)

## 安装

需要面板有「系统设置 → 前端管理」。

1. 打开「前端管理」，类型选「用户前端」。
2. 仓库地址填 `https://github.com/caseyskx/nezha-huntian`，点「读取发布版本」。
3. 安装最新版本，然后启用。

内置的官方前端始终保留，可以随时切回。

## 自定义

在后台「自定义代码」里可用这些变量：`CustomLogo`、`CustomDesc`、`CustomLinks`、`CustomBackgroundImage`、`CustomMobileBackgroundImage`。

服务器地区识别错误时，在它的「公开备注」JSON 里加 `"countryCode": "CN"`。

历史曲线需要面板开启 TSDB。

## 本地预览

```
node tools/mock-panel.mjs 8790
```

使用演示数据，不连接真实面板。

## 许可

代码使用 MIT 许可。字体 Barlow 使用 SIL OFL 1.1，见 `dist/assets/barlow-OFL.txt`。
