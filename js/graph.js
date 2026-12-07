/*
 * 图表引擎
 * =======
 * 基于 Canvas 的多图叠加曲线渲染，风格参考 Betaflight Blackbox Explorer
 * （bbe.hs-fpv.com 镜像站所呈现的样式）：
 *   - 多张图纵向堆叠，共享时间轴
 *   - 每像素列 min/max 抽取（大数据量下保持流畅）
 *   - 自动 Y 轴缩放、网格线、光标线
 *   - 稀疏数据源（GPS / Slow 帧）按折线绘制
 */

"use strict";

(function (global) {

    // 默认画笔调色板（与 BF Explorer 一致的亮色系）
    var PEN_COLORS = [
        "#ffffff", "#7f7f7f", "#ff0000", "#ff7f00", "#ffff00",
        "#00ff00", "#00ffff", "#007fff", "#ff00ff", "#7fff00",
        "#ff007f", "#00ff7f", "#ff7f7f", "#7fff7f", "#7f7fff"
    ];

    // 画布背景半透明，让底层的毛玻璃背景图透出来
    var GRAPH_BACKGROUND = "rgba(9, 13, 19, 0.34)";
    var GRAPH_GRID = "#3f3f3f";
    var GRAPH_BORDER = "#4a4a4a";
    var CURSOR_COLOR = "#ff5555";
    var TEXT_COLOR = "#cccccc";

    // 曲线线宽（CSS 像素，绘制时按 DPR 换算；min/max 竖线与折线统一使用）
    var PEN_LINE_WIDTH = 2;

    // 最小缩放窗口 5 秒（日志本身更短时以日志长度为准）
    var MIN_ZOOM_US = 5 * 1000000;

    function GraphRenderer(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext("2d");
        this.log = null;
        this.graphs = [];      // [{ title, pens: [{label, source, fieldIndex, color}] }]
        this.xStart = 0;       // 可见时间窗口（µs）
        this.xEnd = 1000000;
        this.cursorTime = 0;
        this.smoothing = true;
        this.grid = true;
        this.drawAnalyser = false;
        this.statCache = {};   // source+index -> {min,max,mean}
        this.pixelRatio = (typeof window !== "undefined" && window.devicePixelRatio) ? window.devicePixelRatio : 1;
        // 每张图的整段日志固定 Y 轴范围
        this._yRanges = [];
        // 播放状态不影响 Y 轴量程
        this.playing = false;
    }

    // ---------- 数据访问 ----------

    GraphRenderer.prototype.setLog = function (log) {
        this.log = log;
        this.statCache = {};
        this._cache = null;
        this.resetYRanges();
        if (log && log.mainFrames && log.mainFrames.time && log.mainFrames.time.length) {
            this.xStart = log.mainFrames.time[0];
            this.xEnd = log.mainFrames.time[log.mainFrames.time.length - 1];
            if (this.xEnd <= this.xStart) this.xEnd = this.xStart + 1000000;
            this.cursorTime = this.xStart;
        }
    };

    // 根据 (source, fieldIndex) 获取值数组
    GraphRenderer.prototype.getValues = function (source, fieldIndex) {
        if (!this.log) return null;
        if (source === "main") return this.log.mainFrames.fields[fieldIndex];
        if (source === "gps") return this.log.gpsFrames.fields[fieldIndex];
        if (source === "slow") return this.log.slowFrames.fields[fieldIndex];
        return null;
    };

    GraphRenderer.prototype.getTimes = function (source) {
        if (!this.log) return null;
        if (source === "main") return this.log.mainFrames.time;
        if (source === "gps") return this.log.gpsFrames.time;
        if (source === "slow") return this.log.slowFrames.time;
        return null;
    };

    // GPS 帧是否可用（排除解码器已标记的损坏帧；无掩码时全部视为可用）
    GraphRenderer.prototype.isValidIndex = function (source, index) {
        if (source !== "gps" || !this.log || !this.log.gpsValidity) return true;
        return !!this.log.gpsValidity[index];
    };

    // 画笔可选的数值变换（速度字段按当前单位换算）
    GraphRenderer.prototype.transformValue = function (pen, value) {
        if (pen && typeof pen.convertValue === "function") return pen.convertValue(value);
        return value;
    };

    // 光标处的画笔值（已应用单位换算，供交叉线标签使用）
    GraphRenderer.prototype.getPenValueAt = function (pen, time) {
        var raw = this.getValueAt(pen.source, pen.fieldIndex, time);
        if (raw === null || raw === undefined || isNaN(raw)) return null;
        return this.transformValue(pen, raw);
    };

    // 语言/单位变化后清除统计与逐像素缓存
    GraphRenderer.prototype.invalidateCaches = function () {
        this.statCache = {};
        this._cache = null;
    };

    // ---------- 二分查找 ----------

    function lowerBound(arr, value, lo, hi) {
        // 第一个 >= value 的索引
        if (lo === undefined) lo = 0;
        if (hi === undefined) hi = arr.length;
        while (lo < hi) {
            var mid = (lo + hi) >> 1;
            if (arr[mid] < value) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    function upperBound(arr, value, lo, hi) {
        // 第一个 > value 的索引
        if (lo === undefined) lo = 0;
        if (hi === undefined) hi = arr.length;
        while (lo < hi) {
            var mid = (lo + hi) >> 1;
            if (arr[mid] <= value) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    // ---------- 统计 ----------

    GraphRenderer.prototype.getFieldStats = function (pen) {
        var source = pen.source;
        var fieldIndex = pen.fieldIndex;
        var transformTag = (typeof pen.convertValue === "function")
            ? ((typeof InavI18n !== "undefined" && InavI18n.state) ? InavI18n.state.speedUnit : "x")
            : "raw";
        var key = source + ":" + fieldIndex + ":" + transformTag;
        if (this.statCache[key]) return this.statCache[key];

        var values = this.getValues(source, fieldIndex);
        var stats = { min: 0, max: 0, mean: 0 };
        if (values && values.length) {
            var min = Infinity, max = -Infinity, sum = 0, count = 0;
            for (var i = 0; i < values.length; i++) {
                if (!this.isValidIndex(source, i)) continue;
                var raw = values[i];
                if (raw === null || raw === undefined || isNaN(raw)) continue;
                var v = this.transformValue(pen, raw);
                if (v < min) min = v;
                if (v > max) max = v;
                sum += v;
                count++;
            }
            if (count) {
                stats.min = min;
                stats.max = max;
                stats.mean = sum / count;
            }
        }
        this.statCache[key] = stats;
        return stats;
    };

    // 取光标时间处（或之前最近）的字段值
    GraphRenderer.prototype.getValueAt = function (source, fieldIndex, time) {
        var values = this.getValues(source, fieldIndex);
        var times = this.getTimes(source);
        if (!values || !values.length || !times) return null;
        if (source === "main") {
            var idx = lowerBound(times, time, 0, times.length);
            if (idx >= times.length) idx = times.length - 1;
            return values[idx];
        } else {
            // 稀疏源：取 <= time 的最近点，损坏的 GPS 帧向前回退到最近的有效帧
            var idx2 = upperBound(times, time, 0, times.length) - 1;
            if (idx2 < 0) return null;
            if (source === "gps" && this.log && this.log.gpsValidity) {
                while (idx2 >= 0 && !this.log.gpsValidity[idx2]) idx2--;
                if (idx2 < 0) return null;
            }
            return values[idx2];
        }
    };

    // ---------- 缩放/平移 ----------

    GraphRenderer.prototype.setXRange = function (start, end) {
        if (end <= start) end = start + 1;
        this.xStart = start;
        this.xEnd = end;
        this._cache = null;
        this.resetYRanges();
    };

    GraphRenderer.prototype.zoomAround = function (centerTime, factor) {
        var width = this.xEnd - this.xStart;
        var newWidth = width * factor;
        var span = this.getLogSpan();
        var minWidth = Math.min(MIN_ZOOM_US, span);    // 最小 5s 窗口
        if (newWidth < minWidth) newWidth = minWidth;
        if (newWidth > span * 2) newWidth = span * 2;  // 最大为日志两倍长
        var ratio = (centerTime - this.xStart) / width;
        this.xStart = centerTime - ratio * newWidth;
        this.xEnd = this.xStart + newWidth;
        this._cache = null;
        this.resetYRanges();
    };

    /**
     * 播放时让可见窗口跟随光标（仅在缩放状态下）。
     * 窗口起点会吸附到“每像素对应的时间”整数倍上：
     * 这样每个像素列覆盖的时间区间在平移时保持恒定，
     * 密集波形不会因亚像素错位而出现闪烁（摩尔纹）。
     */
    GraphRenderer.prototype.followCursor = function (ratio, tolerance) {
        if (!this.log || !this.log.mainFrames.time || !this.log.mainFrames.time.length) return false;
        var width = this.xEnd - this.xStart;
        var span = this.getLogSpan();
        if (width >= span * 0.999) return false;   // 适应屏幕时不跟随

        var t = this.log.mainFrames.time;
        var minStart = t[0];
        var maxStart = t[t.length - 1] - width;
        if (maxStart < minStart) return false;

        var anchor = (typeof ratio === "number") ? ratio : 0.5;
        var tol = (typeof tolerance === "number") ? tolerance : 0.01;
        var desiredStart = this.cursorTime - anchor * width;
        if (desiredStart < minStart) desiredStart = minStart;
        if (desiredStart > maxStart) desiredStart = maxStart;

        // 吸附到像素列网格（与 penCache 的列宽一致），消除平移时的分箱抖动
        var W = this.canvas.width;
        var colUs = width / Math.max(1, W);
        desiredStart = Math.round(desiredStart / colUs) * colUs;
        if (desiredStart < minStart) desiredStart = minStart;
        if (desiredStart > maxStart) desiredStart = maxStart;

        var shift = Math.abs(desiredStart - this.xStart);
        if (shift < width * tol) return false;
        this.xStart = desiredStart;
        this.xEnd = desiredStart + width;
        this._cache = null;
        // 大幅跳转（拖动/定位到远处）时立即重算 Y 轴，避免追赶过程中裁切
        if (shift > width * 0.25) this.resetYRanges();
        return true;
    };

    GraphRenderer.prototype.getLogSpan = function () {
        if (!this.log || !this.log.mainFrames.time || !this.log.mainFrames.time.length) return 1000000;
        var t = this.log.mainFrames.time;
        return t[t.length - 1] - t[0] || 1000000;
    };

    GraphRenderer.prototype.fitToScreen = function () {
        if (!this.log || !this.log.mainFrames.time || !this.log.mainFrames.time.length) return;
        var t = this.log.mainFrames.time;
        var span = t[t.length - 1] - t[0];
        this.xStart = t[0] - span * 0.02;
        this.xEnd = t[t.length - 1] + span * 0.02;
        this.resetYRanges();
    };

    // ---------- 坐标换算 ----------

    GraphRenderer.prototype.timeToX = function (t, width) {
        return (t - this.xStart) / (this.xEnd - this.xStart) * width;
    };

    GraphRenderer.prototype.xToTime = function (x, width) {
        return this.xStart + (x / width) * (this.xEnd - this.xStart);
    };

    // ---------- 主绘制 ----------

    GraphRenderer.prototype.draw = function () {
        var ctx = this.ctx;
        var canvas = this.canvas;
        var W = canvas.width;
        var H = canvas.height;

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        // 必须先清空：背景色是半透明的，直接重复填充会在播放时累积成黑色
        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = GRAPH_BACKGROUND;
        ctx.fillRect(0, 0, W, H);

        if (!this.log || !this.graphs.length) return;

        var graphCount = this.graphs.length;
        if (graphCount === 0) return;

        var graphH = H / graphCount;
        var self = this;

        // 整段日志固定量程：播放、暂停、缩放和平移共用同一纵向坐标。
        var ranges = [];
        for (var g = 0; g < this.graphs.length; g++) {
            ranges.push(this.rangeFor(g, this.graphs[g]));
        }

        ctx.textBaseline = "top";

        for (var gi = 0; gi < this.graphs.length; gi++) {
            var graph = this.graphs[gi];
            var top = gi * graphH;
            var range = ranges[gi];

            // ---- 网格与 Y 轴 ----
            ctx.strokeStyle = GRAPH_GRID;
            ctx.lineWidth = 1;

            var yMin = range.min, yMax = range.max;
            if (yMin === yMax) { yMin -= 1; yMax += 1; }
            var pad = (yMax - yMin) * 0.08;
            yMin -= pad; yMax += pad;

            var yFor = function (v) {
                return top + (1 - (v - yMin) / (yMax - yMin)) * graphH;
            };

            // 横向网格线（3 等分）
            for (var gy = 1; gy <= 3; gy++) {
                var yy = top + graphH * gy / 3;
                ctx.beginPath();
                ctx.moveTo(0, yy);
                ctx.lineTo(W, yy);
                ctx.stroke();
            }

            // 纵向时间网格线（约每 100px 一条）
            var timeSpan = this.xEnd - this.xStart;
            var tickStep = niceStep(timeSpan / (W / 120));
            var firstTick = Math.ceil(this.xStart / tickStep) * tickStep;
            ctx.fillStyle = "#777777";
            ctx.font = "10px Consolas, monospace";
            for (var tick = firstTick; tick <= this.xEnd; tick += tickStep) {
                var tx = this.timeToX(tick, W);
                ctx.beginPath();
                ctx.moveTo(tx, top);
                ctx.lineTo(tx, top + graphH);
                ctx.stroke();
                // 只在最下方一张图上标注时间，避免标签重叠
                if (gi === this.graphs.length - 1) {
                    ctx.fillText(formatTimeShort(tick), tx + 3, top + graphH - 13);
                }
            }

            // ---- 图分隔线 ----
            ctx.strokeStyle = GRAPH_BORDER;
            ctx.beginPath();
            ctx.moveTo(0, top);
            ctx.lineTo(W, top);
            ctx.stroke();

            // ---- Y 轴标签 ----
            ctx.fillStyle = "#aaaaaa";
            ctx.font = "10px Consolas, monospace";
            ctx.fillText(fmtVal(yMax), 3, top + 2);
            ctx.fillText(fmtVal(yMin), 3, top + graphH - 13);

            // ---- 标题 ----
            ctx.fillStyle = "#dddddd";
            ctx.font = "bold 11px 'Segoe UI', sans-serif";
            var titleW = ctx.measureText(graph.title).width;
            ctx.fillText(graph.title, Math.max(46, W / 2 - titleW / 2), top + 3);

            // ---- 画笔曲线 ----
            for (var p = 0; p < graph.pens.length; p++) {
                var pen = graph.pens[p];
                if (pen.visible === false) continue;
                this.drawPen(pen, top, graphH, yFor, W);
            }

            // ---- 光标 ----
            if (this.cursorTime >= this.xStart && this.cursorTime <= this.xEnd) {
                var cx = this.timeToX(this.cursorTime, W);
                ctx.strokeStyle = CURSOR_COLOR;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(cx, top);
                ctx.lineTo(cx, top + graphH);
                ctx.stroke();
                // 光标处各画笔的值（右上角右对齐，避免与图标题重叠）
                var label = [];
                for (var q = 0; q < graph.pens.length; q++) {
                    var pen2 = graph.pens[q];
                    var val = this.getPenValueAt(pen2, this.cursorTime);
                    if (val !== null && val !== undefined) {
                        label.push(pen2.label + ": " + fmtVal(val));
                    }
                }
                if (label.length) {
                    ctx.fillStyle = CURSOR_COLOR;
                    ctx.font = "10px Consolas, monospace";
                    var labelText = label.join("  ");
                    var labelW = ctx.measureText(labelText).width;
                    // 画在标题下一行，避免与图标题重叠
                    ctx.fillText(labelText, W - labelW - 4, top + 14);
                }
            }
        }

        // 底部边框
        ctx.strokeStyle = GRAPH_BORDER;
        ctx.beginPath();
        ctx.moveTo(0, H - 0.5);
        ctx.lineTo(W, H - 0.5);
        ctx.stroke();
    };

    // 计算一个图在可见窗口内的 min/max（未含边距，绘制时统一加 8%）
    GraphRenderer.prototype.computeVisibleRange = function (graph, W) {
        var min = Infinity, max = -Infinity;
        for (var p = 0; p < graph.pens.length; p++) {
            var pen = graph.pens[p];
            if (pen.visible === false) continue;
            var cache = this.penCache(pen, W);
            if (cache.rangeMin < min) min = cache.rangeMin;
            if (cache.rangeMax > max) max = cache.rangeMax;
        }
        if (min === Infinity) { min = 0; max = 1; }
        return { min: min, max: max };
    };

    // 按当前可见画笔合并整段日志统计；字段统计缓存避免逐帧扫描日志。
    GraphRenderer.prototype.rangeFor = function (index, graph) {
        var min = Infinity, max = -Infinity;
        for (var p = 0; p < graph.pens.length; p++) {
            var pen = graph.pens[p];
            if (pen.visible === false) continue;
            var stats = this.getFieldStats(pen);
            if (stats.min < min) min = stats.min;
            if (stats.max > max) max = stats.max;
        }
        if (min === Infinity) { min = 0; max = 1; }
        var range = { min: min, max: max };
        this._yRanges[index] = range;
        return range;
    };

    // 重置 Y 轴状态（换日志/切换画笔/手动缩放时调用）
    GraphRenderer.prototype.resetYRanges = function () {
        this._yRanges = [];
    };

    /**
     * 每个画笔按可见窗口做一次每像素列抽取，并缓存结果。
     * 只有在时间窗口（xStart/xEnd）或画布宽度变化时才重新计算，
     * 因此播放时移动光标不会触发全量扫描。
     */
    GraphRenderer.prototype.penCache = function (pen, W) {
        var transformTag = (typeof pen.convertValue === "function")
            ? ((typeof InavI18n !== "undefined" && InavI18n.state) ? InavI18n.state.speedUnit : "x")
            : "raw";
        var key = pen.source + ":" + pen.fieldIndex + ":" + (this.smoothing ? "s" : "r") + ":" + transformTag;
        if (!this._cache || this._cache.xStart !== this.xStart || this._cache.xEnd !== this.xEnd || this._cache.W !== W) {
            this._cache = { xStart: this.xStart, xEnd: this.xEnd, W: W, pens: {} };
        }
        var cached = this._cache.pens[key];
        if (cached) return cached;

        var values = this.getValues(pen.source, pen.fieldIndex);
        var times = this.getTimes(pen.source);
        var cols = Math.max(1, Math.floor(W));
        var cache = {
            min: new Float32Array(cols),
            max: new Float32Array(cols),
            mean: new Float32Array(cols),
            valid: new Uint8Array(cols),
            sparseXs: null,
            sparseVals: null,
            rangeMin: Infinity,
            rangeMax: -Infinity
        };

        if (!values || !values.length || !times) {
            this._cache.pens[key] = cache;
            return cache;
        }

        var min = Infinity, max = -Infinity;

        if (pen.source === "main") {
            var i0 = lowerBound(times, this.xStart, 0, times.length);
            var i1 = upperBound(times, this.xEnd, i0, times.length);
            var span = this.xEnd - this.xStart;
            var i = i0;
            for (var col = 0; col < cols; col++) {
                var cEnd = this.xStart + ((col + 1) / cols) * span;
                var j1 = lowerBound(times, cEnd, i, i1);
                if (j1 > i) {
                    var mn = Infinity, mx = -Infinity, sum = 0, n = 0;
                    for (var j = i; j < j1; j++) {
                        var raw = values[j];
                        if (raw === null || raw === undefined || isNaN(raw)) continue;
                        var v = this.transformValue(pen, raw);
                        if (v < mn) mn = v;
                        if (v > mx) mx = v;
                        sum += v;
                        n++;
                    }
                    if (n) {
                        cache.min[col] = mn;
                        cache.max[col] = mx;
                        cache.mean[col] = sum / n;
                        cache.valid[col] = 1;
                        if (mn < min) min = mn;
                        if (mx > max) max = mx;
                    }
                    i = j1;
                }
            }
        } else {
            // 稀疏源（GPS / 慢速帧）：缓存归一化后的折线点
            var xs = [], vs = [];
            for (var s = 0; s < times.length; s++) {
                var t = times[s];
                if (t < this.xStart) continue;
                if (t > this.xEnd) break;
                if (!this.isValidIndex(pen.source, s)) continue;
                var raw = values[s];
                if (raw === null || raw === undefined || isNaN(raw)) continue;
                var vv = this.transformValue(pen, raw);
                xs.push((t - this.xStart) / (this.xEnd - this.xStart));
                vs.push(vv);
                if (vv < min) min = vv;
                if (vv > max) max = vv;
            }
            cache.sparseXs = xs;
            cache.sparseVals = vs;
        }

        cache.rangeMin = min;
        cache.rangeMax = max;
        this._cache.pens[key] = cache;
        return cache;
    };

    // 绘制单条曲线（使用每像素列抽取缓存）
    GraphRenderer.prototype.drawPen = function (pen, top, graphH, yFor, W) {
        var ctx = this.ctx;
        var cache = this.penCache(pen, W);
        if (cache.rangeMin === Infinity) return;

        ctx.strokeStyle = pen.color;
        ctx.fillStyle = pen.color;
        // 线宽按 DPR 换算，保证高分屏上的视觉粗细一致
        var lineW = Math.max(1, Math.round(PEN_LINE_WIDTH * (this.pixelRatio || 1)));
        ctx.lineWidth = lineW;

        var cols = cache.min.length;
        var col;

        if (pen.source === "main") {
            if (this.smoothing) {
                // 平滑模式：每列均值折线
                ctx.beginPath();
                var first = true;
                for (col = 0; col < cols; col++) {
                    if (!cache.valid[col]) continue;
                    var x = col + 0.5;
                    var y = yFor(cache.mean[col]);
                    if (y < top) y = top;
                    if (y > top + graphH) y = top + graphH;
                    if (first) { ctx.moveTo(x, y); first = false; }
                    else ctx.lineTo(x, y);
                }
                ctx.stroke();
            } else {
                // min/max 竖线模式：每列画一条稍宽的竖线，使曲线更醒目
                var barW = lineW;
                for (col = 0; col < cols; col++) {
                    if (!cache.valid[col]) continue;
                    var yTop = yFor(cache.max[col]);
                    var yBot = yFor(cache.min[col]);
                    if (yTop < top) yTop = top;
                    if (yBot > top + graphH) yBot = top + graphH;
                    ctx.fillRect(col, yTop, barW, Math.max(0, yBot - yTop) + 1);
                }
            }
        } else {
            // 稀疏源（GPS / Slow）：折线
            var xs = cache.sparseXs, vs = cache.sparseVals;
            if (!xs || !xs.length) return;
            ctx.beginPath();
            for (var s = 0; s < xs.length; s++) {
                var sx = xs[s] * W;
                var sy = yFor(vs[s]);
                if (sy < top) sy = top;
                if (sy > top + graphH) sy = top + graphH;
                if (s === 0) ctx.moveTo(sx, sy);
                else ctx.lineTo(sx, sy);
            }
            ctx.stroke();
        }
    };

    // ---------- 工具 ----------

    function niceStep(rough) {
        var pow = Math.pow(10, Math.floor(Math.log10(rough)));
        var frac = rough / pow;
        var step;
        if (frac <= 1) step = 1;
        else if (frac <= 2) step = 2;
        else if (frac <= 5) step = 5;
        else step = 10;
        return step * pow;
    }

    function formatTimeShort(micros) {
        // µs -> m:ss.d 或 s.ms
        var secs = micros / 1000000;
        var minutes = Math.floor(secs / 60);
        var remain = secs - minutes * 60;
        if (minutes > 0) {
            return minutes + ":" + (remain < 10 ? "0" : "") + remain.toFixed(1);
        }
        return remain.toFixed(2);
    }

    function fmtVal(v) {
        if (v === null || v === undefined || isNaN(v)) return "-";
        var a = Math.abs(v);
        if (a === 0) return "0";
        if (a >= 1000) return v.toFixed(0);
        if (a >= 100) return v.toFixed(1);
        if (a >= 1) return v.toFixed(2);
        return v.toFixed(3);
    }

    global.GraphRenderer = GraphRenderer;
    global.GraphConst = {
        PEN_COLORS: PEN_COLORS,
        MIN_ZOOM_US: MIN_ZOOM_US,
        formatTimeShort: formatTimeShort,
        fmtVal: fmtVal
    };

})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
