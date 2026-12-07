/*
 * 回环测试：用 GenLog（按 INAV 固件写入语义）生成合成日志，
 * 再用移植的 INavLogParser 解码，逐帧对比解码值与原始值。
 *
 * 运行：node test/roundtrip.js
 */

"use strict";

require("../js/decoder.js");
require("../js/fielddefs.js");

var GenLog = require("./gen-log.js");

var failed = 0;
var passed = 0;

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        failed++;
        console.error("FAIL: " + message + "  期望=" + expected + " 实际=" + actual);
    } else {
        passed++;
    }
}

function assertFrameEqual(actualValues, expectedValues, frameDesc) {
    if (actualValues.length !== expectedValues.length) {
        failed++;
        console.error("FAIL: " + frameDesc + " 字段数不一致 期望=" + expectedValues.length + " 实际=" + actualValues.length);
        return;
    }
    for (var i = 0; i < expectedValues.length; i++) {
        var a = actualValues[i];
        var e = expectedValues[i];
        // JS 数字均为 53 位安全；此处仅支持 32 位以内整数比较
        var aNorm = (a >>> 0) === a ? a : a; // 无操作，仅为可读
        if (aNorm !== e) {
            failed++;
            console.error("FAIL: " + frameDesc + " 字段[" + i + "]（" + GenLog.MAIN_FIELDS[i] + "?）期望=" + e + " 实际=" + a);
            return; // 一个帧内只报一个错，避免刷屏
        }
    }
    passed++;
}

// ================= 测试 1：常规日志（Data version 2） =================

console.log("=== 测试 1：常规日志（Data version 2，P interval 1/2，多编码混合） ===");

var file1 = GenLog.generateLogFile([
    { dataVersion: 2, frameCount: 700, seed: 111, pNum: 1, pDenom: 2, startTime: 1000000, startIteration: 0 }
]);

var parser1 = new INavLogParser(file1.bytes.buffer);
var logs1 = parser1.parse();

assertEqual(logs1.length, 1, "测试1: 日志段数");

var log1 = logs1[0];
var mf1 = log1.mainFrames;

// ---- 校验 header 解析 ----
var sc = log1.sysConfig;
assertEqual(sc.firmwareRevison, "INAV", "测试1: 固件类型 INAV");
assertEqual(sc.firmwareType, "CLEANFLIGHT", "测试1: 固件为 Cleanflight 系");
assertEqual(sc.vbatType, "INAV_V2", "测试1: vbatType=INAV_V2 (7.1.2)");
assertEqual(sc.rcModes, "ORIGINAL", "测试1: rcModes=ORIGINAL (7.1.2 < 8)");
assertEqual(sc.frameIntervalI, 32, "测试1: I interval");
assertEqual(sc.frameIntervalPNum, 1, "测试1: P interval 分子");
assertEqual(sc.frameIntervalPDenom, 2, "测试1: P interval 分母");
assertEqual(sc.dataVersion, 2, "测试1: Data version");
assertEqual(sc.minthrottle, 1100, "测试1: minthrottle");
assertEqual(sc.maxthrottle, 2000, "测试1: maxthrottle");
assertEqual(sc.vbatref, 4095, "测试1: vbatref");
assertEqual(sc.acc_1G, 4096, "测试1: acc_1G");
assertEqual(sc.currentMeterScale, 400, "测试1: currentMeterScale");
assertEqual(sc.currentMeterOffset, 0, "测试1: currentMeterOffset");

// gyro.scale: 0.06097561 的 hex
var gyroHex = GenLog.hexFloat(0.06097561);
var dv = new DataView(new ArrayBuffer(4));
dv.setUint32(0, parseInt(gyroHex.slice(2), 16), true);
assertEqual(Math.abs(sc.gyroScaleHeader - dv.getFloat32(0, true)) < 1e-9, true, "测试1: gyroScaleHeader hex float");

// ---- 校验主帧数量与值 ----
var mainExpected = file1.expected.filter(function (e) { return e.type === "I" || e.type === "P"; });
assertEqual(mf1.count, mainExpected.length, "测试1: 主帧数量");

var fieldCount = GenLog.MAIN_FIELDS.length;
assertEqual(mf1.fieldNames.length, fieldCount, "测试1: I 帧字段数");

// 逐帧对比
var fieldIdx = {};
for (var i = 0; i < mf1.fieldNames.length; i++) {
    fieldIdx[mf1.fieldNames[i]] = i;
}

var mi = 0; // main expected index
for (var k = 0; k < mainExpected.length; k++) {
    var exp = mainExpected[k];
    var actualRow = [];
    for (var f = 0; f < fieldCount; f++) {
        actualRow.push(mf1.fields[f][k]);
    }
    assertFrameEqual(actualRow, exp.values, "测试1: 主帧#" + k + " (" + exp.type + ")");
}

// 签名时间数组连续
assertEqual(mf1.time[0], 1000000, "测试1: 第一帧时间");
assertEqual(mf1.iteration[0], 0, "测试1: 第一帧迭代");

// ---- 校验 G / H / S / E 帧 ----
var gpsExpected = file1.expected.filter(function (e) { return e.type === "G"; });
assertEqual(log1.gpsFrames.time.length, gpsExpected.length, "测试1: GPS 帧数量");

var gFieldIdx = {};
for (var gi2 = 0; gi2 < log1.gpsFrames.fieldNames.length; gi2++) {
    gFieldIdx[log1.gpsFrames.fieldNames[gi2]] = gi2;
}
for (var g = 0; g < gpsExpected.length; g++) {
    var gexp = gpsExpected[g];
    // 时间
    assertEqual(log1.gpsFrames.time[g], gexp.time, "测试1: GPS 帧#" + g + " 时间");
    // 各字段
    for (var gf2 = 0; gf2 < GenLog.GPS_FIELDS.length; gf2++) {
        var name = GenLog.GPS_FIELDS[gf2].name;
        assertEqual(log1.gpsFrames.fields[gFieldIdx[name]][g], gexp.values[gf2], "测试1: GPS 帧#" + g + " " + name);
    }
}

// Home 坐标
assertEqual(log1.home.lat, 302830000, "测试1: GPS home lat");
assertEqual(log1.home.lon, -974233000, "测试1: GPS home lon");

// Slow 帧
var slowExpected = file1.expected.filter(function (e) { return e.type === "S"; });
assertEqual(log1.slowFrames.time.length, slowExpected.length, "测试1: S 帧数量");
var sFieldIdx = {};
for (var si2 = 0; si2 < log1.slowFrames.fieldNames.length; si2++) {
    sFieldIdx[log1.slowFrames.fieldNames[si2]] = si2;
}
for (var s2 = 0; s2 < slowExpected.length; s2++) {
    for (var sf2 = 0; sf2 < GenLog.SLOW_FIELDS.length; sf2++) {
        var sname = GenLog.SLOW_FIELDS[sf2].name;
        assertEqual(log1.slowFrames.fields[sFieldIdx[sname]][s2], slowExpected[s2].values[sf2], "测试1: S 帧#" + s2 + " " + sname);
    }
}

// Sync beep 事件
var events1 = log1.events;
var syncBeeps = events1.filter(function (e) { return e.type === 0; });
assertEqual(syncBeeps.length >= 1, true, "测试1: 存在 sync beep 事件");
if (syncBeeps.length) {
    var beepExp = file1.expected.filter(function (e) { return e.type === "E"; })[0];
    assertEqual(syncBeeps[0].time, beepExp.time, "测试1: sync beep 时间");
}

// 尾帧：LOG_END 后的最后主帧时间
var lastExpectedMain = file1.expected.filter(function (frame) { return frame.type === "I" || frame.type === "P"; });
assertEqual(mf1.time[mf1.time.length - 1], lastExpectedMain[lastExpectedMain.length - 1].time, "测试1: 最后主帧时间");

// ================= 测试 2：Data version 1（TAG8_4S16 v1） =================

console.log("=== 测试 2：Data version 1（旧式 TAG8_4S16 v1） ===");

var file2 = GenLog.generateLogFile([
    { dataVersion: 1, frameCount: 400, seed: 222, pNum: 1, pDenom: 1, startTime: 500000, startIteration: 100 }
]);

var parser2 = new INavLogParser(file2.bytes.buffer);
var logs2 = parser2.parse();
assertEqual(logs2.length, 1, "测试2: 日志段数");

var mf2 = logs2[0].mainFrames;
var mainExpected2 = file2.expected.filter(function (e) { return e.type === "I" || e.type === "P"; });
assertEqual(mf2.count, mainExpected2.length, "测试2: 主帧数量");

for (var k2 = 0; k2 < mainExpected2.length; k2++) {
    var actualRow2 = [];
    for (var f2 = 0; f2 < fieldCount; f2++) {
        actualRow2.push(mf2.fields[f2][k2]);
    }
    assertFrameEqual(actualRow2, mainExpected2[k2].values, "测试2: 主帧#" + k2 + " (" + mainExpected2[k2].type + ")");
}

// vbatType 应为 ORIGINAL？测试 2 未改变固件版本（仍 7.1.2 → INAV_V2）
assertEqual(logs2[0].sysConfig.vbatType, "INAV_V2", "测试2: vbatType 仍为 INAV_V2");
assertEqual(logs2[0].sysConfig.dataVersion, 1, "测试2: Data version = 1");

// ================= 测试 3：时间回绕 + 多日志段 =================

console.log("=== 测试 3：时间回绕（越过 2^32 µs）+ 多日志段合并 ===");

var file3 = GenLog.generateLogFile([
    { dataVersion: 2, frameCount: 300, seed: 333, pNum: 1, pDenom: 1, startTime: 1000000, startIteration: 0 },
    { dataVersion: 2, frameCount: 300, seed: 444, pNum: 1, pDenom: 1, startTime: 4294960000, startIteration: 0 }
]);

var parser3 = new INavLogParser(file3.bytes.buffer);
var logs3 = parser3.parse();
assertEqual(logs3.length, 2, "测试3: 日志段数 = 2");

// 第二段日志时间应越过 2^32
var mf3 = logs3[1].mainFrames;
assertEqual(mf3.time[mf3.time.length - 1] > 0xFFFFFFFF, true, "测试3: 第二段日志时间越过 2^32（回绕恢复）");

var mainExpected3b = file3.expected.filter(function (e) { return e.type === "I" || e.type === "P"; });
var sec1 = file3.expected.filter(function (e, idx) { return idx < 300; }); // 粗略
// 更准确：直接对比第二段期望（取后 300 个主帧）
var mainExpectedSec2 = mainExpected3b.slice(mainExpected3b.length - 300);
var countSec2 = mainExpectedSec2.length;
for (var k3 = 0; k3 < countSec2; k3++) {
    // 第二段解码帧从 0 开始
    var actualRow3 = [];
    for (var f3 = 0; f3 < fieldCount; f3++) {
        actualRow3.push(mf3.fields[f3][k3]);
    }
    assertFrameEqual(actualRow3, mainExpectedSec2[k3].values, "测试3: 第二段主帧#" + k3);
}

// 第一段也应完好
var mf3a = logs3[0].mainFrames;
var mainExpectedSec1 = mainExpected3b.slice(0, mainExpected3b.length - 300);
for (var k4 = 0; k4 < mainExpectedSec1.length; k4++) {
    var actualRow4 = [];
    for (var f4 = 0; f4 < fieldCount; f4++) {
        actualRow4.push(mf3a.fields[f4][k4]);
    }
    assertFrameEqual(actualRow4, mainExpectedSec1[k4].values, "测试3: 第一段主帧#" + k4);
}

// ================= 测试 4：损坏帧恢复 =================

console.log("=== 测试 4：损坏帧后恢复（插入垃圾字节） ===");

var file4 = GenLog.generateLogFile([
    { dataVersion: 2, frameCount: 300, seed: 555, pNum: 1, pDenom: 1, startTime: 100000, startIteration: 0 }
]);

// 在数据段中途插入垃圾字节：先解码定位中段主帧偏移
var headerBytes = GenLog.buildHeader({ dataVersion: 2, pNum: 1, pDenom: 1 }).bytes.length;

// 找文件字节流中第一个 I 帧后面 50 个 'P' 标记处插入垃圾
var corruptBytes = Array.prototype.slice.call(file4.bytes);
var pCount = 0;
var corruptAt = -1;
for (var ci = headerBytes; ci < corruptBytes.length - 1; ci++) {
    if (corruptBytes[ci] === 0x50 /* 'P' */) {
        pCount++;
        if (pCount === 40) { corruptAt = ci; break; }
    }
}
// 插入 20 字节垃圾（避免误合成帧标记：全部用 0x7F）
var junk = [];
for (var jj = 0; jj < 20; jj++) junk.push(0x7F);
corruptBytes.splice(corruptAt, 0, junk);

var parser4 = new INavLogParser(new Uint8Array(corruptBytes).buffer);
var logs4 = parser4.parse();
assertEqual(logs4.length, 1, "测试4: 日志段数");
assertEqual(logs4[0].stats.totalCorruptFrames > 0, true, "测试4: 存在损坏帧记录");

// 下一帧是 I 帧时（迭代 64），解码应恢复：校验恢复后的首帧时间与迭代
var mf4 = logs4[0].mainFrames;
var recovered = false;
for (var r = 0; r < mf4.count; r++) {
    if (mf4.iteration[r] >= 64 && mf4.iteration[r] < 96) { recovered = true; break; }
}
assertEqual(recovered, true, "测试4: 损坏后于下一 I 帧恢复解码");

// ================= 测试 5：INAV 8+ 的 rcModes 判定 =================

console.log("=== 测试 5：INAV 8.0 过渡版 rcModes 判定 ===");

// 8.0.0（TRANSITIONAL，Firmware date 在 2024-05-23 之后 → INAV_V8）
var gen5 = GenLog.generateLogSection({ dataVersion: 2, frameCount: 50, seed: 777, pNum: 1, pDenom: 1 });
var header5 = GenLog.buildHeader({ dataVersion: 2, pNum: 1, pDenom: 1, firmware: "8.0.0" });
// 重写 Firmware date 为 2024-06-01
var header5Bytes = header5.bytes.map(function (b) { return b; });
var h5str = header5Bytes.map(function (b) { return String.fromCharCode(b); }).join("")
    .replace("Mar 27 2024 13:41:48", "Jun 01 2024 10:00:00");
var file5 = new Uint8Array(h5str.split("").map(function (c) { return c.charCodeAt(0); }).concat(gen5.bytes));

var parser5 = new INavLogParser(file5.buffer);
var logs5 = parser5.parse();
assertEqual(logs5[0].sysConfig.rcModes, "INAV_V8", "测试5: 8.0.0 + 日期(2024-06-01) → rcModes=INAV_V8");
assertEqual(logs5[0].sysConfig.vbatType, "INAV_V2", "测试5: 8.0.0 → vbatType=INAV_V2");

// 8.0.0 且日期较早（2023-12-01）→ ORIGINAL
var header5b = GenLog.buildHeader({ dataVersion: 2, pNum: 1, pDenom: 1, firmware: "8.0.0" });
var h5strB = header5b.bytes.map(function (b) { return String.fromCharCode(b); }).join("")
    .replace("Mar 27 2024 13:41:48", "Dec 01 2023 10:00:00");
var file5b = new Uint8Array(h5strB.split("").map(function (c) { return c.charCodeAt(0); }).concat(gen5.bytes));
var parser5b = new INavLogParser(file5b.buffer);
var logs5b = parser5b.parse();
assertEqual(logs5b[0].sysConfig.rcModes, "ORIGINAL", "测试5: 8.0.0 + 日期(2023-12-01) → rcModes=ORIGINAL");

// ================= 测试 6：INAV 2.0.0 过渡 vbat 判定 =================

console.log("=== 测试 6：INAV 2.0.0 过渡版 VBAT 判定 ===");

var gen6 = GenLog.generateLogSection({ dataVersion: 2, frameCount: 50, seed: 888, pNum: 1, pDenom: 1 });
// 2.0.0 + 日期 2019（> 2018-07-08）→ INAV_V2
var header6 = GenLog.buildHeader({ dataVersion: 2, pNum: 1, pDenom: 1, firmware: "2.0.0" });
var h6str = header6.bytes.map(function (b) { return String.fromCharCode(b); }).join("")
    .replace("Mar 27 2024 13:41:48", "Jan 01 2019 10:00:00");
var file6 = new Uint8Array(h6str.split("").map(function (c) { return c.charCodeAt(0); }).concat(gen6.bytes));
var parser6 = new INavLogParser(file6.buffer);
assertEqual(parser6.parse()[0].sysConfig.vbatType, "INAV_V2", "测试6: 2.0.0 + 2019 日期 → INAV_V2");

// 2.0.0 + 日期 2017 → ORIGINAL
var header6b = GenLog.buildHeader({ dataVersion: 2, pNum: 1, pDenom: 1, firmware: "2.0.0" });
var h6strB = header6b.bytes.map(function (b) { return String.fromCharCode(b); }).join("")
    .replace("Mar 27 2024 13:41:48", "Jan 01 2017 10:00:00");
var file6b = new Uint8Array(h6strB.split("").map(function (c) { return c.charCodeAt(0); }).concat(gen6.bytes));
var parser6b = new INavLogParser(file6b.buffer);
assertEqual(parser6b.parse()[0].sysConfig.vbatType, "ORIGINAL", "测试6: 2.0.0 + 2017 日期 → ORIGINAL");

// ================= 测试 7：单位换算 =================

console.log("=== 测试 7：单位换算（官方 blackbox_decode 公式） ===");

var sc7 = logs1[0].sysConfig;
// vbat INAV_V2：原始 centivolts → 伏
assertEqual(INavLogParser.vbatADCToMillivolts(sc7, 4095) > 10000, true, "测试7: ADC 电压换算为正数");
// gyro deg/s = raw * gyroScaleHeader
var gyroDecoded = 100 * sc7.gyroScaleHeader;
assertEqual(Math.abs(gyroDecoded - (INavLogParser.gyroToRadiansPerSecond(sc7, 100) * 180 / Math.PI)) < 0.001, true, "测试7: 陀螺 deg/s 换算");
// acc G
assertEqual(INavLogParser.accelerationRawToGs(sc7, 2048), 0.5, "测试7: acc 2048 = 0.5G (acc_1G=4096)");

// ================= 总结 =================

console.log("");
console.log("通过: " + passed + "  失败: " + failed);
if (failed > 0) {
    process.exit(1);
} else {
    console.log("全部测试通过 ✓");
}
