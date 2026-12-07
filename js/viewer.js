/*
 * INAV 黑匣子阅读器 —— 主界面逻辑
 * ================================
 * 界面结构与显示样式参考 Betaflight Blackbox Explorer 镜像站
 * （https://bbe.hs-fpv.com/），读取方法移植自
 * iNavFlight/blackbox-tools v9.0.0 官方 blackbox_decode（GPLv3）。
 */

"use strict";

var InavViewer = (function () {

    var VERSION = "1.0.0";

    // ---------- 全局状态 ----------
    var state = {
        logs: null,          // INavLogParser.parse() 的结果数组（每段日志一项）
        log: null,           // 合并后的显示日志
        parser: null,
        fileName: null,
        graphs: [],          // [{ title, pens: [{label, source, fieldIndex, color, visible}] }]
        renderer: null,
        playing: false,
        playbackRate: 1,
        playbackRates: [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000],
        video: null,         // HTMLVideoElement
        videoOffset: 0,      // 秒（视频相对日志的偏移）
        bookmarks: new Array(9).fill(null), // µs
        zoomPresets: [5, 10, 20, 50, 100, 200, 500, 1000], // 秒，最小 5s
        seekbarField: null,
        seekbarCache: null,
        looptimeCache: null,
        lastTableUpdate: 0,
        spectrumVisible: false,
        craftVisible: true,
        sticksVisible: true,
        mapVisible: false,
        // 地图视图状态：null 表示自动适配（fit），否则为手动缩放/平移后的视图
        mapView: null,          // { cx, cy, scale }  cx/cy 为视图中心的地图坐标（米）
        mapZoomFixed: false,    // 用户手动缩放后不再跟随自动适配
        mapTrackCache: null,    // { log, track } 缓存的清洗后轨迹
        videoVisible: false,
        tableVisible: true,
        headerFieldMap: null, // fieldName -> {source, index}
        rafHandle: null,
        lastFrameTime: 0
    };

    // ---------- DOM ----------
    function $(sel) { return document.querySelector(sel); }
    function $all(sel) { return document.querySelectorAll(sel); }

    var el = {};
    function cacheDom() {
        el.welcome = $("#welcome-pane");
        el.navbar = $("#navbar");
        el.mainPane = $("#main-pane");
        el.fileName = $("#log-filename");
        el.openFile = $all(".file-open");
        el.graphCanvas = $("#graphCanvas");
        el.graphWrap = $("#log-graph");
        el.legend = $("#log-graph-legend");
        el.fieldValuesBody = $("#field-values-body");
        el.statsTableBody = $("#stats-table-body");
        el.statsCaption = $("#stats-caption");
        el.seekbarCanvas = $("#seekbarCanvas");
        el.statusVersion = $("#status-version");
        el.statusCells = $("#status-log-cells");
        el.statusLooptime = $("#status-looptime");
        el.statusLograte = $("#status-lograte");
        el.statusActualLograte = $("#status-actual-lograte");
        el.statusFlightMode = $("#status-flight-mode");
        el.statusMarkerOffset = $("#status-marker-offset");
        el.playPause = $("#btn-play-pause");
        el.playIcon = $("#btn-play-pause .icon-play");
        el.pauseIcon = $("#btn-play-pause .icon-pause");
        el.video = $("#video-overlay");
        el.craftCanvas = $("#craftCanvas");
        el.stickCanvas = $("#stickCanvas");
        el.mapCanvas = $("#mapCanvas");
        el.timeInput = $("#graph-time-input");
        el.videoOffsetInput = $("#video-offset-input");
        el.seekbarFieldSelect = $("#seekbar-field-select");
        el.mouseNotification = $("#mouse-notification");
        el.legendTitle = $("#legend_title");
        el.logIndexDiv = $("#log-index");
    }

    // ---------- 国际化快捷方式 ----------
    function L(key, vars) { return InavI18n.t(key, vars); }
    function fmtSpeed(mps) { return InavI18n.formatSpeed(mps); }
    var speedUnitLabel = InavI18n.speedUnitLabel;

    // 速度字段原始值（cm/s）→ 当前单位数值，用于图表/统计
    function speedPenValue(rawCms) {
        return InavI18n.speedFromMps(rawCms / 100).value;
    }

    // 电压/电流原始值 → V/A，用于图表/统计
    function vbatPenValue(raw) {
        var sc = state.log && state.log.sysConfig;
        if (!sc) return raw;
        if (sc.vbatType === "INAV_V2") return raw / 100;
        return INavLogParser.vbatADCToMillivolts(sc, raw >>> 0) / 1000;
    }

    function amperagePenValue(raw) {
        var sc = state.log && state.log.sysConfig;
        if (!sc) return raw;
        if (sc.vbatType === "INAV_V2") return raw / 100;
        return INavLogParser.amperageADCToMilliamps(sc, raw >>> 0) / 1000;
    }

    // ---------- 时间/值格式化 ----------

    function formatClock(micros) {
        // µs -> mm:ss.mmm
        if (micros === null || micros === undefined || isNaN(micros)) return "-";
        var negative = micros < 0;
        micros = Math.abs(micros);
        var ms = Math.floor(micros / 1000);
        var minutes = Math.floor(ms / 60000);
        var seconds = Math.floor((ms % 60000) / 1000);
        var millis = ms % 1000;
        return (negative ? "-" : "") + minutes + ":" + (seconds < 10 ? "0" : "") + seconds + "." + (millis < 100 ? "0" : "") + (millis < 10 ? "0" : "") + millis;
    }

    function formatSeconds(seconds) {
        return formatClock(seconds * 1000000);
    }

    // ---------- 字段解码显示（官方 blackbox_decode 单位换算移植） ----------

    /**
     * 返回字段的"解码值"文本（用于图例/表格的 Decoded 列）。
     * @param source "main"|"gps"|"slow"
     * @param fieldName 字段名（可能带 [n]）
     * @param rawValue 原始值
     * @param sysConfig 系统配置
     */
    function decodeField(source, fieldName, rawValue, sysConfig, frameIndexes) {
        if (rawValue === null || rawValue === undefined || isNaN(rawValue)) return "-";

        function gyroDecoded(v) {
            // parser.c：Cleanflight 系 gyroScale 已换算为 弧度/µs；
            // deg/s = gyroScale * 1e6 * raw * 180/π = raw * gyroScaleHeader
            return v * sysConfig.gyroScaleHeader;
        }

        function accDecoded(v) {
            return v / sysConfig.acc_1G;
        }

        function vbatDecoded(v) {
            if (sysConfig.vbatType === "INAV_V2") {
                return v / 100.0; // 厘伏 → 伏
            }
            return INavLogParser.vbatADCToMillivolts(sysConfig, v >>> 0) / 1000.0;
        }

        function ampDecoded(v) {
            if (sysConfig.vbatType === "INAV_V2") {
                return v / 100.0; // 厘安 → 安
            }
            return INavLogParser.amperageADCToMilliamps(sysConfig, v >>> 0) / 1000.0;
        }

        function isField(base, idx) {
            return fieldName === base + "[" + idx + "]";
        }

        var i;

        if (source === "main") {
            if (fieldName === "time") return formatClock(rawValue);
            if (fieldName === "loopIteration") return String(rawValue);

            for (i = 0; i < 3; i++) {
                if (isField("gyroADC", i) || isField("gyroData", i) || isField("gyroRaw", i)) {
                    return gyroDecoded(rawValue).toFixed(1) + " deg/s";
                }
            }
            for (i = 0; i < 3; i++) {
                if (isField("accSmooth", i)) {
                    return accDecoded(rawValue).toFixed(2) + " G";
                }
            }
            if (fieldName === "vbat" || fieldName === "vbatLatest") {
                return vbatDecoded(rawValue).toFixed(3) + " V";
            }
            if (fieldName === "amperage" || fieldName === "amperageLatest") {
                return ampDecoded(rawValue).toFixed(3) + " A";
            }
            if (fieldName === "BaroAlt") {
                return (rawValue / 100).toFixed(2) + " m";
            }
            for (i = 0; i < 3; i++) {
                if (isField("attitude", i)) {
                    return (rawValue / 10).toFixed(1) + " deg";
                }
            }
            if (fieldName === "navState") {
                return InavNames.navStateToString(rawValue);
            }
            if (fieldName === "navPos" + "[2]") return rawValue + " cm";
            if (fieldName === "navTgtPos" + "[2]") return rawValue + " cm";
            if (fieldName === "navEPH" || fieldName === "navEPV" || fieldName === "navSurf" || fieldName === "surfaceRaw" || fieldName === "sonarRaw") {
                return rawValue + " cm";
            }
            if (fieldName === "AirSpeed") {
                return fmtSpeed(rawValue / 100);
            }
            if (fieldName === "navTgtHdg") return (rawValue / 10).toFixed(1) + " deg";
            if (fieldName === "rssi") return rawValue + "%";
            if (fieldName === "navFlags") return "0x" + (rawValue >>> 0).toString(16).toUpperCase();
            if (fieldName === "navAcc" + "[0]" || fieldName === "navAcc" + "[1]" || fieldName === "navAcc" + "[2]") {
                return rawValue + " cm/s\u00b2";
            }
            // 默认：原始值
            return String(rawValue);
        }

        if (source === "gps") {
            if (fieldName === "time") return formatClock(rawValue);
            if (fieldName === "GPS_coord[0]") return (rawValue / 10000000).toFixed(7) + " deg";
            if (fieldName === "GPS_coord[1]") return (rawValue / 10000000).toFixed(7) + " deg";
            if (fieldName === "GPS_altitude") return rawValue + " m";
            if (fieldName === "GPS_speed") return fmtSpeed(rawValue / 100);
            if (fieldName === "GPS_ground_course") return (rawValue / 10).toFixed(1) + " deg";
            if (fieldName === "GPS_fixType") return InavNames.gpsFixTypeToString(rawValue);
            if (fieldName === "GPS_numSat") return String(rawValue);
            if (fieldName === "GPS_hdop") return (rawValue / 100).toFixed(2);
            return String(rawValue);
        }

        if (source === "slow") {
            if (fieldName === "flightModeFlags") {
                // 合并 flightModeFlags2（官方 blackbox_decode 将 flags2 作为高 32 位合并显示）
                var sidx = frameIndexes.slowFieldIndexes;
                var f2 = (sidx && sidx.flightModeFlags2 >= 0 && state.renderer)
                    ? state.renderer.getValueAt("slow", sidx.flightModeFlags2, state.renderer.cursorTime) : 0;
                return InavNames.flightModeToString(rawValue, f2 || 0, sysConfig.rcModes === "INAV_V8");
            }
            if (fieldName === "stateFlags") {
                return InavNames.flightStateToString(rawValue);
            }
            if (fieldName === "failsafePhase") {
                return InavNames.failsafePhaseToString(rawValue);
            }
            if (fieldName === "IMUTemperature" || fieldName === "baroTemperature" || fieldName === "escTemperature") {
                return (rawValue / 100).toFixed(1) + " \u00b0C";
            }
            if (fieldName === "escRPM") return rawValue + " rpm";
            if (fieldName === "powerSupplyImpedance") return rawValue + " m\u03a9";
            return String(rawValue);
        }

        return String(rawValue);
    }

    // ---------- 打开文件 ----------

    function isVideoFile(file) {
        var name = (file.name || "").toLowerCase();
        var type = (file.type || "").toLowerCase();
        return /\.(avi|mov|mp4|mpeg|webm|mkv)$/.test(name) || type.indexOf("video") >= 0;
    }

    function openFiles(files) {
        var logHandled = false;
        for (var i = 0; i < files.length; i++) {
            var file = files[i];
            if (isVideoFile(file)) {
                openVideoFile(file);
            } else if (!logHandled) {
                openLogFile(file);
                logHandled = true; // 一次只处理一个日志
            }
        }
    }

    function openLogFile(file) {
        state.fileName = file.name;
        showLoading(L("load.decoding", { name: file.name }));
        var reader = new FileReader();
        reader.onload = function (e) {
            try {
                decodeAndShow(e.target.result);
            } catch (err) {
                hideLoading();
                alert(L("load.decodeFailed", { msg: err.message }));
            }
        };
        reader.onerror = function () {
            hideLoading();
            alert(L("load.readFailed"));
        };
        reader.readAsArrayBuffer(file);
    }

    function openVideoFile(file) {
        var url = URL.createObjectURL(file);
        state.video = el.video;
        state.video.src = url;
        state.video.load();
        state.videoVisible = true;
        updateOverlayVisibility();
        el.video.onloadedmetadata = function () {
            if (state.log && !state.video.currentTime && state.renderer) {
                // 初始对齐日志起点
                state.video.currentTime = 0;
            }
        };
        // 画面就绪 / 变化时刷新背景层
        el.video.onloadeddata = updateBackdrop;
        el.video.oncanplay = updateBackdrop;
        el.video.onplay = updateBackdrop;
        el.video.onpause = updateBackdrop;
    }

    function showLoading(text) {
        var div = $("#loading-indicator");
        if (!div) {
            div = document.createElement("div");
            div.id = "loading-indicator";
            document.body.appendChild(div);
        }
        div.textContent = text;
        div.style.display = "block";
    }

    function hideLoading() {
        var div = $("#loading-indicator");
        if (div) div.style.display = "none";
    }

    // ---------- 解码与合并 ----------

    function decodeAndShow(arrayBuffer) {
        setTimeout(function () {
            var parser = new INavLogParser(arrayBuffer);
            state.parser = parser;
            var logs = parser.parse();
            state.logs = logs;

            if (!logs.length) {
                hideLoading();
                alert(L("load.noData"));
                return;
            }

            state.log = mergeLogs(logs);
            ensureGpsValidity(state.log);
            state.seekbarCache = null;
            state.mapTrackCache = null;
            state.mapView = null;
            state.mapZoomFixed = false;
            state.looptimeCache = null;
            state.bookmarks = new Array(9).fill(null);

            // 默认图形配置
            state.graphs = buildDefaultGraphs(state.log);

            // 渲染器
            if (!state.renderer) {
                state.renderer = new GraphRenderer(el.graphCanvas);
            }
            state.renderer.setLog(state.log);
            $("#btn-toggle-smoothing").classList.toggle("active", state.renderer.smoothing);
            state.renderer.fitToScreen();
            state.renderer.cursorTime = state.log.mainFrames.time[0];
            state.renderer.draw();

            // UI 状态
            hideLoading();
            showMainPane();
            el.fileName.textContent = state.fileName;
            buildHeaderFieldMap();
            buildSeekbarFieldSelect();
            renderLegend();
            updateStatusBar();
            updateFieldValuesTable();
            updateStatisticsTable();
            drawSeekbar();
            drawCraft();
            drawSticks();
            drawMap();
            updateOverlayVisibility();
            resizeCanvas();
        }, 30);
    }

    /**
     * 合并多段日志（每次上电/解锁可能追加一段日志，时间轴连续拼接）。
     */
    function mergeLogs(logs) {
        var first = logs[0];
        var mainFieldNames = first.mainFrames.fieldNames.slice();
        var gpsFieldNames = first.gpsFrames.fieldNames.slice();
        var slowFieldNames = first.slowFrames.fieldNames.slice();

        // 以第一段日志的字段名为准建立索引
        function nameMap(names) {
            var map = {};
            for (var i = 0; i < names.length; i++) map[names[i]] = i;
            return map;
        }

        var mainMap = nameMap(mainFieldNames);
        var gpsMap = nameMap(gpsFieldNames);
        var slowMap = nameMap(slowFieldNames);

        var merged = {
            mainFrames: { fieldNames: mainFieldNames, fields: mainFieldNames.map(function () { return []; }), time: [], iteration: [] },
            gpsFrames: { fieldNames: gpsFieldNames, fields: gpsFieldNames.map(function () { return []; }), time: [], coordValid: [] },
            slowFrames: { fieldNames: slowFieldNames, fields: slowFieldNames.map(function () { return []; }), time: [] },
            home: first.home,
            events: [],
            sysConfig: first.sysConfig,
            fieldDefs: first.fieldDefs,
            mainFieldIndexes: first.mainFieldIndexes,
            gpsFieldIndexes: first.gpsFieldIndexes,
            slowFieldIndexes: first.slowFieldIndexes,
            logCount: logs.length,
            mergedLogs: logs
        };

        var timeOffset = 0;
        var endTime = 0;
        var mainTimeField = 1; // FLIGHT_LOG_FIELD_INDEX_TIME

        for (var li = 0; li < logs.length; li++) {
            var log = logs[li];
            var mf = log.mainFrames;

            if (li > 0) {
                // 下一段日志从当前结束时间 + 1 秒开始
                var firstTime = mf.time.length ? mf.time[0] : 0;
                timeOffset = endTime - firstTime + 1000000;
            }

            // 主帧（time 字段需应用时间偏移）
            for (var f = 0; f < mainFieldNames.length; f++) {
                var srcIdx = mainMap[mainFieldNames[f]];
                var src = (srcIdx !== undefined && srcIdx < mf.fields.length) ? mf.fields[srcIdx] : null;
                var dst = merged.mainFrames.fields[f];
                for (var k = 0; k < mf.count; k++) {
                    var vv = src ? src[k] : NaN;
                    if (f === mainTimeField && src) vv += timeOffset;
                    dst.push(vv);
                }
            }
            if (mf.time.length) {
                endTime = mf.time[mf.time.length - 1] + timeOffset;
            }

            // GPS 帧（time 字段单独处理并应用偏移）
            var gpsTimeIdx = gpsMap["time"];
            for (var gf = 0; gf < gpsFieldNames.length; gf++) {
                if (gf === gpsTimeIdx) continue; // 由下方单独填充
                var gi = gpsMap[gpsFieldNames[gf]];
                var gsrc = (gi !== undefined && gi < log.gpsFrames.fields.length) ? log.gpsFrames.fields[gi] : null;
                var gdst = merged.gpsFrames.fields[gf];
                for (var gk = 0; gk < log.gpsFrames.time.length; gk++) {
                    gdst.push(gsrc ? gsrc[gk] : NaN);
                }
            }
            for (var gt = 0; gt < log.gpsFrames.time.length; gt++) {
                var gtVal = log.gpsFrames.time[gt] + timeOffset;
                merged.gpsFrames.time.push(gtVal);
                if (gpsTimeIdx >= 0 && gpsTimeIdx < merged.gpsFrames.fields.length) {
                    merged.gpsFrames.fields[gpsTimeIdx].push(gtVal);
                }
                merged.gpsFrames.coordValid.push(log.gpsFrames.coordValid ? !!log.gpsFrames.coordValid[gt] : true);
            }

            // Slow 帧
            for (var sf = 0; sf < slowFieldNames.length; sf++) {
                var si = slowMap[slowFieldNames[sf]];
                var ssrc = (si !== undefined && si < log.slowFrames.fields.length) ? log.slowFrames.fields[si] : null;
                var sdst = merged.slowFrames.fields[sf];
                for (var sk = 0; sk < log.slowFrames.time.length; sk++) {
                    sdst.push(ssrc ? ssrc[sk] : NaN);
                }
            }
            for (var st = 0; st < log.slowFrames.time.length; st++) {
                merged.slowFrames.time.push(log.slowFrames.time[st] + timeOffset);
            }

            // 事件
            for (var ev = 0; ev < log.events.length; ev++) {
                var event = log.events[ev];
                merged.events.push({
                    type: event.type,
                    time: event.time + timeOffset,
                    data: event.data,
                    logIndex: li
                });
            }
        }

        // 主帧 time 字段本身：用合并后的时间（在 mainValues[1] 中已含偏移，因为 time 是第 1 个字段）
        merged.mainFrames.time = merged.mainFrames.fields[1] || [];
        merged.mainFrames.iteration = merged.mainFrames.fields[0] || [];
        merged.mainFrames.count = merged.mainFrames.time.length;

        return merged;
    }

    // ---------- 默认图形配置（INAV 风格） ----------

    function buildDefaultGraphs(log) {
        function mainIdx(name) {
            for (var i = 0; i < log.mainFrames.fieldNames.length; i++) {
                if (log.mainFrames.fieldNames[i] === name) return i;
            }
            return -1;
        }
        function gpsIdx(name) {
            for (var i = 0; i < log.gpsFrames.fieldNames.length; i++) {
                if (log.gpsFrames.fieldNames[i] === name) return i;
            }
            return -1;
        }
        function slowIdx(name) {
            for (var i = 0; i < log.slowFrames.fieldNames.length; i++) {
                if (log.slowFrames.fieldNames[i] === name) return i;
            }
            return -1;
        }

        function pen(source, field, color, label) {
            return { label: label, source: source, fieldIndex: field, color: color, visible: true };
        }

        var colors = GraphConst.PEN_COLORS;
        var graphs = [];
        var g;

        // 2. 陀螺仪
        g = { title: L("graph.gyro") + " (gyroADC, deg/s)", i18nKey: "graph.gyro", pens: [] };
        var gyroNames = ["Roll", "Pitch", "Yaw"];
        var idx;
        for (var i = 0; i < 3; i++) {
            idx = mainIdx("gyroADC[" + i + "]");
            if (idx < 0) idx = mainIdx("gyroData[" + i + "]");
            if (idx >= 0) {
                g.pens.push(pen("main", idx, colors[i], "gyroADC[" + i + "] " + gyroNames[i]));
            }
        }
        if (g.pens.length) graphs.push(g);

        // 3. PID P
        g = { title: "PID P (axisP)", pens: [] };
        for (i = 0; i < 3; i++) {
            idx = mainIdx("axisP[" + i + "]");
            if (idx >= 0) g.pens.push(pen("main", idx, colors[i], "axisP[" + i + "] " + gyroNames[i]));
        }
        if (g.pens.length) graphs.push(g);

        // 4. PID I
        g = { title: "PID I (axisI)", pens: [] };
        for (i = 0; i < 3; i++) {
            idx = mainIdx("axisI[" + i + "]");
            if (idx >= 0) g.pens.push(pen("main", idx, colors[i], "axisI[" + i + "] " + gyroNames[i]));
        }
        if (g.pens.length) graphs.push(g);

        // 5. PID D
        g = { title: "PID D (axisD)", pens: [] };
        for (i = 0; i < 3; i++) {
            idx = mainIdx("axisD[" + i + "]");
            if (idx >= 0) g.pens.push(pen("main", idx, colors[i], "axisD[" + i + "] " + gyroNames[i]));
        }
        if (g.pens.length) graphs.push(g);

        // 6. 电机
        g = { title: L("graph.motor") + " (motor)", i18nKey: "graph.motor", pens: [] };
        for (i = 0; i < 8; i++) {
            idx = mainIdx("motor[" + i + "]");
            if (idx >= 0) g.pens.push(pen("main", idx, colors[i % colors.length], "motor[" + i + "]"));
        }
        if (g.pens.length) graphs.push(g);

        // 7. 电压/电流
        g = { title: L("graph.vbat") + " (vbat/amperage)", i18nKey: "graph.vbat", pens: [] };
        idx = mainIdx("vbat");
        if (idx < 0) idx = mainIdx("vbatLatest");
        if (idx >= 0) {
            var vbatPen = pen("main", idx, colors[2], "vbat (V)");
            configurePenForField(vbatPen);
            g.pens.push(vbatPen);
        }
        idx = mainIdx("amperage");
        if (idx < 0) idx = mainIdx("amperageLatest");
        if (idx >= 0) {
            var ampPen = pen("main", idx, colors[4], "amperage (A)");
            configurePenForField(ampPen);
            g.pens.push(ampPen);
        }
        if (g.pens.length) graphs.push(g);

        // 按默认布局将空速和气压计高度合并显示。
        g = { title: L("graph.altSpeed"), i18nKey: "graph.altSpeed", pens: [] };
        idx = mainIdx("AirSpeed");
        if (idx >= 0) {
            var spdPen = pen("main", idx, colors[6], "AirSpeed");
            configurePenForField(spdPen);
            g.pens.push(spdPen);
        }
        idx = mainIdx("BaroAlt");
        if (idx >= 0) {
            var baroPen = pen("main", idx, colors[5], "BaroAlt (m)");
            configurePenForField(baroPen);
            g.pens.push(baroPen);
        }
        if (g.pens.length) graphs.push(g);

        return graphs;
    }

    // ---------- 主界面切换 ----------

    function showMainPane() {
        el.welcome.classList.add("hiddenElement");
        el.mainPane.classList.remove("hiddenElement");
        el.navbar.classList.remove("hiddenElement");
        $("#seek-bar-pane").classList.remove("hiddenElement");
        $("#status-bar").classList.remove("hiddenElement");
    }

    // ---------- 画布尺寸 ----------

    function resizeCanvas() {
        var wrap = el.graphWrap;
        var DPR = state.renderer ? state.renderer.pixelRatio : (window.devicePixelRatio || 1);
        var w = wrap.clientWidth;
        var h = wrap.clientHeight;
        if (!w || !h) return;
        el.graphCanvas.width = Math.floor(w * DPR);
        el.graphCanvas.height = Math.floor(h * DPR);
        el.graphCanvas.style.width = w + "px";
        el.graphCanvas.style.height = h + "px";
        // seekbar
        var sb = $("#seek-bar-pane");
        var sbw = sb.clientWidth;
        var sbh = sb.clientHeight;
        el.seekbarCanvas.width = Math.floor(sbw * DPR);
        el.seekbarCanvas.height = Math.floor(sbh * DPR);
        el.seekbarCanvas.style.width = sbw + "px";
        el.seekbarCanvas.style.height = sbh + "px";
        // 覆盖层画布
        el.craftCanvas.width = Math.floor(140 * DPR);
        el.craftCanvas.height = Math.floor(140 * DPR);
        el.craftCanvas.style.width = "140px";
        el.craftCanvas.style.height = "140px";
        el.stickCanvas.width = Math.floor(260 * DPR);
        el.stickCanvas.height = Math.floor(200 * DPR);
        el.stickCanvas.style.width = "260px";
        el.stickCanvas.style.height = "200px";
        el.mapCanvas.width = Math.floor(w * DPR);
        el.mapCanvas.height = Math.floor(h * DPR);
        el.mapCanvas.style.width = w + "px";
        el.mapCanvas.style.height = h + "px";
        requestDraw();
    }

    function requestDraw(forceTable) {
        if (state.rafHandle) return;
        state.rafHandle = requestAnimationFrame(function () {
            state.rafHandle = null;
            drawNow(forceTable);
        });
    }

    // 同步绘制一帧（不依赖 requestAnimationFrame）
    function drawNow(forceTable) {
        if (!state.log) return;
        if (state.renderer) {
            state.renderer.draw();
            drawSeekbar();
            updateLegendValues();
        }
        // 数值表重建 DOM 较费时，播放时限流到约 8 Hz
        var now = performance.now();
        if (forceTable || !state.playing || now - (state.lastTableUpdate || 0) > 120) {
            state.lastTableUpdate = now;
            updateFieldValuesTable();
        }
        updateStatusBar();
        drawCraft();
        drawSticks();
        drawMap();
        InavSpectrum.draw(state.renderer);
    }

    // ---------- 图例 ----------

    function renderLegend() {
        var html = "";
        state.renderer.graphs = state.graphs;
        // 图表结构/字段变化后 Y 轴范围立即重算，避免沿用旧图的平滑缓存
        state.renderer.resetYRanges();

        for (var g = 0; g < state.graphs.length; g++) {
            var graph = state.graphs[g];
            html += '<div class="legend-graph-title">' + escapeHtml(graph.title) + "</div>";
            for (var p = 0; p < graph.pens.length; p++) {
                var pen = graph.pens[p];
                html += '<div class="legend-pen' + (pen.visible ? "" : " legend-pen-hidden") + '" data-graph="' + g + '" data-pen="' + p + '" title="' + escapeHtml(L("legend.pen.tip")) + '">'
                    + '<span class="legend-swatch" style="background-color:' + pen.color + '"></span>'
                    + '<span class="legend-label">' + escapeHtml(pen.label) + "</span>"
                    + '<span class="legend-value" data-role="value">-</span>'
                    + '<span class="legend-stats" data-role="stats">-</span>'
                    + "</div>";
            }
        }

        el.legend.innerHTML = html;

        // 绑定点击切换可见性
        $all(".legend-pen").forEach(function (row) {
            row.addEventListener("click", function () {
                var g = +this.dataset.graph;
                var p = +this.dataset.pen;
                var pen = state.graphs[g].pens[p];
                pen.visible = !pen.visible;
                this.classList.toggle("legend-pen-hidden", !pen.visible);
                if (state.renderer) state.renderer.resetYRanges();
                requestDraw();
            });
        });

        updateLegendValues();
        updateStatisticsTable();
    }

    function updateLegendValues() {
        if (!state.renderer) return;
        var rows = $all(".legend-pen");
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i];
            var g = +row.dataset.graph;
            var p = +row.dataset.pen;
            var graph = state.graphs[g];
            if (!graph || !graph.pens[p]) continue;
            var pen = graph.pens[p];
            var val = state.renderer.getValueAt(pen.source, pen.fieldIndex, state.renderer.cursorTime);
            var valueEl = row.querySelector('[data-role="value"]');
            if (valueEl) {
                valueEl.textContent = decodeField(pen.source, fieldNameOf(pen), val, state.log.sysConfig, state.log);
            }
        }
    }

    function fieldNameOf(pen) {
        var frame = pen.source === "main" ? state.log.mainFrames
            : pen.source === "gps" ? state.log.gpsFrames
            : state.log.slowFrames;
        return frame.fieldNames[pen.fieldIndex];
    }

    // 速度字段自动配置单位换算（GPS_speed / AirSpeed 原始值均为 cm/s）
    function configurePenForField(pen) {
        var name = fieldNameOf(pen);
        if (name === "AirSpeed" || name === "GPS_speed") {
            pen.unitKey = "speed.unit";
            pen.convertValue = speedPenValue;
            pen.label = name + " (" + speedUnitLabel() + ")";
        } else if (name === "BaroAlt") {
            delete pen.unitKey;
            pen.convertValue = function (value) { return value / 100; };
            pen.label = "BaroAlt (m)";
        } else if (name === "vbat" || name === "vbatLatest") {
            delete pen.unitKey;
            pen.convertValue = vbatPenValue;
            pen.label = name + " (V)";
        } else if (name === "amperage" || name === "amperageLatest") {
            delete pen.unitKey;
            pen.convertValue = amperagePenValue;
            pen.label = name + " (A)";
        } else {
            delete pen.unitKey;
            delete pen.convertValue;
        }
    }

    // ---------- 统计表 ----------

    // 单序列统计（可选有效性掩码与数值变换）
    function computeSeriesStats(values, transform, validity) {
        var min = Infinity, max = -Infinity, sum = 0, count = 0;
        for (var i = 0; i < values.length; i++) {
            if (validity && !validity[i]) continue;
            var v = values[i];
            if (v === null || v === undefined || isNaN(v)) continue;
            if (transform) v = transform(v);
            if (v === null || v === undefined || isNaN(v)) continue;
            if (v < min) min = v;
            if (v > max) max = v;
            sum += v;
            count++;
        }
        if (!count) return null;
        return { min: min, max: max, mean: sum / count };
    }

    /**
     * 统计表额外字段：AirSpeed 与 G-force。
     * 这两项不依赖是否已添加到图表，始终显示在统计表中。
     */
    function getExtraStats(log) {
        if (!log) return null;
        if (log._extraStats) return log._extraStats;

        var mf = log.mainFrames;
        var result = { airspeed: null, gforce: null };

        // AirSpeed：原始 cm/s -> m/s
        var airIdx = -1;
        for (var i = 0; i < mf.fieldNames.length; i++) {
            if (mf.fieldNames[i] === "AirSpeed") { airIdx = i; break; }
        }
        if (airIdx >= 0 && mf.fields[airIdx]) {
            result.airspeed = computeSeriesStats(mf.fields[airIdx], function (v) {
                return v / 100;
            }, null);
        }

        // G-force：sqrt(accX² + accY² + accZ²) / acc_1G
        var ai = log.mainFieldIndexes && log.mainFieldIndexes.accSmooth;
        var scale = (log.sysConfig && log.sysConfig.acc_1G) ? log.sysConfig.acc_1G : 1;
        if (ai && ai[0] >= 0 && ai[1] >= 0 && ai[2] >= 0) {
            var ax = mf.fields[ai[0]], ay = mf.fields[ai[1]], az = mf.fields[ai[2]];
            if (ax && ay && az && ax.length) {
                var gMin = Infinity, gMax = -Infinity, gSum = 0, gCount = 0;
                if (scale > 1) {
                    for (var k = 0; k < ax.length; k++) {
                        var x = ax[k], y = ay[k], z = az[k];
                        if (x === null || y === null || z === null ||
                            isNaN(x) || isNaN(y) || isNaN(z)) continue;
                        var g = Math.sqrt(x * x + y * y + z * z) / scale;
                        if (g < gMin) gMin = g;
                        if (g > gMax) gMax = g;
                        gSum += g;
                        gCount++;
                    }
                } else {
                    // 头信息截断时 acc_1G 默认为 1：用加速度模长的中位数估计 1G
                    // （飞行日志大部分时间为平飞，模长中位数接近 1G）
                    var mags = [];
                    for (var k2 = 0; k2 < ax.length; k2++) {
                        var x2 = ax[k2], y2 = ay[k2], z2 = az[k2];
                        if (x2 === null || y2 === null || z2 === null ||
                            isNaN(x2) || isNaN(y2) || isNaN(z2)) continue;
                        mags.push(Math.sqrt(x2 * x2 + y2 * y2 + z2 * z2));
                    }
                    if (mags.length) {
                        mags.sort(function (a, b) { return a - b; });
                        var estimated1G = mags[mags.length >> 1];
                        if (!(estimated1G > 0)) estimated1G = 2048;
                        for (var k3 = 0; k3 < mags.length; k3++) {
                            var g2 = mags[k3] / estimated1G;
                            if (g2 < gMin) gMin = g2;
                            if (g2 > gMax) gMax = g2;
                            gSum += g2;
                            gCount++;
                        }
                    }
                }
                if (gCount) result.gforce = { min: gMin, max: gMax, mean: gSum / gCount };
            }
        }

        log._extraStats = result;
        return result;
    }

    function formatSpeedStat(mps) {
        return GraphConst.fmtVal(InavI18n.speedFromMps(mps).value);
    }

    function updateStatisticsTable() {
        if (!state.renderer || !el.statsTableBody) return;
        var html = "";
        var shownFields = {};
        for (var g = 0; g < state.graphs.length; g++) {
            for (var p = 0; p < state.graphs[g].pens.length; p++) {
                var pen = state.graphs[g].pens[p];
                var stats = state.renderer.getFieldStats(pen);
                var fieldName = fieldNameOf(pen);
                shownFields[pen.source + ":" + fieldName] = true;
                html += "<tr>"
                    + '<td><span class="legend-swatch" style="background-color:' + pen.color + '"></span> ' + escapeHtml(pen.label) + "</td>"
                    + "<td>" + GraphConst.fmtVal(stats.min) + "</td>"
                    + "<td>" + GraphConst.fmtVal(stats.max) + "</td>"
                    + "<td>" + GraphConst.fmtVal(stats.mean) + "</td>"
                    + "</tr>";
            }
        }

        // 额外统计：AirSpeed / G-force（不在图表中也显示）
        var extras = getExtraStats(state.log);
        if (extras && extras.airspeed && !shownFields["main:AirSpeed"]) {
            var air = extras.airspeed;
            html += '<tr class="stats-extra">'
                + '<td><span class="legend-swatch" style="background-color:#ffaa00"></span> AirSpeed (' + speedUnitLabel() + ')</td>'
                + "<td>" + formatSpeedStat(air.min) + "</td>"
                + "<td>" + formatSpeedStat(air.max) + "</td>"
                + "<td>" + formatSpeedStat(air.mean) + "</td>"
                + "</tr>";
        }
        if (extras && extras.gforce) {
            var gf = extras.gforce;
            html += '<tr class="stats-extra">'
                + '<td><span class="legend-swatch" style="background-color:#ff66cc"></span> ' + escapeHtml(L("stats.gforce")) + " (G)</td>"
                + "<td>" + GraphConst.fmtVal(gf.min) + "</td>"
                + "<td>" + GraphConst.fmtVal(gf.max) + "</td>"
                + "<td>" + GraphConst.fmtVal(gf.mean) + "</td>"
                + "</tr>";
        }

        el.statsTableBody.innerHTML = html;
        if (el.statsCaption) {
            el.statsCaption.textContent = L("stats.caption");
        }
    }

    // ---------- 字段值表（光标处） ----------

    function buildHeaderFieldMap() {
        var map = {};
        var i;
        for (i = 0; i < state.log.mainFrames.fieldNames.length; i++) {
            map[state.log.mainFrames.fieldNames[i]] = { source: "main", index: i };
        }
        for (i = 0; i < state.log.gpsFrames.fieldNames.length; i++) {
            map[state.log.gpsFrames.fieldNames[i]] = { source: "gps", index: i };
        }
        for (i = 0; i < state.log.slowFrames.fieldNames.length; i++) {
            map[state.log.slowFrames.fieldNames[i]] = { source: "slow", index: i };
        }
        state.headerFieldMap = map;
    }

    function updateFieldValuesTable() {
        if (!state.renderer || !el.fieldValuesBody || !state.log) return;

        var t = state.renderer.cursorTime;
        var rows = [];

        // 主帧字段
        var mf = state.log.mainFrames;
        var rawRow = { label: "main", values: {} };
        for (var i = 0; i < mf.fieldNames.length; i++) {
            var v = state.renderer.getValueAt("main", i, t);
            if (v !== null && v !== undefined && !isNaN(v)) {
                rawRow.values[mf.fieldNames[i]] = v;
            }
        }
        rows.push(rawRow);

        // GPS 帧字段
        var gf = state.log.gpsFrames;
        if (gf.fields.length) {
            var gpsRow = { label: "gps", values: {} };
            for (var gi = 0; gi < gf.fieldNames.length; gi++) {
                var gv = state.renderer.getValueAt("gps", gi, t);
                if (gv !== null && gv !== undefined && !isNaN(gv)) {
                    gpsRow.values[gf.fieldNames[gi]] = gv;
                }
            }
            rows.push(gpsRow);
        }

        // Slow 帧字段
        var sf = state.log.slowFrames;
        if (sf.fields.length) {
            var slowRow = { label: "slow", values: {} };
            for (var si = 0; si < sf.fieldNames.length; si++) {
                var sv = state.renderer.getValueAt("slow", si, t);
                if (sv !== null && sv !== undefined && !isNaN(sv)) {
                    slowRow.values[sf.fieldNames[si]] = sv;
                }
            }
            state.lastSlowValues = slowRow.values; // 供 flightModeFlags 合并 flags2 使用
            rows.push(slowRow);
        }

        // 展开为名称排序的字段列表
        var allFields = [];
        rows.forEach(function (row) {
            Object.keys(row.values).forEach(function (name) {
                allFields.push({ name: name, source: row.label, value: row.values[name] });
            });
        });
        allFields.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });

        // 双列布局（与 BF Explorer 一致：字段 | Raw | Decoded | 字段 | Raw | Decoded）
        var html = "";
        var perColumn = Math.ceil(allFields.length / 2);
        for (var rowIdx = 0; rowIdx < perColumn; rowIdx++) {
            html += "<tr>";
            for (var col = 0; col < 2; col++) {
                var f = allFields[col * perColumn + rowIdx];
                if (f) {
                    html += "<td class='field-name'>" + escapeHtml(f.name) + "</td>"
                        + "<td class='field-raw'>" + String(f.value) + "</td>"
                        + "<td class='field-decoded'>" + escapeHtml(decodeField(f.source, f.name, f.value, state.log.sysConfig, state.log)) + "</td>";
                } else {
                    html += "<td></td><td></td><td></td>";
                }
            }
            html += "</tr>";
        }
        el.fieldValuesBody.innerHTML = html;
    }

    // ---------- 状态栏 ----------

    function updateStatusBar() {
        if (!state.log) return;
        var times = state.log.mainFrames.time;
        var n = times.length;

        el.statusVersion.textContent = "INAV BB " + VERSION;

        el.statusCells.textContent = n + " " + L("status.frames");

        // looptime：时间差中位数
        var looptime = computeMedianLooptime(times);
        el.statusLooptime.textContent = "Looptime " + (looptime !== null ? looptime.toFixed(0) + " \u00b5s" : "-");

        // lograte：P interval
        var sc = state.log.sysConfig;
        if (sc.frameIntervalPDenom > 1) {
            el.statusLograte.textContent = "Lograte " + sc.frameIntervalPNum + "/" + sc.frameIntervalPDenom;
        } else {
            el.statusLograte.textContent = "Lograte 1/" + sc.frameIntervalPNum;
        }

        // actual lograte
        if (n > 2) {
            var dur = (times[n - 1] - times[0]) / 1000000;
            var rate = dur > 0 ? n / dur : 0;
            el.statusActualLograte.textContent = L("status.actualLograte") + " " + rate.toFixed(1) + " Hz";
        } else {
            el.statusActualLograte.textContent = L("status.actualLograte") + " -";
        }

        // flight mode（当前光标处的飞行模式）
        el.statusFlightMode.textContent = L("status.mode") + ": " + getFlightModeAtCursor();

        // marker offset
        el.statusMarkerOffset.textContent = formatClock(state.renderer.cursorTime);

        // bookmarks
        for (var b = 1; b <= 9; b++) {
            var cell = $("#bookmark-" + b);
            if (cell) {
                if (state.bookmarks[b - 1] !== null) {
                    cell.classList.add("bookmark-set");
                    cell.title = formatClock(state.bookmarks[b - 1]);
                } else {
                    cell.classList.remove("bookmark-set");
                    cell.title = "";
                }
            }
        }
    }

    function computeMedianLooptime(times) {
        // 结果按数据集缓存（时间数组长度 + 首尾值作为标识）
        if (!times || times.length < 2) return null;
        var key = times.length + ":" + times[0] + ":" + times[times.length - 1];
        if (state.looptimeCache && state.looptimeCache.key === key) return state.looptimeCache.value;

        var deltas = [];
        var maxSamples = 4000;
        var step = Math.max(1, Math.floor((times.length - 1) / maxSamples));
        for (var i = 1; i < times.length; i += step) {
            var d = times[i] - times[i - 1];
            if (d > 0) deltas.push(d);
        }
        if (!deltas.length) return null;
        deltas.sort(function (a, b) { return a - b; });
        var value = deltas[Math.floor(deltas.length / 2)];
        state.looptimeCache = { key: key, value: value };
        return value;
    }

    function getFlightModeAtCursor() {
        if (!state.log) return "-";
        var sf = state.log.slowFrames;
        if (!sf.fields.length) return "-";
        var idx = state.log.slowFieldIndexes;
        if (idx.flightModeFlags < 0) return "-";
        var t = state.renderer.cursorTime;
        var flags = state.renderer.getValueAt("slow", idx.flightModeFlags, t);
        if (flags === null || flags === undefined) return "-";
        var flags2 = idx.flightModeFlags2 >= 0 ? state.renderer.getValueAt("slow", idx.flightModeFlags2, t) : 0;
        return InavNames.flightModeToString(flags, flags2 || 0, state.log.sysConfig.rcModes === "INAV_V8");
    }

    // ---------- Seekbar ----------

    function buildSeekbarFieldSelect() {
        if (!state.log) return;
        var sel = el.seekbarFieldSelect;
        var previous = sel.value;   // 语言切换等重建时保留用户选择
        var html = "";
        var sources = [
            { label: L("source.main"), frame: state.log.mainFrames, src: "main" },
            { label: L("source.gps"), frame: state.log.gpsFrames, src: "gps" },
            { label: L("source.slow"), frame: state.log.slowFrames, src: "slow" }
        ];
        sources.forEach(function (s) {
            if (!s.frame.fieldNames.length) return;
            html += '<optgroup label="' + escapeHtml(s.label) + '">';
            for (var i = 0; i < s.frame.fieldNames.length; i++) {
                html += '<option value="' + s.src + ":" + i + '">' + escapeHtml(s.frame.fieldNames[i]) + "</option>";
            }
            html += "</optgroup>";
        });
        sel.innerHTML = html;

        // 保留之前的字段选择；否则回退到默认（navState，其次 time）
        if (previous && sel.querySelector('option[value="' + previous.replace(/"/g, '\\"') + '"]')) {
            sel.value = previous;
        } else {
            var defaultVal = findSeekbarDefault();
            if (defaultVal) sel.value = defaultVal;
        }
        state.seekbarField = parseSeekbarField(sel.value);

        // 只绑定一次，避免语言/单位切换重复添加监听器
        if (!sel.dataset.bound) {
            sel.dataset.bound = "1";
            sel.addEventListener("change", function () {
                state.seekbarField = parseSeekbarField(this.value);
                drawSeekbar();
            });
        }
    }

    function findSeekbarDefault() {
        var mf = state.log.mainFrames;
        for (var i = 0; i < mf.fieldNames.length; i++) {
            if (mf.fieldNames[i] === "navState") return "main:" + i;
        }
        for (var i = 0; i < mf.fieldNames.length; i++) {
            if (mf.fieldNames[i] === "rcCommand[3]") return "main:" + i;
        }
        return mf.fieldNames.length > 1 ? "main:1" : null;
    }

    function parseSeekbarField(val) {
        var parts = val.split(":");
        return { source: parts[0], index: +parts[1] };
    }

    function drawSeekbar() {
        var canvas = el.seekbarCanvas;
        if (!canvas || !state.log || !state.renderer) return;
        var ctx = canvas.getContext("2d");
        var DPR = state.renderer.pixelRatio;
        var W = canvas.width / DPR;
        var H = canvas.height / DPR;
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        ctx.fillStyle = "#222222";
        ctx.fillRect(0, 0, W, H);

        var t = state.log.mainFrames.time;
        if (!t.length) return;

        var span = t[t.length - 1] - t[0];
        var pad = span * 0.02;
        var start = t[0] - pad;
        var end = t[t.length - 1] + pad;

        function xFor(time) { return (time - start) / (end - start) * W; }

        // 选中字段的波形（缓存抽样点，避免每帧全量扫描）
        var field = state.seekbarField;
        if (field) {
            var cacheKey = field.source + ":" + field.index + ":" + state.log.mainFrames.count;
            if (!state.seekbarCache || state.seekbarCache.key !== cacheKey) {
                state.seekbarCache = buildSeekbarCache(field, cacheKey);
            }
            var cache = state.seekbarCache;
            if (cache && cache.points.length) {
                ctx.strokeStyle = "#4488cc";
                ctx.lineWidth = 1;
                ctx.beginPath();
                var first = true;
                for (var k = 0; k < cache.points.length; k += 2) {
                    var x = xFor(cache.points[k]);
                    var y = H - cache.points[k + 1] * H;
                    if (first) { ctx.moveTo(x, y); first = false; }
                    else ctx.lineTo(x, y);
                }
                ctx.stroke();
            }
        }

        // 可见窗口高亮
        var wx0 = xFor(state.renderer.xStart);
        var wx1 = xFor(state.renderer.xEnd);
        ctx.fillStyle = "rgba(255,255,255,0.15)";
        ctx.fillRect(wx0, 0, wx1 - wx0, H);

        // 光标线
        var cx = xFor(state.renderer.cursorTime);
        ctx.strokeStyle = "#ff5555";
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, H);
        ctx.stroke();

        // 书签
        for (var b = 0; b < 9; b++) {
            if (state.bookmarks[b] !== null) {
                var bx = xFor(state.bookmarks[b]);
                ctx.fillStyle = "#ffaa00";
                ctx.fillRect(bx - 1, 0, 2, H);
            }
        }
    }

    // 构建 seekbar 抽样缓存（归一化 y：0..1）
    function buildSeekbarCache(field, key) {
        var values = field.source === "main" ? state.log.mainFrames.fields[field.index]
            : field.source === "gps" ? state.log.gpsFrames.fields[field.index]
            : state.log.slowFrames.fields[field.index];
        var times = field.source === "main" ? state.log.mainFrames.time
            : field.source === "gps" ? state.log.gpsFrames.time
            : state.log.slowFrames.time;
        if (!values || !values.length || !times) return { key: key, points: [] };

        var validity = field.source === "gps" ? state.log.gpsValidity : null;

        var min = Infinity, max = -Infinity;
        for (var i = 0; i < values.length; i++) {
            if (validity && !validity[i]) continue;
            var v = values[i];
            if (v === null || v === undefined || isNaN(v)) continue;
            if (v < min) min = v;
            if (v > max) max = v;
        }
        if (min === Infinity) return { key: key, points: [] };
        if (min === max) { min -= 1; max += 1; }
        var range = max - min;

        var points = [];
        var step = Math.max(1, Math.floor(values.length / 3000));
        for (var k = 0; k < values.length; k += step) {
            if (validity && !validity[k]) continue;
            var vv = values[k];
            if (vv === null || vv === undefined || isNaN(vv)) continue;
            points.push(times[k], (vv - min) / range);
        }
        return { key: key, points: points };
    }

    // ---------- Craft / Sticks / Map 覆盖层 ----------

    function getMainValueAt(name, t) {
        var idx = state.log.mainFieldIndexes;
        switch (name) {
            case "attitude0": return (idx && state.log.mainFrames.fieldNames.indexOf("attitude[0]") >= 0) ? state.renderer.getValueAt("main", state.log.mainFrames.fieldNames.indexOf("attitude[0]"), t) : null;
            case "attitude1": return (idx && state.log.mainFrames.fieldNames.indexOf("attitude[1]") >= 0) ? state.renderer.getValueAt("main", state.log.mainFrames.fieldNames.indexOf("attitude[1]"), t) : null;
        }
        return null;
    }

    function drawCraft() {
        var canvas = el.craftCanvas;
        if (!canvas || !state.log || !state.renderer) return;
        var ctx = canvas.getContext("2d");
        var DPR = state.renderer.pixelRatio;
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        ctx.clearRect(0, 0, 140, 140);

        if (!state.craftVisible) return;

        var t = state.renderer.cursorTime;
        var names = state.log.mainFrames.fieldNames;
        var roll = 0, pitch = 0;
        var ai0 = names.indexOf("attitude[0]"), ai1 = names.indexOf("attitude[1]");
        if (ai0 >= 0 && ai1 >= 0) {
            var r = state.renderer.getValueAt("main", ai0, t);
            var p = state.renderer.getValueAt("main", ai1, t);
            if (r !== null && p !== null) {
                roll = r / 10;
                pitch = p / 10;
            }
        }

        var cx = 70, cy = 70;
        ctx.save();
        ctx.translate(cx, cy);
        // 简化 2D 姿态显示：俯仰影响垂直压缩，横滚旋转
        ctx.rotate(-roll * Math.PI / 180);
        var squash = Math.max(0.2, 1 - Math.abs(pitch) / 90 * 0.7);
        ctx.scale(1, squash);

        // X 型机架与前向箭头，电机位置按 INAV QUADX 顺序排列。
        ctx.strokeStyle = "rgba(210,220,235,0.65)";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(-38, -38); ctx.lineTo(38, 38);
        ctx.moveTo(38, -38); ctx.lineTo(-38, 38);
        ctx.stroke();
        ctx.fillStyle = "rgba(210,220,235,0.75)";
        ctx.fillRect(-10, -13, 20, 26);
        ctx.fillStyle = "#536275";
        ctx.beginPath();
        ctx.moveTo(0, -10);
        ctx.lineTo(-6, -2);
        ctx.lineTo(6, -2);
        ctx.closePath();
        ctx.fill();
        var motorColors = ["#b0a7ee", "#82cbdc", "#e4df9b", "#ed999f"];
        var config = state.log.sysConfig;
        var low = config.motorOutputLow || config.minthrottle || 1000;
        var high = config.motorOutputHigh || config.maxthrottle || 2000;
        if (!(high > low)) { low = 1000; high = 2000; }
        var hasRpm = false;
        [[-38, -38, 3], [38, -38, 1], [-38, 38, 2], [38, 38, 0]].forEach(function (m, position) {
            var motor = m[2], rpmIndex = -1;
            ["motorRPM[", "motorRpm[", "escRPM[", "rpm["].some(function (prefix) {
                rpmIndex = names.indexOf(prefix + motor + "]"); return rpmIndex >= 0;
            });
            var field = rpmIndex >= 0 ? rpmIndex : names.indexOf("motor[" + motor + "]");
            var value = field >= 0 ? state.renderer.getValueAt("main", field, t) : null;
            var fraction = 0;
            if (value !== null && isFinite(value)) {
                if (rpmIndex >= 0) {
                    hasRpm = true;
                    var stats = state.renderer.getFieldStats({ source: "main", fieldIndex: field });
                    fraction = stats.max > 0 ? value / stats.max : 0;
                } else fraction = (value - low) / (high - low);
            }
            fraction = Math.max(0, Math.min(1, fraction));
            // Keep a small visible sector for any active motor so idle output
            // remains distinguishable from a disarmed/zero-output motor.
            if (value !== null && isFinite(value) && value > 0) fraction = Math.max(0.08, fraction);
            ctx.fillStyle = "rgba(188,201,220,0.30)";
            ctx.beginPath();
            ctx.arc(m[0], m[1], 23, 0, Math.PI * 2);
            ctx.fill();
            if (fraction > 0) {
                // Fill the rotor disk by output fraction, not just an outer ring.
                ctx.fillStyle = motorColors[position];
                ctx.beginPath();
                ctx.moveTo(m[0], m[1]);
                ctx.arc(m[0], m[1], 23, -Math.PI / 2, -Math.PI / 2 + fraction * Math.PI * 2);
                ctx.closePath();
                ctx.fill();
            }
            ctx.fillStyle = "rgba(220,230,240,0.65)";
            ctx.beginPath(); ctx.arc(m[0], m[1], 3, 0, Math.PI * 2); ctx.fill();
        });

        ctx.restore();
        ctx.fillStyle = "#cccccc";
        ctx.font = "10px Consolas, monospace";
        ctx.fillText("R " + roll.toFixed(0) + "\u00b0  P " + pitch.toFixed(0) + "\u00b0", 5, 10);
        ctx.fillText(hasRpm ? "RPM / max" : "Motor output", 5, 136);
    }

    function drawSticks() {
        var canvas = el.stickCanvas;
        if (!canvas || !state.log || !state.renderer) return;
        var ctx = canvas.getContext("2d");
        var DPR = state.renderer.pixelRatio;
        var W = canvas.width / DPR;
        var H = canvas.height / DPR;
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        ctx.clearRect(0, 0, W, H);

        if (!state.sticksVisible) return;

        var t = state.renderer.cursorTime;
        var names = state.log.mainFrames.fieldNames;

        // INAV 的 rcCommand[0..2] 是角速度目标值（很小），rcData[0..3] 才是 RC 通道值（1000-2000µs）
        var ch = [1500, 1500, 1500, 1500];
        var useRcData = names.indexOf("rcData[0]") >= 0;
        var prefix = useRcData ? "rcData" : "rcCommand";
        for (var i = 0; i < 4; i++) {
            var idx = names.indexOf(prefix + "[" + i + "]");
            if (idx >= 0) {
                var v = state.renderer.getValueAt("main", idx, t);
                if (v !== null && v !== undefined && isFinite(v)) ch[i] = v;
            }
        }

        // Mode 2：左摇杆 = 偏航(2)/油门(3)，右摇杆 = 横滚(0)/俯仰(1)
        var radius = Math.min(H * 0.27, W * 0.155);
        var leftX = W * 0.27, rightX = W * 0.73, cy = H * 0.47;

        function clamp01(v) { return Math.max(-1, Math.min(1, v)); }
        function norm(v) { return clamp01((v - 1500) / 500); }

        function drawStick(cx, cy2, hVal, vVal, labelH, labelV) {
            ctx.strokeStyle = "rgba(255,255,255,0.35)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(cx, cy2, radius, 0, Math.PI * 2);
            ctx.stroke();
            // 十字与中心框
            ctx.beginPath();
            ctx.moveTo(cx - radius, cy2); ctx.lineTo(cx + radius, cy2);
            ctx.moveTo(cx, cy2 - radius); ctx.lineTo(cx, cy2 + radius);
            ctx.stroke();
            ctx.strokeStyle = "rgba(255,255,255,0.18)";
            ctx.beginPath();
            ctx.arc(cx, cy2, radius * 0.33, 0, Math.PI * 2);
            ctx.stroke();

            var px = cx + hVal * radius;
            var py = cy2 - vVal * radius;
            ctx.fillStyle = "#ffcc00";
            ctx.beginPath();
            ctx.arc(px, py, Math.max(4, radius * 0.15), 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = "#bbbbbb";
            ctx.font = "10px 'Microsoft YaHei', sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(labelH, cx, cy2 + radius + 12);
            ctx.fillText(labelV, cx, cy2 - radius - 12);
        }

        ctx.textBaseline = "middle";
        drawStick(leftX, cy, norm(ch[2]), norm(ch[3]), L("stick.yaw"), L("stick.throttle"));
        drawStick(rightX, cy, norm(ch[0]), norm(ch[1]), L("stick.roll"), L("stick.pitch"));

        // 底部数值
        ctx.fillStyle = "#999999";
        ctx.font = "9px Consolas, monospace";
        ctx.textAlign = "center";
        ctx.fillText(ch[2] + " / " + ch[3], leftX, H - 8);
        ctx.fillText(ch[0] + " / " + ch[1], rightX, H - 8);
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
    }

    /**
     * 计算 GPS 帧的可用性掩码。
     *
     * 真实日志里的损坏 GPS 帧特征：坐标恰好等于 home、altitude=0、
     * fixType 为非法值（18/6/20/23/25/80…）、speed=0。
     * 这些帧会污染 GPS_altitude / GPS_speed 的统计值与曲线，必须剔除。
     *
     * 判定与地图清理保持一致，但语义过滤只在日志大部分帧正常时启用，
     * 避免把本来就无 GPS 定位的日志（全部 fixType=0）整段清空。
     */
    function computeGpsValidity(log) {
        var gf = log.gpsFrames;
        var n = gf.time.length;
        var mask = new Uint8Array(n);
        if (!n) return mask;

        var ci = log.gpsFieldIndexes;
        var coordValid = gf.coordValid || null;
        var altArr = ci.GPS_altitude >= 0 ? gf.fields[ci.GPS_altitude] : null;
        var fixArr = ci.GPS_fixType >= 0 ? gf.fields[ci.GPS_fixType] : null;
        var satArr = ci.GPS_numSat >= 0 ? gf.fields[ci.GPS_numSat] : null;

        var baseCount = 0, goodFix = 0, goodSat = 0, altSamples = [];
        for (var i = 0; i < n; i++) {
            if (coordValid && !coordValid[i]) continue;
            baseCount++;
            if (fixArr && (fixArr[i] === 2 || fixArr[i] === 3)) goodFix++;
            if (satArr && satArr[i] >= 4) goodSat++;
            if (altArr && altArr[i] !== null && Math.abs(altArr[i]) > 1) {
                altSamples.push(Math.abs(altArr[i]));
            }
        }

        var fixTrusted = !!fixArr && baseCount > 0 && goodFix >= baseCount * 0.8;
        var satTrusted = !!satArr && baseCount > 0 && goodSat >= baseCount * 0.8;
        var hasAltitude = altSamples.length > 0 && median(altSamples) > 20;

        for (var k = 0; k < n; k++) {
            var ok = !coordValid || !!coordValid[k];
            if (ok && satTrusted && satArr && satArr[k] < 4) ok = false;
            if (ok && hasAltitude && altArr && altArr[k] === 0) ok = false;
            if (ok && fixTrusted && fixArr && fixArr[k] !== 2 && fixArr[k] !== 3) ok = false;
            mask[k] = ok ? 1 : 0;
        }
        return mask;
    }

    function ensureGpsValidity(log) {
        if (!log || !log.gpsFrames) return null;
        if (!log.gpsValidity) log.gpsValidity = computeGpsValidity(log);
        return log.gpsValidity;
    }

    /**
     * 把 GPS 帧转换为地图坐标点集，并清洗损坏记录。
     *
     * 真实 INAV 日志里有一类高频损坏：坐标恰好等于 GPS_home、高度为 0、
     * fixType 非法（18/6/20/23/25/80…，正常只有 2 或 3）。这些点会让轨迹
     * 反复"闪现"回起飞点，在图上表现为大量汇聚到 home 的射线。
     * 必须剔除，否则地图完全不可读。
     */
    function buildMapTrack(log) {
        var gf = log.gpsFrames;
        var ci = log.gpsFieldIndexes;
        if (ci.GPS_coord[0] < 0 || ci.GPS_coord[1] < 0 || !gf.time.length) return null;

        var lats = gf.fields[ci.GPS_coord[0]];
        var lons = gf.fields[ci.GPS_coord[1]];
        var times = gf.time;
        var satArr = ci.GPS_numSat >= 0 ? gf.fields[ci.GPS_numSat] : null;
        var altArr = ci.GPS_altitude >= 0 ? gf.fields[ci.GPS_altitude] : null;
        var fixArr = ci.GPS_fixType >= 0 ? gf.fields[ci.GPS_fixType] : null;
        var speedIdx = gf.fieldNames.indexOf("GPS_speed");
        var spdArr = speedIdx >= 0 ? gf.fields[speedIdx] : null;
        var crsArr = ci.GPS_ground_course >= 0 ? gf.fields[ci.GPS_ground_course] : null;
        var validArr = gf.coordValid || null;

        var homeLat = log.home.lat;
        var homeLon = log.home.lon;

        // 1) 基础过滤：未定位、坐标缺失、卫星数过少
        var raw = [];
        for (var i = 0; i < times.length; i++) {
            if (validArr && !validArr[i]) continue;
            var la = lats[i], lo = lons[i];
            if (!isFinite(la) || !isFinite(lo)) continue;
            if (Math.abs(la) < 1000 || Math.abs(lo) < 1000) continue;
            if (satArr && satArr[i] < 4) continue;
            raw.push({
                i: i, t: times[i], lat: la, lon: lo,
                alt: altArr ? altArr[i] : null,
                fix: fixArr ? fixArr[i] : null,
                spd: spdArr ? spdArr[i] / 100 : null,
                crs: crsArr ? crsArr[i] / 10 : null
            });
        }
        if (!raw.length) return null;

        // 2) 语义过滤：整段日志有正常巡航高度时，高度=0 的点一定是损坏帧
        var altSamples = [];
        for (var a = 0; a < raw.length; a++) {
            if (raw[a].alt !== null && Math.abs(raw[a].alt) > 1) altSamples.push(Math.abs(raw[a].alt));
        }
        var medAlt = altSamples.length ? median(altSamples) : 0;
        var hasAltitude = medAlt > 20;

        // 3) 语义过滤：fixType 只有在日志中绝大多数点合法时才作为判据
        var goodFixCount = 0;
        for (var f = 0; f < raw.length; f++) {
            if (raw[f].fix === 2 || raw[f].fix === 3) goodFixCount++;
        }
        var fixTrusted = fixArr !== null && goodFixCount >= raw.length * 0.8;

        var filtered = [];
        var droppedAlt0 = 0, droppedFix = 0;
        for (var k = 0; k < raw.length; k++) {
            if (hasAltitude && raw[k].alt === 0) { droppedAlt0++; continue; }
            if (fixTrusted && !(raw[k].fix === 2 || raw[k].fix === 3)) { droppedFix++; continue; }
            filtered.push(raw[k]);
        }
        if (!filtered.length) return null;

        // 4) 投影到以 home 为原点的米制坐标（x 东，y 北）
        if (!isFinite(homeLat) || Math.abs(homeLat) < 1 || Math.abs(homeLon) < 1) {
            homeLat = filtered[0].lat;
            homeLon = filtered[0].lon;
        }
        var cosLat = Math.cos((homeLat / 1e7) * Math.PI / 180);
        for (var q = 0; q < filtered.length; q++) {
            filtered[q].x = (filtered[q].lon / 1e7 - homeLon / 1e7) * 111320 * cosLat;
            filtered[q].y = (filtered[q].lat / 1e7 - homeLat / 1e7) * 110540;
        }

        // 5) 运动学过滤：去掉"瞬间闪现"的孤立点（前后都远离 home，自己却贴到 home）
        var kinDropped = 0;
        var marks = new Array(filtered.length).fill(true);
        function prevKept(idx) {
            for (var p1 = idx - 1; p1 >= 0; p1--) if (marks[p1]) return p1;
            return -1;
        }
        function nextKept(idx) {
            for (var n1 = idx + 1; n1 < filtered.length; n1++) if (marks[n1]) return n1;
            return -1;
        }
        function legSpeed(a1, b1) {
            var dt = (filtered[b1].t - filtered[a1].t) / 1e6;
            if (dt <= 0) return 0;
            var dx = filtered[b1].x - filtered[a1].x;
            var dy = filtered[b1].y - filtered[a1].y;
            return Math.sqrt(dx * dx + dy * dy) / dt;
        }
        // 物理上限：日志中报告速度的 p99 的 2.5 倍，至少 40 m/s
        var spdSamples = [];
        for (var s = 0; s < filtered.length; s++) {
            if (filtered[s].spd !== null && filtered[s].spd > 0) spdSamples.push(filtered[s].spd);
        }
        spdSamples.sort(function (x, y) { return x - y; });
        var spdP99 = spdSamples.length ? spdSamples[Math.min(spdSamples.length - 1, Math.floor(spdSamples.length * 0.99))] : 0;
        var maxSpeed = Math.max(spdP99 * 2.5, 40);

        for (var round = 0; round < 8; round++) {
            var changed = false;
            for (var m = 0; m < filtered.length; m++) {
                if (!marks[m]) continue;
                var pv = prevKept(m), nx = nextKept(m);
                if (pv < 0 || nx < 0) continue;
                // 只有前后都超速、且跳过去能显著缩短路径时，才判为孤立闪现
                if (legSpeed(pv, m) > maxSpeed && legSpeed(m, nx) > maxSpeed) {
                    var direct = Math.sqrt(Math.pow(filtered[nx].x - filtered[pv].x, 2) + Math.pow(filtered[nx].y - filtered[pv].y, 2));
                    var via = Math.sqrt(Math.pow(filtered[m].x - filtered[pv].x, 2) + Math.pow(filtered[m].y - filtered[pv].y, 2)) +
                        Math.sqrt(Math.pow(filtered[nx].x - filtered[m].x, 2) + Math.pow(filtered[nx].y - filtered[m].y, 2));
                    if (via > direct * 1.5) { marks[m] = false; kinDropped++; changed = true; }
                }
            }
            if (!changed) break;
        }

        var pts = [];
        for (var z = 0; z < filtered.length; z++) if (marks[z]) pts.push(filtered[z]);
        if (!pts.length) return null;

        return {
            pts: pts,
            homeLat: homeLat / 1e7,
            homeLon: homeLon / 1e7,
            stats: {
                total: raw.length,
                kept: pts.length,
                droppedAlt0: droppedAlt0,
                droppedFix: droppedFix,
                droppedKin: kinDropped
            }
        };
    }

    // 地图轨迹缓存（避免播放时反复重算）
    function getMapTrack() {
        if (!state.log) return null;
        if (!state.mapTrackCache || state.mapTrackCache.log !== state.log) {
            state.mapTrackCache = { log: state.log, track: buildMapTrack(state.log) };
        }
        return state.mapTrackCache.track;
    }

    // Esri World Imagery + Boundaries/Places：无需 API key 的在线混合底图。
    var MAP_TILE_SIZE = 256;
    var MAP_TILE_MAX_ZOOM = 18;
    var MAP_IMAGERY_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
    var MAP_LABEL_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}";

    function mapTileEntry(url) {
        if (!state.mapTileCache) state.mapTileCache = {};
        if (state.mapTileCache[url]) return state.mapTileCache[url];
        var entry = { image: new Image(), ready: false, failed: false };
        entry.image.crossOrigin = "anonymous";
        entry.image.onload = function () { entry.ready = true; requestDraw(); };
        entry.image.onerror = function () { entry.failed = true; };
        entry.image.src = url;
        state.mapTileCache[url] = entry;
        return entry;
    }

    function mapTileUrl(template, z, x, y) {
        var n = Math.pow(2, z);
        x = ((x % n) + n) % n;
        return template.replace("{z}", z).replace("{x}", x).replace("{y}", y);
    }

    function lonToWorld(lon, z) { return (lon + 180) / 360 * MAP_TILE_SIZE * Math.pow(2, z); }
    function latToWorld(lat, z) {
        lat = Math.max(-85.05112878, Math.min(85.05112878, lat));
        var rad = lat * Math.PI / 180;
        return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * MAP_TILE_SIZE * Math.pow(2, z);
    }

    function drawMapBasemap(ctx, W, H, track, centerX, centerY, scale) {
        var cosLat = Math.cos(track.homeLat * Math.PI / 180);
        var centerLon = track.homeLon + centerX / (111320 * Math.max(cosLat, 0.01));
        var centerLat = track.homeLat + centerY / 110540;
        var z = Math.round(Math.log(156543.03392804097 * Math.max(cosLat, 0.01) * Math.max(scale, 0.00001)) / Math.LN2);
        z = Math.max(2, Math.min(MAP_TILE_MAX_ZOOM, z));
        var world = MAP_TILE_SIZE * Math.pow(2, z);
        var centerWorldX = lonToWorld(centerLon, z), centerWorldY = latToWorld(centerLat, z);
        var tileScale = scale * 156543.03392804097 * Math.max(cosLat, 0.01) / Math.pow(2, z);
        var minTileX = Math.floor((centerWorldX - W / 2 / tileScale) / MAP_TILE_SIZE);
        var maxTileX = Math.floor((centerWorldX + W / 2 / tileScale) / MAP_TILE_SIZE);
        var minTileY = Math.max(0, Math.floor((centerWorldY - H / 2 / tileScale) / MAP_TILE_SIZE));
        var maxTileY = Math.min(Math.pow(2, z) - 1, Math.floor((centerWorldY + H / 2 / tileScale) / MAP_TILE_SIZE));
        ctx.save();
        ctx.globalAlpha = 0.92;
        for (var ty = minTileY; ty <= maxTileY; ty++) for (var tx = minTileX; tx <= maxTileX; tx++) {
            var dx = W / 2 + (tx * MAP_TILE_SIZE - centerWorldX) * tileScale;
            var dy = H / 2 + (ty * MAP_TILE_SIZE - centerWorldY) * tileScale;
            var imageEntry = mapTileEntry(mapTileUrl(MAP_IMAGERY_URL, z, tx, ty));
            if (imageEntry.ready) ctx.drawImage(imageEntry.image, dx, dy, MAP_TILE_SIZE * tileScale, MAP_TILE_SIZE * tileScale);
        }
        ctx.globalAlpha = 1;
        for (ty = minTileY; ty <= maxTileY; ty++) for (tx = minTileX; tx <= maxTileX; tx++) {
            dx = W / 2 + (tx * MAP_TILE_SIZE - centerWorldX) * tileScale;
            dy = H / 2 + (ty * MAP_TILE_SIZE - centerWorldY) * tileScale;
            var labelEntry = mapTileEntry(mapTileUrl(MAP_LABEL_URL, z, tx, ty));
            if (labelEntry.ready) ctx.drawImage(labelEntry.image, dx, dy, MAP_TILE_SIZE * tileScale, MAP_TILE_SIZE * tileScale);
        }
        ctx.restore();
        ctx.fillStyle = "rgba(0,0,0,0.55)";
        ctx.fillRect(W - 245, H - 18, 240, 14);
        ctx.fillStyle = "#eeeeee";
        ctx.font = "9px Arial, sans-serif";
        ctx.fillText("© Esri, Maxar, Earthstar Geographics", W - 240, H - 8);
    }

    /**
     * 在地图上绘制飞机图标（机头朝向航向）。
     * headingDeg：0 = 北（屏幕上方），90 = 东（屏幕右侧）。
     */
    function drawAircraftMarker(ctx, x, y, headingDeg) {
        ctx.save();
        ctx.translate(x, y);

        // 半透明底圈：在深色地图与轨迹上保持可见
        ctx.beginPath();
        ctx.arc(0, 0, 11, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(10, 14, 20, 0.55)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 68, 68, 0.55)";
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.rotate((headingDeg || 0) * Math.PI / 180);

        // 俯视视角的飞机轮廓（机头朝上）
        var s = 8;
        ctx.beginPath();
        ctx.moveTo(0, -s * 1.35);              // 机头
        ctx.lineTo(s * 0.22, -s * 0.45);       // 前机身
        ctx.lineTo(s * 1.15, s * 0.05);        // 右翼前缘
        ctx.lineTo(s * 1.15, s * 0.38);        // 右翼后缘
        ctx.lineTo(s * 0.22, s * 0.18);        // 右翼根
        ctx.lineTo(s * 0.20, s * 0.82);        // 后机身
        ctx.lineTo(s * 0.62, s * 0.95);        // 右平尾
        ctx.lineTo(s * 0.62, s * 1.18);
        ctx.lineTo(0, s * 1.02);               // 尾锥
        ctx.lineTo(-s * 0.62, s * 1.18);
        ctx.lineTo(-s * 0.62, s * 0.95);
        ctx.lineTo(-s * 0.20, s * 0.82);
        ctx.lineTo(-s * 0.22, s * 0.18);
        ctx.lineTo(-s * 1.15, s * 0.38);
        ctx.lineTo(-s * 1.15, s * 0.05);
        ctx.lineTo(-s * 0.22, -s * 0.45);
        ctx.closePath();

        ctx.fillStyle = "#ff4444";
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.restore();
    }

    function drawMap() {
        var canvas = el.mapCanvas;
        if (!canvas || !state.log || !state.renderer) return;
        var ctx = canvas.getContext("2d");
        var DPR = state.renderer.pixelRatio;
        var W = canvas.width / DPR;
        var H = canvas.height / DPR;
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        ctx.clearRect(0, 0, W, H);

        if (!state.mapVisible) return;

        ctx.textBaseline = "top";
        ctx.textAlign = "left";

        var gf = state.log.gpsFrames;
        var ci = state.log.gpsFieldIndexes;
        if (ci.GPS_coord[0] < 0 || ci.GPS_coord[1] < 0 || !gf.time.length) {
            ctx.fillStyle = "#cccccc";
            ctx.font = "13px 'Microsoft YaHei', sans-serif";
            ctx.fillText(L("map.noGpsCoord"), 12, 14);
            return;
        }

        var track = getMapTrack();
        if (!track || !track.pts.length) {
            ctx.fillStyle = "#cccccc";
            ctx.font = "13px 'Microsoft YaHei', sans-serif";
            ctx.fillText(L("map.noValidPoints"), 12, 14);
            return;
        }

        var pts = track.pts;
        var homeLat = track.homeLat;
        var homeLon = track.homeLon;

        // 自动适配范围（含 home）
        var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (var p = 0; p < pts.length; p++) {
            if (pts[p].x < minX) minX = pts[p].x;
            if (pts[p].x > maxX) maxX = pts[p].x;
            if (pts[p].y < minY) minY = pts[p].y;
            if (pts[p].y > maxY) maxY = pts[p].y;
        }
        minX = Math.min(minX, 0); maxX = Math.max(maxX, 0);
        minY = Math.min(minY, 0); maxY = Math.max(maxY, 0);

        var spanX = maxX - minX, spanY = maxY - minY;
        var span = Math.max(spanX, spanY, 1); // 至少 1 米，避免静止时比例尺爆炸
        var margin = 46;
        var fitScale = Math.min((W - margin * 2) / span, (H - margin * 2) / span);

        // 视图变换：手动缩放/平移优先，否则自动适配
        var scale, centerX, centerY;
        if (state.mapView && state.mapZoomFixed) {
            scale = state.mapView.scale;
            centerX = state.mapView.cx;
            centerY = state.mapView.cy;
        } else {
            scale = fitScale;
            centerX = (minX + maxX) / 2;
            centerY = (minY + maxY) / 2;
        }
        var offX = W / 2 - centerX * scale;
        var offY = H / 2 + centerY * scale;   // 地图 y 轴向上，屏幕 y 轴向下
        function px(x) { return offX + x * scale; }
        function py(y) { return offY - y * scale; }

        drawMapBasemap(ctx, W, H, track, centerX, centerY, scale);

        // 轨迹
        ctx.strokeStyle = "#33aaff";
        ctx.lineWidth = 2;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.beginPath();
        for (var q = 0; q < pts.length; q++) {
            var sx = px(pts[q].x), sy = py(pts[q].y);
            if (q === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        // 起点
        ctx.fillStyle = "#66dd66";
        ctx.beginPath();
        ctx.arc(px(pts[0].x), py(pts[0].y), 4, 0, Math.PI * 2);
        ctx.fill();

        // Home 标记
        ctx.fillStyle = "#ffaa00";
        ctx.beginPath();
        ctx.arc(px(0), py(0), 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = "11px 'Microsoft YaHei', sans-serif";
        ctx.fillText(L("map.home"), px(0) + 7, py(0) - 6);

        // 当前位置（光标时间处最近的 GPS 点）
        var t = state.renderer.cursorTime;
        var curIdx = 0;
        for (var r = 0; r < pts.length; r++) {
            if (pts[r].t <= t) curIdx = r;
            else break;
        }
        var cur = pts[curIdx];
        var cxp = px(cur.x), cyp = py(cur.y);

        // 机头始终指向下一帧有效轨迹点；到轨迹末尾时回退到上一段方向。
        var heading = null;
        var next = null;
        for (var ni = curIdx + 1; ni < pts.length; ni++) {
            if (pts[ni].x !== cur.x || pts[ni].y !== cur.y) {
                next = pts[ni];
                break;
            }
        }
        if (next) {
            heading = Math.atan2(next.x - cur.x, next.y - cur.y) * 180 / Math.PI;
        } else {
            for (var pi = curIdx - 1; pi >= 0; pi--) {
                if (pts[pi].x !== cur.x || pts[pi].y !== cur.y) {
                    heading = Math.atan2(cur.x - pts[pi].x, cur.y - pts[pi].y) * 180 / Math.PI;
                    break;
                }
            }
        }
        if (heading === null) heading = 0;
        drawAircraftMarker(ctx, cxp, cyp, heading);

        // 比例尺（自动选择 1/2/5 × 10^n 米）
        var targetMeters = (W / scale) / 4;
        var pow = Math.pow(10, Math.floor(Math.log10(Math.max(targetMeters, 1e-3))));
        var niceMeters = pow;
        if (targetMeters / pow >= 5) niceMeters = 5 * pow;
        else if (targetMeters / pow >= 2) niceMeters = 2 * pow;
        var barPx = niceMeters * scale;
        var bx = 14, by = H - 18;
        ctx.strokeStyle = "#dddddd";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(bx, by - 5); ctx.lineTo(bx, by);
        ctx.lineTo(bx + barPx, by); ctx.lineTo(bx + barPx, by - 5);
        ctx.stroke();
        ctx.fillStyle = "#dddddd";
        ctx.font = "10px Consolas, monospace";
        ctx.fillText(niceMeters >= 1000 ? (niceMeters / 1000) + " km" : niceMeters.toFixed(niceMeters < 10 ? 1 : 0) + " m", bx, by - 17);

        // 信息
        ctx.fillStyle = "#9dd0ff";
        ctx.font = "11px Consolas, monospace";
        ctx.fillText(L("map.lat") + " " + (cur.lat / 1e7).toFixed(7) + "   " + L("map.lon") + " " + (cur.lon / 1e7).toFixed(7), 12, 12);
        ctx.fillStyle = "#999999";
        var st = track.stats;
        var dropped = st.total - st.kept;
        var rangeText = span >= 1000 ? (span / 1000).toFixed(2) + " km" : span.toFixed(0) + " m";
        var info = L("map.waypoints") + " " + st.kept + "    " + L("map.range") + " " + rangeText;
        if (dropped > 0) info += "    " + L("map.dropped", { n: dropped });
        ctx.fillText(info, 12, 28);

        // 缩放提示
        if (state.mapZoomFixed) {
            ctx.fillStyle = "#777777";
            ctx.font = "10px 'Microsoft YaHei', sans-serif";
            ctx.textAlign = "right";
            ctx.fillText(L("map.zoomHint"), W - 10, 12);
            ctx.textAlign = "left";
        }
    }

    function median(values) {
        if (!values.length) return NaN;
        var sorted = values.slice().sort(function (a, b) { return a - b; });
        var mid = sorted.length >> 1;
        return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }

    function upperBoundIdx(arr, value) {
        var lo = 0, hi = arr.length;
        while (lo < hi) {
            var mid = (lo + hi) >> 1;
            if (arr[mid] <= value) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    // ---------- 地图交互（缩放 / 平移） ----------

    // 当前视图参数（与 drawMap 使用完全一致的规则）
    function currentMapView() {
        var track = getMapTrack();
        var canvas = el.mapCanvas;
        if (!track || !track.pts.length || !canvas || !state.renderer) return null;
        var DPR = state.renderer.pixelRatio;
        var W = canvas.width / DPR, H = canvas.height / DPR;

        var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        var pts = track.pts;
        for (var i = 0; i < pts.length; i++) {
            if (pts[i].x < minX) minX = pts[i].x;
            if (pts[i].x > maxX) maxX = pts[i].x;
            if (pts[i].y < minY) minY = pts[i].y;
            if (pts[i].y > maxY) maxY = pts[i].y;
        }
        minX = Math.min(minX, 0); maxX = Math.max(maxX, 0);
        minY = Math.min(minY, 0); maxY = Math.max(maxY, 0);
        var span = Math.max(maxX - minX, maxY - minY, 1);
        var margin = 46;
        var fitScale = Math.min((W - margin * 2) / span, (H - margin * 2) / span);

        if (state.mapView && state.mapZoomFixed) return state.mapView;
        return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, scale: fitScale };
    }

    function bindMapMouse() {
        var canvas = el.mapCanvas;
        if (!canvas) return;

        var dragging = false;
        var dragMoved = false;
        var dragStartX = 0, dragStartY = 0;
        var dragStartView = null;

        // 屏幕坐标 -> 地图坐标（米）
        function screenToMap(clientX, clientY, view) {
            var rect = canvas.getBoundingClientRect();
            var DPR = state.renderer ? state.renderer.pixelRatio : 1;
            var W = rect.width, H = rect.height;
            var x = (clientX - rect.left) - W / 2;
            var y = (clientY - rect.top) - H / 2;
            return { x: view.cx + x / view.scale, y: view.cy - y / view.scale };
        }

        canvas.addEventListener("wheel", function (e) {
            if (!state.mapVisible || !state.log) return;
            e.preventDefault();
            e.stopPropagation();
            var view = currentMapView();
            if (!view) return;
            var before = screenToMap(e.clientX, e.clientY, view);
            var factor = Math.pow(1.0015, -e.deltaY); // 向上滚 = 放大
            factor = Math.max(0.2, Math.min(5, factor));
            var newScale = Math.max(0.02, Math.min(200, view.scale * factor));
            // 保持鼠标下的地图点不动
            var rect = canvas.getBoundingClientRect();
            var mx = (e.clientX - rect.left) - rect.width / 2;
            var my = (e.clientY - rect.top) - rect.height / 2;
            var cx = before.x - mx / newScale;
            var cy = before.y + my / newScale;
            state.mapView = { cx: cx, cy: cy, scale: newScale };
            state.mapZoomFixed = true;
            requestDraw(true);
        }, { passive: false });

        canvas.addEventListener("mousedown", function (e) {
            if (!state.mapVisible || !state.log || e.button !== 0) return;
            var view = currentMapView();
            if (!view) return;
            dragging = true;
            dragMoved = false;
            dragStartX = e.clientX;
            dragStartY = e.clientY;
            dragStartView = { cx: view.cx, cy: view.cy, scale: view.scale };
            e.preventDefault();
        });

        window.addEventListener("mousemove", function (e) {
            if (!dragging || !state.mapVisible) return;
            var dx = e.clientX - dragStartX;
            var dy = e.clientY - dragStartY;
            if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragMoved = true;
            state.mapView = {
                cx: dragStartView.cx - dx / dragStartView.scale,
                cy: dragStartView.cy + dy / dragStartView.scale,
                scale: dragStartView.scale
            };
            state.mapZoomFixed = true;
            requestDraw(true);
        });

        window.addEventListener("mouseup", function () {
            if (!dragging) return;
            dragging = false;
        });

        // 双击复位到自动适配
        canvas.addEventListener("dblclick", function (e) {
            if (!state.mapVisible || !state.log) return;
            e.preventDefault();
            state.mapView = null;
            state.mapZoomFixed = false;
            requestDraw(true);
        });
    }

    // ---------- 播放 ----------

    function play() {
        if (!state.log || !state.renderer) return;
        if (state.renderer.cursorTime >= state.log.mainFrames.time[state.log.mainFrames.time.length - 1]) {
            state.renderer.cursorTime = state.log.mainFrames.time[0];
        }
        state.playing = true;
        if (state.renderer) {
            state.renderer.playing = true;
        }
        state.lastFrameTime = performance.now();
        el.playIcon.classList.add("hiddenElement");
        el.pauseIcon.classList.remove("hiddenElement");
        if (state.video && state.videoVisible) {
            syncVideoToCursor();
            state.video.play().catch(function () { });
        }
        playbackLoop();
    }

    function pause() {
        state.playing = false;
        if (state.renderer) state.renderer.playing = false;
        el.playIcon.classList.remove("hiddenElement");
        el.pauseIcon.classList.add("hiddenElement");
        if (state.video && state.videoVisible) {
            state.video.pause();
        }
        // 暂停后立即重绘；整段日志固定 Y 轴量程保持不变
        requestDraw();
    }

    function playbackLoop() {
        if (!state.playing) return;
        var now = performance.now();
        var dt = (now - state.lastFrameTime) / 1000;
        state.lastFrameTime = now;

        var renderer = state.renderer;
        var t = renderer.cursorTime + dt * 1000000 * state.playbackRate;

        var times = state.log.mainFrames.time;
        var lastT = times[times.length - 1];

        if (t >= lastT) {
            t = lastT;
            pause();
            updatePlayPauseIcon();
        }
        renderer.cursorTime = t;

        // 视频跟随时，以视频为基准
        if (state.video && state.videoVisible && !state.video.paused && state.video.readyState >= 2) {
            var videoTime = state.video.currentTime - state.videoOffset;
            renderer.cursorTime = Math.max(0, videoTime) * 1000000;
        }

        // 缩放播放时让可见片段跟随播放进度（吸附像素列后，小容差也无需频繁全量重算）
        renderer.followCursor(0.5, 0.0006);

        requestDraw();
        requestAnimationFrame(playbackLoop);
    }

    function updatePlayPauseIcon() {
        if (state.playing) {
            el.playIcon.classList.add("hiddenElement");
            el.pauseIcon.classList.remove("hiddenElement");
        } else {
            el.playIcon.classList.remove("hiddenElement");
            el.pauseIcon.classList.add("hiddenElement");
        }
    }

    function syncVideoToCursor() {
        if (!state.video) return;
        var target = state.renderer.cursorTime / 1000000 + state.videoOffset;
        if (target < 0) target = 0;
        if (state.video.duration && target > state.video.duration) target = state.video.duration;
        if (Math.abs(state.video.currentTime - target) > 0.05) {
            state.video.currentTime = target;
        }
    }

    function jumpToStart() {
        if (!state.log) return;
        pause();
        state.renderer.cursorTime = state.log.mainFrames.time[0];
        requestDraw();
    }

    function jumpToEnd() {
        if (!state.log) return;
        pause();
        var t = state.log.mainFrames.time;
        state.renderer.cursorTime = t[t.length - 1];
        requestDraw();
    }

    function stepBack() {
        if (!state.log) return;
        pause();
        var t = state.log.mainFrames.time;
        var cur = state.renderer.cursorTime;
        // 找当前时间之前最近的不同时间帧
        var idx = upperBoundIdx(t, cur) - 1;
        if (idx > 0) idx--;
        if (idx >= 0) state.renderer.cursorTime = t[idx];
        requestDraw();
    }

    function stepForward() {
        if (!state.log) return;
        pause();
        var t = state.log.mainFrames.time;
        var cur = state.renderer.cursorTime;
        var idx = upperBoundIdx(t, cur);
        if (idx < t.length) state.renderer.cursorTime = t[idx];
        requestDraw();
    }

    // ---------- 鼠标交互 ----------

    function bindGraphMouse() {
        var canvas = el.graphCanvas;
        var dragging = false;
        var dragStartX = 0;
        var dragStartTime = 0;
        var moved = false;

        function canvasTime(e) {
            var rect = canvas.getBoundingClientRect();
            var x = e.clientX - rect.left;
            return state.renderer.xToTime(x, rect.width);
        }

        canvas.addEventListener("mousedown", function (e) {
            if (!state.renderer || !state.log) return;
            dragging = true;
            moved = false;
            dragStartX = e.clientX;
            dragStartTime = state.renderer.cursorTime;
            e.preventDefault();
        });

        window.addEventListener("mousemove", function (e) {
            if (!dragging || !state.renderer) return;
            if (Math.abs(e.clientX - dragStartX) > 3) moved = true;
            var t = canvasTime(e);
            state.renderer.cursorTime = Math.max(state.log.mainFrames.time[0], Math.min(t, state.log.mainFrames.time[state.log.mainFrames.time.length - 1]));
            requestDraw();
        });

        window.addEventListener("mouseup", function (e) {
            if (!dragging) return;
            dragging = false;
            if (!moved) {
                // 单击：设置光标
                var t = canvasTime(e);
                if (state.log) {
                    state.renderer.cursorTime = Math.max(state.log.mainFrames.time[0], Math.min(t, state.log.mainFrames.time[state.log.mainFrames.time.length - 1]));
                }
                requestDraw();
            }
        });

        canvas.addEventListener("wheel", function (e) {
            if (!state.renderer) return;
            e.preventDefault();
            var rect = canvas.getBoundingClientRect();
            var x = e.clientX - rect.left;
            var t = state.renderer.xToTime(x, rect.width);
            var factor = e.deltaY > 0 ? 1.25 : 0.8;
            state.renderer.zoomAround(t, factor);
            requestDraw();
        }, { passive: false });

        // 触摸支持
        var touchStart = null;
        canvas.addEventListener("touchstart", function (e) {
            if (!state.renderer) return;
            touchStart = e.touches[0];
            dragging = true;
            moved = false;
        }, { passive: true });
        canvas.addEventListener("touchmove", function (e) {
            if (!dragging || !touchStart || !state.renderer || !state.log) return;
            moved = true;
            var t = canvasTime(e.touches[0]);
            state.renderer.cursorTime = Math.max(state.log.mainFrames.time[0], Math.min(t, state.log.mainFrames.time[state.log.mainFrames.time.length - 1]));
            requestDraw();
        }, { passive: true });
        canvas.addEventListener("touchend", function () {
            dragging = false;
            touchStart = null;
        });

        // Seekbar 交互
        var sb = el.seekbarCanvas;
        function seekbarTime(e) {
            var rect = sb.getBoundingClientRect();
            var x = e.clientX - rect.left;
            var t = state.log.mainFrames.time;
            var span = t[t.length - 1] - t[0];
            var pad = span * 0.02;
            var start = t[0] - pad, end = t[t.length - 1] + pad;
            return start + (x / rect.width) * (end - start);
        }
        sb.addEventListener("mousedown", function (e) {
            if (!state.renderer || !state.log) return;
            var t = seekbarTime(e);
            state.renderer.cursorTime = Math.max(state.log.mainFrames.time[0], Math.min(t, state.log.mainFrames.time[state.log.mainFrames.time.length - 1]));
            requestDraw();
            var moveHandler = function (ev) {
                var t2 = seekbarTime(ev);
                state.renderer.cursorTime = Math.max(state.log.mainFrames.time[0], Math.min(t2, state.log.mainFrames.time[state.log.mainFrames.time.length - 1]));
                requestDraw();
            };
            var upHandler = function () {
                window.removeEventListener("mousemove", moveHandler);
                window.removeEventListener("mouseup", upHandler);
            };
            window.addEventListener("mousemove", moveHandler);
            window.addEventListener("mouseup", upHandler);
        });
    }

    // ---------- 覆盖层显示 ----------

    function updateOverlayVisibility() {
        $("#spectrum-panel").hidden = !state.spectrumVisible;
        toggleButtonActive("#btn-view-spectrum", state.spectrumVisible);
        $("#btn-view-spectrum").setAttribute("aria-pressed", String(state.spectrumVisible));
        el.video.style.display = (state.videoVisible && state.video) ? "block" : "none";
        el.craftCanvas.style.display = state.craftVisible ? "block" : "none";
        el.stickCanvas.style.display = state.sticksVisible ? "block" : "none";
        el.mapCanvas.style.display = state.mapVisible ? "block" : "none";
        $("#log-field-values").classList.toggle("hiddenElement", !state.tableVisible);
        toggleButtonActive("#btn-view-video", state.videoVisible);
        toggleButtonActive("#btn-view-craft", state.craftVisible);
        toggleButtonActive("#btn-view-sticks", state.sticksVisible);
        toggleButtonActive("#btn-view-map", state.mapVisible);
        toggleButtonActive("#btn-view-table", state.tableVisible);
        updateBackdrop();
    }

    /**
     * 背景图只在"没有视频画面"时显示。
     * 视频可见且已加载时，画面本身即背景，隐藏背景图避免干扰。
     */
    function updateBackdrop() {
        var bd = $("#app-backdrop");
        if (!bd) return;
        var videoActive = state.videoVisible && state.video && state.video.src &&
            state.video.readyState >= 2 && state.video.style.display !== "none";
        bd.classList.toggle("app-backdrop-hidden", !!videoActive);
    }

    function toggleButtonActive(sel, active) {
        var btn = $(sel);
        if (btn) btn.classList.toggle("active", active);
    }

    // ---------- 导出 ----------

    function exportCSV() {
        if (!state.log) return;
        var lines = [];
        var log = state.log;
        var sysConfig = log.sysConfig;
        var mf = log.mainFrames;
        var sf = log.slowFrames;
        var idx = log.mainFieldIndexes;
        var sidx = log.slowFieldIndexes;

        // 头行
        var headerParts = [];
        for (var i = 0; i < mf.fieldNames.length; i++) {
            var name = mf.fieldNames[i];
            var unit = "";
            if (i === idx.time) unit = " (us)";
            else if (i === idx.vbatLatest) unit = " (V)";
            else if (i === idx.amperageLatest) unit = " (A)";
            else if (i === idx.BaroAlt) unit = " (cm)";
            else if (i >= idx.gyroADC[0] && i <= idx.gyroADC[2]) unit = " (raw)";
            else if (i >= idx.accSmooth[0] && i <= idx.accSmooth[2]) unit = " (raw)";
            headerParts.push(name + unit);
        }
        // 官方 blackbox_decode 在主帧字段之后输出累计能耗列（存在电流传感器时）
        if (idx.amperageLatest >= 0) {
            headerParts.push("energyCumulative (mAh)");
        }
        for (var s = 0; s < sf.fieldNames.length; s++) {
            if (s === sidx.flightModeFlags2) continue; // 已合并进 flightModeFlags
            var sname = sf.fieldNames[s];
            var sunit = "";
            if (s === sidx.flightModeFlags || s === sidx.stateFlags || s === sidx.failsafePhase) sunit = " (flags)";
            headerParts.push(sname + sunit);
        }
        lines.push(headerParts.join(","));

        // 数据行
        var slowIdxAt = 0;
        var energyMah = 0;
        var lastEnergyTime = 0;
        for (var row = 0; row < mf.count; row++) {
            var parts = [];
            for (var f = 0; f < mf.fieldNames.length; f++) {
                var v = mf.fields[f][row];
                parts.push(formatCsvMainField(f, v));
            }
            // 电流积分（与官方 battery.c currentMeterUpdateMeasured 一致）
            var rowTime = mf.time[row];
            if (idx.amperageLatest >= 0) {
                var adc = mf.fields[idx.amperageLatest][row];
                var milliamps = (adc === null || isNaN(adc)) ? 0 :
                    (sysConfig.vbatType === "INAV_V2" ? adc * 10 : INavLogParser.amperageADCToMilliamps(sysConfig, adc >>> 0));
                if (lastEnergyTime !== 0 && rowTime > lastEnergyTime) {
                    energyMah += milliamps * (rowTime - lastEnergyTime) / 3600000000; // µA·h -> mAh
                }
                lastEnergyTime = rowTime;
                parts.push(String(Math.round(energyMah)));
            }
            // 当前主帧时间对应的 slow 帧（最后一个 <= time 的；尚无 slow 帧时输出初始零值）
            while (slowIdxAt < sf.time.length - 1 && sf.time[slowIdxAt + 1] <= rowTime) slowIdxAt++;
            var slowAvailable = sf.time.length > 0 && sf.time[slowIdxAt] <= rowTime;
            for (var s2 = 0; s2 < sf.fieldNames.length; s2++) {
                if (s2 === sidx.flightModeFlags2) continue;
                var sv = slowAvailable ? sf.fields[s2][slowIdxAt] : 0;
                parts.push(formatCsvSlowField(s2, sv));
            }
            lines.push(parts.join(","));
        }

        function formatCsvMainField(f, v) {
            if (v === null || v === undefined || isNaN(v)) return "";
            if (f === idx.time) return String(v); // µs
            if (f === idx.vbatLatest) {
                return (sysConfig.vbatType === "INAV_V2" ? v / 100 : INavLogParser.vbatADCToMillivolts(sysConfig, v >>> 0) / 1000).toFixed(3);
            }
            if (f === idx.amperageLatest) {
                return (sysConfig.vbatType === "INAV_V2" ? v / 100 : INavLogParser.amperageADCToMilliamps(sysConfig, v >>> 0) / 1000).toFixed(3);
            }
            if (f === idx.BaroAlt) return String(v);
            return String(v);
        }

        function formatCsvSlowField(s, v) {
            if (v === null || v === undefined || isNaN(v)) return "";
            if (s === sidx.flightModeFlags) {
                var f2 = (slowAvailable && sidx.flightModeFlags2 >= 0 && slowIdxAt < sf.fields[sidx.flightModeFlags2].length) ? sf.fields[sidx.flightModeFlags2][slowIdxAt] : 0;
                return InavNames.flightModeToString(v, f2 || 0, sysConfig.rcModes === "INAV_V8");
            }
            if (s === sidx.stateFlags) return InavNames.flightStateToString(v);
            if (s === sidx.failsafePhase) return InavNames.failsafePhaseToString(v);
            return String(v);
        }

        downloadText(state.fileName.replace(/\.[^.]+$/, "") + ".01.csv", lines.join("\n"), "text/csv");
    }

    function exportGPX() {
        if (!state.log) return;
        var log = state.log;
        var gf = log.gpsFrames;
        var ci = log.gpsFieldIndexes;
        if (ci.GPS_coord[0] < 0 || ci.GPS_coord[1] < 0 || !gf.time.length) {
            alert(L("export.noGps"));
            return;
        }

        var lines = [];
        lines.push('<?xml version="1.0" encoding="UTF-8"?>');
        lines.push('<gpx creator="inav-blackbox-reader v' + VERSION + ' (blackbox_decode compatible)" version="1.1" xmlns="http://www.topografix.com/GPX/1/1">');
        lines.push("<metadata><name>Blackbox flight log</name></metadata>");
        lines.push("<trk><name>Blackbox flight log</name><trkseg>");

        var logStart = log.sysConfig.logStartTime || 0;

        // 与地图一致：使用清洗后的轨迹，避免损坏帧（坐标闪现到 home）污染航点
        var track = getMapTrack();
        if (!track || !track.pts.length) {
            alert(L("export.noValidGps"));
            return;
        }

        for (var i = 0; i < track.pts.length; i++) {
            var lat = track.pts[i].lat / 10000000;
            var lon = track.pts[i].lon / 10000000;
            var alt = track.pts[i].alt !== null ? track.pts[i].alt : 0;

            var latDeg = Math.trunc(lat);
            var lonDeg = Math.trunc(lon);
            var latFrac = Math.abs(lat - Math.trunc(lat)) * 10000000;
            var lonFrac = Math.abs(lon - Math.trunc(lon)) * 10000000;
            var latSign = (lat < 0 && latDeg === 0) ? "-" : "";
            var lonSign = (lon < 0 && lonDeg === 0) ? "-" : "";

            var line = '  <trkpt lat="' + latSign + latDeg + "." + Math.round(latFrac).toString().padStart(7, "0")
                + '" lon="' + lonSign + lonDeg + "." + Math.round(lonFrac).toString().padStart(7, "0")
                + '"><ele>' + alt + "</ele>";
            if (logStart) {
                var absTime = logStart + track.pts[i].t / 1000000;
                line += "<time>" + new Date(absTime * 1000).toISOString() + "</time>";
            }
            line += "</trkpt>";
            lines.push(line);
        }

        lines.push("</trkseg></trk>");
        lines.push("</gpx>");

        downloadText(state.fileName.replace(/\.[^.]+$/, "") + ".gpx", lines.join("\n"), "application/gpx+xml");
    }

    function downloadText(fileName, text, mime) {
        var blob = new Blob([text], { type: mime + ";charset=utf-8" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    }

    // ---------- 对话框 ----------

    function openHeaderDialog() {
        if (!state.log) return;
        var dlg = $("#dlg-header");
        if (!dlg) return;
        var sc = state.log.sysConfig;
        var html = "";
        html += "<table class='table table-condensed'>";
        html += headerRow("Firmware revision", sc.firmwareRevision || "-");
        html += headerRow("Firmware type", sc.firmwareType);
        html += headerRow("Data version", sc.dataVersion);
        html += headerRow("I interval", sc.frameIntervalI);
        html += headerRow("P interval", sc.frameIntervalPNum + "/" + sc.frameIntervalPDenom);
        html += headerRow("minthrottle", sc.minthrottle);
        html += headerRow("maxthrottle", sc.maxthrottle);
        html += headerRow("motorOutput", sc.motorOutputLow + ", " + sc.motorOutputHigh);
        html += headerRow("rcRate", sc.rcRate);
        html += headerRow("vbatscale", sc.vbatscale);
        html += headerRow("vbatref", sc.vbatref);
        html += headerRow("vbatcellvoltage", sc.vbatmincellvoltage + ", " + sc.vbatwarningcellvoltage + ", " + sc.vbatmaxcellvoltage);
        html += headerRow("currentMeter", sc.currentMeterOffset + ", " + sc.currentMeterScale);
        html += headerRow("gyro.scale", "0x" + floatToHex(sc.gyroScaleHeader) + " (" + sc.gyroScaleHeader.toFixed(8) + ")");
        html += headerRow("acc_1G", sc.acc_1G);
        html += headerRow("Log start datetime", sc.logStartTime ? new Date(sc.logStartTime * 1000).toISOString() : "-");
        html += headerRow(L("dlg.header.logSegments"), state.logs.length);
        html += "</table>";

        // 字段定义
        html += "<h5>" + escapeHtml(L("dlg.header.mainFields")) + "</h5>";
        html += "<table class='table table-condensed'><thead><tr><th>" + escapeHtml(L("dlg.header.colField")) + "</th><th>signed</th><th>predictor</th><th>encoding</th></tr></thead><tbody>";
        var fd = state.log.fieldDefs.I;
        for (var i = 0; i < fd.fieldCount; i++) {
            html += "<tr><td>" + escapeHtml(fd.fieldName[i]) + "</td><td>" + (fd.fieldSigned[i] || 0) + "</td><td>" + (fd.predictor[i] || 0) + "</td><td>" + (fd.encoding[i] || 0) + "</td></tr>";
        }
        html += "</tbody></table>";

        dlg.querySelector(".modal-body").innerHTML = html;
        dlg.style.display = "flex";
    }

    function floatToHex(f) {
        var buf = new ArrayBuffer(4);
        var dv = new DataView(buf);
        dv.setFloat32(0, f, true);
        return ("0000000" + dv.getUint32(0, true).toString(16)).slice(-8);
    }

    function headerRow(name, value) {
        return "<tr><td class='header-key'>" + escapeHtml(name) + "</td><td>" + escapeHtml(String(value)) + "</td></tr>";
    }

    function closeHeaderDialog() {
        var dlg = $("#dlg-header");
        if (dlg) dlg.style.display = "none";
    }

    // ---------- 图形设置对话框 ----------

    function openGraphSetup() {
        if (!state.log) return;
        var dlg = $("#dlg-graph-setup");
        var list = $("#graph-setup-list");
        if (!dlg || !list) return;

        list.innerHTML = "";
        state.graphs.forEach(function (graph, gi) {
            var div = document.createElement("div");
            div.className = "graph-setup-item";

            var titleRow = document.createElement("div");
            titleRow.className = "graph-setup-title";
            var titleInput = document.createElement("input");
            titleInput.type = "text";
            titleInput.value = graph.title;
            titleInput.addEventListener("input", function () {
                graph.title = this.value || L("graph.defaultTitle");
            });
            var removeBtn = document.createElement("button");
            removeBtn.textContent = L("btn.deleteGraph");
            removeBtn.className = "btn btn-default btn-sm";
            removeBtn.addEventListener("click", function () {
                state.graphs.splice(gi, 1);
                openGraphSetup();
                renderLegend();
                requestDraw();
            });
            titleRow.appendChild(titleInput);
            titleRow.appendChild(removeBtn);
            div.appendChild(titleRow);

            var pensDiv = document.createElement("div");
            pensDiv.className = "graph-setup-pens";
            graph.pens.forEach(function (pen, pi) {
                var row = document.createElement("div");
                row.className = "graph-setup-pen";

                var colorInput = document.createElement("input");
                colorInput.type = "color";
                colorInput.value = pen.color;
                colorInput.title = L("graph.color");
                colorInput.addEventListener("input", function () {
                    pen.color = this.value;
                    renderLegend();
                    requestDraw();
                });

                var select = buildFieldSelect(pen.source, pen.fieldIndex);
                select.addEventListener("change", function () {
                    var val = this.value.split(":");
                    pen.source = val[0];
                    pen.fieldIndex = +val[1];
                    pen.label = val[2] ? fieldNameOf(pen) : pen.label;
                    configurePenForField(pen);
                    renderLegend();
                    requestDraw();
                });

                var removePenBtn = document.createElement("button");
                removePenBtn.textContent = "\u00d7";
                removePenBtn.className = "btn btn-default btn-sm";
                removePenBtn.title = L("btn.removePen");
                removePenBtn.addEventListener("click", function () {
                    graph.pens.splice(pi, 1);
                    openGraphSetup();
                    renderLegend();
                    requestDraw();
                });

                row.appendChild(colorInput);
                row.appendChild(select);
                row.appendChild(removePenBtn);
                pensDiv.appendChild(row);
            });
            div.appendChild(pensDiv);

            var addPenBtn = document.createElement("button");
            addPenBtn.textContent = L("btn.addPen");
            addPenBtn.className = "btn btn-default btn-sm";
            addPenBtn.addEventListener("click", function () {
                var sel = buildFieldSelect("main", 1);
                var val = sel.value.split(":");
                var newPen = {
                    label: val[2],
                    source: val[0],
                    fieldIndex: +val[1],
                    color: GraphConst.PEN_COLORS[graph.pens.length % GraphConst.PEN_COLORS.length],
                    visible: true
                };
                configurePenForField(newPen);
                graph.pens.push(newPen);
                openGraphSetup();
                renderLegend();
                requestDraw();
            });
            div.appendChild(addPenBtn);

            list.appendChild(div);
        });

        dlg.style.display = "flex";
    }

    function buildFieldSelect(currentSource, currentIndex) {
        var select = document.createElement("select");
        select.className = "form-control";
        var sources = [
            { label: L("source.main"), frame: state.log.mainFrames, src: "main" },
            { label: L("source.gps"), frame: state.log.gpsFrames, src: "gps" },
            { label: L("source.slow"), frame: state.log.slowFrames, src: "slow" }
        ];
        sources.forEach(function (s) {
            if (!s.frame.fieldNames.length) return;
            var og = document.createElement("optgroup");
            og.label = s.label;
            for (var i = 0; i < s.frame.fieldNames.length; i++) {
                var opt = document.createElement("option");
                opt.value = s.src + ":" + i + ":" + s.frame.fieldNames[i];
                opt.textContent = s.frame.fieldNames[i];
                if (s.src === currentSource && i === currentIndex) opt.selected = true;
                og.appendChild(opt);
            }
            select.appendChild(og);
        });
        return select;
    }

    function closeGraphSetup(apply) {
        var dlg = $("#dlg-graph-setup");
        if (dlg) dlg.style.display = "none";
        renderLegend();
        requestDraw();
    }

    function addGraph() {
        state.graphs.push({ title: L("graph.newTitle"), pens: [] });
        openGraphSetup();
    }

    function removeAllGraphs() {
        state.graphs = [];
        renderLegend();
        requestDraw();
    }

    // ---------- 工具 ----------

    function escapeHtml(s) {
        return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    // ---------- 键盘 ----------

    function bindKeys() {
        document.addEventListener("keydown", function (e) {
            // 输入框内不处理
            var tag = e.target.tagName;
            if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;

            if (!state.log) return;

            switch (e.key) {
                case " ":
                    e.preventDefault();
                    if (state.playing) pause(); else play();
                    break;
                case "ArrowLeft":
                    e.preventDefault();
                    stepBack();
                    break;
                case "ArrowRight":
                    e.preventDefault();
                    stepForward();
                    break;
                case "h":
                case "H":
                    openHeaderDialog();
                    break;
                case "t":
                case "T":
                    state.tableVisible = !state.tableVisible;
                    updateOverlayVisibility();
                    break;
                case "f":
                case "F":
                    state.renderer.fitToScreen();
                    requestDraw();
                    break;
                case "v":
                case "V":
                    state.videoVisible = !state.videoVisible;
                    updateOverlayVisibility();
                    break;
                default:
                    if (/^[1-9]$/.test(e.key)) {
                        handleBookmark(+e.key);
                    }
            }
        });
    }

    function handleBookmark(n) {
        var idx = n - 1;
        var t = state.renderer.cursorTime;
        if (state.bookmarks[idx] !== null) {
            // 已设置：跳转
            state.renderer.cursorTime = state.bookmarks[idx];
            requestDraw();
        } else {
            state.bookmarks[idx] = t;
            updateStatusBar();
            drawSeekbar();
        }
    }

    // ---------- 初始化 ----------

    function bindUI() {
        // 打开文件
        $all(".file-open").forEach(function (input) {
            input.addEventListener("change", function () {
                if (this.files && this.files.length) {
                    openFiles(Array.prototype.slice.call(this.files));
                }
                this.value = "";
            });
        });

        // 拖放
        window.addEventListener("dragover", function (e) { e.preventDefault(); });
        window.addEventListener("drop", function (e) {
            e.preventDefault();
            if (e.dataTransfer.files.length) {
                openFiles(Array.prototype.slice.call(e.dataTransfer.files));
            }
        });

        // 新窗口
        $(".btn-new-window").addEventListener("click", function () {
            window.open(window.location.href, "_blank");
        });

        // 快捷键帮助
        $("#btn-help").addEventListener("click", function () {
            alert(L("help.title") + "：\n"
                + L("help.playPause") + "\n"
                + L("help.frame") + "\n"
                + L("help.header") + "\n"
                + L("help.table") + "\n"
                + L("help.video") + "\n"
                + L("help.fit") + "\n"
                + L("help.bookmark") + "\n"
                + "\n" + L("help.mouse") + "\n"
                + L("help.drop"));
        });

        // 播放控制
        el.playPause.addEventListener("click", function () {
            if (state.playing) pause(); else play();
        });
        $("#btn-jump-start").addEventListener("click", jumpToStart);
        $("#btn-jump-end").addEventListener("click", jumpToEnd);
        $("#btn-step-back").addEventListener("click", stepBack);
        $("#btn-step-forward").addEventListener("click", stepForward);
        $("#btn-video-jump-start").addEventListener("click", function () {
            if (state.video) { state.video.currentTime = 0; }
        });
        $("#btn-video-jump-end").addEventListener("click", function () {
            if (state.video && state.video.duration) { state.video.currentTime = state.video.duration - 0.1; }
        });

        // 速度菜单
        var speedMenu = $("#playback-rate-menu");
        state.playbackRates.forEach(function (rate) {
            var item = document.createElement("a");
            item.href = "#";
            item.className = "playback-rate-item";
            item.textContent = rate + "x";
            item.addEventListener("click", function (e) {
                e.preventDefault();
                state.playbackRate = rate;
                $("#playback-rate-label").textContent = rate + "x";
                speedMenu.style.display = "none";
            });
            speedMenu.appendChild(item);
        });
        $("#playback-rate-button").addEventListener("click", function (e) {
            e.stopPropagation();
            speedMenu.style.display = speedMenu.style.display === "block" ? "none" : "block";
        });
        document.addEventListener("click", function () {
            speedMenu.style.display = "none";
        });

        // 缩放菜单
        var zoomMenu = $("#zoom-menu-list");
        state.zoomPresets.forEach(function (seconds) {
            var item = document.createElement("a");
            item.href = "#";
            item.className = "zoom-item";
            item.textContent = seconds + " s";
            item.addEventListener("click", function (e) {
                e.preventDefault();
                applyZoom(seconds);
                zoomMenu.style.display = "none";
            });
            zoomMenu.appendChild(item);
        });
        var fitItem = document.createElement("a");
        fitItem.href = "#";
        fitItem.className = "zoom-item";
        fitItem.textContent = L("menu.fitScreen");
        fitItem.addEventListener("click", function (e) {
            e.preventDefault();
            state.renderer.fitToScreen();
            requestDraw();
            zoomMenu.style.display = "none";
        });
        zoomMenu.appendChild(fitItem);
        $("#zoom-button").addEventListener("click", function (e) {
            e.stopPropagation();
            zoomMenu.style.display = zoomMenu.style.display === "block" ? "none" : "block";
        });
        document.addEventListener("click", function () {
            zoomMenu.style.display = "none";
        });

        // 时间输入
        el.timeInput.addEventListener("change", function () {
            var seconds = parseTimeInput(this.value);
            if (seconds !== null && state.log) {
                var t = state.log.mainFrames.time;
                state.renderer.cursorTime = Math.max(t[0], Math.min(seconds * 1000000, t[t.length - 1]));
                requestDraw();
            }
            this.value = "";
        });

        // 视频同步
        el.videoOffsetInput.addEventListener("change", function () {
            var v = parseFloat(this.value);
            if (!isNaN(v)) {
                state.videoOffset = v;
                syncVideoToCursor();
            }
        });
        $("#btn-sync-back").addEventListener("click", function () {
            state.videoOffset -= 1;
            el.videoOffsetInput.value = "+" + state.videoOffset.toFixed(3);
            syncVideoToCursor();
        });
        $("#btn-sync-forward").addEventListener("click", function () {
            state.videoOffset += 1;
            el.videoOffsetInput.value = "+" + state.videoOffset.toFixed(3);
            syncVideoToCursor();
        });
        $("#btn-sync-here").addEventListener("click", function () {
            // 将日志光标时间对齐到当前视频帧
            if (state.video && state.video.readyState >= 1) {
                state.videoOffset = state.video.currentTime - state.renderer.cursorTime / 1000000;
                el.videoOffsetInput.value = (state.videoOffset >= 0 ? "+" : "") + state.videoOffset.toFixed(3);
            }
        });

        // 视图菜单
        $("#btn-view-video").addEventListener("click", function () {
            state.videoVisible = !state.videoVisible;
            updateOverlayVisibility();
            requestDraw(true);
        });
        $("#btn-view-craft").addEventListener("click", function () {
            state.craftVisible = !state.craftVisible;
            updateOverlayVisibility();
            requestDraw(true);
        });
        $("#btn-view-sticks").addEventListener("click", function () {
            state.sticksVisible = !state.sticksVisible;
            updateOverlayVisibility();
            requestDraw(true);
        });
        $("#btn-view-map").addEventListener("click", function () {
            state.mapVisible = !state.mapVisible;
            updateOverlayVisibility();
            requestDraw(true);
        });
        $("#btn-view-spectrum").addEventListener("click", function () {
            state.spectrumVisible = !state.spectrumVisible;
            updateOverlayVisibility();
            requestDraw();
        });
        $("#spectrum-field").addEventListener("change", function () { requestDraw(); });
        $("#spectrum-filters").addEventListener("change", function () { requestDraw(); });
        ["mousedown", "wheel", "dblclick", "click"].forEach(function (type) {
            $("#spectrum-panel").addEventListener(type, function (event) { event.stopPropagation(); });
        });
        $("#btn-view-table").addEventListener("click", function () {
            state.tableVisible = !state.tableVisible;
            updateOverlayVisibility();
            requestDraw(true);
        });
        $("#btn-view-header").addEventListener("click", openHeaderDialog);

        // 导出
        $("#btn-export-csv").addEventListener("click", exportCSV);
        $("#btn-export-gpx").addEventListener("click", exportGPX);

        // 图设置
        $("#btn-graph-setup").addEventListener("click", openGraphSetup);

        // 图例按钮组
        $("#btn-toggle-smoothing").addEventListener("click", function () {
            state.renderer.smoothing = !state.renderer.smoothing;
            state.renderer.resetYRanges();
            this.classList.toggle("active", state.renderer.smoothing);
            requestDraw();
        });
        $("#btn-toggle-grid").addEventListener("click", function () {
            state.renderer.grid = !state.renderer.grid;
            this.classList.toggle("active", state.renderer.grid);
            requestDraw();
        });
        $("#btn-toggle-fit").addEventListener("click", function () {
            if (state.renderer) {
                state.renderer.fitToScreen();
                requestDraw();
            }
        });
        $("#btn-add-graph").addEventListener("click", addGraph);
        $("#btn-remove-all-graphs").addEventListener("click", removeAllGraphs);
        $("#btn-graph-setup-apply").addEventListener("click", function () { closeGraphSetup(true); });
        $("#btn-graph-setup-cancel").addEventListener("click", function () { closeGraphSetup(false); });

        // 对话框关闭
        $all(".dlg-close").forEach(function (btn) {
            btn.addEventListener("click", function () {
                this.closest(".modal").style.display = "none";
            });
        });

        // 书签点击
        for (var b = 1; b <= 9; b++) {
            (function (n) {
                var cell = $("#bookmark-" + n);
                if (!cell) return;
                cell.addEventListener("click", function () {
                    if (state.bookmarks[n - 1] === null) {
                        state.bookmarks[n - 1] = state.renderer.cursorTime;
                        updateStatusBar();
                        drawSeekbar();
                    } else {
                        state.renderer.cursorTime = state.bookmarks[n - 1];
                        requestDraw();
                    }
                });
                cell.addEventListener("contextmenu", function (e) {
                    e.preventDefault();
                    state.bookmarks[n - 1] = null;
                    updateStatusBar();
                    drawSeekbar();
                });
            })(b);
        }
        $("#bookmark-clear").addEventListener("click", function () {
            state.bookmarks = new Array(9).fill(null);
            updateStatusBar();
            drawSeekbar();
        });

        // 窗口调整
        window.addEventListener("resize", resizeCanvas);

        bindGraphMouse();
        bindMapMouse();
        bindKeys();
    }

    function applyZoom(seconds) {
        if (!state.renderer) return;
        var spanSec = state.renderer.getLogSpan() / 1000000;
        var minSec = Math.min(GraphConst.MIN_ZOOM_US / 1000000, spanSec); // 最小 5s 窗口
        var times = state.log && state.log.mainFrames.time;
        if (spanSec <= minSec && times && times.length) {
            // 日志本身不足 5s：直接显示整段日志
            state.renderer.setXRange(times[0], times[times.length - 1]);
        } else {
            seconds = Math.max(seconds, minSec);
            var width = seconds * 1000000;
            var center = state.renderer.cursorTime;
            state.renderer.setXRange(center - width / 2, center + width / 2);
        }
        requestDraw();
    }

    function parseTimeInput(str) {
        // 支持 "mm:ss" 或 "ss" 或 "ss.mmm"
        var m = str.trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
        if (!m) return null;
        var minutes = m[1] ? parseInt(m[1], 10) : 0;
        var seconds = parseFloat(m[2]);
        if (isNaN(seconds)) return null;
        return minutes * 60 + seconds;
    }

    // ---------- 设置（语言 / 速度单位） ----------

    function openSettings() {
        var dlg = $("#dlg-settings");
        if (!dlg) return;
        var langSel = $("#settings-language");
        var speedSel = $("#settings-speed-unit");
        if (langSel) langSel.value = InavI18n.state.lang;
        if (speedSel) speedSel.value = InavI18n.state.speedUnit;
        InavI18n.applyToDom(dlg);
        dlg.style.display = "flex";
    }

    function closeSettings() {
        var dlg = $("#dlg-settings");
        if (dlg) dlg.style.display = "none";
    }

    /**
     * 语言或速度单位改变后：
     *  - 重新翻译静态 DOM
     *  - 更新依赖语言的动态内容（图表标题、图表单位、图例、统计表、摇杆、地图、状态栏）
     */
    function refreshLocaleUi() {
        InavI18n.applyToDom(document);
        document.title = L("app.title");

        if (state.log && state.graphs) {
            // 只更新由默认模板生成的标题与单位，保留用户自定义的图表
            for (var gi = 0; gi < state.graphs.length; gi++) {
                var graph = state.graphs[gi];
                if (graph.i18nKey) graph.title = L(graph.i18nKey);
                for (var pi = 0; pi < graph.pens.length; pi++) {
                    var pen = graph.pens[pi];
                    if (pen.unitKey) {
                        // 速度单位随设置变化
                        var unitLabel = (pen.unitKey === "speed.unit") ? speedUnitLabel() : L(pen.unitKey);
                        pen.label = pen.label.replace(/\s*\([^)]*\)\s*$/, "") + " (" + unitLabel + ")";
                    }
                }
            }
            // 速度单位变化会影响图表数值与统计缓存
            if (state.renderer) state.renderer.invalidateCaches();
            renderLegend();
            buildSeekbarFieldSelect();
            updateStatusBar();
            updateFieldValuesTable();
            updateStatisticsTable();
            if (state.renderer) state.renderer.draw();
            drawSeekbar();
            drawSticks();
            drawMap();
        }
        requestDraw(true);
    }

    function bindSettings() {
        $all(".open-settings").forEach(function (btn) {
            btn.addEventListener("click", openSettings);
        });
        var langSel = $("#settings-language");
        if (langSel) {
            langSel.addEventListener("change", function () {
                InavI18n.setLang(this.value);
                refreshLocaleUi();
            });
        }
        var speedSel = $("#settings-speed-unit");
        if (speedSel) {
            speedSel.addEventListener("change", function () {
                InavI18n.setSpeedUnit(this.value);
                refreshLocaleUi();
            });
        }
    }

    // ---------- 启动 ----------

    function init() {
        cacheDom();
        InavI18n.init();
        InavI18n.applyToDom(document);
        document.title = L("app.title");
        bindUI();
        bindSettings();
        // 初始状态：只显示欢迎页
        el.mainPane.classList.add("hiddenElement");
        $("#seek-bar-pane").classList.add("hiddenElement");
        $("#status-bar").classList.add("hiddenElement");
        resizeCanvas();
    }

    document.addEventListener("DOMContentLoaded", init);

    return {
        state: state,
        openFiles: openFiles,
        exportCSV: exportCSV,
        exportGPX: exportGPX,
        drawNow: drawNow,
        getMapTrack: getMapTrack,
        refreshLocaleUi: refreshLocaleUi,
        openSettings: openSettings,
        version: VERSION
    };

})();
