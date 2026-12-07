# 发布整理记录

日期：2026-12-07

此目录是 GitHub 发布副本，原工作目录不作整体覆盖。

## 已整理

- 包含网页源码、Electron 入口、C# 启动器、图标/背景生成脚本、合成示例日志及测试。
- 构建脚本不再指定个人磁盘/用户目录；路径从仓库位置、环境变量或命令参数取得。
- 使用当前 Python 解释器执行子脚本，避免虚拟环境和系统 Python 混用。
- 固定 Pillow/Electron 版本，校验 Electron 官方 SHA256；使用独立暂存目录。
- 启动器按 payload hash 自动更换释放目录，不再复用写死的日期版本目录。
- 新增 GPLv3 全文、第三方说明、忽略规则、Windows GitHub Actions 构建流程。
- 重写说明文档以匹配当前行为；构建不需要用户私有日志或本机测试辅助脚本。
- 作者确认背景图为本人所有，发布副本保留原背景图，与原项目文件 SHA256 一致。
- Node 版旧测试两处断言与已通过的浏览器版本对齐；解码器未改动。
- 不包含 EXE、个人飞行日志、账号密钥、虚拟环境、下载缓存或临时浏览器配置。

## 本机验证结果

| 项目 | 结果 |
| --- | --- |
| UTF-8 / HTML 本地资源引用 / 绝对本机路径检查 | 通过 |
| 浏览器解码回环 `test/roundtrip.html` | 1460 通过，0 失败 |
| 浏览器频谱 `test/spectrum.html` | 12 通过，0 失败 |
| Node 回环 `test/roundtrip.js`（Electron Node 运行时执行） | 1453 通过，0 失败 |
| 新建 Python 虚拟环境安装 requirements | 成功 |
| 在包含空格的源码目录中调用构建脚本 | 成功，输出 Windows x64 单文件 EXE |
| 该 EXE 实际启动 | 成功，显示应用窗口 |

验证时通过 `--work-dir` / `--output-dir` 将产物写到发布目录以外，并复用了已校验
的 Electron 下载缓存。未在另一台电脑或 GitHub 托管 runner 上执行；首次 CI 的结果
以仓库 Actions 日志为准。未做数字签名，也不保证所有固件/第三方地图服务均可用。

## 上传提示

将本目录的**内容**放到仓库根目录，注意包含 `.github/`、`.gitignore` 和
`.gitattributes` 隐藏项。EXE 超过 GitHub 普通单文件限制，应放 Releases，不进源码提交。
保持 GPL 源码和 Electron/Chromium 许可证随发布可获取。
