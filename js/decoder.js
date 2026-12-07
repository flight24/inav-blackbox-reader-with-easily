/*
 * INAV 黑匣子日志解码器
 * =====================
 * 本文件是 iNavFlight/blackbox-tools v9.0.0 官方读取方法的完整 JavaScript 移植。
 * 移植来源（GPLv3）：
 *   - src/parser.c      日志头/帧循环/预测器/校验逻辑
 *   - src/stream.c      位流读取（bitPos 从高位到低位）
 *   - src/decoders.c    VB / Elias / TAG 系列编码解码
 *   - src/tools.c       符号扩展 / zigzag
 *   - src/blackbox_fielddefs.c  INAV 飞行模式等名称表
 *   - src/blackbox_decode.c     单位换算与输出逻辑
 *
 * 用法：
 *   const parser = new INavLogParser(arrayBuffer);
 *   parser.parse();               // 解码全部日志
 *   const log = parser.log;       // 包含 mainFrames / gpsFrames / slowFrames / home / events ...
 */

"use strict";

(function (global) {

    // ---------- 常量（parser.h / parser.c） ----------

    var FLIGHT_LOG_MAX_FIELDS = 256;
    var FLIGHT_LOG_MAX_FRAME_LENGTH = 256;
    var FLIGHT_LOG_MAX_LOGS_IN_FILE = 128;

    var FLIGHT_LOG_FIELD_INDEX_ITERATION = 0;
    var FLIGHT_LOG_FIELD_INDEX_TIME = 1;

    // 连续帧之间允许的最大时间/迭代跳变，超过则认为数据损坏
    var MAXIMUM_TIME_JUMP_BETWEEN_FRAMES = 10 * 1000000;   // 10 秒（µs）
    var MAXIMUM_ITERATION_JUMP_BETWEEN_FRAMES = 500 * 10;

    // INAV 2.0（VBAT 单位变化）与 INAV 8.0（rcModes 变化）的判定纪元
    var VBAT_TRANSITION_EPOCH = 1531004400;   // 2018-07-08 00:00:00
    var RCMODES_TRANSITION_EPOCH = 1716459570; // 2024-05-23T11:19:30+0100

    var LOG_START_MARKER = "H Product:Blackbox flight data recorder by Nicholas Sherlock\n";
    var END_OF_LOG_MESSAGE = "End of log\0";

    // ---------- 预测器（blackbox_fielddefs.h FlightLogFieldPredictor） ----------
    var PRED_0 = 0;
    var PRED_PREVIOUS = 1;
    var PRED_STRAIGHT_LINE = 2;
    var PRED_AVERAGE_2 = 3;
    var PRED_MINTHROTTLE = 4;
    var PRED_MOTOR_0 = 5;
    var PRED_INC = 6;
    var PRED_HOME_COORD = 7;
    var PRED_1500 = 8;
    var PRED_VBATREF = 9;
    var PRED_LAST_MAIN_FRAME_TIME = 10;
    var PRED_MINMOTOR = 11;
    // HOME_COORD 成对出现（lat/lon），解析前把第二个重写为此值
    var PRED_HOME_COORD_1 = 256;

    // ---------- 编码（blackbox_fielddefs.h FlightLogFieldEncoding） ----------
    var ENC_SIGNED_VB = 0;
    var ENC_UNSIGNED_VB = 1;
    var ENC_NEG_14BIT = 3;
    var ENC_ELIAS_DELTA_U32 = 4;
    var ENC_ELIAS_DELTA_S32 = 5;
    var ENC_TAG8_8SVB = 6;
    var ENC_TAG2_3S32 = 7;
    var ENC_TAG8_4S16 = 8;
    var ENC_NULL = 9;
    var ENC_ELIAS_GAMMA_U32 = 10;
    var ENC_ELIAS_GAMMA_S32 = 11;

    // ---------- 事件（blackbox_fielddefs.h FlightLogEvent） ----------
    var EVENT_SYNC_BEEP = 0;
    var EVENT_AUTOTUNE_CYCLE_START = 10;
    var EVENT_AUTOTUNE_CYCLE_RESULT = 11;
    var EVENT_AUTOTUNE_TARGETS = 12;
    var EVENT_INFLIGHT_ADJUSTMENT = 13;
    var EVENT_LOGGING_RESUME = 14;
    var EVENT_GTUNE_CYCLE_RESULT = 20;
    var EVENT_LOG_END = 255;

    var EOF = -1;

    // ---------- 工具函数（tools.c） ----------

    function signExtend24Bit(u) { return (u & 0x800000) ? ((u | 0xFF000000) | 0) : u; }
    function signExtend14Bit(w) { return (w & 0x2000) ? ((w | 0xFFFFC000) | 0) : w; }
    function signExtend6Bit(b) { return (b & 0x20) ? ((b | 0xFFFFFFC0) | 0) : b; }
    function signExtend4Bit(n) { return (n & 0x08) ? ((n | 0xFFFFFFF0) | 0) : n; }
    function signExtend2Bit(b) { return (b & 0x02) ? ((b | 0xFFFFFFFC) | 0) : b; }

    function zigzagDecode(value) {
        return (value >>> 1) ^ (-(value & 1));
    }

    function startsWith(s, prefix) { return s.indexOf(prefix) === 0; }
    function endsWith(s, suffix) { return s.length >= suffix.length && s.slice(-suffix.length) === suffix; }

    function memmem(haystack, start, end, needle) {
        // 在 haystack[start..end) 中查找 needle（Uint8Array 内的 ASCII 字符串）
        if (end - start < needle.length) return -1;
        var first = needle.charCodeAt(0);
        for (var i = start; i <= end - needle.length; i++) {
            if (haystack[i] === first) {
                var match = true;
                for (var j = 1; j < needle.length; j++) {
                    if (haystack[i + j] !== needle.charCodeAt(j)) { match = false; break; }
                }
                if (match) return i;
            }
        }
        return -1;
    }

    // ---------- 位流（stream.c mmapStream_t） ----------

    function BitStream(bytes, start, end) {
        this.bytes = bytes;   // Uint8Array
        this.pos = start;
        this.start = start;
        this.end = end;
        this.bitPos = 7;      // CHAR_BIT - 1；从当前字节的最高位开始读
        this.eof = false;
    }

    BitStream.prototype.streamReadByte = function () {
        if (this.pos < this.end) {
            var result = this.bytes[this.pos];
            this.pos++;
            return result;
        }
        this.eof = true;
        return EOF;
    };

    BitStream.prototype.streamReadChar = function () {
        if (this.pos < this.end) {
            var result = this.bytes[this.pos];
            this.pos++;
            return result;
        }
        this.eof = true;
        return EOF;
    };

    BitStream.prototype.streamPeekChar = function () {
        if (this.pos < this.end) return this.bytes[this.pos];
        this.eof = true;
        return EOF;
    };

    BitStream.prototype.streamUnreadChar = function () {
        this.pos--;
    };

    /**
     * 从当前位指针读取 numBits（最多 32）位并推进位指针。
     * 流中的第一个位成为结果的最高位（与 C 实现一致）。
     */
    BitStream.prototype.streamReadBits = function (numBits) {
        var numBytes = (numBits + 7) >> 3;
        if (this.pos + numBytes <= this.end) {
            var result = 0;
            while (numBits > 0) {
                result |= (((this.bytes[this.pos] >> this.bitPos) & 0x01) << (numBits - 1));
                if (this.bitPos === 0) {
                    this.pos++;
                    this.bitPos = 7;
                } else {
                    this.bitPos--;
                }
                numBits--;
            }
            return result;
        } else {
            this.pos = this.end;
            this.eof = true;
            this.bitPos = 7;
            return EOF;
        }
    };

    BitStream.prototype.streamReadBit = function () {
        return this.streamReadBits(1);
    };

    BitStream.prototype.streamByteAlign = function () {
        if (this.bitPos !== 7) {
            this.bitPos = 7;
            this.pos++;
        }
    };

    BitStream.prototype.streamReadUnsignedVB = function () {
        var i, c, shift = 0;
        var result = 0;
        // 5 字节足够编码 32 位无符号量
        for (i = 0; i < 5; i++) {
            c = this.streamReadByte();
            if (c === EOF) return 0;
            result = result | ((c & ~0x80) << shift);
            if (c < 128) return result >>> 0;
            shift += 7;
        }
        return 0;
    };

    BitStream.prototype.streamReadSignedVB = function () {
        return zigzagDecode(this.streamReadUnsignedVB());
    };

    BitStream.prototype.streamReadS16 = function () {
        return (this.streamReadByte() | (this.streamReadByte() << 8)) << 16 >> 16;
    };

    BitStream.prototype.streamReadRawFloat = function () {
        var b0 = this.streamReadByte();
        var b1 = this.streamReadByte();
        var b2 = this.streamReadByte();
        var b3 = this.streamReadByte();
        var buf = new ArrayBuffer(4);
        var dv = new DataView(buf);
        dv.setUint8(0, b0);
        dv.setUint8(1, b1);
        dv.setUint8(2, b2);
        dv.setUint8(3, b3);
        return dv.getFloat32(0, true);
    };

    // ---------- Elias 编码（decoders.c） ----------

    BitStream.prototype.streamReadEliasDeltaU32 = function () {
        var MAX_BIT_READ_SIZE = 32;
        var lengthValBits = 0;
        while (lengthValBits <= MAX_BIT_READ_SIZE && this.streamReadBit() === 0) {
            lengthValBits++;
        }
        if (this.eof || lengthValBits > MAX_BIT_READ_SIZE) return 0;

        var lengthLowBits = this.streamReadBits(lengthValBits);
        if (this.eof) return 0;

        var length = ((1 << lengthValBits) | lengthLowBits) - 1;
        if (length > MAX_BIT_READ_SIZE) return 0; // 损坏值

        var resultLowBits = this.streamReadBits(length);
        if (this.eof) return 0;

        var result = ((1 << length) | resultLowBits) >>> 0;

        // 最高值是转义码
        if (result === 0xFFFFFFFF) {
            var escapeVal = this.streamReadBit();
            if (escapeVal === 0) return 0xFFFFFFFF - 1;
            if (escapeVal === 1) return 0xFFFFFFFF;
            return 0; // EOF
        }

        return result - 1;
    };

    BitStream.prototype.streamReadEliasDeltaS32 = function () {
        return zigzagDecode(this.streamReadEliasDeltaU32());
    };

    BitStream.prototype.streamReadEliasGammaU32 = function () {
        var MAX_BIT_READ_SIZE = 32;
        var valBits = 0;
        while (valBits <= MAX_BIT_READ_SIZE && this.streamReadBit() === 0) {
            valBits++;
        }
        if (this.eof || valBits > MAX_BIT_READ_SIZE) return 0;

        var valueLowBits = this.streamReadBits(valBits - 1);
        if (this.eof) return 0;

        var result = ((1 << (valBits - 1)) | valueLowBits) >>> 0;

        if (result === 0xFFFFFFFF) {
            var escapeVal = this.streamReadBit();
            if (escapeVal === 0) return 0xFFFFFFFF - 1;
            if (escapeVal === 1) return 0xFFFFFFFF;
            return 0;
        }

        return result - 1;
    };

    BitStream.prototype.streamReadEliasGammaS32 = function () {
        return zigzagDecode(this.streamReadEliasGammaU32());
    };

    // ---------- TAG 组合编码（decoders.c） ----------

    BitStream.prototype.streamReadTag2_3S32 = function (values) {
        var leadByte = this.streamReadByte();
        var b1, b2, b3, b4;
        var i;

        switch (leadByte >> 6) {
            case 0: // 2 位字段
                values[0] = signExtend2Bit((leadByte >> 4) & 0x03);
                values[1] = signExtend2Bit((leadByte >> 2) & 0x03);
                values[2] = signExtend2Bit(leadByte & 0x03);
                break;
            case 1: // 4 位字段
                values[0] = signExtend4Bit(leadByte & 0x0F);
                leadByte = this.streamReadByte();
                values[1] = signExtend4Bit(leadByte >> 4);
                values[2] = signExtend4Bit(leadByte & 0x0F);
                break;
            case 2: // 6 位字段
                values[0] = signExtend6Bit(leadByte & 0x3F);
                leadByte = this.streamReadByte();
                values[1] = signExtend6Bit(leadByte & 0x3F);
                leadByte = this.streamReadByte();
                values[2] = signExtend6Bit(leadByte & 0x3F);
                break;
            case 3: // 8/16/24/32 位混合，由选择器决定
                for (i = 0; i < 3; i++) {
                    switch (leadByte & 0x03) {
                        case 0: // 8 位
                            b1 = this.streamReadByte();
                            values[i] = (b1 << 24) >> 24;
                            break;
                        case 1: // 16 位
                            b1 = this.streamReadByte();
                            b2 = this.streamReadByte();
                            values[i] = ((b1 | (b2 << 8)) << 16) >> 16;
                            break;
                        case 2: // 24 位
                            b1 = this.streamReadByte();
                            b2 = this.streamReadByte();
                            b3 = this.streamReadByte();
                            values[i] = signExtend24Bit(b1 | (b2 << 8) | (b3 << 16));
                            break;
                        case 3: // 32 位
                            b1 = this.streamReadByte();
                            b2 = this.streamReadByte();
                            b3 = this.streamReadByte();
                            b4 = this.streamReadByte();
                            values[i] = (b1 | (b2 << 8) | (b3 << 16) | (b4 << 24)) | 0;
                            break;
                    }
                    leadByte >>= 2;
                }
                break;
        }
    };

    // Data version < 2 的旧式 4S16 解码
    BitStream.prototype.streamReadTag8_4S16_v1 = function (values) {
        var FIELD_ZERO = 0, FIELD_4BIT = 1, FIELD_8BIT = 2, FIELD_16BIT = 3;
        var selector = this.streamReadByte();
        var combinedChar, char1, char2;
        var i;

        for (i = 0; i < 4; i++) {
            switch (selector & 0x03) {
                case FIELD_ZERO:
                    values[i] = 0;
                    break;
                case FIELD_4BIT: // 一个字节含两个 4 位字段
                    combinedChar = this.streamReadByte();
                    values[i] = signExtend4Bit(combinedChar & 0x0F);
                    i++;
                    selector >>= 2;
                    values[i] = signExtend4Bit(combinedChar >> 4);
                    break;
                case FIELD_8BIT:
                    values[i] = (this.streamReadByte() << 24) >> 24;
                    break;
                case FIELD_16BIT:
                    char1 = this.streamReadByte();
                    char2 = this.streamReadByte();
                    values[i] = ((char1 | (char2 << 8)) << 16) >> 16;
                    break;
            }
            selector >>= 2;
        }
    };

    // Data version >= 2 的 4S16 解码（带半字节缓冲）
    BitStream.prototype.streamReadTag8_4S16_v2 = function (values) {
        var FIELD_ZERO = 0, FIELD_4BIT = 1, FIELD_8BIT = 2, FIELD_16BIT = 3;
        var selector = this.streamReadByte();
        var char1, char2, buffer = 0;
        var nibbleIndex = 0;
        var i;

        for (i = 0; i < 4; i++) {
            switch (selector & 0x03) {
                case FIELD_ZERO:
                    values[i] = 0;
                    break;
                case FIELD_4BIT:
                    if (nibbleIndex === 0) {
                        buffer = this.streamReadByte();
                        values[i] = signExtend4Bit(buffer >> 4);
                        nibbleIndex = 1;
                    } else {
                        values[i] = signExtend4Bit(buffer & 0x0F);
                        nibbleIndex = 0;
                    }
                    break;
                case FIELD_8BIT:
                    if (nibbleIndex === 0) {
                        values[i] = (this.streamReadByte() << 24) >> 24;
                    } else {
                        char1 = (buffer << 4) & 0xFF;
                        buffer = this.streamReadByte();
                        char1 |= buffer >> 4;
                        values[i] = (char1 << 24) >> 24;
                    }
                    break;
                case FIELD_16BIT:
                    if (nibbleIndex === 0) {
                        char1 = this.streamReadByte();
                        char2 = this.streamReadByte();
                        values[i] = ((char1 << 8) | char2) << 16 >> 16;
                    } else {
                        // 当前缓冲区低 4 位 + 一个完整字节 + 下一字节高 4 位
                        char1 = this.streamReadByte();
                        char2 = this.streamReadByte();
                        values[i] = ((buffer << 12) | (char1 << 4) | (char2 >> 4)) << 16 >> 16;
                        buffer = char2;
                    }
                    break;
            }
            selector >>= 2;
        }
    };

    BitStream.prototype.streamReadTag8_8SVB = function (values, valueCount) {
        var header, i;
        if (valueCount === 1) {
            values[0] = this.streamReadSignedVB();
        } else {
            header = this.streamReadByte();
            for (i = 0; i < 8; i++, header >>= 1) {
                values[i] = (header & 0x01) ? this.streamReadSignedVB() : 0;
            }
        }
    };

    // ---------- 帧定义 ----------

    function FrameDef() {
        this.fieldCount = 0;
        this.fieldName = [];     // string[]
        this.fieldSigned = [];   // int[]（0/1）
        this.fieldWidth = [];    // 恒为 4（32 位），v9.0.0 不解析 width 头
        this.predictor = [];
        this.encoding = [];
    }

    // ---------- 主解析器 ----------

    function INavLogParser(arrayBuffer) {
        this.bytes = new Uint8Array(arrayBuffer);
        this.log = {
            logCount: 0,
            logBegin: [],          // 各日志的字节起点
            sysConfig: null,
            fieldDefs: {},         // { I, P, G, H, E, S } -> FrameDef
            mainFrames: null,      // 解码结果 { time, iteration, fields: Float64Array[], fieldNames }
            gpsFrames: null,       // { time, fields, fieldNames }
            slowFrames: null,      // { time, fields, fieldNames }
            home: null,            // { lat, lon } 单位：1e7 度
            events: [],
            stats: null,
        };
        this.raw = false;
        this.warnings = [];
    }

    INavLogParser.prototype.findLogs = function () {
        var pos = 0;
        var size = this.bytes.length;
        var count = 0;
        while (count < FLIGHT_LOG_MAX_LOGS_IN_FILE && pos < size) {
            var found = memmem(this.bytes, pos, size, LOG_START_MARKER);
            if (found < 0) break;
            this.log.logBegin.push(found);
            pos = found + LOG_START_MARKER.length;
            count++;
        }
        this.log.logBegin.push(size); // 哨兵：最后一个日志的结尾
        this.log.logCount = count;
        return count;
    };

    /**
     * 解析一条 "H key:value" 头部行（parseHeaderLine 的移植）。
     * stream 已消费 'H'，此函数期望下一个字符是空格。
     */
    INavLogParser.prototype.parseHeaderLine = function (stream, sysConfig, frameDefs) {
        var self = this;

        if (stream.streamPeekChar() !== 0x20 /* 空格 */) return;

        stream.pos++; // 跳过空格

        var lineBytes = [];
        var separatorPos = -1;
        var i, c;
        for (i = 0; i < 2048; i++) {
            c = stream.streamReadChar();
            if (c === 0x3A /* ':' */ && separatorPos < 0) {
                separatorPos = lineBytes.length;
            }
            if (c === 0x0A /* '\n' */) break;
            if (c === EOF || c === 0) return;
            lineBytes.push(c);
        }
        if (separatorPos < 0) return;

        var lineStr = String.fromCharCode.apply(null, lineBytes);
        var fieldName = lineStr.slice(0, separatorPos);
        var fieldValue = lineStr.slice(separatorPos + 1);
        // Preserve filter metadata for spectrum annotations without changing decoding.
        if (!sysConfig.filterHeaders) sysConfig.filterHeaders = {};
        if (/(gyro|dterm|yaw).*(lpf|lowpass|notch|filter)/i.test(fieldName)) {
            sysConfig.filterHeaders[fieldName] = fieldValue.trim();
        }

        function parseCommaSeparatedIntegers(str) {
            return str.split(",").map(function (s) { return parseInt(s, 10) || 0; });
        }

        if (startsWith(fieldName, "Field ")) {
            var frameType = fieldName.charAt(6);
            var frameDef = frameDefs[frameType];
            if (!frameDef) return;

            if (endsWith(fieldName, " name")) {
                frameDef.fieldName = fieldValue.split(",");
                frameDef.fieldCount = frameDef.fieldName.length;
                for (var n = 0; n < frameDef.fieldCount; n++) {
                    frameDef.fieldWidth[n] = 4;
                }
                // P 帧字段由 I 帧派生，复制过去
                if (frameType === "I") {
                    frameDefs.P.fieldName = frameDef.fieldName.slice();
                    frameDefs.P.fieldCount = frameDef.fieldCount;
                    for (var n2 = 0; n2 < frameDef.fieldCount; n2++) {
                        frameDefs.P.fieldWidth[n2] = 4;
                    }
                }
            } else if (endsWith(fieldName, " signed")) {
                var signed = parseCommaSeparatedIntegers(fieldValue);
                for (var s = 0; s < signed.length; s++) frameDef.fieldSigned[s] = signed[s];
                if (frameType === "I") {
                    frameDefs.P.fieldSigned = signed.slice();
                }
            } else if (endsWith(fieldName, " predictor")) {
                frameDef.predictor = parseCommaSeparatedIntegers(fieldValue);
            } else if (endsWith(fieldName, " encoding")) {
                frameDef.encoding = parseCommaSeparatedIntegers(fieldValue);
            }
        } else if (fieldName === "I interval") {
            sysConfig.frameIntervalI = parseInt(fieldValue, 10);
            if (sysConfig.frameIntervalI < 1) sysConfig.frameIntervalI = 1;
        } else if (fieldName === "P interval") {
            sysConfig.metafound |= (1 << 3); // haveMetaPInterval
            var slashPos = fieldValue.indexOf("/");
            if (slashPos >= 0) {
                sysConfig.frameIntervalPNum = parseInt(fieldValue.slice(0, slashPos), 10) || 1;
                sysConfig.frameIntervalPDenom = parseInt(fieldValue.slice(slashPos + 1), 10) || 1;
            } else {
                sysConfig.frameIntervalPNum = parseInt(fieldValue, 10) || 1;
                sysConfig.frameIntervalPDenom = 1;
            }
        } else if (fieldName === "Data version") {
            sysConfig.dataVersion = parseInt(fieldValue, 10) || 0;
        } else if (fieldName === "Firmware type") {
            sysConfig.metafound |= (1 << 1); // haveMetaFWType
            sysConfig.firmwareType = (fieldValue === "Cleanflight") ? "CLEANFLIGHT" : "BASEFLIGHT";
        } else if (fieldName === "minthrottle") {
            sysConfig.minthrottle = parseInt(fieldValue, 10) || 0;
            sysConfig.motorOutputLow = sysConfig.minthrottle;
        } else if (fieldName === "maxthrottle") {
            sysConfig.maxthrottle = parseInt(fieldValue, 10) || 0;
            sysConfig.motorOutputHigh = sysConfig.maxthrottle;
        } else if (fieldName === "rcRate") {
            sysConfig.rcRate = parseInt(fieldValue, 10) || 0;
        } else if (fieldName === "vbatscale") {
            sysConfig.vbatscale = parseInt(fieldValue, 10) || 0;
        } else if (fieldName === "vbatref") {
            sysConfig.metafound |= (1 << 0); // haveMetaVBatRef
            sysConfig.vbatref = parseInt(fieldValue, 10) || 0;
        } else if (fieldName === "vbatcellvoltage") {
            var cells = parseCommaSeparatedIntegers(fieldValue);
            sysConfig.vbatmincellvoltage = cells[0] || 0;
            sysConfig.vbatwarningcellvoltage = cells[1] || 0;
            sysConfig.vbatmaxcellvoltage = cells[2] || 0;
        } else if (fieldName === "currentMeter") {
            var cm = parseCommaSeparatedIntegers(fieldValue);
            sysConfig.currentMeterOffset = cm[0] || 0;
            sysConfig.currentMeterScale = cm[1] || 0;
        } else if (fieldName === "gyro.scale" || fieldName === "gyro_scale") {
            // 十六进制字符串存储的 IEEE754 浮点
            var floatVal = parseHexFloat(fieldValue);
            sysConfig.gyroScale = floatVal;
            // Cleanflight 系的 scale 为 度/秒，转换为 弧度/µs（与 Baseflight 对齐）
            if (sysConfig.firmwareType !== "BASEFLIGHT") {
                sysConfig.gyroScale = floatVal * (Math.PI / 180.0) * 0.000001;
            }
            sysConfig.gyroScaleHeader = floatVal; // 保留原始头值
        } else if (fieldName === "acc_1G") {
            sysConfig.metafound |= (1 << 4); // haveMetaAcc1G
            sysConfig.acc_1G = parseInt(fieldValue, 10) || 0;
        } else if (fieldName === "motorOutput") {
            var mo = parseCommaSeparatedIntegers(fieldValue);
            sysConfig.motorOutputLow = mo[0] || 0;
            sysConfig.motorOutputHigh = mo[1] || 0;
        } else if (fieldName === "Firmware revision") {
            sysConfig.metafound |= (1 << 2); // haveMetaFWRev
            sysConfig.firmwareRevision = fieldValue;
            if (startsWith(fieldValue, "Betaflight")) {
                sysConfig.firmwareRevison = "BETAFLIGHT";
            } else if (startsWith(fieldValue, "INAV")) {
                var ptr = fieldValue.slice(5); // "INAV "
                var nums = ptr.split(".");
                var major = parseInt(nums[0], 10) || 0;
                var minor = parseInt(nums[1], 10) || 0;
                var micro = parseInt(nums[2], 10) || 0;

                // VBAT 单位变化判定（parser.c）
                if (major > 2) sysConfig.vbatType = "INAV_V2";
                else if (major === 2) {
                    if (minor !== 0 || micro !== 0) sysConfig.vbatType = "INAV_V2";
                    else sysConfig.vbatType = "TRANSITIONAL";
                } else sysConfig.vbatType = "ORIGINAL";

                // rcModes 变化判定（INAV 8.0）
                if (major > 8) sysConfig.rcModes = "INAV_V8";
                else if (major < 8) sysConfig.rcModes = "ORIGINAL";
                else if (minor !== 0 || micro !== 0) sysConfig.rcModes = "INAV_V8";
                else sysConfig.rcModes = "TRANSITIONAL";

                sysConfig.firmwareRevison = "INAV";
            } else {
                sysConfig.firmwareRevison = "UNKNOWN";
            }
        } else if (fieldName === "Firmware date") {
            var fwtime = parseFirmwareDate(fieldValue);
            if (sysConfig.vbatType === "TRANSITIONAL") {
                if (fwtime < VBAT_TRANSITION_EPOCH) sysConfig.vbatType = "ORIGINAL";
                else sysConfig.vbatType = "INAV_V2";
            }
            if (sysConfig.rcModes === "TRANSITIONAL") {
                if (fwtime < RCMODES_TRANSITION_EPOCH) sysConfig.rcModes = "ORIGINAL";
                else sysConfig.rcModes = "INAV_V8";
            }
        } else if (fieldName === "Log start datetime") {
            sysConfig.logStartTime = getUtcTimeSeconds(fieldValue);
        } else if (fieldName === "features") {
            sysConfig.metafound |= (1 << 5); // haveMetaFeatures
        }
    };

    function parseHexFloat(hexStr) {
        // 例如 "0x3d56774e"
        var clean = hexStr.trim().replace(/^0x/i, "");
        if (!/^[0-9a-f]{1,8}$/i.test(clean)) return 0;
        var u = parseInt(clean, 16) >>> 0;
        var buf = new ArrayBuffer(4);
        var dv = new DataView(buf);
        dv.setUint32(0, u, true);
        return dv.getFloat32(0, true);
    }

    // "Mar 27 2024 13:41:48" -> epoch 秒（UTC）
    function parseFirmwareDate(str) {
        var months = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
        var m = str.match(/([A-Za-z]{3})\s+(\d+)\s+(\d{4})\s+(\d+):(\d+):(\d+)/);
        if (!m) return 0;
        return Date.UTC(+m[3], months[m[1]], +m[2], +m[4], +m[5], +m[6]) / 1000;
    }

    // "2024-06-01T06:00:00.000+0800" -> epoch 秒（UTC，parser.c get_utc_time 移植）
    // 格式：YYYY-MM-DDTHH:MM:SS.frac+TZ（如 "2024-06-01T06:00:00.000+0800"）
    function getUtcTimeSeconds(str) {
        var m = str.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?/);
        if (!m) return 0;
        var secs = Date.UTC(
            +m[1], (+m[2]) - 1, +m[3],
            +m[4], +m[5], +m[6]
        ) / 1000;
        if (m[7]) {
            secs += parseFloat("0." + m[7]);
        }
        if (m[8] && m[8] !== "Z") {
            var off = m[8].replace(":", "");
            var sign = off.charAt(0) === "-" ? -1 : 1;
            var oh = parseInt(off.slice(1, 3), 10) || 0;
            var om = parseInt(off.slice(3, 5), 10) || 0;
            secs -= sign * (oh * 3600 + om * 60);
        }
        return secs;
    }

    /**
     * 应用预测器（parser.c applyPrediction 移植）。
     * current/previous/previous2 为各字段当前/前一帧/前两帧值数组。
     */
    INavLogParser.prototype.applyPrediction = function (sysConfig, fieldIndex, predictor, value,
        current, previous, previous2, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory) {
        switch (predictor) {
            case PRED_0:
                break;
            case PRED_MINTHROTTLE:
                value += sysConfig.minthrottle;
                break;
            case PRED_1500:
                value += 1500;
                break;
            case PRED_MOTOR_0:
                value += current[mainFieldIndexes.motor[0]];
                break;
            case PRED_VBATREF:
                value += sysConfig.vbatref;
                break;
            case PRED_PREVIOUS:
                if (previous) value += previous[fieldIndex];
                break;
            case PRED_STRAIGHT_LINE:
                if (previous) value += 2 * previous[fieldIndex] - previous2[fieldIndex];
                break;
            case PRED_AVERAGE_2:
                if (previous) value += Math.trunc((previous[fieldIndex] + previous2[fieldIndex]) / 2);
                break;
            case PRED_HOME_COORD:
                value += (gpsHomeFieldIndexes.GPS_home[0] >= 0) ? (gpsHomeHistory[1][gpsHomeFieldIndexes.GPS_home[0]] || 0) : 0;
                break;
            case PRED_HOME_COORD_1:
                value += (gpsHomeFieldIndexes.GPS_home[1] >= 0) ? (gpsHomeHistory[1][gpsHomeFieldIndexes.GPS_home[1]] || 0) : 0;
                break;
            case PRED_LAST_MAIN_FRAME_TIME:
                if (mainHistory[1]) value += mainHistory[1][FLIGHT_LOG_FIELD_INDEX_TIME];
                break;
            case PRED_MINMOTOR:
                value += sysConfig.motorOutputLow;
                break;
            default:
                throw new Error("Unsupported field predictor " + predictor);
        }
        return value;
    };

    /**
     * 解析一帧（parser.c parseFrame 移植）。
     */
    INavLogParser.prototype.parseFrame = function (stream, frameDef, frame, previous, previous2,
        skippedFrames, sysConfig, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory) {
        var predictor = frameDef.predictor;
        var encoding = frameDef.encoding;
        var fieldSigned = frameDef.fieldSigned;
        var fieldWidth = frameDef.fieldWidth;

        var i = 0, j, groupCount;
        var value, values = new Array(8);

        if (global.INAV_DEBUG) {
            dbgLog("parseFrame start pos=" + stream.pos + " bitPos=" + stream.bitPos + " fieldCount=" + frameDef.fieldCount);
        }

        while (i < frameDef.fieldCount) {
            if (predictor[i] === PRED_INC) {
                frame[i] = skippedFrames + 1;
                if (previous) frame[i] += previous[i];
                i++;
            } else {
                switch (encoding[i]) {
                    case ENC_SIGNED_VB:
                        stream.streamByteAlign();
                        value = stream.streamReadSignedVB();
                        break;
                    case ENC_UNSIGNED_VB:
                        stream.streamByteAlign();
                        value = stream.streamReadUnsignedVB();
                        break;
                    case ENC_NEG_14BIT:
                        stream.streamByteAlign();
                        value = -signExtend14Bit(stream.streamReadUnsignedVB());
                        break;
                    case ENC_TAG8_4S16:
                        stream.streamByteAlign();
                        if (sysConfig.dataVersion < 2)
                            stream.streamReadTag8_4S16_v1(values);
                        else
                            stream.streamReadTag8_4S16_v2(values);
                        for (j = 0; j < 4; j++, i++) {
                            frame[i] = this.applyPrediction(sysConfig, i,
                                this.raw ? PRED_0 : predictor[i], values[j],
                                frame, previous, previous2, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory);
                        }
                        continue;
                    case ENC_TAG2_3S32:
                        stream.streamByteAlign();
                        stream.streamReadTag2_3S32(values);
                        for (j = 0; j < 3; j++, i++) {
                            frame[i] = this.applyPrediction(sysConfig, i,
                                this.raw ? PRED_0 : predictor[i], values[j],
                                frame, previous, previous2, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory);
                        }
                        continue;
                    case ENC_TAG8_8SVB:
                        stream.streamByteAlign();
                        for (j = i + 1; j < i + 8 && j < frameDef.fieldCount; j++) {
                            if (encoding[j] !== ENC_TAG8_8SVB) break;
                        }
                        groupCount = j - i;
                        stream.streamReadTag8_8SVB(values, groupCount);
                        for (j = 0; j < groupCount; j++, i++) {
                            frame[i] = this.applyPrediction(sysConfig, i,
                                this.raw ? PRED_0 : predictor[i], values[j],
                                frame, previous, previous2, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory);
                        }
                        continue;
                    case ENC_ELIAS_DELTA_U32:
                        value = stream.streamReadEliasDeltaU32();
                        break;
                    case ENC_ELIAS_DELTA_S32:
                        value = stream.streamReadEliasDeltaS32();
                        break;
                    case ENC_ELIAS_GAMMA_U32:
                        value = stream.streamReadEliasGammaU32();
                        break;
                    case ENC_ELIAS_GAMMA_S32:
                        value = stream.streamReadEliasGammaS32();
                        break;
                    case ENC_NULL:
                        value = 0;
                        break;
                    default:
                        throw new Error("Unsupported field encoding " + encoding[i]);
                }

                value = this.applyPrediction(sysConfig, i,
                    this.raw ? PRED_0 : predictor[i], value,
                    frame, previous, previous2, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory);

                if (fieldWidth[i] !== 8) {
                    // 假定 32 位（v9.0.0 不解析 width 头，恒为 4）
                    if (fieldSigned[i]) {
                        value = value | 0;
                    } else {
                        value = value >>> 0;
                    }
                }

                frame[i] = value;
                i++;
            }
        }

        if (global.INAV_DEBUG) {
            dbgLog("parseFrame end pos=" + stream.pos + " bitPos=" + stream.bitPos + " eof=" + stream.eof);
        }

        stream.streamByteAlign();
    };

    INavLogParser.prototype.getFrameType = function (c) {
        switch (c) {
            case 0x49: return "I"; // 'I'
            case 0x50: return "P"; // 'P'
            case 0x47: return "G"; // 'G'
            case 0x48: return "H"; // 'H'
            case 0x45: return "E"; // 'E'
            case 0x53: return "S"; // 'S'
            default: return null;
        }
    };

    // 基于采样率，该索引的帧是否应当存在（parser.c shouldHaveFrame）
    INavLogParser.prototype.shouldHaveFrame = function (sysConfig, frameIndex) {
        return ((frameIndex % sysConfig.frameIntervalI) + sysConfig.frameIntervalPNum - 1) % sysConfig.frameIntervalPDenom < sysConfig.frameIntervalPNum;
    };

    // 主帧值校验（parser.c flightLogValidateMainFrameValues）
    INavLogParser.prototype.validateMainFrame = function (frame, lastMainFrameIteration, lastMainFrameTime) {
        return (frame[FLIGHT_LOG_FIELD_INDEX_ITERATION] >>> 0) >= lastMainFrameIteration
            && (frame[FLIGHT_LOG_FIELD_INDEX_ITERATION] >>> 0) < lastMainFrameIteration + MAXIMUM_ITERATION_JUMP_BETWEEN_FRAMES
            && frame[FLIGHT_LOG_FIELD_INDEX_TIME] >= lastMainFrameTime
            && frame[FLIGHT_LOG_FIELD_INDEX_TIME] < lastMainFrameTime + MAXIMUM_TIME_JUMP_BETWEEN_FRAMES;
    };

    // 32 位时间回绕检测（parser.c flightLogDetectAndApplyTimestampRollover）
    INavLogParser.prototype.applyTimeRollover = function (timestamp, lastMainFrameTime, accumulator) {
        if (lastMainFrameTime !== -1) {
            var ts = timestamp >>> 0;
            var last = lastMainFrameTime >>> 0;
            // 注意：C 中 (uint32_t)(timestamp - last) 是模 2^32 运算。
            // 若不转无符号，JS 的有符号差值（如 -1015）会错误地小于 10 秒阈值，
            // 导致回绕累积器被误触发（真实日志中时间小幅倒退很常见）。
            var diff = (ts - last) >>> 0;
            if (ts < last && diff < MAXIMUM_TIME_JUMP_BETWEEN_FRAMES) {
                accumulator.value += 0x100000000;
            }
        }
        return (timestamp >>> 0) + accumulator.value;
    };

    /**
     * 解析日志头（'H' 行部分）。
     * 返回 header 结束后的数据段起点。
     */
    INavLogParser.prototype.parseHeader = function (stream, sysConfig, frameDefs) {
        var parserState = "HEADER";
        while (parserState === "HEADER") {
            var command = stream.streamReadByte();
            if (command === EOF) return null;
            if (command === 0x48 /* 'H' */) {
                this.parseHeaderLine(stream, sysConfig, frameDefs);
            } else {
                var ft = this.getFrameType(command);
                if (ft) {
                    stream.streamUnreadChar();
                    parserState = "DATA";
                }
                // else：跳过垃圾字节
            }
        }
        return stream.pos;
    };

    /**
     * 解码一个日志（从 logBegin[logIndex] 开始）。
     */
    INavLogParser.prototype.decodeLog = function (logIndex) {
        var sysConfig = this.defaultSysConfig();
        var frameDefs = {};
        ["I", "P", "G", "H", "E", "S"].forEach(function (t) { frameDefs[t] = new FrameDef(); });

        var stream = new BitStream(this.bytes, this.log.logBegin[logIndex], this.log.logBegin[logIndex + 1]);

        // ---- 头部 ----
        var dataStart = this.parseHeader(stream, sysConfig, frameDefs);
        if (dataStart === null || frameDefs.I.fieldCount === 0) {
            throw new Error("数据文件缺少字段名称定义（Field name header）");
        }

        // ---- GPS home 预测器成对重写（parser.c） ----
        for (var gp = 1; gp < frameDefs.G.fieldCount; gp++) {
            if (frameDefs.G.predictor[gp - 1] === PRED_HOME_COORD && frameDefs.G.predictor[gp] === PRED_HOME_COORD) {
                frameDefs.G.predictor[gp] = PRED_HOME_COORD_1;
            }
        }

        // ---- 帧循环 ----
        var mainHistoryRing = [
            new Array(FLIGHT_LOG_MAX_FIELDS).fill(0),
            new Array(FLIGHT_LOG_MAX_FIELDS).fill(0),
            new Array(FLIGHT_LOG_MAX_FIELDS).fill(0)
        ];
        var mainHistory = [mainHistoryRing[0], null, null]; // [current, previous, previous2]
        var mainStreamIsValid = false;

        var timeRolloverAccumulator = [{ value: 0 }, { value: 0 }];

        var lastGPS = new Array(FLIGHT_LOG_MAX_FIELDS).fill(0);
        var lastSlow = new Array(FLIGHT_LOG_MAX_FIELDS).fill(0);
        var gpsHomeHistory = [
            new Array(2).fill(0),
            new Array(2).fill(0)
        ];
        var gpsHomeIsValid = false;

        /*
         * GPS home 的合理性校验（比官方解码器更严格）。
         *
         * INAV 的 GPS 坐标帧用 "home 坐标 + 小增量" 的预测器编码，所以 GPS_home 一旦
         * 被损坏数据写成 0 或个位数，之后所有坐标都会丢失基值，只剩下几米的增量
         * （表现为 (0.0002, 0.0006) 这种点，地图上离轨迹几千公里）。
         *
         * 真实日志里 GPS_home 帧有大量损坏；另外 INAV 在定位/home 设置成功之前也会
         * 记录 GPS_home=(0,0)。因此只在值合理、且与已确认的 home 一致时才采纳。
         */
        var GPS_HOME_MAX_LAT = 900000000;   // ±90° × 1e7
        var GPS_HOME_MAX_LON = 1800000000;  // ±180° × 1e7
        var GPS_HOME_MIN_ABS = 100000;      // 0.01°：更小的值视为未定位/损坏
        var GPS_HOME_MAX_JUMP = 5000000;    // 0.5°：单段日志中 home 不应移动

        function isPlausibleHomeValue(lat, lon) {
            if (!isFinite(lat) || !isFinite(lon)) return false;
            if (Math.abs(lat) > GPS_HOME_MAX_LAT || Math.abs(lon) > GPS_HOME_MAX_LON) return false;
            // (0,0) 以及 13,3 这类近零点都是未定位/损坏
            if (Math.abs(lat) < GPS_HOME_MIN_ABS && Math.abs(lon) < GPS_HOME_MIN_ABS) return false;
            // 已确认过 home 时，位置必须基本一致，避免损坏帧把 home 带跑
            if (gpsHomeIsValid) {
                var dLat = Math.abs(lat - gpsHomeHistory[1][gpsHomeFieldIndexes.GPS_home[0]]);
                var dLon = Math.abs(lon - gpsHomeHistory[1][gpsHomeFieldIndexes.GPS_home[1]]);
                if (dLat > GPS_HOME_MAX_JUMP || dLon > GPS_HOME_MAX_JUMP) return false;
            }
            return true;
        }

        var lastSkippedFrames = 0;
        var lastMainFrameIteration = 0xFFFFFFFF;
        var lastMainFrameTime = -1;

        var mainFieldIndexes = {
            loopIteration: -1, time: -1, navState: -1,
            pid: [[-1, -1, -1], [-1, -1, -1], [-1, -1, -1]],
            rcCommand: [-1, -1, -1, -1],
            vbatLatest: -1, amperageLatest: -1,
            magADC: [-1, -1, -1],
            BaroAlt: -1, sonarRaw: -1, rssi: -1,
            gyroADC: [-1, -1, -1],
            accSmooth: [-1, -1, -1],
            motor: [], servo: []
        };
        for (var m = 0; m < 16; m++) mainFieldIndexes.motor.push(-1);
        for (var sv = 0; sv < 32; sv++) mainFieldIndexes.servo.push(-1);

        var gpsFieldIndexes = {
            time: -1, GPS_fixType: -1, GPS_numSat: -1,
            GPS_coord: [-1, -1], GPS_altitude: -1, GPS_speed: -1, GPS_ground_course: -1
        };
        var gpsHomeFieldIndexes = { GPS_home: [-1, -1] };
        var slowFieldIndexes = { flightModeFlags: -1, flightModeFlags2: -1, stateFlags: -1, failsafePhase: -1 };

        this.identifyFields(frameDefs, mainFieldIndexes, gpsFieldIndexes, gpsHomeFieldIndexes, slowFieldIndexes);

        // ---- 输出存储 ----
        var mainFieldNames = frameDefs.I.fieldName;
        var mainValues = [];
        for (var fv = 0; fv < mainFieldNames.length; fv++) mainValues.push([]);

        var gpsFieldNames = frameDefs.G.fieldName.slice();
        var gpsValues = [];
        for (var gv = 0; gv < gpsFieldNames.length; gv++) gpsValues.push([]);
        var gpsTime = [];
        var gpsCoordValid = [];

        var slowFieldNames = frameDefs.S.fieldName.slice();
        var slowValues = [];
        for (var slv = 0; slv < slowFieldNames.length; slv++) slowValues.push([]);
        var slowTime = [];

        var home = { lat: 0, lon: 0 };

        var events = [];

        var stats = {
            totalBytes: 0,
            totalCorruptFrames: 0,
            intentionallyAbsentIterations: 0,
            frame: {}
        };

        var fieldStats = null; // { min: [], max: [], sum: [], count }

        var self = this;

        function updateMainFieldStatistics(frame) {
            if (!fieldStats) {
                fieldStats = { min: frame.slice(0, mainFieldNames.length), max: frame.slice(0, mainFieldNames.length), sum: frame.slice(0, mainFieldNames.length), count: 1 };
            } else {
                fieldStats.count++;
                for (var i = 0; i < mainFieldNames.length; i++) {
                    var v = frame[i];
                    if (v > fieldStats.max[i]) fieldStats.max[i] = v;
                    if (v < fieldStats.min[i]) fieldStats.min[i] = v;
                    fieldStats.sum[i] += v;
                }
            }
        }

        function countIntentionallySkippedFrames() {
            var count = 0, frameIndex;
            if (lastMainFrameIteration === 0xFFFFFFFF) return 0;
            for (frameIndex = lastMainFrameIteration + 1; !self.shouldHaveFrame(sysConfig, frameIndex); frameIndex++) count++;
            return count;
        }

        function countIntentionallySkippedFramesTo(targetIteration) {
            var count = 0, frameIndex;
            if (lastMainFrameIteration === 0xFFFFFFFF) return 0;
            for (frameIndex = lastMainFrameIteration + 1; frameIndex < targetIteration; frameIndex++) {
                if (!self.shouldHaveFrame(sysConfig, frameIndex)) count++;
            }
            return count;
        }

        function rotateMainHistory() {
            mainHistory[2] = mainHistory[1];
            mainHistory[1] = mainHistory[0];
            // 推进 current 到空槽
            var next = (mainHistoryRing.indexOf(mainHistory[0]) + 1) % 3;
            mainHistory[0] = mainHistoryRing[next];
        }

        function invalidateStream() {
            mainStreamIsValid = false;
            mainHistory[1] = null;
            mainHistory[2] = null;
        }

        // 完成 I 帧
        function completeIntraframe(frame, frameStart, frameEnd) {
            // 时间回绕
            frame[FLIGHT_LOG_FIELD_INDEX_TIME] = self.applyTimeRollover(
                frame[FLIGHT_LOG_FIELD_INDEX_TIME], lastMainFrameTime, timeRolloverAccumulator[0]);

            var valid = self.validateMainFrame(frame, lastMainFrameIteration, lastMainFrameTime);
            if (global.INAV_DEBUG) {
                dbgLog("validateI iter=" + frame[0] + " time=" + frame[1] + " lastIter=" + lastMainFrameIteration +
                    " lastTime=" + lastMainFrameTime + " valid=" + valid + " acc=" + timeRolloverAccumulator[0].value);
            }

            if (!self.raw && lastMainFrameIteration !== 0xFFFFFFFF && !valid) {
                invalidateStream();
            } else {
                mainStreamIsValid = true;
            }

            if (mainStreamIsValid) {
                stats.intentionallyAbsentIterations += countIntentionallySkippedFramesTo(frame[FLIGHT_LOG_FIELD_INDEX_ITERATION] >>> 0);
                lastMainFrameIteration = frame[FLIGHT_LOG_FIELD_INDEX_ITERATION] >>> 0;
                lastMainFrameTime = frame[FLIGHT_LOG_FIELD_INDEX_TIME];
                updateMainFieldStatistics(frame);
            }

            if (mainStreamIsValid) {
                // I 帧把 previous 和 previous2 都设为本帧
                mainHistory[1] = mainHistory[0];
                mainHistory[2] = mainHistory[0];
                mainHistory[0] = mainHistoryRing[(mainHistoryRing.indexOf(mainHistory[0]) + 1) % 3];
            }

            if (mainStreamIsValid) emitMainFrame(frame);
            return mainStreamIsValid;
        }

        // 完成 P 帧
        function completeInterframe(frame) {
            frame[FLIGHT_LOG_FIELD_INDEX_TIME] = self.applyTimeRollover(
                frame[FLIGHT_LOG_FIELD_INDEX_TIME], lastMainFrameTime, timeRolloverAccumulator[0]);

            if (mainStreamIsValid && !self.raw && !self.validateMainFrame(frame, lastMainFrameIteration, lastMainFrameTime)) {
                invalidateStream();
            }

            if (mainStreamIsValid) {
                lastMainFrameIteration = frame[FLIGHT_LOG_FIELD_INDEX_ITERATION] >>> 0;
                lastMainFrameTime = frame[FLIGHT_LOG_FIELD_INDEX_TIME];
                stats.intentionallyAbsentIterations += lastSkippedFrames;
                updateMainFieldStatistics(frame);
            }

            if (mainStreamIsValid) {
                rotateMainHistory();
            }

            if (mainStreamIsValid) emitMainFrame(frame);
            return mainStreamIsValid;
        }

        function emitMainFrame(frame) {
            for (var i = 0; i < mainFieldNames.length; i++) {
                mainValues[i].push(frame[i]);
            }
        }

        function emitGPSFrame() {
            var timeFieldIndex = gpsFieldIndexes.time;
            var t;
            if (timeFieldIndex !== -1) {
                lastGPS[timeFieldIndex] = self.applyTimeRollover(lastGPS[timeFieldIndex], lastMainFrameTime, timeRolloverAccumulator[1]);
                t = lastGPS[timeFieldIndex];
            } else {
                t = lastMainFrameTime;
            }

            /*
             * 坐标合理性检查：GPS_coord 用 home 作预测器时，若 home 尚未确定或日志里有
             * 损坏帧，坐标会退化成接近 (0,0) 的小增量。这类点会让地图缩放到上千公里，
             * 暂时不丢弃（可能只是 home 尚未出现的日志开头），但标记为不可用于地图。
             */
            var coordValid = gpsFieldIndexes.GPS_coord[0] >= 0 && gpsFieldIndexes.GPS_coord[1] >= 0;
            if (coordValid) {
                var la = lastGPS[gpsFieldIndexes.GPS_coord[0]];
                var lo = lastGPS[gpsFieldIndexes.GPS_coord[1]];
                coordValid = isFinite(la) && isFinite(lo) &&
                    Math.abs(la) <= GPS_HOME_MAX_LAT && Math.abs(lo) <= GPS_HOME_MAX_LON &&
                    // 坐标接近 0 说明 home 基值缺失，只保留精确的 (0,0)（未定位）供上层过滤
                    !(Math.abs(la) < GPS_HOME_MIN_ABS && Math.abs(lo) < GPS_HOME_MIN_ABS && (la !== 0 || lo !== 0));
            }

            gpsTime.push(t);
            gpsCoordValid.push(coordValid);
            for (var i = 0; i < gpsFieldNames.length; i++) {
                gpsValues[i].push(lastGPS[i]);
            }
        }

        function emitSlowFrame() {
            slowTime.push(lastMainFrameTime);
            for (var i = 0; i < slowFieldNames.length; i++) {
                slowValues[i].push(lastSlow[i]);
            }
        }

        function parseEventFrame(s) {
            var eventType = s.streamReadByte();
            if (eventType === EOF) return 0;

            var event = { type: eventType, time: lastMainFrameTime, data: null };

            switch (eventType) {
                case EVENT_SYNC_BEEP:
                    event.time = s.streamReadUnsignedVB() + timeRolloverAccumulator[0].value;
                    event.data = { name: "Sync beep" };
                    break;
                case EVENT_AUTOTUNE_CYCLE_START:
                    event.data = {
                        name: "Autotune cycle start",
                        phase: s.streamReadByte(),
                        cycle: s.streamReadByte(),
                        p: s.streamReadByte(),
                        i: s.streamReadByte(),
                        d: s.streamReadByte()
                    };
                    break;
                case EVENT_AUTOTUNE_CYCLE_RESULT:
                    event.data = {
                        name: "Autotune cycle result",
                        flags: s.streamReadByte(),
                        p: s.streamReadByte(),
                        i: s.streamReadByte(),
                        d: s.streamReadByte()
                    };
                    break;
                case EVENT_AUTOTUNE_TARGETS:
                    event.data = {
                        name: "Autotune cycle targets",
                        currentAngle: s.streamReadS16(),
                        targetAngle: s.streamReadByte(),
                        targetAngleAtPeak: s.streamReadByte(),
                        firstPeakAngle: s.streamReadS16(),
                        secondPeakAngle: s.streamReadS16()
                    };
                    break;
                case EVENT_GTUNE_CYCLE_RESULT:
                    event.data = {
                        name: "Gtune result",
                        axis: s.streamReadByte(),
                        gyroAVG: s.streamReadSignedVB(),
                        newP: s.streamReadS16()
                    };
                    break;
                case EVENT_INFLIGHT_ADJUSTMENT:
                    var adjustmentFunction = s.streamReadByte();
                    var adj = { name: "Inflight adjustment", adjustmentFunction: adjustmentFunction };
                    if (adjustmentFunction > 127) {
                        adj.newFloatValue = s.streamReadRawFloat();
                    } else {
                        adj.newValue = s.streamReadSignedVB();
                    }
                    event.data = adj;
                    break;
                case EVENT_LOGGING_RESUME:
                    // 与 C 一致：解析出数据，但 last 状态只在帧被"确认"后（complete 阶段）更新
                    event.data = {
                        name: "Logging resume",
                        logIteration: s.streamReadUnsignedVB(),
                        currentTime: s.streamReadUnsignedVB() + timeRolloverAccumulator[0].value
                    };
                    event.time = event.data.currentTime;
                    break;
                case EVENT_LOG_END:
                    // 读 11 字节 "End of log\0"
                    var expected = [];
                    for (var ei = 0; ei < END_OF_LOG_MESSAGE.length; ei++) expected.push(END_OF_LOG_MESSAGE.charCodeAt(ei));
                    var match = true;
                    for (var ei2 = 0; ei2 < expected.length; ei2++) {
                        if (s.streamReadByte() !== expected[ei2]) { match = false; break; }
                    }
                    if (match) {
                        s.end = s.pos; // 日志干净结束，截断流
                        event.data = { name: "Log clean end" };
                        pendingEvent = event;
                        return 2; // 日志结束
                    } else {
                        return 0; // 不是真正的结束标记（垃圾数据）
                    }
                default:
                    return 0; // 未知事件类型（可能是垃圾数据）
            }

            pendingEvent = event;
            return 1; // 有效事件（等待 complete 确认）
        }

        // ---- 数据段循环（parser.c flightLogParse PARSER_STATE_DATA） ----
        var lastFrameType = null;
        var frameStart = 0;
        var prematureEof = false;
        var pendingEvent = null;

        while (true) {
            var command = stream.streamReadByte();

            if (lastFrameType) {
                var frameEnd = stream.pos - 1; // 已读下一帧 1 字节
                var lastFrameSize = frameEnd - frameStart;
                var nextType = (command === EOF) ? null : this.getFrameType(command);
                var looksLikeFrameCompleted = nextType || (!prematureEof && command === EOF);

                if (lastFrameSize <= FLIGHT_LOG_MAX_FRAME_LENGTH && looksLikeFrameCompleted) {
                    var frameAccepted = true;
                    switch (lastFrameType) {
                        case "I":
                            frameAccepted = completeIntraframe(mainHistory[0], frameStart, frameEnd);
                            break;
                        case "P":
                            frameAccepted = completeInterframe(mainHistory[0]);
                            break;
                        case "G":
                            emitGPSFrame();
                            break;
                        case "H":
                            if (gpsHomeFieldIndexes.GPS_home[0] >= 0 && gpsHomeFieldIndexes.GPS_home[1] >= 0) {
                                var homeLatRaw = gpsHomeHistory[0][gpsHomeFieldIndexes.GPS_home[0]];
                                var homeLonRaw = gpsHomeHistory[0][gpsHomeFieldIndexes.GPS_home[1]];
                                // 拒绝损坏/未定位的 home，避免污染后续 GPS 坐标
                                if (isPlausibleHomeValue(homeLatRaw, homeLonRaw)) {
                                    gpsHomeHistory[1][gpsHomeFieldIndexes.GPS_home[0]] = homeLatRaw;
                                    gpsHomeHistory[1][gpsHomeFieldIndexes.GPS_home[1]] = homeLonRaw;
                                    gpsHomeIsValid = true;
                                    home.lat = homeLatRaw;
                                    home.lon = homeLonRaw;
                                }
                            }
                            break;
                        case "S":
                            emitSlowFrame();
                            break;
                        case "E":
                            // 事件帧完成：与 C 的 completeEventFrame 一致，
                            // 只有帧被确认（后跟合法帧标记）时才应用事件
                            if (pendingEvent) {
                                if (pendingEvent.type === EVENT_LOGGING_RESUME) {
                                    /*
                                     * 把 last 时间/迭代推进到恢复点，使日志恢复后的跳变被接受
                                     */
                                    lastMainFrameIteration = pendingEvent.data.logIteration >>> 0;
                                    lastMainFrameTime = pendingEvent.data.currentTime;
                                }
                                events.push(pendingEvent);
                                pendingEvent = null;
                            }
                            break;
                    }

                    if (global.INAV_DEBUG) {
                        dbgLog("frame " + lastFrameType + " start=" + frameStart + " end=" + frameEnd + " size=" + lastFrameSize +
                            " accepted=" + frameAccepted + (lastFrameType === "I" || lastFrameType === "P" ?
                                " iter=" + mainHistory[0][0] + " time=" + mainHistory[0][1] : ""));
                    }

                    if (frameAccepted) {
                        if (!stats.frame[lastFrameType]) stats.frame[lastFrameType] = { bytes: 0, validCount: 0, desyncCount: 0, corruptCount: 0 };
                        stats.frame[lastFrameType].bytes += lastFrameSize;
                        stats.frame[lastFrameType].validCount++;
                    } else {
                        if (!stats.frame[lastFrameType]) stats.frame[lastFrameType] = { bytes: 0, validCount: 0, desyncCount: 0, corruptCount: 0 };
                        stats.frame[lastFrameType].desyncCount++;
                    }
                } else {
                    // 上一帧损坏：重新同步
                    mainStreamIsValid = false;
                    if (!stats.frame[lastFrameType]) stats.frame[lastFrameType] = { bytes: 0, validCount: 0, desyncCount: 0, corruptCount: 0 };
                    stats.frame[lastFrameType].corruptCount++;
                    stats.totalCorruptFrames++;

                    stream.pos = frameStart + 1;
                    stream.bitPos = 7;
                    lastFrameType = null;
                    prematureEof = false;
                    stream.eof = false;
                    continue;
                }
            }

            if (command === EOF) break;

            var frameType = this.getFrameType(command);
            frameStart = stream.pos - 1;

            if (global.INAV_DEBUG_POS && Math.abs(frameStart - global.INAV_DEBUG_POS) < 2000) {
                dbgLog("start frame at " + frameStart + " type=" + (frameType || "none") + " firstBytes=" +
                    [this.bytes[frameStart], this.bytes[frameStart + 1], this.bytes[frameStart + 2]].join(","));
            }

            if (frameType) {
                if (frameType === "E") {
                    // 事件帧：在 parse 阶段解析载荷；在下一轮帧完成时确认并应用
                    var status = parseEventFrame(stream);
                    if (status === 2) {
                        // "End of log" 干净结束
                        lastFrameType = "E";
                        break;
                    }
                    if (status === 0) {
                        pendingEvent = null;
                    }
                    lastFrameType = "E";
                    if (stream.eof) prematureEof = true;
                    continue;
                } else if (frameType === "I") {
                    mainHistory[0].fill(0);
                    this.parseFrame(stream, frameDefs.I, mainHistory[0], mainHistory[1], null, 0,
                        sysConfig, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory);
                } else if (frameType === "P") {
                    mainHistory[0].fill(0);
                    lastSkippedFrames = countIntentionallySkippedFrames();
                    this.parseFrame(stream, frameDefs.P, mainHistory[0], mainHistory[1], mainHistory[2], lastSkippedFrames,
                        sysConfig, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory);
                } else if (frameType === "G") {
                    this.parseFrame(stream, frameDefs.G, lastGPS, null, null, 0,
                        sysConfig, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory);
                } else if (frameType === "H") {
                    this.parseFrame(stream, frameDefs.H, gpsHomeHistory[0], null, null, 0,
                        sysConfig, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory);
                } else if (frameType === "S") {
                    this.parseFrame(stream, frameDefs.S, lastSlow, null, null, 0,
                        sysConfig, mainFieldIndexes, gpsHomeFieldIndexes, gpsHomeHistory, mainHistory);
                }
            } else {
                mainStreamIsValid = false;
            }

            if (stream.eof) prematureEof = true;

            lastFrameType = frameType;
        }

        stats.totalBytes = this.log.logBegin[logIndex + 1] - this.log.logBegin[logIndex];

        // ---- 组装结果 ----
        var result = {
            sysConfig: sysConfig,
            fieldDefs: frameDefs,
            mainFrames: {
                fieldNames: mainFieldNames,
                fields: mainValues,  // 每字段一个数组
                count: mainValues.length > 0 ? mainValues[0].length : 0,
                time: mainValues[FLIGHT_LOG_FIELD_INDEX_TIME] || [],
                iteration: mainValues[FLIGHT_LOG_FIELD_INDEX_ITERATION] || []
            },
            gpsFrames: {
                fieldNames: gpsFieldNames,
                fields: gpsValues,
                time: gpsTime,
                coordValid: gpsCoordValid
            },
            slowFrames: {
                fieldNames: slowFieldNames,
                fields: slowValues,
                time: slowTime
            },
            home: home,
            events: events,
            stats: stats,
            fieldStats: fieldStats,
            mainFieldIndexes: mainFieldIndexes,
            gpsFieldIndexes: gpsFieldIndexes,
            slowFieldIndexes: slowFieldIndexes
        };

        return result;
    };

    INavLogParser.prototype.defaultSysConfig = function () {
        // parser.c resetSysConfigToDefaults 移植
        return {
            minthrottle: 1150,
            maxthrottle: 1850,
            motorOutputLow: 1150,
            motorOutputHigh: 1850,
            rcRate: 90,
            yawRate: 0,
            acc_1G: 1,
            gyroScale: 1,
            gyroScaleHeader: 1,
            vbatscale: 110,
            vbatmaxcellvoltage: 43,
            vbatmincellvoltage: 33,
            vbatwarningcellvoltage: 35,
            currentMeterOffset: 0,
            currentMeterScale: 400,
            vbatref: 4095,
            firmwareType: "UNKNOWN",
            firmwareRevison: "UNKNOWN",
            firmwareRevision: "",
            vbatType: "ORIGINAL",
            rcModes: "ORIGINAL",
            logStartTime: 0,
            metafound: 0,
            dataVersion: 0,
            frameIntervalI: 32,
            frameIntervalPNum: 1,
            frameIntervalPDenom: 1
        };
    };

    /**
     * 识别已知字段索引（parser.c identifyFields 系列移植）。
     */
    INavLogParser.prototype.identifyFields = function (frameDefs, mainFieldIndexes, gpsFieldIndexes, gpsHomeFieldIndexes, slowFieldIndexes) {
        var self = this;

        function identifyMain(frameDef) {
            for (var fieldIndex = 0; fieldIndex < frameDef.fieldCount; fieldIndex++) {
                var fieldName = frameDef.fieldName[fieldIndex];
                if (startsWith(fieldName, "motor[")) {
                    var motorIndex = parseInt(fieldName.slice(6), 10);
                    if (motorIndex >= 0 && motorIndex < 16) mainFieldIndexes.motor[motorIndex] = fieldIndex;
                } else if (startsWith(fieldName, "rcCommand[")) {
                    var rc = parseInt(fieldName.slice(10), 10);
                    if (rc >= 0 && rc < 4) mainFieldIndexes.rcCommand[rc] = fieldIndex;
                } else if (startsWith(fieldName, "axisP[")) {
                    var ax = parseInt(fieldName.slice(6), 10);
                    mainFieldIndexes.pid[0][ax] = fieldIndex;
                } else if (startsWith(fieldName, "axisI[")) {
                    var ax2 = parseInt(fieldName.slice(6), 10);
                    mainFieldIndexes.pid[1][ax2] = fieldIndex;
                } else if (startsWith(fieldName, "axisD[")) {
                    var ax3 = parseInt(fieldName.slice(6), 10);
                    mainFieldIndexes.pid[2][ax3] = fieldIndex;
                } else if (startsWith(fieldName, "gyroADC[")) {
                    var g = parseInt(fieldName.slice(8), 10);
                    mainFieldIndexes.gyroADC[g] = fieldIndex;
                } else if (startsWith(fieldName, "gyroData[")) {
                    var g2 = parseInt(fieldName.slice(9), 10);
                    mainFieldIndexes.gyroADC[g2] = fieldIndex;
                } else if (startsWith(fieldName, "magADC[")) {
                    var mg = parseInt(fieldName.slice(7), 10);
                    mainFieldIndexes.magADC[mg] = fieldIndex;
                } else if (startsWith(fieldName, "accSmooth[")) {
                    var ac = parseInt(fieldName.slice(10), 10);
                    mainFieldIndexes.accSmooth[ac] = fieldIndex;
                } else if (startsWith(fieldName, "servo[")) {
                    var sr = parseInt(fieldName.slice(6), 10);
                    if (sr >= 0 && sr < 32) mainFieldIndexes.servo[sr] = fieldIndex;
                } else if (fieldName === "vbatLatest" || fieldName === "vbat") {
                    mainFieldIndexes.vbatLatest = fieldIndex;
                } else if (fieldName === "amperageLatest" || fieldName === "amperage") {
                    mainFieldIndexes.amperageLatest = fieldIndex;
                } else if (fieldName === "BaroAlt") {
                    mainFieldIndexes.BaroAlt = fieldIndex;
                } else if (fieldName === "sonarRaw") {
                    mainFieldIndexes.sonarRaw = fieldIndex;
                } else if (fieldName === "rssi") {
                    mainFieldIndexes.rssi = fieldIndex;
                } else if (fieldName === "loopIteration") {
                    mainFieldIndexes.loopIteration = fieldIndex;
                } else if (fieldName === "time") {
                    mainFieldIndexes.time = fieldIndex;
                } else if (fieldName === "navState") {
                    mainFieldIndexes.navState = fieldIndex;
                }
            }
        }

        function identifyGPS(frameDef) {
            for (var i = 0; i < frameDef.fieldCount; i++) {
                var fieldName = frameDef.fieldName[i];
                if (fieldName === "time") gpsFieldIndexes.time = i;
                else if (fieldName === "GPS_fixType") gpsFieldIndexes.GPS_fixType = i;
                else if (fieldName === "GPS_numSat") gpsFieldIndexes.GPS_numSat = i;
                else if (fieldName === "GPS_altitude") gpsFieldIndexes.GPS_altitude = i;
                else if (fieldName === "GPS_speed") gpsFieldIndexes.GPS_speed = i;
                else if (fieldName === "GPS_ground_course") gpsFieldIndexes.GPS_ground_course = i;
                else if (startsWith(fieldName, "GPS_coord[")) {
                    var ci = parseInt(fieldName.slice(10), 10);
                    gpsFieldIndexes.GPS_coord[ci] = i;
                }
            }
        }

        function identifyGPSHome(frameDef) {
            for (var i = 0; i < frameDef.fieldCount; i++) {
                var fieldName = frameDef.fieldName[i];
                if (fieldName === "GPS_home[0]") gpsHomeFieldIndexes.GPS_home[0] = i;
                else if (fieldName === "GPS_home[1]") gpsHomeFieldIndexes.GPS_home[1] = i;
            }
        }

        function identifySlow(frameDef) {
            for (var i = 0; i < frameDef.fieldCount; i++) {
                var fieldName = frameDef.fieldName[i];
                if (fieldName === "flightModeFlags") slowFieldIndexes.flightModeFlags = i;
                else if (fieldName === "flightModeFlags2") slowFieldIndexes.flightModeFlags2 = i;
                else if (fieldName === "stateFlags") slowFieldIndexes.stateFlags = i;
                else if (fieldName === "failsafePhase") slowFieldIndexes.failsafePhase = i;
            }
        }

        identifyMain(frameDefs.I);
        identifyGPS(frameDefs.G);
        identifyGPSHome(frameDefs.H);
        identifySlow(frameDefs.S);
    };

    /**
     * 解析整个文件。返回包含全部日志（含多段日志）的结果数组。
     */
    INavLogParser.prototype.parse = function () {
        var count = this.findLogs();
        if (count === 0) {
            throw new Error("未找到 INAV 黑匣子日志起始标记（H Product:Blackbox flight data recorder）");
        }
        var logs = [];
        for (var i = 0; i < count; i++) {
            logs.push(this.decodeLog(i));
        }
        this.log.decodedLogs = logs;
        this.log.sysConfig = logs[0].sysConfig;
        this.log.fieldDefs = logs[0].fieldDefs;
        return logs;
    };

    // ---------- 单位换算（parser.c / blackbox_decode.c） ----------

    var ADCVREF = 33;

    INavLogParser.vbatADCToMillivolts = function (sysConfig, vbatADC) {
        // ADC 12 位，参考电压 3.3V，vbatscale 预乘 100（与 C 的整数除法一致，向零截断）
        return Math.trunc((vbatADC * ADCVREF * 10 * sysConfig.vbatscale) / 0xFFF);
    };

    INavLogParser.amperageADCToMilliamps = function (sysConfig, amperageADC) {
        var millivolts = Math.trunc((amperageADC * ADCVREF * 100) / 4095);
        millivolts -= sysConfig.currentMeterOffset;
        return Math.trunc((millivolts * 10000) / sysConfig.currentMeterScale);
    };

    INavLogParser.accelerationRawToGs = function (sysConfig, accRaw) {
        return accRaw / sysConfig.acc_1G;
    };

    INavLogParser.gyroToRadiansPerSecond = function (sysConfig, gyroRaw) {
        return sysConfig.gyroScale * 1000000 * gyroRaw;
    };

    // ---------- 调试辅助（设置 window.INAV_DEBUG = true 可输出帧级日志） ----------

    function dbgLog(msg) {
        if (typeof global.__dbg === "function") {
            try { global.__dbg(msg); } catch (e) { }
        }
    }

    function isDebug() {
        return !!global.INAV_DEBUG;
    }

    global.INavLogParser = INavLogParser;
    global.INavBitStream = BitStream;
    global.INavLogConst = {
        PRED_0: PRED_0, PRED_PREVIOUS: PRED_PREVIOUS, PRED_STRAIGHT_LINE: PRED_STRAIGHT_LINE,
        PRED_AVERAGE_2: PRED_AVERAGE_2, PRED_MINTHROTTLE: PRED_MINTHROTTLE, PRED_MOTOR_0: PRED_MOTOR_0,
        PRED_INC: PRED_INC, PRED_HOME_COORD: PRED_HOME_COORD, PRED_1500: PRED_1500,
        PRED_VBATREF: PRED_VBATREF, PRED_LAST_MAIN_FRAME_TIME: PRED_LAST_MAIN_FRAME_TIME,
        PRED_MINMOTOR: PRED_MINMOTOR, PRED_HOME_COORD_1: PRED_HOME_COORD_1,
        ENC_SIGNED_VB: ENC_SIGNED_VB, ENC_UNSIGNED_VB: ENC_UNSIGNED_VB, ENC_NEG_14BIT: ENC_NEG_14BIT,
        ENC_ELIAS_DELTA_U32: ENC_ELIAS_DELTA_U32, ENC_ELIAS_DELTA_S32: ENC_ELIAS_DELTA_S32,
        ENC_TAG8_8SVB: ENC_TAG8_8SVB, ENC_TAG2_3S32: ENC_TAG2_3S32, ENC_TAG8_4S16: ENC_TAG8_4S16,
        ENC_NULL: ENC_NULL, ENC_ELIAS_GAMMA_U32: ENC_ELIAS_GAMMA_U32, ENC_ELIAS_GAMMA_S32: ENC_ELIAS_GAMMA_S32
    };

})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
