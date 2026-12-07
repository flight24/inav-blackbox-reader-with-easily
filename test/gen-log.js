/*
 * 合成 INAV 黑匣子日志生成器（仅用于回环测试）
 * ==============================================
 * 严格按照 INAV 固件的写入语义（src/main/blackbox/blackbox.c、
 * blackbox_encoding.c）以及 blackbox-tools encoder_testbed_io.c 实现：
 *   - writeUnsignedVB / writeSignedVB（zigzag）
 *   - 位级写入（blackboxWriteBits，与读端 streamReadBits 的 MSB-first 语义互逆）
 *   - Elias Delta / Gamma（U32/S32）
 *   - TAG8_4S16（v2 nibble 缓冲格式）、TAG2_3S32、TAG8_8SVB
 *   - Header 行格式 "H key:value\n"
 */

"use strict";

var GenLog = (function () {

    // ---------- 字节书写基础 ----------

    function ByteWriter() {
        this.bytes = [];
        this.bitBuffer = 0;
        this.bitCount = 0;
    }

    ByteWriter.prototype.write = function (b) {
        if (typeof b === "string") {
            for (var i = 0; i < b.length; i++) {
                this.bytes.push(b.charCodeAt(i) & 0xFF);
            }
            return;
        }
        this.bytes.push(b & 0xFF);
    };

    ByteWriter.prototype.requireByteAlign = function () {
        // 与固件一致：写字节编码字段前必须 flush 位缓冲
        if (this.bitCount > 0) {
            this.write(this.bitBuffer);
            this.bitBuffer = 0;
            this.bitCount = 0;
        }
    };

    // 与固件 blackboxWriteBits 一致（MSB-first 打包）
    ByteWriter.prototype.writeBits = function (bits, bitCount) {
        if (bitCount === 0) return;
        bits = (bits >>> 0) << (32 - bitCount);

        var remaining = bitCount;
        while (remaining > 0) {
            var available = 8 - this.bitCount;
            var n = remaining <= available ? remaining : available;

            this.bitBuffer |= (bits >>> (24 + this.bitCount)) & 0xFF;
            this.bitCount += n;

            if (this.bitCount === 8) {
                this.write(this.bitBuffer);
                this.bitBuffer = 0;
                this.bitCount = 0;
            }

            remaining -= n;
            bits = (bits << n) >>> 0;
        }
    };

    ByteWriter.prototype.flushBits = function () {
        if (this.bitCount > 0) {
            this.write(this.bitBuffer);
            this.bitBuffer = 0;
            this.bitCount = 0;
        }
    };

    ByteWriter.prototype.toString = function () {
        return this.bytes.map(function (b) { return String.fromCharCode(b); }).join("");
    };

    ByteWriter.prototype.toBytes = function () {
        return this.bytes;
    };

    // ---------- 整数编码 ----------

    ByteWriter.prototype.writeUnsignedVB = function (value) {
        this.requireByteAlign();
        value = value >>> 0;
        while (value > 127) {
            this.write((value | 0x80) & 0xFF);
            value = value >>> 7; // 无符号右移（与 C 的 uint32_t >>= 一致）
        }
        this.write(value);
    };

    ByteWriter.prototype.writeSignedVB = function (value) {
        this.writeUnsignedVB(zigzagEncode(value | 0));
    };

    ByteWriter.prototype.writeS16 = function (value) {
        this.requireByteAlign();
        this.write(value & 0xFF);
        this.write((value >> 8) & 0xFF);
    };

    ByteWriter.prototype.writeRawFloat = function (f) {
        this.requireByteAlign();
        var dv = new DataView(new ArrayBuffer(4));
        dv.setFloat32(0, f, true);
        this.write(dv.getUint8(0));
        this.write(dv.getUint8(1));
        this.write(dv.getUint8(2));
        this.write(dv.getUint8(3));
    };

    function zigzagEncode(value) {
        return ((value << 1) ^ (value >> 31)) >>> 0;
    }

    function numBitsToStoreInteger(i) {
        return 32 - Math.clz32(i >>> 0);
    }

    // ---------- Elias ----------

    ByteWriter.prototype.writeU32EliasDelta = function (value) {
        value = value >>> 0;
        if (value === 0xFFFFFFFF) {
            this.writeU32EliasDelta(0xFFFFFFFF - 1);
            this.writeBits(1, 1);
            return;
        }
        value += 1;

        var valueLen = numBitsToStoreInteger(value);
        var lengthOfValueLen = numBitsToStoreInteger(valueLen);

        this.writeBits(0, lengthOfValueLen - 1);
        this.writeBits(valueLen, lengthOfValueLen);
        this.writeBits(value, valueLen - 1);

        if (value === 0xFFFFFFFF) {
            this.writeBits(0, 1);
        }
    };

    ByteWriter.prototype.writeS32EliasDelta = function (value) {
        this.writeU32EliasDelta(zigzagEncode(value | 0));
    };

    ByteWriter.prototype.writeU32EliasGamma = function (value) {
        value = value >>> 0;
        if (value === 0xFFFFFFFF) {
            this.writeU32EliasGamma(0xFFFFFFFF - 1);
            this.writeBits(1, 1);
            return;
        }
        value += 1;

        var lengthOfValue = numBitsToStoreInteger(value);

        this.writeBits(0, lengthOfValue);
        this.writeBits(value, lengthOfValue);

        if (value === 0xFFFFFFFF) {
            this.writeBits(0, 1);
        }
    };

    ByteWriter.prototype.writeS32EliasGamma = function (value) {
        this.writeU32EliasGamma(zigzagEncode(value | 0));
    };

    // ---------- TAG2_3S32（blackbox_encoding.c） ----------

    ByteWriter.prototype.writeTag2_3S32 = function (values) {
        var BITS_2 = 0, BITS_4 = 1, BITS_6 = 2, BITS_32 = 3;
        var selector = BITS_2;
        var x;

        for (x = 0; x < 3; x++) {
            if (values[x] >= 32 || values[x] < -32) { selector = BITS_32; break; }
            if (values[x] >= 8 || values[x] < -8) { if (selector < BITS_6) selector = BITS_6; }
            else if (values[x] >= 2 || values[x] < -2) { if (selector < BITS_4) selector = BITS_4; }
        }

        this.requireByteAlign();

        switch (selector) {
            case BITS_2:
                this.write((selector << 6) | ((values[0] & 0x03) << 4) | ((values[1] & 0x03) << 2) | (values[2] & 0x03));
                break;
            case BITS_4:
                this.write((selector << 6) | (values[0] & 0x0F));
                this.write((values[1] << 4) | (values[2] & 0x0F));
                break;
            case BITS_6:
                this.write((selector << 6) | (values[0] & 0x3F));
                this.write(values[1] & 0xFF);
                this.write(values[2] & 0xFF);
                break;
            case BITS_32: {
                var selector2 = 0;
                for (x = 2; x >= 0; x--) {
                    selector2 <<= 2;
                    if (values[x] < 128 && values[x] >= -128) selector2 |= 0;
                    else if (values[x] < 32768 && values[x] >= -32768) selector2 |= 1;
                    else if (values[x] < 8388608 && values[x] >= -8388608) selector2 |= 2;
                    else selector2 |= 3;
                }
                this.write((selector << 6) | selector2);
                for (x = 0; x < 3; x++, selector2 >>= 2) {
                    var v = values[x] | 0;
                    switch (selector2 & 0x03) {
                        case 0: this.write(v); break;
                        case 1: this.write(v); this.write(v >> 8); break;
                        case 2: this.write(v); this.write(v >> 8); this.write(v >> 16); break;
                        default: this.write(v); this.write(v >> 8); this.write(v >> 16); this.write(v >> 24); break;
                    }
                }
                break;
            }
        }
    };

    // ---------- TAG8_4S16 v2（blackbox_encoding.c，Data version >= 2） ----------

    ByteWriter.prototype.writeTag8_4S16_v2 = function (values) {
        var FIELD_ZERO = 0, FIELD_4BIT = 1, FIELD_8BIT = 2, FIELD_16BIT = 3;
        var selector = 0;
        var x;

        for (x = 3; x >= 0; x--) {
            selector <<= 2;
            if (values[x] === 0) selector |= FIELD_ZERO;
            else if (values[x] < 8 && values[x] >= -8) selector |= FIELD_4BIT;
            else if (values[x] < 128 && values[x] >= -128) selector |= FIELD_8BIT;
            else selector |= FIELD_16BIT;
        }

        this.requireByteAlign();
        this.write(selector);

        var nibbleIndex = 0;
        var buffer = 0;
        for (x = 0; x < 4; x++, selector >>= 2) {
            switch (selector & 0x03) {
                case FIELD_ZERO:
                    break;
                case FIELD_4BIT:
                    if (nibbleIndex === 0) {
                        buffer = (values[x] << 4) & 0xF0;
                        nibbleIndex = 1;
                    } else {
                        this.write(buffer | (values[x] & 0x0F));
                        nibbleIndex = 0;
                    }
                    break;
                case FIELD_8BIT:
                    if (nibbleIndex === 0) {
                        this.write(values[x] & 0xFF);
                    } else {
                        this.write((buffer | ((values[x] >> 4) & 0x0F)) & 0xFF);
                        buffer = (values[x] << 4) & 0xF0;
                    }
                    break;
                case FIELD_16BIT:
                    if (nibbleIndex === 0) {
                        this.write((values[x] >> 8) & 0xFF);
                        this.write(values[x] & 0xFF);
                    } else {
                        this.write((buffer | ((values[x] >> 12) & 0x0F)) & 0xFF);
                        this.write((values[x] >> 4) & 0xFF);
                        buffer = (values[x] << 4) & 0xF0;
                    }
                    break;
            }
        }
        if (nibbleIndex === 1) {
            this.write(buffer);
        }
    };

    // ---------- TAG8_4S16 v1（Blackbox 旧格式，Data version < 2） ----------
    // v1 语义（由 blackbox-tools streamReadTag8_4S16_v1 反推）：
    //   FIELD_4BIT：一个字节打包"连续两个字段"的 4 位值（第一个占低 4 位、第二个占高 4 位），
    //   解码器在读取第二个半字节时忽略下一个字段的 selector。
    //   因此分类时，仅当当前字段与下一个字段都能放进 4 位时才允许使用 FIELD_4BIT。
    //   FIELD_8BIT：按字节直写；FIELD_16BIT：小端（低字节在前）
    ByteWriter.prototype.writeTag8_4S16_v1 = function (values) {
        var FIELD_ZERO = 0, FIELD_4BIT = 1, FIELD_8BIT = 2, FIELD_16BIT = 3;
        var selector = 0;
        var x;

        function fits4(v) { return v < 8 && v >= -8; }

        for (x = 3; x >= 0; x--) {
            selector <<= 2;
            if (values[x] === 0) selector |= FIELD_ZERO;
            else if (fits4(values[x]) && (x === 3 || fits4(values[x + 1]))) selector |= FIELD_4BIT;
            else if (values[x] < 128 && values[x] >= -128) selector |= FIELD_8BIT;
            else selector |= FIELD_16BIT;
        }

        this.requireByteAlign();
        this.write(selector);

        for (x = 0; x < 4; x++, selector >>= 2) {
            switch (selector & 0x03) {
                case FIELD_ZERO:
                    break;
                case FIELD_4BIT:
                    // 两个 4 位字段共用一个字节（第一个在低 4 位、第二个在高 4 位）；
                    // 官方解码器在读取第二个半字节前还推进一次 selector
                    this.write((values[x] & 0x0F) | ((values[x + 1] << 4) & 0xF0));
                    x++;
                    selector >>= 2;
                    break;
                case FIELD_8BIT:
                    this.write(values[x] & 0xFF);
                    break;
                case FIELD_16BIT:
                    this.write(values[x] & 0xFF);
                    this.write((values[x] >> 8) & 0xFF);
                    break;
            }
        }
    };

    // ---------- TAG8_8SVB（blackbox_encoding.c） ----------

    ByteWriter.prototype.writeTag8_8SVB = function (values, valueCount) {
        var i;
        if (valueCount > 0) {
            if (valueCount === 1) {
                this.writeSignedVB(values[0] | 0);
            } else {
                var header = 0;
                for (i = valueCount - 1; i >= 0; i--) {
                    header <<= 1;
                    if (values[i] !== 0) header |= 0x01;
                }
                this.requireByteAlign();
                this.write(header);
                for (i = 0; i < valueCount; i++) {
                    if (values[i] !== 0) {
                        this.writeSignedVB(values[i] | 0);
                    }
                }
            }
        }
    };

    // ---------- Header ----------

    function hexFloat(f) {
        var dv = new DataView(new ArrayBuffer(4));
        dv.setFloat32(0, f, true);
        return "0x" + ("0000000" + dv.getUint32(0, true).toString(16)).slice(-8);
    }

    // ---------- 日志生成 ----------

    // 字段定义（I 帧 / P 帧）。与固件黑匣子字段语义一致：
    // name, signed, Ipredict, Iencode, Ppredict, Pencode
    var MAIN_FIELDS = [
        { name: "loopIteration", signed: 0, ip: 0, ie: 1, pp: 6, pe: 9 },            // UNSIGNED_VB / INC+NULL
        { name: "time", signed: 0, ip: 0, ie: 1, pp: 2, pe: 0 },                     // UNSIGNED_VB / STRAIGHT_LINE+SIGNED_VB
        { name: "rcCommand[0]", signed: 1, ip: 0, ie: 0, pp: 1, pe: 8 },             // SIGNED_VB / PREVIOUS+TAG8_4S16
        { name: "rcCommand[1]", signed: 1, ip: 0, ie: 0, pp: 1, pe: 8 },
        { name: "rcCommand[2]", signed: 1, ip: 0, ie: 0, pp: 1, pe: 8 },
        { name: "rcCommand[3]", signed: 0, ip: 4, ie: 1, pp: 1, pe: 8 },             // MINTHROTTLE+UNSIGNED_VB / TAG8_4S16
        { name: "gyroADC[0]", signed: 1, ip: 0, ie: 0, pp: 3, pe: 0 },               // AVERAGE_2+SIGNED_VB
        { name: "gyroADC[1]", signed: 1, ip: 0, ie: 0, pp: 3, pe: 0 },
        { name: "gyroADC[2]", signed: 1, ip: 0, ie: 0, pp: 3, pe: 0 },
        { name: "axisI[0]", signed: 1, ip: 0, ie: 0, pp: 1, pe: 7 },                 // PREVIOUS+TAG2_3S32
        { name: "axisI[1]", signed: 1, ip: 0, ie: 0, pp: 1, pe: 7 },
        { name: "axisI[2]", signed: 1, ip: 0, ie: 0, pp: 1, pe: 7 },
        { name: "vbatLatest", signed: 0, ip: 9, ie: 3, pp: 1, pe: 6 },               // VBATREF+NEG_14BIT / TAG8_8SVB
        { name: "amperageLatest", signed: 1, ip: 0, ie: 0, pp: 1, pe: 6 },
        { name: "BaroAlt", signed: 1, ip: 0, ie: 0, pp: 1, pe: 6 },
        { name: "rssi", signed: 0, ip: 0, ie: 1, pp: 1, pe: 6 },
        { name: "magADC[0]", signed: 1, ip: 0, ie: 0, pp: 3, pe: 5 },                // AVERAGE_2+ELIAS_DELTA_S32
        { name: "magADC[1]", signed: 1, ip: 0, ie: 0, pp: 3, pe: 5 },
        { name: "magADC[2]", signed: 1, ip: 0, ie: 0, pp: 3, pe: 5 },
        { name: "motor[0]", signed: 0, ip: 4, ie: 1, pp: 3, pe: 0 },                 // MINTHROTTLE+UNSIGNED_VB / AVERAGE_2+SIGNED_VB
        { name: "motor[1]", signed: 0, ip: 5, ie: 0, pp: 3, pe: 0 },                 // MOTOR_0+SIGNED_VB
        { name: "servo[5]", signed: 0, ip: 8, ie: 0, pp: 1, pe: 11 },                // 1500+SIGNED_VB / PREVIOUS+ELIAS_GAMMA_S32
        { name: "servo[6]", signed: 0, ip: 11, ie: 0, pp: 1, pe: 0 },                // MINMOTOR+SIGNED_VB
        { name: "navState", signed: 1, ip: 0, ie: 0, pp: 1, pe: 0 },
        { name: "debug[0]", signed: 0, ip: 0, ie: 4, pp: 0, pe: 4 },                 // ELIAS_DELTA_U32（I 帧直接写）注意 pp=0/pe=4 表示 P 帧直接写原始值
    ];

    var GPS_FIELDS = [
        { name: "time", signed: 0, ip: 10, ie: 1 },          // LAST_MAIN_FRAME_TIME + UNSIGNED_VB
        { name: "GPS_fixType", signed: 0, ip: 0, ie: 1 },
        { name: "GPS_numSat", signed: 0, ip: 0, ie: 1 },
        { name: "GPS_coord[0]", signed: 1, ip: 7, ie: 0 },   // HOME_COORD + SIGNED_VB
        { name: "GPS_coord[1]", signed: 1, ip: 7, ie: 0 },
        { name: "GPS_altitude", signed: 0, ip: 0, ie: 1 },
        { name: "GPS_speed", signed: 0, ip: 0, ie: 1 },
        { name: "GPS_ground_course", signed: 0, ip: 0, ie: 1 },
    ];

    var HOME_FIELDS = [
        { name: "GPS_home[0]", signed: 1, ip: 0, ie: 0 },
        { name: "GPS_home[1]", signed: 1, ip: 0, ie: 0 },
    ];

    // S 帧：flightModeFlags/stateFlags 用 UNSIGNED_VB，
    // failsafePhase/rxSignalReceived/rxFlightChannelsValid 组成 TAG2_3S32 组
    var SLOW_FIELDS = [
        { name: "activeWpNumber", signed: 0, ie: 1 },
        { name: "flightModeFlags", signed: 0, ie: 1 },
        { name: "flightModeFlags2", signed: 0, ie: 1 },
        { name: "stateFlags", signed: 0, ie: 1 },
        { name: "failsafePhase", signed: 0, ie: 7 },
        { name: "rxSignalReceived", signed: 0, ie: 7 },
        { name: "rxFlightChannelsValid", signed: 0, ie: 7 },
        { name: "failsafeFlags", signed: 0, ie: 1 },
    ];

    function buildHeader(options) {
        var w = new ByteWriter();
        w.write("H Product:Blackbox flight data recorder by Nicholas Sherlock\n");
        w.write("H Data version:" + (options.dataVersion || 2) + "\n");
        w.write("H I interval:" + (options.iInterval || 32) + "\n");
        w.write("H P interval:" + options.pNum + "/" + options.pDenom + "\n");

        function fieldHeaderLine(frameChar, key, arr, extract) {
            var parts = [];
            for (var i = 0; i < arr.length; i++) {
                var v = extract(arr[i]);
                parts.push(v);
            }
            w.write("H Field " + frameChar + " " + key + ":" + parts.join(",") + "\n");
        }

        // I 帧完整定义 + P 帧的 predictor/encoding
        fieldHeaderLine("I", "name", MAIN_FIELDS, function (f) { return f.name; });
        fieldHeaderLine("I", "signed", MAIN_FIELDS, function (f) { return f.signed; });
        fieldHeaderLine("I", "predictor", MAIN_FIELDS, function (f) { return f.ip; });
        fieldHeaderLine("I", "encoding", MAIN_FIELDS, function (f) { return f.ie; });
        fieldHeaderLine("P", "predictor", MAIN_FIELDS, function (f) { return f.pp; });
        fieldHeaderLine("P", "encoding", MAIN_FIELDS, function (f) { return f.pe; });

        fieldHeaderLine("G", "name", GPS_FIELDS, function (f) { return f.name; });
        fieldHeaderLine("G", "signed", GPS_FIELDS, function (f) { return f.signed; });
        fieldHeaderLine("G", "predictor", GPS_FIELDS, function (f) { return f.ip; });
        fieldHeaderLine("G", "encoding", GPS_FIELDS, function (f) { return f.ie; });

        fieldHeaderLine("H", "name", HOME_FIELDS, function (f) { return f.name; });
        fieldHeaderLine("H", "signed", HOME_FIELDS, function (f) { return f.signed; });
        fieldHeaderLine("H", "predictor", HOME_FIELDS, function (f) { return f.ip; });
        fieldHeaderLine("H", "encoding", HOME_FIELDS, function (f) { return f.ie; });

        fieldHeaderLine("S", "name", SLOW_FIELDS, function (f) { return f.name; });
        fieldHeaderLine("S", "signed", SLOW_FIELDS, function (f) { return f.signed; });
        fieldHeaderLine("S", "predictor", SLOW_FIELDS, function (f) { return 0; });
        fieldHeaderLine("S", "encoding", SLOW_FIELDS, function (f) { return f.ie; });

        w.write("H Firmware revision:INAV " + (options.firmware || "7.1.2") + "\n");
        w.write("H Firmware type:Cleanflight\n");
        w.write("H Firmware date:Mar 27 2024 13:41:48\n");
        w.write("H Log start datetime:" + (options.startDatetime || "2024-06-01T06:00:00.000+0800") + "\n");
        w.write("H minthrottle:1100\n");
        w.write("H maxthrottle:2000\n");
        w.write("H motorOutput:1100,2000\n");
        w.write("H rcRate:90\n");
        w.write("H vbatscale:110\n");
        w.write("H vbatref:4095\n");
        w.write("H vbatcellvoltage:330,350,430\n");
        w.write("H currentMeter:0,400\n");
        w.write("H gyro.scale:" + hexFloat(0.06097561) + "\n");
        w.write("H acc_1G:4096\n");
        w.write("H features:0\n");
        return w;
    }

    // 数值生成器：基于时间、迭代的确定性伪随机序列
    function makeValueGen(seed) {
        var s = seed >>> 0;
        return function (i, t) {
            s = (s * 1103515245 + 12345) >>> 0;
            return s;
        };
    }

    /**
     * 生成一小段日志。
     * 返回 { writer(ByteWriter 数据段), expected: [ {type, time, iteration, values} ] }
     */
    function generateLogSection(options) {
        options = options || {};
        var iInterval = options.iInterval || 32;
        var pNum = options.pNum || 1;
        var pDenom = options.pDenom || 2;          // P interval 1/2：隔帧记录
        var frameCount = options.frameCount || 700;
        var looptime = options.looptime || 1000;   // µs
        var startTime = options.startTime || 1000000;
        var dataVersion = options.dataVersion || 2;
        var minthrottle = 1100;
        var vbatref = 4095;

        var w = new ByteWriter();
        var expected = [];

        // ---- 需要有点状态 ----
        var mainHistory = [null, null, null]; // [cur, prev, prev2] 值数组
        var iteration = options.startIteration || 0;
        var time = startTime;

        var rnd = makeValueGen(options.seed || 12345);
        function rndRange(lo, hi, k) {
            return lo + (rnd(k) % (hi - lo + 1));
        }

        // G / H / S / E 帧安排
        var homeLat = 302830000; // 30.2830000
        var homeLon = -974233000; // -97.4233000
        var didHome = false;

        function iFrameValues(t) {
            return [
                iteration,                              // loopIteration
                t,                                      // time
                rndRange(-500, 500, 100 + t),           // rcCommand[0]
                rndRange(-500, 500, 200 + t),           // rcCommand[1]
                rndRange(-500, 500, 300 + t),           // rcCommand[2]
                rndRange(minthrottle, 2000, 400 + t),   // rcCommand[3]
                rndRange(-300, 300, 500 + t),           // gyroADC[0]
                rndRange(-300, 300, 600 + t),           // gyroADC[1]
                rndRange(-100, 100, 700 + t),           // gyroADC[2]
                rndRange(-20, 30, 800 + t),             // axisI[0]
                rndRange(-20, 30, 900 + t),             // axisI[1]
                rndRange(-20, 30, 1000 + t),            // axisI[2]
                rndRange(3000, 4095, 1100 + t),         // vbatLatest (ADC)
                rndRange(-50, 300, 1200 + t),           // amperageLatest
                rndRange(-500, 30000, 1300 + t),        // BaroAlt
                rndRange(0, 1023, 1400 + t),            // rssi
                rndRange(-2000, 2000, 1500 + t),        // magADC[0]
                rndRange(-2000, 2000, 1600 + t),        // magADC[1]
                rndRange(-2000, 2000, 1700 + t),        // magADC[2]
                rndRange(minthrottle, 2000, 1800 + t),  // motor[0]
                rndRange(minthrottle, 2000, 1900 + t),  // motor[1]
                rndRange(1200, 1800, 2000 + t),         // servo[5]
                rndRange(1100, 2000, 2100 + t),         // servo[6]
                rndRange(1, 33, 2200 + t),              // navState
                rndRange(0, 1000000, 2300 + t),         // debug[0] (U32)
            ];
        }

        function writeIFrame(vals) {
            w.write("I");
            w.writeUnsignedVB(vals[0]);       // loopIteration
            w.writeUnsignedVB(vals[1]);       // time
            w.writeSignedVB(vals[2]);         // rcCommand[0]
            w.writeSignedVB(vals[3]);         // rcCommand[1]
            w.writeSignedVB(vals[4]);         // rcCommand[2]
            w.writeUnsignedVB(vals[5] - minthrottle); // rcCommand[3] - minthrottle
            w.writeSignedVB(vals[6]);         // gyroADC[0]
            w.writeSignedVB(vals[7]);         // gyroADC[1]
            w.writeSignedVB(vals[8]);         // gyroADC[2]
            w.writeSignedVB(vals[9]);         // axisI[0]
            w.writeSignedVB(vals[10]);        // axisI[1]
            w.writeSignedVB(vals[11]);        // axisI[2]
            w.writeUnsignedVB(((vbatref - vals[12]) & 0x3FFF) >>> 0); // vbat NEG_14BIT
            w.writeSignedVB(vals[13]);        // amperageLatest
            w.writeSignedVB(vals[14]);        // BaroAlt
            w.writeUnsignedVB(vals[15]);      // rssi
            w.writeSignedVB(vals[16]);        // magADC[0]
            w.writeSignedVB(vals[17]);        // magADC[1]
            w.writeSignedVB(vals[18]);        // magADC[2]
            w.writeUnsignedVB(vals[19] - minthrottle); // motor[0]
            w.writeSignedVB(vals[20] - vals[19]);      // motor[1] - motor[0]
            w.writeSignedVB(vals[21] - 1500);  // servo[5]
            w.writeSignedVB(vals[22] - minthrottle); // servo[6] - MINMOTOR
            w.writeSignedVB(vals[23]);        // navState
            w.writeU32EliasDelta((vals[24] & 0x7FFFFFF) >>> 0); // debug[0] ELIAS_DELTA_U32
            w.flushBits();
        }

        function writePFrame(vals, prev, prev2) {
            w.write("P");

            // time: STRAIGHT_LINE
            w.writeSignedVB(vals[1] - 2 * prev[1] + prev2[1]);

            // rcCommand[0..3]: PREVIOUS + TAG8_4S16
            var deltas = [];
            for (var i = 2; i <= 5; i++) deltas.push(vals[i] - prev[i]);
            write4S16(deltas);

            // gyroADC[0..2]: AVERAGE_2 + SIGNED_VB
            for (var g = 6; g <= 8; g++) {
                w.writeSignedVB(vals[g] - Math.trunc((prev[g] + prev2[g]) / 2));
            }

            // axisI[0..2]: PREVIOUS + TAG2_3S32
            var iDeltas = [vals[9] - prev[9], vals[10] - prev[10], vals[11] - prev[11]];
            w.writeTag2_3S32(iDeltas);

            // vbat/amperage/baro/rssi：单组 TAG8_8SVB
            var svb = [
                (vals[12] - prev[12]) | 0,
                (vals[13] - prev[13]) | 0,
                (vals[14] - prev[14]) | 0,
                (vals[15] - prev[15]) | 0
            ];
            w.writeTag8_8SVB(svb, 4);

            // magADC[0..2]: AVERAGE_2 + ELIAS_DELTA_S32
            for (var m = 16; m <= 18; m++) {
                w.writeS32EliasDelta(vals[m] - Math.trunc((prev[m] + prev2[m]) / 2));
            }

            // motor[0..1]: AVERAGE_2 + SIGNED_VB
            for (var mo = 19; mo <= 20; mo++) {
                w.writeSignedVB(vals[mo] - Math.trunc((prev[mo] + prev2[mo]) / 2));
            }

            // servo[5]: PREVIOUS + ELIAS_GAMMA_S32
            w.writeS32EliasGamma(vals[21] - prev[21]);

            // servo[6]: PREVIOUS + SIGNED_VB
            w.writeSignedVB(vals[22] - prev[22]);

            // navState: PREVIOUS + SIGNED_VB
            w.writeSignedVB(vals[23] - prev[23]);

            // debug[0]: ELIAS_DELTA_U32（P 帧直接写，无预测）
            w.writeU32EliasDelta((vals[24] & 0x7FFFFFF) >>> 0);

            w.flushBits();
        }

        function write4S16(deltas) {
            if (dataVersion >= 2) w.writeTag8_4S16_v2(deltas);
            else w.writeTag8_4S16_v1(deltas);
        }

        function gpsFrameValues(t, lastMainTime) {
            return [
                t,                                  // time
                rndRange(0, 2, 3000 + t),           // GPS_fixType
                rndRange(5, 16, 3100 + t),          // GPS_numSat
                homeLat + rndRange(-5000, 5000, 3200 + t),  // GPS_coord[0]
                homeLon + rndRange(-5000, 5000, 3300 + t),  // GPS_coord[1]
                rndRange(0, 3000, 3400 + t),        // GPS_altitude
                rndRange(0, 1500, 3500 + t),        // GPS_speed
                rndRange(0, 3600, 3600 + t),        // GPS_ground_course
            ];
        }

        function writeGFrame(vals, lastMainTime) {
            w.write("G");
            w.writeUnsignedVB((vals[0] - lastMainTime) >>> 0);   // time: LAST_MAIN_FRAME_TIME
            w.writeUnsignedVB(vals[1]);   // fixType
            w.writeUnsignedVB(vals[2]);   // numSat
            w.writeSignedVB(vals[3] - homeLat); // coord[0]: HOME_COORD 预测
            w.writeSignedVB(vals[4] - homeLon); // coord[1]: HOME_COORD 预测
            w.writeUnsignedVB(vals[5]);   // altitude
            w.writeUnsignedVB(vals[6]);   // speed
            w.writeUnsignedVB(vals[7]);   // ground_course
        }

        function writeHFrame(lat, lon) {
            w.write("H");
            w.writeSignedVB(lat);
            w.writeSignedVB(lon);
        }

        function writeSFrame(vals) {
            w.write("S");
            w.writeUnsignedVB(vals[0]);  // activeWpNumber
            w.writeUnsignedVB(vals[1]);  // flightModeFlags
            w.writeUnsignedVB(vals[2]);  // flightModeFlags2
            w.writeUnsignedVB(vals[3]);  // stateFlags
            w.writeTag2_3S32([vals[4] | 0, vals[5] | 0, vals[6] | 0]); // failsafePhase, rxSig, rxValid
            w.writeUnsignedVB(vals[7]);  // failsafeFlags
        }

        var lastMainTime = 0;
        var lastMainIteration = iteration;

        for (var i = 0; i < frameCount; i++) {
            var t = startTime + i * looptime;

            if (i === 0 || i % iInterval === 0) {
                // I 帧
                var vals = iFrameValues(t);
                writeIFrame(vals);
                expected.push({ type: "I", time: t, iteration: iteration, values: vals });
                mainHistory[2] = mainHistory[1] = mainHistory[0] = vals;
                lastMainTime = t;
                lastMainIteration = iteration;
            } else if ((iteration % pDenom) < pNum) {
                // P 帧（受 decimation 控制）
                var pvals = iFrameValues(t);
                writePFrame(pvals, mainHistory[1], mainHistory[2]);
                expected.push({ type: "P", time: t, iteration: iteration, values: pvals });
                mainHistory[2] = mainHistory[1];
                mainHistory[1] = mainHistory[0] = pvals;
                lastMainTime = t;
                lastMainIteration = iteration;
            }

            // G 帧：每 200 帧一次（先写 H 帧，再写 G 帧 —— 与固件 BLACKBOX_STATE_SEND_GPS_HOME
            // 先于 BLACKBOX_STATE_SEND_GPS 的顺序一致）
            if (i > 10 && i % 200 === 0) {
                if (!didHome) {
                    writeHFrame(homeLat, homeLon);
                    expected.push({ type: "H", time: t, values: [homeLat, homeLon] });
                    didHome = true;
                }
                // 可选：混入损坏的 H 帧（模拟真实日志记录损坏），不应污染 home 与 GPS 坐标
                var bogus = options.bogusHomeAfterGood || [];
                for (var bi = 0; bi < bogus.length; bi++) {
                    writeHFrame(bogus[bi][0], bogus[bi][1]);
                }
                var gvals = gpsFrameValues(t, lastMainTime);
                writeGFrame(gvals, lastMainTime);
                expected.push({ type: "G", time: t, values: gvals });
            }

            // S 帧：每 150 帧一次
            if (i > 10 && i % 150 === 0) {
                var svals = [
                    1,                                  // activeWpNumber
                    (1 << 0) | (1 << 9),                // ARM + NAVPOSHOLD
                    (1 << 4),                           // flags2 第 32+4 位
                    0x3,                                // GPS_FIX_HOME | GPS_FIX
                    2,                                  // failsafePhase (RX_LOSS_IDLE)
                    1,                                  // rxSignalReceived
                    0,                                  // rxFlightChannelsValid
                    0                                   // failsafeFlags
                ];
                writeSFrame(svals);
                expected.push({ type: "S", time: t, values: svals });
            }

            // E 帧：sync beep 在 1/3 处
            if (i === Math.floor(frameCount / 3)) {
                w.write("E");
                w.write(0); // EVENT_SYNC_BEEP
                w.writeUnsignedVB(t >>> 0);
                expected.push({ type: "E", time: t, eventType: 0 });
            }

            iteration++;
        }

        // 日志结束事件
        w.write("E");
        w.write(255); // EVENT_LOG_END
        w.write("End of log\0");
        expected.push({ type: "E_END", time: startTime + (frameCount - 1) * looptime, eventType: 255 });

        return { bytes: w.toBytes(), expected: expected, endTime: startTime + (frameCount - 1) * looptime, endIteration: iteration };
    }

    /**
     * 生成一个完整文件（可含多段日志）。
     * 每段日志都以独立的 header 开头（INAV 固件每次开始记录都会先写 header）。
     */
    function generateLogFile(sections) {
        var all = [];
        var expected = [];
        sections.forEach(function (s) {
            var header = buildHeader({
                dataVersion: s.dataVersion,
                pNum: s.pNum || 1,
                pDenom: s.pDenom || 2,
                startDatetime: s.startDatetime,
                firmware: s.firmware
            });
            var res = generateLogSection(s);
            all = all.concat(header.bytes).concat(res.bytes);
            expected = expected.concat(res.expected);
        });
        return {
            bytes: new Uint8Array(all),
            expected: expected,
            sectionCount: sections.length
        };
    }

    return {
        VERSION: 3,
        ByteWriter: ByteWriter,
        MAIN_FIELDS: MAIN_FIELDS,
        GPS_FIELDS: GPS_FIELDS,
        HOME_FIELDS: HOME_FIELDS,
        SLOW_FIELDS: SLOW_FIELDS,
        buildHeader: buildHeader,
        generateLogSection: generateLogSection,
        generateLogFile: generateLogFile,
        hexFloat: hexFloat
    };
})();

if (typeof module !== "undefined" && module.exports) {
    module.exports = GenLog;
}