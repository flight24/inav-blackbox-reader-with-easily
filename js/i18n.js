/*
 * 国际化（i18n）与用户设置
 *
 * - 语言：zh（简体中文）/ en（English）
 * - 速度单位：ms（m/s）/ kmh（km/h）/ mph（mph）
 *
 * 说明：专有名词（INAV、PID、GPS、RC、CSV、GPX、Looptime、Lograte 等）
 * 在两种语言下都保留英文原文。
 */
(function (global) {
    "use strict";

    var STORAGE_LANG = "inavbb.lang";
    var STORAGE_SPEED = "inavbb.speedUnit";

    // ---------- 字典 ----------
    var DICT = {
        zh: {
            // 通用
            "app.title": "INAV Blackbox Explorer | INAV 黑匣子日志分析工具",
            "app.subtitle": "INAV 黑匣子飞行日志分析工具",
            "common.ok": "确定",
            "common.cancel": "取消",
            "common.apply": "应用",
            "common.close": "关闭",
            "common.language": "语言",
            "common.speedUnit": "速度单位",
            "common.settings": "设置",
            "common.tooltip.settings": "语言与速度单位设置",

            // 欢迎页
            "welcome.desc1": "本工具用于查看和分析 INAV 固件黑匣子功能记录的飞行日志（.TXT / .BBL / .BFL / .LOG）。",
            "welcome.desc2": "解码方法移植自官方 iNavFlight/blackbox-tools v9.0.0（blackbox_decode）。",
            "welcome.open": "打开日志/视频",
            "welcome.dropHint": "也可以把日志文件直接拖放到本窗口",
            "welcome.panel1.title": "黑匣子简介",
            "welcome.panel1.p1": "黑匣子功能内置于 INAV 固件，支持在大多数现代飞控（Matek、SpeedyBee、HAKRC 等 F4/F7/H7 飞控）上使用，用于记录飞行过程中的传感器与导航数据。",
            "welcome.panel1.p2": "要了解如何开启黑匣子记录，请阅读 INAV 黑匣子文档。",
            "welcome.panel1.p3": "本阅读器的解码逻辑参考官方 blackbox-tools 文档。",
            "welcome.panel2.title": "调参入门",
            "welcome.panel2.p1": "黑匣子可以直观展示飞行的各项性能数据，帮助你调整 PID、滤波等参数，分析 GPS 导航与返航行为。",
            "welcome.panel2.p2": "一些参考资源：",
            "welcome.panel2.li1": "INAV PID 调参文档",
            "welcome.panel2.li2": "Blackbox 使用说明",
            "welcome.panel2.li3": "Blackbox 日志分析求助帖（RCGroups）",
            "welcome.panel3.title": "其他工具",
            "welcome.panel3.p1": "如果需要用 Matlab 等数学软件分析日志，可以使用官方的 blackbox_decode 命令行工具把日志转换为 CSV 文件。",
            "welcome.panel3.p2": "本阅读器也可直接导出 CSV（主帧+慢速帧合并，官方格式）与 GPX（GPS 轨迹，可用 Google Earth 打开）。",
            "welcome.panel4.title": "版本",
            "welcome.panel4.decodeRef": "解码方法参考：",
            "welcome.panel4.styleRef": "界面样式参考：",

            // 导航栏
            "nav.newWindow": "新建窗口",
            "nav.newWindow.tip": "在新窗口打开日志查看器",
            "nav.exportCsv": "导出 CSV...",
            "nav.exportCsv.tip": "把当前图表数据导出为 CSV 文件（官方 blackbox_decode 格式）",
            "nav.exportGpx": "导出 GPX...",
            "nav.exportGpx.tip": "把飞行轨迹导出为 GPX 文件",
            "nav.open": "打开日志/视频",
            "nav.open.tip": "打开另一个日志或视频文件",
            "nav.help": "显示快捷键帮助",

            // 顶部控制条
            "ctrl.view": "视图",
            "ctrl.overlay": "叠加",
            "ctrl.playback": "播放",
            "ctrl.speed": "速度",
            "ctrl.zoom": "缩放",
            "ctrl.time": "时间",
            "ctrl.sync": "日志同步",

            "btn.header": "日志头",
            "btn.header.tip": "查看日志头 (H)",
            "btn.table": "数值表",
            "btn.table.tip": "显示/隐藏数值表 (T)",
            "btn.video": "视频",
            "btn.video.tip": "显示/隐藏视频",
            "btn.craft": "姿态",
            "btn.craft.tip": "显示/隐藏飞机姿态",
            "btn.sticks": "摇杆",
            "btn.sticks.tip": "显示/隐藏摇杆",
            "btn.map": "地图",
            "btn.map.tip": "显示/隐藏 GPS 地图",
            "btn.videoStart": "视频首",
            "btn.videoStart.tip": "跳到视频开头",
            "btn.videoEnd": "视频尾",
            "btn.videoEnd.tip": "跳到视频结尾",
            "btn.jumpStart.tip": "跳到日志开头",
            "btn.stepBack.tip": "后退一帧",
            "btn.playPause.tip": "播放/暂停 (空格)",
            "btn.stepForward.tip": "前进一帧",
            "btn.jumpEnd.tip": "跳到日志结尾",
            "btn.zoomDefault": "缩放",
            "btn.syncBack.tip": "日志向前移动 1 秒",
            "btn.syncForward.tip": "日志向后移动 1 秒",
            "btn.syncHere": "日志起点对齐",
            "btn.syncHere.tip": "把日志起点对齐到当前视频帧",
            "input.time.placeholder": "mm:ss",
            "input.time.tip": "输入时间后回车跳转",
            "input.videoOffset.tip": "视频相对日志的时间偏移（秒）",

            // 图例 / 数值表
            "legend.title": "图例",
            "legend.pen.tip": "点击显示/隐藏曲线",
            "btn.smoothing": "平滑 On/Off",
            "btn.grid": "网格 On/Off",
            "btn.fit": "适应屏幕 (F)",
            "btn.graphSetup": "图表设置",
            "btn.graphSetup.tip": "配置图表与曲线",
            "table.fieldValues": "字段值",
            "table.stats": "统计",
            "table.raw": "原始值",
            "table.decoded": "解码值",
            "table.min": "最小值",
            "table.max": "最大值",
            "table.mean": "平均值",
            "stats.caption": "本日志各字段的最小值/最大值/平均值",
            "stats.gforce": "G 力",
            "seekbar.field.tip": "底部进度条显示的字段",

            // 状态栏
            "status.frames": "帧",
            "status.actualLograte": "实际帧率",
            "status.mode": "模式",
            "status.clearAll": "清除全部",

            // 对话框
            "dlg.header.title": "日志头",
            "dlg.graphSetup.title": "配置图表",
            "dlg.graphSetup.addGraph": "添加图",
            "dlg.graphSetup.removeAll": "移除所有图",
            "dlg.header.logSegments": "日志段数",
            "dlg.header.mainFields": "主帧字段定义 (I/P)",
            "dlg.header.colField": "字段",
            "btn.deleteGraph": "删除图",
            "btn.removePen": "移除曲线",
            "btn.addPen": "+ 添加曲线",
            "graph.color": "颜色",
            "graph.newTitle": "新图",
            "graph.defaultTitle": "图",
            "source.main": "主帧字段",
            "source.gps": "GPS 字段",
            "source.slow": "慢速字段",

            // 图表标题
            "graph.rc": "RC 指令",
            "graph.gyro": "陀螺仪",
            "graph.pidP": "PID P",
            "graph.pidI": "PID I",
            "graph.pidD": "PID D",
            "graph.motor": "电机输出",
            "graph.vbat": "电压/电流",
            "graph.gps": "GPS (altitude/speed)",
            "graph.baro": "气压计高度 (BaroAlt, m)",
            "graph.altSpeed": "高度/速度",
            "btn.spectrum": "频谱",
            "spectrum.field": "分析字段",
            "spectrum.all": "全部字段（归一化叠加）",
            "spectrum.filters.all": "显示全部滤波器",
            "spectrum.filters.gyro": "只显示 Gyro 滤波",
            "spectrum.filters.dterm": "只显示 D-Term 滤波",
            "spectrum.filters.yaw": "只显示 Yaw 滤波",
            "spectrum.filters.none": "隐藏全部滤波器",
            "spectrum.filters.auto": "自动",
            "spectrum.fields": "个有效字段",
            "spectrum.window": "当前时间窗口 · 相对峰值 dB",
            "spectrum.peak": "峰值",
            "spectrum.noData": "有效连续样本不足，无法分析频谱",
            "spectrum.noGyro": "当前日志没有 Gyro 字段",
            "spectrum.disabled": "关闭",
            "spectrum.unavailable": "无可用频谱数据",
            "spectrum.noFilters": "日志未记录此类滤波频率",

            // 摇杆
            "stick.yaw": "偏航",
            "stick.throttle": "油门",
            "stick.roll": "横滚",
            "stick.pitch": "俯仰",

            // 地图
            "map.noGpsCoord": "此日志没有 GPS 坐标数据",
            "map.noValidPoints": "没有有效的 GPS 定位点",
            "map.home": "起飞点",
            "map.lat": "纬度",
            "map.lon": "经度",
            "map.waypoints": "航点",
            "map.range": "范围",
            "map.dropped": "已滤除 {n} 个异常点",
            "map.zoomHint": "滚轮缩放 · 拖动平移 · 双击复位",

            // 提示 / 错误
            "load.decoding": "正在解码日志 {name} ...",
            "load.decodeFailed": "解码失败：{msg}",
            "load.readFailed": "读取文件失败",
            "load.noData": "日志中没有数据",
            "export.noGps": "此日志没有 GPS 数据，无法导出 GPX",
            "export.noValidGps": "此日志没有有效的 GPS 定位点，无法导出 GPX",

            // 快捷键帮助
            "help.title": "快捷键",
            "help.playPause": "空格    播放/暂停",
            "help.frame": "← / →    后退/前进一帧",
            "help.header": "H      日志头",
            "help.table": "T      数值表",
            "help.video": "V      视频叠加",
            "help.fit": "F      适应屏幕",
            "help.bookmark": "1-9    设置/跳转书签（右键清除单个）",
            "help.mouse": "鼠标：单击设置光标；滚轮缩放；拖动浏览",
            "help.drop": "拖放日志文件到窗口即可打开",
            "menu.fitScreen": "适应屏幕",

            // 设置对话框
            "settings.language": "界面语言",
            "settings.language.zh": "简体中文",
            "settings.language.en": "English",
            "settings.speedUnit": "速度单位",
            "settings.speedUnit.ms": "米/秒 (m/s)",
            "settings.speedUnit.kmh": "公里/小时 (km/h)",
            "settings.speedUnit.mph": "英里/小时 (mph)",
            "settings.hint": "设置会保存在本机，下次打开自动生效。"
        },

        en: {
            "app.title": "INAV Blackbox Explorer | INAV flight log analyzer",
            "app.subtitle": "INAV flight log analyzer",
            "common.ok": "OK",
            "common.cancel": "Cancel",
            "common.apply": "Apply",
            "common.close": "Close",
            "common.language": "Language",
            "common.speedUnit": "Speed unit",
            "common.settings": "Settings",
            "common.tooltip.settings": "Language and speed unit",

            "welcome.desc1": "View and analyze flight logs recorded by the INAV blackbox feature (.TXT / .BBL / .BFL / .LOG).",
            "welcome.desc2": "The decoder is ported from the official iNavFlight/blackbox-tools v9.0.0 (blackbox_decode).",
            "welcome.open": "Open log / video",
            "welcome.dropHint": "You can also drag and drop a log file onto this window",
            "welcome.panel1.title": "About the blackbox",
            "welcome.panel1.p1": "Blackbox logging is built into INAV firmware and works on most modern flight controllers (Matek, SpeedyBee, HAKRC and other F4/F7/H7 boards), recording sensor and navigation data during flight.",
            "welcome.panel1.p2": "See the INAV blackbox documentation for how to enable logging.",
            "welcome.panel1.p3": "The decoding logic follows the official blackbox-tools documentation.",
            "welcome.panel2.title": "Getting started with tuning",
            "welcome.panel2.p1": "Blackbox logs visualize flight performance and help you tune PID, filters, and analyze GPS navigation and return-to-home behavior.",
            "welcome.panel2.p2": "Reference resources:",
            "welcome.panel2.li1": "INAV PID tuning guide",
            "welcome.panel2.li2": "Blackbox usage notes",
            "welcome.panel2.li3": "Blackbox log analysis thread (RCGroups)",
            "welcome.panel3.title": "Other tools",
            "welcome.panel3.p1": "To analyze logs in Matlab or similar tools, use the official blackbox_decode command line tool to convert them to CSV.",
            "welcome.panel3.p2": "This viewer can also export CSV (main + slow frames merged, official format) and GPX (GPS track, opens in Google Earth).",
            "welcome.panel4.title": "Version",
            "welcome.panel4.decodeRef": "Decoder reference:",
            "welcome.panel4.styleRef": "UI style reference:",

            "nav.newWindow": "New window",
            "nav.newWindow.tip": "Open the viewer in a new window",
            "nav.exportCsv": "Export CSV...",
            "nav.exportCsv.tip": "Export the current chart data as CSV (official blackbox_decode format)",
            "nav.exportGpx": "Export GPX...",
            "nav.exportGpx.tip": "Export the flight track as GPX",
            "nav.open": "Open log / video",
            "nav.open.tip": "Open another log or video file",
            "nav.help": "Show keyboard shortcuts",

            "ctrl.view": "VIEW",
            "ctrl.overlay": "OVERLAY",
            "ctrl.playback": "PLAYBACK",
            "ctrl.speed": "SPEED",
            "ctrl.zoom": "ZOOM",
            "ctrl.time": "TIME",
            "ctrl.sync": "SYNC",

            "btn.header": "Header",
            "btn.header.tip": "Show the log header (H)",
            "btn.table": "Values",
            "btn.table.tip": "Show/hide the values table (T)",
            "btn.video": "Video",
            "btn.video.tip": "Show/hide video",
            "btn.craft": "Attitude",
            "btn.craft.tip": "Show/hide craft attitude",
            "btn.sticks": "Sticks",
            "btn.sticks.tip": "Show/hide stick positions",
            "btn.map": "Map",
            "btn.map.tip": "Show/hide the GPS map",
            "btn.videoStart": "Video start",
            "btn.videoStart.tip": "Jump to the start of the video",
            "btn.videoEnd": "Video end",
            "btn.videoEnd.tip": "Jump to the end of the video",
            "btn.jumpStart.tip": "Jump to the start of the log",
            "btn.stepBack.tip": "Step back one frame",
            "btn.playPause.tip": "Play/pause (Space)",
            "btn.stepForward.tip": "Step forward one frame",
            "btn.jumpEnd.tip": "Jump to the end of the log",
            "btn.zoomDefault": "Zoom",
            "btn.syncBack.tip": "Move the log 1 second earlier",
            "btn.syncForward.tip": "Move the log 1 second later",
            "btn.syncHere": "Align log start",
            "btn.syncHere.tip": "Align the log start to the current video frame",
            "input.time.placeholder": "mm:ss",
            "input.time.tip": "Type a time and press Enter to jump",
            "input.videoOffset.tip": "Video offset relative to the log (seconds)",

            "legend.title": "Legend",
            "legend.pen.tip": "Click to show/hide this curve",
            "btn.smoothing": "Smoothing On/Off",
            "btn.grid": "Grid On/Off",
            "btn.fit": "Fit to screen (F)",
            "btn.graphSetup": "Chart setup",
            "btn.graphSetup.tip": "Configure charts and curves",
            "table.fieldValues": "Field values",
            "table.stats": "Statistics",
            "table.raw": "Raw",
            "table.decoded": "Decoded",
            "table.min": "Min",
            "table.max": "Max",
            "table.mean": "Mean",
            "stats.caption": "Min / max / mean of each field in this log",
            "stats.gforce": "G-force",
            "seekbar.field.tip": "Field shown in the seekbar below",

            "status.frames": "frames",
            "status.actualLograte": "Actual rate",
            "status.mode": "Mode",
            "status.clearAll": "Clear all",

            "dlg.header.title": "Log header",
            "dlg.graphSetup.title": "Configure charts",
            "dlg.graphSetup.addGraph": "Add chart",
            "dlg.graphSetup.removeAll": "Remove all charts",
            "dlg.header.logSegments": "Log segments",
            "dlg.header.mainFields": "Main frame fields (I/P)",
            "dlg.header.colField": "Field",
            "btn.deleteGraph": "Delete chart",
            "btn.removePen": "Remove curve",
            "btn.addPen": "+ Add curve",
            "graph.color": "Color",
            "graph.newTitle": "New chart",
            "graph.defaultTitle": "Chart",
            "source.main": "Main fields",
            "source.gps": "GPS fields",
            "source.slow": "Slow fields",

            "graph.rc": "RC command",
            "graph.gyro": "Gyro",
            "graph.pidP": "PID P",
            "graph.pidI": "PID I",
            "graph.pidD": "PID D",
            "graph.motor": "Motor output",
            "graph.vbat": "Voltage / current",
            "graph.gps": "GPS (altitude/speed)",
            "graph.baro": "Barometer altitude (BaroAlt, m)",
            "graph.altSpeed": "Altitude/Speed",
            "btn.spectrum": "Spectrum",
            "spectrum.field": "Field",
            "spectrum.all": "All fields (normalized overlay)",
            "spectrum.filters.all": "Show all filters",
            "spectrum.filters.gyro": "Gyro filters only",
            "spectrum.filters.dterm": "D-Term filters only",
            "spectrum.filters.yaw": "Yaw filters only",
            "spectrum.filters.none": "Hide all filters",
            "spectrum.filters.auto": "Auto",
            "spectrum.fields": "valid fields",
            "spectrum.window": "Visible time window · dB relative to peak",
            "spectrum.peak": "Peak",
            "spectrum.noData": "Not enough continuous valid samples for spectrum analysis",
            "spectrum.noGyro": "No Gyro fields in this log",
            "spectrum.disabled": "disabled",
            "spectrum.unavailable": "No spectrum data",
            "spectrum.noFilters": "No filter frequencies recorded for this category",

            "stick.yaw": "Yaw",
            "stick.throttle": "Throttle",
            "stick.roll": "Roll",
            "stick.pitch": "Pitch",

            "map.noGpsCoord": "This log has no GPS coordinate data",
            "map.noValidPoints": "No valid GPS positions",
            "map.home": "Home",
            "map.lat": "Lat",
            "map.lon": "Lon",
            "map.waypoints": "Points",
            "map.range": "Range",
            "map.dropped": "filtered {n} bad points",
            "map.zoomHint": "Wheel: zoom · Drag: pan · Double-click: reset",

            "load.decoding": "Decoding {name} ...",
            "load.decodeFailed": "Decoding failed: {msg}",
            "load.readFailed": "Failed to read the file",
            "load.noData": "The log contains no data",
            "export.noGps": "This log has no GPS data, cannot export GPX",
            "export.noValidGps": "This log has no valid GPS positions, cannot export GPX",

            "help.title": "Keyboard shortcuts",
            "help.playPause": "Space      Play/pause",
            "help.frame": "← / →      Step back / forward one frame",
            "help.header": "H          Log header",
            "help.table": "T          Values table",
            "help.video": "V          Video overlay",
            "help.fit": "F          Fit to screen",
            "help.bookmark": "1-9        Set/jump bookmark (right-click clears one)",
            "help.mouse": "Mouse: click sets the cursor; wheel zooms; drag pans",
            "help.drop": "Drop a log file anywhere in the window to open it",
            "menu.fitScreen": "Fit to screen",

            "settings.language": "Interface language",
            "settings.language.zh": "简体中文",
            "settings.language.en": "English",
            "settings.speedUnit": "Speed unit",
            "settings.speedUnit.ms": "Meters/second (m/s)",
            "settings.speedUnit.kmh": "Kilometers/hour (km/h)",
            "settings.speedUnit.mph": "Miles/hour (mph)",
            "settings.hint": "Settings are stored locally and restored next time."
        }
    };

    // ---------- 状态 ----------
    var state = {
        lang: "zh",
        speedUnit: "ms"
    };

    function readStorage(key, fallback) {
        try {
            var v = global.localStorage ? global.localStorage.getItem(key) : null;
            return v || fallback;
        } catch (e) {
            return fallback;
        }
    }

    function writeStorage(key, value) {
        try {
            if (global.localStorage) global.localStorage.setItem(key, value);
        } catch (e) { }
    }

    function normalizeLang(l) {
        return (l === "en") ? "en" : "zh";
    }

    function normalizeSpeed(s) {
        return (s === "kmh" || s === "mph") ? s : "ms";
    }

    function init() {
        state.lang = normalizeLang(readStorage(STORAGE_LANG, detectLang()));
        state.speedUnit = normalizeSpeed(readStorage(STORAGE_SPEED, "ms"));
        return state;
    }

    // 首次访问时按浏览器语言猜测
    function detectLang() {
        var nav = global.navigator;
        var list = (nav && (nav.languages || [nav.language])) || [];
        for (var i = 0; i < list.length; i++) {
            if (/^zh/i.test(list[i])) return "zh";
            if (/^en/i.test(list[i])) return "en";
        }
        return "zh";
    }

    function t(key, vars) {
        var table = DICT[state.lang] || DICT.zh;
        var s = table[key];
        if (s === undefined) s = (DICT.zh[key] !== undefined ? DICT.zh[key] : key);
        if (vars) {
            Object.keys(vars).forEach(function (k) {
                s = s.split("{" + k + "}").join(String(vars[k]));
            });
        }
        return s;
    }

    function setLang(lang) {
        state.lang = normalizeLang(lang);
        writeStorage(STORAGE_LANG, state.lang);
        if (global.document && global.document.documentElement) {
            global.document.documentElement.lang = (state.lang === "en" ? "en" : "zh-CN");
            global.document.documentElement.setAttribute("data-lang", state.lang);
        }
        // 标题也随语言更新（不依赖调用方）
        if (global.document) {
            global.document.title = t("app.title");
        }
    }

    function setSpeedUnit(unit) {
        state.speedUnit = normalizeSpeed(unit);
        writeStorage(STORAGE_SPEED, state.speedUnit);
    }

    // ---------- 速度单位换算 ----------

    // 输入：米/秒；输出 {value, unit}
    function speedFromMps(mps) {
        if (mps === null || mps === undefined || isNaN(mps)) return { value: NaN, unit: speedUnitLabel() };
        var v;
        if (state.speedUnit === "kmh") v = mps * 3.6;
        else if (state.speedUnit === "mph") v = mps * 2.2369362920544;
        else v = mps;
        return { value: v, unit: speedUnitLabel() };
    }

    function speedUnitLabel() {
        if (state.speedUnit === "kmh") return "km/h";
        if (state.speedUnit === "mph") return "mph";
        return "m/s";
    }

    // 统一的小数位：m/s 保留 2 位，km/h 保留 1 位，mph 保留 1 位
    function formatSpeed(mps) {
        var r = speedFromMps(mps);
        if (isNaN(r.value)) return "-";
        var digits = state.speedUnit === "ms" ? 2 : 1;
        return r.value.toFixed(digits) + " " + r.unit;
    }

    // ---------- 应用翻译到 DOM ----------
    // 元素属性约定：
    //   data-i18n="key"            -> textContent
    //   data-i18n-html="key"       -> innerHTML（允许内嵌链接）
    //   data-i18n-title="key"      -> title
    //   data-i18n-tooltip="key"    -> data-tooltip（自绘 tooltip 使用）
    //   data-i18n-placeholder="key"-> placeholder
    function applyToDom(root) {
        root = root || global.document;
        if (!root || !root.querySelectorAll) return;

        each(root, "[data-i18n]", function (el) {
            el.textContent = t(el.getAttribute("data-i18n"));
        });
        each(root, "[data-i18n-html]", function (el) {
            el.innerHTML = t(el.getAttribute("data-i18n-html"));
        });
        each(root, "[data-i18n-title]", function (el) {
            el.setAttribute("title", t(el.getAttribute("data-i18n-title")));
        });
        each(root, "[data-i18n-tooltip]", function (el) {
            el.setAttribute("data-tooltip", t(el.getAttribute("data-i18n-tooltip")));
        });
        each(root, "[data-i18n-placeholder]", function (el) {
            el.setAttribute("placeholder", t(el.getAttribute("data-i18n-placeholder")));
        });
    }

    function each(root, selector, fn) {
        var list = root.querySelectorAll(selector);
        for (var i = 0; i < list.length; i++) fn(list[i]);
    }

    global.InavI18n = {
        init: init,
        t: t,
        state: state,
        setLang: setLang,
        setSpeedUnit: setSpeedUnit,
        speedFromMps: speedFromMps,
        speedUnitLabel: speedUnitLabel,
        formatSpeed: formatSpeed,
        applyToDom: applyToDom,
        DICT: DICT
    };
})(typeof window !== "undefined" ? window : this);
