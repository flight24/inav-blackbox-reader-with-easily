/*
 * INAV 字段名称表
 * ==============
 * 移植自 iNavFlight/blackbox-tools v9.0.0 src/blackbox_fielddefs.c（GPLv3），
 * 以及 iNavFlight/inav src/main/navigation/navigation_private.h 的导航状态枚举。
 */

"use strict";

(function (global) {
    var InavNames = (function () {

    // INAV 8.0+ 的 rc box 模式位图（blackbox_fielddefs.c FLIGHT_LOG_FLIGHT_MODE_NAME_INAV）
    var FLIGHT_MODE_NAME_INAV = [
        "ARM",              // 0
        "ANGLE",            // 1
        "HORIZON",          // 2
        "NAVALTHOLD",       // 3
        "HEADINGHOLD",      // 4
        "HEADFREE",         // 5
        "HEADADJ",          // 6
        "CAMSTAB",          // 7
        "NAVRTH",           // 8
        "NAVPOSHOLD",       // 9
        "MANUAL",           // 10
        "BEEPERON",         // 11
        "LEDLOW",           // 12
        "LIGHTS",           // 13
        "NAVLAUNCH",        // 14
        "OSD",              // 15
        "TELEMETRY",        // 16
        "BLACKBOX",         // 17
        "FAILSAFE",         // 18
        "NAVWP",            // 19
        "AIRMODE",          // 20
        "HOMERESET",        // 21
        "GCSNAV",           // 22
        "**REMOVED**",      // 23
        "SURFACE",          // 24
        "FLAPERON",         // 25
        "TURNASSIST",       // 26
        "AUTOTRIM",         // 27
        "AUTOTUNE",         // 28
        "CAMERA1",          // 29
        "CAMERA2",          // 30
        "CAMERA3",          // 31
        "OSDALT1",          // 32
        "OSDALT2",          // 33
        "OSDALT3",          // 34
        "NAVCOURSEHOLD",    // 35
        "BRAKING",          // 36
        "USER1",            // 37
        "USER2",            // 38
        "FPVANGLEMIX",      // 39
        "LOITERDIRCHN",     // 40
        "MSPRCOVERRIDE",    // 41
        "PREARM",           // 42
        "TURTLE",           // 43
        "NAVCRUISE",        // 44
        "AUTOLEVEL",        // 45
        "PLANWPMISSION",    // 46
        "SOARING",          // 47
        "USER3",            // 48
        "USER4",            // 49
        "CHANGEMISSION",    // 50
        "BEEPERMUTE",       // 51
        "MULTIFUNCTION",    // 52
        "MIXERPROFILE",     // 53
        "MIXERTRANSITION",  // 54
        "ANGLEHOLD",        // 55
        "GIMBALTLOCK",      // 56
        "GIMBALRLOCK",      // 57
        "GIMBALCENTER",     // 58
        "GIMBALHTRK",       // 59
    ];

    // INAV 8.0 之前的旧位图（FLIGHT_LOG_FLIGHT_MODE_NAME_INAV_LEGACY）
    var FLIGHT_MODE_NAME_INAV_LEGACY = [
        "ARM",              // 0
        "ANGLE",            // 1
        "HORIZON",          // 2
        "NAVALTHOLD",       // 3
        "HEADINGHOLD",      // 4
        "HEADFREE",         // 5
        "HEADADJ",          // 6
        "CAMSTAB",          // 7
        "NAVRTH",           // 8
        "NAVPOSHOLD",       // 9
        "MANUAL",           // 10
        "BEEPERON",         // 11
        "LEDLOW",           // 12
        "LIGHTS",           // 13
        "NAVLAUNCH",        // 14
        "OSD",              // 15
        "TELEMETRY",        // 16
        "BLACKBOX",         // 17
        "FAILSAFE",         // 18
        "NAVWP",            // 19
        "AIRMODE",          // 20
        "HOMERESET",        // 21
        "GCSNAV",           // 22
        "KILLSWITCH",       // 23
        "SURFACE",          // 24
        "FLAPERON",         // 25
        "TURNASSIST",       // 26
        "AUTOTRIM",         // 27
        "AUTOTUNE",         // 28
        "CAMERA1",          // 29
        "CAMERA2",          // 30
        "CAMERA3",          // 31
        "OSDALT1",          // 32
        "OSDALT2",          // 33
        "OSDALT3",          // 34
        "NAVCOURSEHOLD",    // 35
        "BRAKING",          // 36
        "USER1",            // 37
        "USER2",            // 38
        "FPVANGLEMIX",      // 39
        "LOITERDIRCHN",     // 40
        "MSPRCOVERRIDE",    // 41
        "PREARM",           // 42
        "TURTLE",           // 43
        "NAVCRUISE",        // 44
        "AUTOLEVEL",        // 45
        "PLANWPMISSION",    // 46
        "SOARING",          // 47
        "USER3",            // 48
        "USER4",            // 49
        "CHANGEMISSION",    // 50
        "BEEPERMUTE",       // 51
        "MULTIFUNCTION",    // 52
        "MIXERPROFILE",     // 53
        "MIXERTRANSITION",  // 54
        "ANGLEHOLD",        // 55
    ];

    // INAV stateFlags（blackbox_fielddefs.c FLIGHT_LOG_FLIGHT_STATE_NAME_INAV）
    var FLIGHT_STATE_NAME_INAV = [
        "GPS_FIX_HOME",                     // 0
        "GPS_FIX",                          // 1
        "CALIBRATE_MAG",                    // 2
        "SMALL_ANGLE",                      // 3
        "FIXED_WING_LEGACY",                // 4
        "ANTI_WINDUP",                      // 5
        "FLAPERON_AVAILABLE",               // 6
        "NAV_MOTOR_STOP_OR_IDLE",           // 7
        "COMPASS_CALIBRATED",               // 8
        "ACCELEROMETER_CALIBRATED",         // 9
        "PWM_DRIVER_AVAILABLE",             // 10 (Obsoleted)
        "NAV_CRUISE_BRAKING",               // 11
        "NAV_CRUISE_BRAKING_BOOST",         // 12
        "NAV_CRUISE_BRAKING_LOCKED",        // 13
        "NAV_EXTRA_ARMING_SAFETY_BYPASSED", // 14
        "AIRMODE_ACTIVE",                   // 15
        "ESC_SENSOR_ENABLED",               // 16
        "AIRPLANE",                         // 17
        "MULTIROTOR",                       // 18
        "ROVER",                            // 19
        "BOAT",                             // 20
        "ALTITUDE_CONTROL",                 // 21
        "MOVE_FORWARD_ONLY",                // 22
        "SET_REVERSIBLE_MOTORS_FORWARD",    // 23
        "FW_HEADING_USE_YAW",               // 24
        "ANTI_WINDUP_DEACTIVATED",          // 25
        "LANDING_DETECTED",                 // 26
        "IN_FLIGHT_EMERG_REARM",            // 27
        "TAILSITTER",                       // 28
    ];

    // failsafe 阶段（blackbox_fielddefs.c FLIGHT_LOG_FAILSAFE_PHASE_NAME）
    var FAILSAFE_PHASE_NAME = [
        "IDLE",                 // 0
        "RX_LOSS_DETECTED",     // 1
        "RX_LOSS_IDLE",         // 2
        "RETURN_TO_HOME",       // 3
        "LANDING",              // 4
        "LANDED",               // 5
        "RX_LOSS_MONITORING",   // 6
        "RX_LOSS_RECOVERED",    // 7
    ];

    // 空中调节功能（blackbox_fielddefs.c INFLIGHT_ADJUSTMENT_FUNCTIONS）
    var INFLIGHT_ADJUSTMENT_FUNCTIONS = [
        "NONE", "RC_RATE", "RC_EXPO", "THROTTLE_EXPO", "PITCH_ROLL_RATE", "YAW_RATE",
        "PITCH_ROLL_P", "PITCH_ROLL_I", "PITCH_ROLL_D", "PITCH_ROLL_FF",
        "PITCH_P", "PITCH_I", "PITCH_D", "PITCH_FF",
        "ROLL_P", "ROLL_I", "ROLL_D", "ROLL_FF",
        "YAW_P", "YAW_I", "YAW_D", "YAW_FF",
        "RATE_PROFILE", "PITCH_RATE", "ROLL_RATE", "RC_YAW_EXPO", "MANUAL_RC_EXPO",
        "MANUAL_RC_YAW_EXPO", "MANUAL_PITCH_ROLL_RATE", "MANUAL_ROLL_RATE",
        "MANUAL_PITCH_RATE", "MANUAL_YAW_RATE", "NAV_FW_CRUISE_THR", "NAV_FW_PITCH2THR",
        "ROLL_BOARD_ALIGNMENT", "PITCH_BOARD_ALIGNMENT", "LEVEL_P", "LEVEL_I", "LEVEL_D",
        "POS_XY_P", "POS_XY_I", "POS_XY_D", "POS_Z_P", "POS_Z_I", "POS_Z_D", "HEADING_P",
        "VEL_XY_P", "VEL_XY_I", "VEL_XY_D", "VEL_Z_P", "VEL_Z_I", "VEL_Z_D",
        "FW_MIN_THROTTLE_DOWN_PITCH_ANGLE", "VTX_POWER_LEVEL", "TPA", "TPA_BREAKPOINT",
        "NAV_FW_CONTROL_SMOOTHNESS", "FW_TPA_TIME_CONSTANT", "FW_LEVEL_TRIM",
        "NAV_WP_MULTI_MISSION_INDEX", "NAV_FW_ALT_CONTROL_RESPONSE"
    ];

    // INAV 导航状态机（inav master navigation_private.h navigationFSMState_t）
    var NAV_STATE_NAME = [
        "NAV_STATE_UNDEFINED",                  // 0
        "NAV_STATE_IDLE",                       // 1
        "NAV_STATE_ALTHOLD_INITIALIZE",         // 2
        "NAV_STATE_ALTHOLD_IN_PROGRESS",        // 3
        "NAV_STATE_POSHOLD_3D_INITIALIZE",      // 4
        "NAV_STATE_POSHOLD_3D_IN_PROGRESS",     // 5
        "NAV_STATE_RTH_INITIALIZE",             // 6
        "NAV_STATE_RTH_CLIMB_TO_SAFE_ALT",      // 7
        "NAV_STATE_RTH_TRACKBACK",              // 8
        "NAV_STATE_RTH_HEAD_HOME",              // 9
        "NAV_STATE_RTH_LOITER_PRIOR_TO_LANDING",// 10
        "NAV_STATE_RTH_LOITER_ABOVE_HOME",      // 11
        "NAV_STATE_RTH_LANDING",                // 12
        "NAV_STATE_RTH_FINISHING",              // 13
        "NAV_STATE_RTH_FINISHED",               // 14
        "NAV_STATE_WAYPOINT_INITIALIZE",        // 15
        "NAV_STATE_WAYPOINT_PRE_ACTION",        // 16
        "NAV_STATE_WAYPOINT_IN_PROGRESS",       // 17
        "NAV_STATE_WAYPOINT_REACHED",           // 18
        "NAV_STATE_WAYPOINT_HOLD_TIME",         // 19
        "NAV_STATE_WAYPOINT_NEXT",              // 20
        "NAV_STATE_WAYPOINT_FINISHED",          // 21
        "NAV_STATE_WAYPOINT_RTH_LAND",          // 22
        "NAV_STATE_EMERGENCY_LANDING_INITIALIZE", // 23
        "NAV_STATE_EMERGENCY_LANDING_IN_PROGRESS", // 24
        "NAV_STATE_EMERGENCY_LANDING_FINISHED", // 25
        "NAV_STATE_LAUNCH_INITIALIZE",          // 26
        "NAV_STATE_LAUNCH_WAIT",                // 27
        "NAV_STATE_LAUNCH_IN_PROGRESS",         // 28
        "NAV_STATE_COURSE_HOLD_INITIALIZE",     // 29
        "NAV_STATE_COURSE_HOLD_IN_PROGRESS",    // 30
        "NAV_STATE_COURSE_HOLD_ADJUSTING",      // 31
        "NAV_STATE_CRUISE_INITIALIZE",          // 32
        "NAV_STATE_CRUISE_IN_PROGRESS",         // 33
        "NAV_STATE_CRUISE_ADJUSTING",           // 34
        "NAV_STATE_FW_LANDING_CLIMB_TO_LOITER", // 35
        "NAV_STATE_FW_LANDING_LOITER",          // 36
        "NAV_STATE_FW_LANDING_APPROACH",        // 37
        "NAV_STATE_FW_LANDING_GLIDE",           // 38
        "NAV_STATE_FW_LANDING_FLARE",           // 39
        "NAV_STATE_FW_LANDING_FINISHED",        // 40
        "NAV_STATE_FW_LANDING_ABORT",           // 41
        "NAV_STATE_MIXERAT_INITIALIZE",         // 42
        "NAV_STATE_MIXERAT_IN_PROGRESS",        // 43
        "NAV_STATE_MIXERAT_ABORT",              // 44
        "NAV_STATE_SEND_TO_INITALIZE",          // 45
        "NAV_STATE_SEND_TO_IN_PROGESS",         // 46
        "NAV_STATE_SEND_TO_FINISHED",           // 47
    ];

    // GPS fix 类型
    var GPS_FIX_TYPE_NAME = [
        "NO_FIX",   // 0
        "2D_FIX",   // 1
        "3D_FIX",   // 2
    ];

    function decodeFlagNames(flags, flags2, names) {
        // flags/flags2 为 uint32；flags2 为高 32 位
        var parts = [];
        function test(low, high, i) {
            var val = i < 32 ? low : high;
            var bit = i < 32 ? i : i - 32;
            return ((val >>> bit) & 1) !== 0;
        }
        for (var i = 0; i < 64; i++) {
            if (names[i] && test(flags, flags2, i)) parts.push(names[i]);
        }
        if (parts.length === 0) return "0";
        return parts.join("|");
    }

    return {
        FLIGHT_MODE_NAME_INAV: FLIGHT_MODE_NAME_INAV,
        FLIGHT_MODE_NAME_INAV_LEGACY: FLIGHT_MODE_NAME_INAV_LEGACY,
        FLIGHT_STATE_NAME_INAV: FLIGHT_STATE_NAME_INAV,
        FAILSAFE_PHASE_NAME: FAILSAFE_PHASE_NAME,
        INFLIGHT_ADJUSTMENT_FUNCTIONS: INFLIGHT_ADJUSTMENT_FUNCTIONS,
        NAV_STATE_NAME: NAV_STATE_NAME,
        GPS_FIX_TYPE_NAME: GPS_FIX_TYPE_NAME,

        flightModeToString: function (flags, flags2, useV8) {
            return decodeFlagNames(flags, flags2, useV8 ? FLIGHT_MODE_NAME_INAV : FLIGHT_MODE_NAME_INAV_LEGACY);
        },

        flightStateToString: function (flags) {
            var parts = [];
            for (var i = 0; i < FLIGHT_STATE_NAME_INAV.length; i++) {
                if (((flags >>> i) & 1) !== 0) parts.push(FLIGHT_STATE_NAME_INAV[i]);
            }
            return parts.length ? parts.join("|") : "0";
        },

        failsafePhaseToString: function (phase) {
            return (phase >= 0 && phase < FAILSAFE_PHASE_NAME.length) ? FAILSAFE_PHASE_NAME[phase] : String(phase);
        },

        navStateToString: function (state) {
            return (state >= 0 && state < NAV_STATE_NAME.length) ? NAV_STATE_NAME[state] : String(state);
        },

        gpsFixTypeToString: function (fix) {
            return (fix >= 0 && fix < GPS_FIX_TYPE_NAME.length) ? GPS_FIX_TYPE_NAME[fix] : String(fix);
        }
    };
    })();

    global.InavNames = InavNames;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));