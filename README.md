# INAV Blackbox Reader

**by flight24** · 现代化、易上手的 INAV 黑匣子日志分析工具

![App icon](assets/app-icon.png)

## 中文

用清晰现代的界面，轻松读懂 INAV 飞行日志。打开日志即可查看平滑曲线、实时字段、
GPS 轨迹、飞机姿态与摇杆；Gyro 频谱和同步视频也能在同一工作区快速查看。
常用视图开箱即用，缩放、播放和导出操作简单直观，让日志分析更顺手。
所有日志都在本机处理，无需上传。支持 CSV/GPX 导出，并提供 Windows x64 免安装版。

解码逻辑基于 iNavFlight/blackbox-tools v9.0.0。项目以 GPL-3.0 授权。

<img width="1919" height="1010" alt="image" src="https://github.com/user-attachments/assets/31dded3b-295a-4c40-9965-d3150b3a38c7" />

## 直接运行网页版

克隆/下载整个仓库后，用近期版本 Chrome、Edge 或 Firefox 打开根目录 `index.html`。
不要只下载 HTML，`assets/`、`css/`、`js/` 需要保留相对目录结构。
不需要 Node.js、Python 或后端服务。也可以将这些静态文件部署至 GitHub Pages。

日志解码、曲线和频谱可离线使用；在线卫星地图/地名标签需要网络。
地图服务会收到当前区域的瓦片请求，不上传日志内容。公共服务不保证持续可用，
服务及影像授权条件见 [第三方说明](THIRD_PARTY_NOTICES.md)。

## 功能与默认行为

- 现代化的中英文界面；速度单位 m/s、km/h、mph。
- 默认图表：Gyro、PID P/I/D、电机输出、电压/电流、高度/速度。
  AirSpeed 与 BaroAlt 共用一图，BaroAlt 显示 m。
- 每张图的 Y 轴按当前日志整段数据计算；播放、暂停、缩放和平移不改变量程。
- 时间缩放支持 5s、10s 等档位，播放自动跟随，默认开启曲线平滑。
- 姿态和摇杆默认开启。电机圆盘彩色扇区反映 motor 输出比例；
  有匹配的独立 RPM 字段时才使用 RPM（不要将输出百分比理解为实测转速）。
- 地图默认关闭。在线影像 + 地名标签，北向上，飞机指向后续有效轨迹点。
- 频谱默认关闭，在图表右下角半透明叠加；只分析 Gyro Roll/Pitch/Yaw。
  使用整段日志、去均值、Hann 窗、FFT、多段功率平均；横轴固定 0–150Hz。
  高于日志 Nyquist 频率的区域没有可用数据，不人为生成高频内容。
  滤波器菜单仅控制日志记录的滤波参数标记，不会对信号重新滤波。

## 从源码构建免安装 EXE（Windows x64）

### 环境

- Windows 10/11 64 位。
- Python **3.11 或更新版本**，建议 3.12。
- .NET Framework 4.x 的 C# 编译器 `csc.exe`，脚本通过 `WINDIR` 自动查找；
  如果系统缺少编译器，请安装 .NET Framework Developer Pack，或用 `--csc` 指定路径。
  只有现代 .NET SDK 的 `csc.dll` 不能代替此启动器使用的 Framework 编译器。
- 首次构建需要联网下载 Electron，体积约 150MB。无需 Node/npm。

在仓库根目录运行（PowerShell）：

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r desktop/requirements.txt
.\.venv\Scripts\python.exe desktop/build.py
```

输出：`dist/INAV-Blackbox-Reader-Portable-x64.exe` 及 `.sha256`。
缓存/临时目录默认 `.build/`；路径均相对源码定位，支持含空格的目录。
修改源码后重新运行构建命令。每个 payload 使用独立解压目录，避免加载旧版资源。

可选参数：

```powershell
.\.venv\Scripts\python.exe desktop/build.py --help
# --work-dir DIR：更改构建目录
# --output-dir DIR：更改输出目录
# --csc PATH：指定 .NET Framework csc.exe
# --electron-cache DIR：复用下载目录（必须同时含 Electron ZIP 和 SHASUMS256.txt）
```

Electron 版本固定在 `desktop/build.py` 中；下载后校验官方 SHA256。
图标由 `desktop/make_icon.py` 生成。依赖固定在 `desktop/requirements.txt`。
构建目录每次全新暂存，不会将旧文件混入。输出没有代码签名，Windows 可能显示未知发布者。

### 桌面版运行

双击 EXE，首次自动释放到 `%LOCALAPPDATA%/INAVBlackboxReader/portable-<payload hash>/`，
无需管理员权限。配置保存在 Electron 的用户配置目录中。
运行时不依赖系统浏览器、Node 或 Python；启动器需要系统 .NET Framework 4.x。
关闭后可删除 EXE 与对应释放目录。内置浏览器及第三方许可证随 EXE 一起分发。

## 修改与测试

| 路径 | 用途 |
| --- | --- |
| `index.html` / `css/style.css` | 页面结构、样式、品牌标识 |
| `js/decoder.js` / `fielddefs.js` | 解码器、INAV 字段常量 |
| `js/viewer.js` / `graph.js` | 交互、叠加层、曲线绘制 |
| `js/spectrum.js` / `i18n.js` | 频谱、双语文案 |
| `desktop/` | Electron 入口、图标生成、单文件打包启动器 |
| `test/` | 合成日志、回环/频谱测试 |

浏览器直接打开 `test/roundtrip.html`（解码回环）和 `test/spectrum.html`（频谱）。
`test/DEMO_LOG.TXT` 是人工生成的示例，不包含个人航迹。
可选 Node.js 测试：`node test/roundtrip.js`。
修改 JS/CSS 后硬刷新或更新 HTML 的缓存版本参数。

自动检查源码 UTF-8、静态资源引用和本机路径泄漏：

```powershell
py -3 scripts/check_repo.py
```

## 发布与许可证

保留 `LICENSE`、源文件归属声明及 `THIRD_PARTY_NOTICES.md`。
发布桌面二进制时，同时提供对应版本的完整源码（例如同一 Release 的源码标签）。
保留 Electron/Chromium 随包许可证。此工具与 INAV/Betaflight 官方无隶属关系。

---

## English

**by flight24** · A modern, approachable INAV blackbox log analysis tool

INAV Blackbox Reader makes flight-log analysis easier with a clear, modern interface.
Open a log to explore smooth graphs, live field values, GPS tracks, craft attitude and
stick overlays. View Gyro spectra and synchronized video in the same workspace, with
intuitive playback, zoom and export controls. Logs are processed locally and never
uploaded. CSV/GPX export and a portable Windows x64 build are available.

Decoder logic is based on iNavFlight/blackbox-tools v9.0.0. Licensed under GPL-3.0.

<img width="1919" height="1010" alt="image" src="https://github.com/user-attachments/assets/ef776e0c-0d79-41be-943b-a541d23bb5c6" />

### Run the web app

Clone or download the complete repository, then open the root `index.html` in a recent
version of Chrome, Edge or Firefox. Keep the `assets/`, `css/` and `js/` directories next
to it; opening only the HTML file is not sufficient. No Node.js, Python or backend is
needed. The static files can also be hosted on GitHub Pages.

Log decoding, graphs and spectrum analysis work offline. Online satellite imagery and
place labels require a network connection. The map provider receives requests for the
visible map tiles, not the log contents. Public map-service availability is not
guaranteed. See [third-party notices](THIRD_PARTY_NOTICES.md) for service and imagery terms.

### Features and defaults

- Modern Chinese and English interface; speed units: m/s, km/h and mph.
- Default graphs: Gyro, PID P/I/D, motor output, voltage/current and altitude/speed.
  AirSpeed and BaroAlt share a graph; BaroAlt is displayed in meters.
- Each graph's Y range is calculated from the full current log and stays fixed during
  playback, pause, zoom and pan.
- Time zoom presets include 5s and 10s. Playback follows the cursor; graph smoothing is
  enabled by default.
- Craft attitude and sticks are enabled by default. Colored motor-disk sectors represent
  motor output; RPM is used only when a matching independent RPM field exists. Output
  percentage should not be interpreted as measured RPM.
- The map is off by default. It uses online imagery and place labels, remains north-up,
  and points the aircraft marker toward the next valid track point.
- Spectrum is off by default and appears as a translucent lower-right overlay. It analyzes
  Gyro Roll/Pitch/Yaw over the full log, with mean removal, a Hann window, FFT and Welch
  averaging on a fixed 0-150 Hz axis. Frequencies above the log's Nyquist limit have no
  data; no high-frequency content is fabricated. The filter menu controls recorded filter
  markers only; it does not re-filter the signal.

### Build the portable Windows x64 EXE

Requirements:

- 64-bit Windows 10/11.
- Python 3.11 or newer (3.12 recommended).
- The .NET Framework 4.x C# compiler, `csc.exe`. The build script locates it using
  `WINDIR`. Install the .NET Framework Developer Pack if it is missing, or pass `--csc`.
  The modern .NET SDK's `csc.dll` is not a substitute for this Framework compiler.
- Internet access on the first build to download Electron (about 150 MB). Node/npm are
  not required.

From the repository root in PowerShell:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r desktop/requirements.txt
.\.venv\Scripts\python.exe desktop/build.py
```

The build writes `dist/INAV-Blackbox-Reader-Portable-x64.exe` and its `.sha256` file.
The default cache/staging directory is `.build/`. Paths are repository-relative and
support spaces. Rerun the command after changing source; each payload gets a unique
extraction directory so stale resources are not reused.

Optional arguments:

```powershell
.\.venv\Scripts\python.exe desktop/build.py --help
# --work-dir DIR: choose a build/cache directory
# --output-dir DIR: choose the output directory
# --csc PATH: specify .NET Framework csc.exe
# --electron-cache DIR: reuse a directory containing the Electron ZIP and SHASUMS256.txt
```

The Electron version is pinned in `desktop/build.py` and verified against its official
SHA256 checksum. The icon is generated by `desktop/make_icon.py`; Python dependencies are
pinned in `desktop/requirements.txt`. Staging is recreated for every build. The EXE is
not code-signed, so Windows may show an unknown-publisher warning.

#### Run the desktop build

Double-click the EXE. On first launch it extracts to
`%LOCALAPPDATA%/INAVBlackboxReader/portable-<payload hash>/`; no administrator rights are
needed. Settings are stored in Electron's user-data directory. At runtime it does not
require a system browser, Node or Python; the launcher requires .NET Framework 4.x.
After closing the app, remove the EXE and its extracted directory to uninstall. Electron
and third-party license files are included in the runtime.

### Development and tests

| Path | Purpose |
| --- | --- |
| `index.html` / `css/style.css` | Page structure, styling and branding |
| `js/decoder.js` / `fielddefs.js` | Decoder and INAV field constants |
| `js/viewer.js` / `graph.js` | Interactions, overlays and graph rendering |
| `js/spectrum.js` / `i18n.js` | Spectrum analysis and bilingual strings |
| `desktop/` | Electron entry point, icon generation and portable packager |
| `test/` | Synthetic log, decoder roundtrip and spectrum tests |

Open `test/roundtrip.html` for decoder roundtrip tests and `test/spectrum.html` for
spectrum tests. `test/DEMO_LOG.TXT` is synthetic and contains no personal flight track.
Optional Node.js test: `node test/roundtrip.js`. Hard-refresh the browser or update the
HTML cache-version query after changing JS/CSS.

Check UTF-8, relative HTML assets and accidental local paths with:

```powershell
py -3 scripts/check_repo.py
```

### Release and license

Keep `LICENSE`, source attribution comments and `THIRD_PARTY_NOTICES.md`. When publishing
a desktop binary, provide the corresponding complete source version (for example, a
source tag in the same Release). Retain Electron/Chromium license files with the runtime.
This project is independent and is not affiliated with INAV or Betaflight.
