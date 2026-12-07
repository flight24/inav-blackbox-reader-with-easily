/* Windowed, mean-removed Welch spectrum. No network or external dependencies. */
"use strict";
(function (global) {
    function bound(a, x) {
        var lo = 0, hi = a.length;
        while (lo < hi) { var m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; }
        return lo;
    }

    function fft(re, im) {
        var n = re.length;
        for (var i = 1, j = 0; i < n; i++) {
            var bit = n >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) { var v = re[i]; re[i] = re[j]; re[j] = v; }
        }
        for (var len = 2; len <= n; len *= 2) {
            var angle = -2 * Math.PI / len;
            for (var base = 0; base < n; base += len) {
                for (var k = 0; k < len / 2; k++) {
                    var c = Math.cos(angle * k), s = Math.sin(angle * k);
                    var a = base + k, b = a + len / 2;
                    var tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
                    re[b] = re[a] - tr; im[b] = im[a] - ti;
                    re[a] += tr; im[a] += ti;
                }
            }
        }
    }

    function analyse(times, values, start, end, maxSegments) {
        var first = bound(times, start), last = bound(times, end);
        if (last - first < 64) return null;
        var deltas = [];
        var stride = Math.max(1, Math.floor((last - first) / 2048));
        for (var i = first + 1; i < last; i += stride) {
            var d = times[i] - times[i - 1];
            if (d > 0 && isFinite(d)) deltas.push(d);
        }
        if (!deltas.length) return null;
        deltas.sort(function (a, b) { return a - b; });
        var dt = deltas[deltas.length >> 1], fs = 1e6 / dt;
        start = Math.max(start, times[first]); end = Math.min(end, times[last - 1]);
        // Split at missing/invalid samples instead of rejecting every long FFT
        // window that happens to straddle a dropped-frame gap.
        var runs = [], runStart = -1;
        for (i = first; i < last; i++) {
            var valid = values[i] != null && isFinite(values[i]);
            var continuous = i === first || (times[i] > times[i - 1] && times[i] - times[i - 1] <= dt * 5);
            if ((!valid || !continuous) && runStart >= 0) {
                runs.push([runStart, i - 1]); runStart = -1;
            }
            if (valid && runStart < 0) runStart = i;
        }
        if (runStart >= 0) runs.push([runStart, last - 1]);
        var available = 0;
        for (i = 0; i < runs.length; i++) available = Math.max(available, Math.floor((times[runs[i][1]] - times[runs[i][0]]) / dt) + 1);
        var n = 64;
        if (available < n) return null;
        while (n * 2 <= available && n < 2048) n *= 2;
        var power = new Float64Array(n / 2 + 1), segments = 0;
        var origins = [];
        for (i = 0; i < runs.length; i++) {
            var begin = times[runs[i][0]], finish = times[runs[i][1]] - (n - 1) * dt;
            for (var originTime = begin; originTime <= finish; originTime += n / 2 * dt) origins.push(originTime);
        }
        var count = Math.min(maxSegments || 16, origins.length);
        var window = new Float64Array(n), energy = 0;
        for (i = 0; i < n; i++) { window[i] = .5 - .5 * Math.cos(2 * Math.PI * i / (n - 1)); energy += window[i] * window[i]; }
        for (var seg = 0; seg < count; seg++) {
            var origin = origins[count > 1 ? Math.round(seg * (origins.length - 1) / (count - 1)) : 0];
            var idx = bound(times, origin);
            var re = new Float64Array(n), im = new Float64Array(n), mean = 0, ok = true;
            for (i = 0; i < n; i++) {
                var t = origin + i * dt;
                while (idx + 1 < times.length && times[idx + 1] < t) idx++;
                var next = idx + 1;
                if (t === times[idx] && values[idx] != null && isFinite(values[idx])) {
                    re[i] = values[idx]; mean += re[i]; continue;
                }
                if (next >= times.length || times[next] <= times[idx] || times[next] - times[idx] > dt * 5 ||
                    values[idx] == null || values[next] == null || !isFinite(values[idx]) || !isFinite(values[next])) { ok = false; break; }
                re[i] = values[idx] + (values[next] - values[idx]) * (t - times[idx]) / (times[next] - times[idx]);
                mean += re[i];
            }
            if (!ok) continue;
            mean /= n;
            for (i = 0; i < n; i++) re[i] = (re[i] - mean) * window[i];
            fft(re, im);
            for (i = 1; i <= n / 2; i++) power[i] += (re[i] * re[i] + im[i] * im[i]) / (fs * energy) * (i === n / 2 ? 1 : 2);
            segments++;
        }
        if (!segments) return null;
        var peak = 1;
        for (i = 1; i < power.length; i++) power[i] /= segments;
        for (i = 1; i < power.length; i++) if (power[i] > power[peak]) peak = i;
        return { power: power, sampleRate: fs, resolution: fs / n, peakHz: peak * fs / n, segments: segments };
    }

    // Mixed units cannot share absolute power. Overlay the strongest normalized
    // contribution at each frequency; constant and invalid fields contribute nothing.
    function analyseAll(times, fields, start, end) {
        var combined = null, count = 0;
        for (var f = 0; f < fields.length; f++) {
            var spectrum = analyse(times, fields[f], start, end, 4);
            if (!spectrum) continue;
            var peak = Math.max.apply(null, spectrum.power);
            if (!(peak > 1e-24)) continue;
            if (!combined) {
                combined = { power: new Float64Array(spectrum.power.length), sampleRate: spectrum.sampleRate,
                    resolution: spectrum.resolution, segments: spectrum.segments, peakHz: 0 };
            }
            for (var b = 1; b < spectrum.power.length; b++) {
                combined.power[b] = Math.max(combined.power[b], spectrum.power[b] / peak);
            }
            count++;
        }
        if (combined) {
            var strongest = 1;
            for (var i = 2; i < combined.power.length; i++) if (combined.power[i] > combined.power[strongest]) strongest = i;
            combined.peakHz = strongest * combined.resolution;
            combined.fields = count;
        }
        return combined;
    }

    var log = null, stamp = 0, previous = "", result = null, spectra = {};
    function text(key) { return InavI18n.t(key); }
    function draw(renderer) {
        var panel = document.getElementById("spectrum-panel");
        if (panel.hidden || !renderer || !renderer.log) return;
        var select = document.getElementById("spectrum-field");
        if (log !== renderer.log) {
            log = renderer.log; select.textContent = ""; previous = ""; spectra = {};
            ["Roll", "Pitch", "Yaw"].forEach(function (axis, axisIndex) {
                var names = log.mainFrames.fieldNames;
                var i = names.indexOf("gyroADC[" + axisIndex + "]");
                if (i < 0) i = names.indexOf("gyroData[" + axisIndex + "]");
                if (i < 0) return;
                var option = document.createElement("option"); option.value = i; option.textContent = "Gyro " + axis; select.appendChild(option);
            });
            if (select.options.length) select.selectedIndex = 0;
        }
        var canvas = document.getElementById("spectrumCanvas"), ratio = renderer.pixelRatio;
        var w = Math.max(240, panel.clientWidth), h = Math.max(120, panel.clientHeight - 32);
        var filterMode = document.getElementById("spectrum-filters").value;
        var key = [select.value, filterMode, w, h, InavI18n.state.lang].join(":");
        var now = performance.now();
        if (key === previous) return;
        previous = key; stamp = now;
        if (select.options.length && !Object.prototype.hasOwnProperty.call(spectra, select.value)) {
            var times = log.mainFrames.time;
            spectra[select.value] = analyse(times, log.mainFrames.fields[+select.value], times[0], times[times.length - 1]);
        }
        result = select.options.length ? spectra[select.value] : null;
        canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
        canvas.style.width = w + "px"; canvas.style.height = h + "px";
        var ctx = canvas.getContext("2d"); ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.font = "11px Consolas, monospace";
        if (!result) { ctx.fillStyle = "#ccc"; ctx.fillText(text(select.options.length ? "spectrum.noData" : "spectrum.noGyro"), 14, 24); return; }
        var left = 45, top = 50, width = w - 60, height = h - 75;
        var maxHz = 150, nyquist = result.sampleRate / 2;
        canvas.dataset.maxHz = maxHz;
        var peakPower = Math.max.apply(null, result.power), ceiling = Math.max(1e-30, peakPower);
        ctx.strokeStyle = "#353d44"; ctx.fillStyle = "#aaa";
        for (var tick = 0; tick <= 3; tick++) {
            var x = left + width * tick / 3;
            ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + height); ctx.stroke();
            ctx.fillText((maxHz * tick / 3).toFixed(0) + "Hz", Math.min(x, w - 42), h - 8);
        }
        for (tick = 0; tick <= 3; tick++) {
            var y = top + height * tick / 3;
            ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + width, y); ctx.stroke();
            ctx.fillText((-tick * 20) + "dB", 3, y + 3);
        }
        var gradient = ctx.createLinearGradient(0, top, 0, top + height);
        gradient.addColorStop(0, "#ff5555"); gradient.addColorStop(.4, "#ff4800");
        gradient.addColorStop(.7, "#ffe600"); gradient.addColorStop(1, "#22ff22");
        ctx.fillStyle = gradient;
        for (var col = 0; col < Math.ceil(width); col++) {
            if (col / width * maxHz > nyquist) continue;
            var b0 = Math.max(1, Math.floor(col / width * maxHz / result.resolution));
            var b1 = Math.min(result.power.length - 1, Math.ceil((col + 1) / width * maxHz / result.resolution));
            var p = 0; for (var b = b0; b <= b1; b++) p = Math.max(p, result.power[b]);
            var db = 10 * Math.log10(Math.max(p / ceiling, 1e-6));
            var bar = Math.max(0, Math.min(1, (db + 60) / 60)) * height;
            ctx.fillRect(left + col, top + height - bar, 1, bar);
        }
        if (!result.fields) {
            var peakX = left + result.peakHz / maxHz * width;
            if (result.peakHz <= maxHz) {
                ctx.strokeStyle = "#fff"; ctx.beginPath(); ctx.moveTo(peakX, top); ctx.lineTo(peakX, top + height); ctx.stroke();
            }
        }
        if (nyquist < maxHz) {
            var limitX = left + nyquist / maxHz * width;
            ctx.fillStyle = "rgba(160,170,180,0.08)";
            ctx.fillRect(limitX, top, left + width - limitX, height);
            ctx.fillStyle = "#aaa";
            ctx.fillText(text("spectrum.unavailable") + " > " + nyquist.toFixed(1) + "Hz", limitX + 5, top + height - 10);
        }
        // Only annotate explicit frequency/cutoff headers, never filter types,
        // gains or guessed defaults. Out-of-Nyquist markers are not drawn.
        var headers = log.sysConfig.filterHeaders || {}, row = 0, notes = [];
        var selectedName = select.value === "all" ? "" : log.mainFrames.fieldNames[+select.value];
        Object.keys(headers).forEach(function (name) {
            var normalized = name.toLowerCase().replace(/[ -]/g, "_");
            var group = normalized.indexOf("dterm") >= 0 ? "dterm" : normalized.indexOf("yaw") >= 0 ? "yaw" : "gyro";
            if (filterMode === "none" || (filterMode !== "all" && filterMode !== "auto" && filterMode !== group)) return;
            if (filterMode === "auto" && selectedName) {
                var desired = "gyro";
                if (group !== desired) return;
            }
            if (!/(?:hz|freq|cutoff)(?:_\d+)?$/.test(normalized)) return;
            var parts = headers[name].split(",").map(Number);
            parts.forEach(function (frequency) {
                if (!isFinite(frequency) || frequency < 0) return;
                if (frequency === 0) { notes.push(name + ": " + text("spectrum.disabled")); return; }
                if (frequency > nyquist) {
                    notes.push(name + " " + frequency + "Hz > Nyquist " + (result.sampleRate / 2).toFixed(1) + "Hz");
                }
                if (frequency > maxHz) return;
                var markerX = left + frequency / maxHz * width;
                ctx.strokeStyle = group === "dterm" ? "#55ddff" : group === "yaw" ? "#ff99dd" : "#66ff88";
                ctx.beginPath(); ctx.moveTo(markerX, top); ctx.lineTo(markerX, top + height); ctx.stroke();
                ctx.fillStyle = ctx.strokeStyle; ctx.font = "9px Consolas, monospace";
                var label = name + " " + frequency + "Hz";
                ctx.fillText(label, Math.max(left, Math.min(markerX + 3, w - ctx.measureText(label).width - 4)), top + 12 + (row++ % 4) * 12);
            });
        });
        if (filterMode !== "none" && row === 0 && notes.length === 0) notes.push(text("spectrum.noFilters"));
        canvas.title = notes.join("\n");
        canvas.dataset.filterStatus = notes.join("; ");
        canvas.dataset.filterMarkers = row;
        ctx.fillStyle = "#ddd";
        ctx.font = "11px Consolas, monospace";
        ctx.save();
        ctx.beginPath(); ctx.rect(4, 21, w - 8, 26); ctx.clip();
        ctx.font = "9px Consolas, monospace";
        ctx.fillText(notes.slice(0, 2).join("; "), 6, 30);
        if (notes.length > 2) ctx.fillText(notes.slice(2).join("; "), 6, 42);
        ctx.restore();
        var info = (result.fields ? result.fields + " " + text("spectrum.fields") + "   " : text("spectrum.peak") + " " + result.peakHz.toFixed(1) + " Hz   ");
        ctx.fillText(info + "Fs " + result.sampleRate.toFixed(1) + " Hz   Δf " + result.resolution.toFixed(2) + " Hz", left, 15);
    }
    global.InavSpectrum = { analyse: analyse, analyseAll: analyseAll, draw: draw };
})(window);
