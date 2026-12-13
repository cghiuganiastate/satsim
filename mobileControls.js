// mobileControls.js — touch flight controls for phones/tablets, plus gamepad
// support for any device (e.g. an Xbox-style controller on desktop).
//
// Touch UI (only rendered on coarse-pointer / touch devices):
//   - Virtual joystick, bottom-left: up/down (+Y/-Y) and side-to-side
//     (+X/-X) translation.
//   - Vertical slider, right edge: forward (+Z) / backward (-Z) translation.
//     It springs back to center (no thrust) when released, matching the way
//     held keys behave on a keyboard.
//   - Gyro attitude: pitch and roll come from the gravity vector (the
//     accelerometer-derived tilt channels, so "which way is down" is always
//     known and drift-free), and yaw is the neutral-relative rotation
//     measured about the vertical axis, so steering-wheel tilts can never
//     leak into it. Tap CAL to capture your holding pose as the neutral.
//     All three axes share a 15° deadzone; roll additionally pulses its
//     thrusters only 25% of the time, making roll feel much weaker than
//     pitch and yaw.
//   - Pause / Stop / Reset / Camera buttons (phones have no Backtick key).
// Gamepad (standard mapping; works alongside or instead of the touch UI):
//   - Left stick: side-to-side + up/down translation (same as the joystick)
//   - Right stick: yaw (X) and pitch (Y); push forward = pitch up
//   - RT / LT: forward / backward translation
//   - LB / RB: roll left / right;  D-pad: translation
//   - Start: pause/resume;  A: stop
// Everything here emits the same legacy command tokens as the keyboard
// bindings (controlBindings.js) and is merged into isKeyActive() in
// simulation.js, so all inputs fire thrusters through the normal fuel path
// and respect thruster disables, fine-control mode, and autopilot merging.
import * as THREE from 'three';
import { CONTROL_COMMANDS } from './controlBindings.js';

// Command tokens for each virtual control, resolved from the central
// bindings so renames stay in sync with the rest of the simulator.
const CMD = {
  forward: CONTROL_COMMANDS.translatePositiveZ,     // 'w'
  backward: CONTROL_COMMANDS.translateNegativeZ,    // 's'
  strafeLeft: CONTROL_COMMANDS.translatePositiveX,  // 'a' (+X = pilot's left)
  strafeRight: CONTROL_COMMANDS.translateNegativeX, // 'd' (-X = pilot's right)
  up: CONTROL_COMMANDS.translatePositiveY,          // 'e'
  down: CONTROL_COMMANDS.translateNegativeY,        // 'q'
  pitchUp: CONTROL_COMMANDS.pitchPositive,          // 'k'
  pitchDown: CONTROL_COMMANDS.pitchNegative,        // 'i'
  yawLeft: CONTROL_COMMANDS.yawPositive,            // 'j'
  yawRight: CONTROL_COMMANDS.yawNegative,           // 'l'
  rollLeft: CONTROL_COMMANDS.rollPositive,          // 'o'
  rollRight: CONTROL_COMMANDS.rollNegative          // 'u'
};

// Deadzones and ranges. Every analog axis must travel past its deadzone
// before any thruster command is held.
const JOYSTICK_DEADZONE = 0.18;        // fraction of joystick travel
const THROTTLE_DEADZONE = 0.12;        // fraction of slider travel around center
const GAMEPAD_STICK_DEADZONE = 0.18;   // 0..1 stick deflection
const GAMEPAD_TRIGGER_DEADZONE = 0.15; // 0..1 trigger pull
const GYRO_DEADZONE_DEG = 15;          // tilt below which any gyro axis fires
const ROLL_DUTY_CYCLE = 0.25;          // roll thrust fires this fraction of each pulse (weak roll)
const ROLL_PULSE_PERIOD_MS = 120;      // roll duty-cycle period

// Radially rescale a joystick vector so movement starts smoothly at the edge
// of the deadzone instead of jumping from zero to the deadzone radius.
function applyRadialDeadzone(x, y, deadzone) {
  const magnitude = Math.hypot(x, y);
  if (magnitude <= deadzone) return { x: 0, y: 0 };
  const rescaled = Math.min(1, (magnitude - deadzone) / (1 - deadzone)) / magnitude;
  return { x: x * rescaled, y: y * rescaled };
}

// Map a signed analog value to one of two opposing command tokens once it
// clears its deadzone.
function addAxisCommand(value, deadzone, negativeCommand, positiveCommand, commands) {
  if (value > deadzone) commands.add(positiveCommand);
  else if (value < -deadzone) commands.add(negativeCommand);
}

function asinDeg(value) {
  return Math.asin(Math.min(1, Math.max(-1, value))) * (180 / Math.PI);
}

// Standard WebGL device-orientation math (same convention three.js used in
// its DeviceOrientationControls): the result orients a camera looking out of
// the device's back, top of the phone up, with screen rotation compensated.
const ZEE = new THREE.Vector3(0, 0, 1);
const SCREEN_FLIP_QUATERNION = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
const DEVICE_EULER_TMP = new THREE.Euler();
const DEVICE_QUAT_TMP = new THREE.Quaternion();
const INVERSE_QUAT_TMP = new THREE.Quaternion();
const NEUTRAL_INV_QUAT_TMP = new THREE.Quaternion();
const DELTA_QUAT_TMP = new THREE.Quaternion();
const AXIS_TMP = new THREE.Vector3();

function deviceOrientationQuaternion(alphaDeg, betaDeg, gammaDeg, screenAngleDeg) {
  const degToRad = Math.PI / 180;
  DEVICE_EULER_TMP.set(
    betaDeg * degToRad,
    alphaDeg * degToRad,
    -gammaDeg * degToRad,
    'YXZ' // 'ZXY' for the device, 'YXZ' for us
  );
  const quaternion = new THREE.Quaternion().setFromEuler(DEVICE_EULER_TMP);
  quaternion.multiply(SCREEN_FLIP_QUATERNION); // camera looks out the back, not the top
  quaternion.multiply(
    DEVICE_QUAT_TMP.setFromAxisAngle(ZEE, -screenAngleDeg * degToRad)
  );
  return quaternion;
}

// Convert a quaternion to its rotation vector (axis * angle). Used for yaw:
// the world-frame component along vertical is the turn-about-gravity angle,
// so steering-wheel tilts (whose axis is horizontal) cannot leak into yaw.
function quaternionToRotationVector(quaternion) {
  let { x, y, z, w } = quaternion;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; } // keep the short arc (angle <= PI)
  const angle = 2 * Math.acos(Math.min(1, Math.max(-1, w)));
  const sinHalf = Math.sqrt(Math.max(0, 1 - w * w));
  if (angle < 1e-6 || sinHalf < 1e-6) return { x: 0, y: 0, z: 0 };
  const scale = angle / sinHalf;
  return { x: x * scale, y: y * scale, z: z * scale };
}

function getScreenAngleDeg() {
  if (window.screen?.orientation && typeof window.screen.orientation.angle === 'number') {
    return window.screen.orientation.angle;
  }
  return typeof window.orientation === 'number' ? window.orientation : 0;
}

function detectTouchDevice() {
  // Optional escape hatch for testing: ?mobileControls=on / ?mobileControls=off
  const override = new URLSearchParams(window.location.search).get('mobileControls');
  if (override === 'on') return true;
  if (override === 'off') return false;
  const coarsePointer = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  const hasTouch = (navigator.maxTouchPoints ?? 0) > 0;
  const compactScreen = Math.min(window.innerWidth, window.innerHeight) <= 820;
  return coarsePointer || (hasTouch && compactScreen);
}

export class MobileControls {
  /**
   * @param {object} [hooks] sim actions the on-screen buttons trigger.
   * @param {Function} [hooks.onPauseToggle] pause/resume (Backtick+P equivalent)
   * @param {Function} [hooks.onStop] stop all motion (Space equivalent)
   * @param {Function} [hooks.onReset] reset simulation (Backtick+R equivalent)
   * @param {Function} [hooks.onCameraCycle] cycle camera modes (C equivalent)
   */
  constructor({ onPauseToggle, onStop, onReset, onCameraCycle } = {}) {
    this.onPauseToggle = onPauseToggle;
    this.onStop = onStop;
    this.onReset = onReset;
    this.onCameraCycle = onCameraCycle;

    // Live input state ------------------------------------------------------
    this.joystick = { x: 0, y: 0 };   // -1..1, deadzone-rescaled
    this.throttle = 0;                // -1 (backward) .. 1 (forward)
    this.gyroTilt = null;             // { pitch, yaw, roll } in degrees
    this.activeCommands = new Set();  // rebuilt every update()

    // Tunables (mirrors of the constants above; adjustable from the console
    // via window.mobileControls if a player wants tighter/looser deadzones).
    this.joystickDeadzone = JOYSTICK_DEADZONE;
    this.throttleDeadzone = THROTTLE_DEADZONE;
    this.gamepadStickDeadzone = GAMEPAD_STICK_DEADZONE;
    this.gamepadTriggerDeadzone = GAMEPAD_TRIGGER_DEADZONE;
    this.gyroDeadzoneDeg = GYRO_DEADZONE_DEG;
    this.rollDutyCycle = ROLL_DUTY_CYCLE;
    this.rollPulsePeriodMs = ROLL_PULSE_PERIOD_MS;

    // UI / device state -----------------------------------------------------
    this.isTouchUI = detectTouchDevice();
    this.paused = true;
    this.gyroEnabled = false;
    this.gyroNeutralPose = null;      // { pitch, roll } captured at Calibrate
    this.gyroNeutralQuaternion = null; // orientation at Calibrate, for yaw
    this.captureGyroNeutral = false;
    this.gyroSeenEvent = false;
    this.lastGravityUp = null;        // { x, y, z } screen-frame gravity, for debug
    this.lastScreenAngle = 0;
    this.debugVisible = false;
    this.activeGamepadIndex = null;

    // Diagnostics: count sensor events from page load, regardless of whether
    // the gyro toggle is on, so the debug panel can tell "the browser/OS is
    // blocking the sensors" apart from "the gyro was never enabled".
    this.diag = {
      orientationCount: 0,
      absoluteCount: 0,
      motionCount: 0,
      lastOrientation: null,
      lastOrientationAt: 0,
      lastMotion: null,
      lastMotionAt: 0,
      startedAt: performance.now(),
      preferAbsolute: false // deviceorientationabsolute beats the relative stream
    };
    this.onDiagOrientationRelative = (event) => this.#recordOrientation(event, 'relative');
    this.onDiagOrientationAbsolute = (event) => this.#recordOrientation(event, 'absolute');
    this.onDiagMotion = (event) => this.#recordMotion(event);
    window.addEventListener('deviceorientation', this.onDiagOrientationRelative);
    window.addEventListener('deviceorientationabsolute', this.onDiagOrientationAbsolute);
    window.addEventListener('devicemotion', this.onDiagMotion);

    if (this.isTouchUI) this.#setupTouchUI();
    this.#setupGamepadHotplug();

    window.addEventListener('blur', () => this.releaseAll());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.releaseAll();
    });
  }

  /** Command tokens currently held by the touch UI / gamepad. Read-only. */
  getActiveCommands() {
    return this.activeCommands;
  }

  /** Called once per animation frame; recomputes held commands from inputs. */
  update() {
    const commands = this.activeCommands;
    commands.clear();

    // Virtual joystick: push up = +Y translate, push right = -X translate.
    addAxisCommand(this.joystick.y, this.joystickDeadzone, CMD.up, CMD.down, commands);
    addAxisCommand(this.joystick.x, this.joystickDeadzone, CMD.strafeLeft, CMD.strafeRight, commands);

    // Forward/backward slider.
    addAxisCommand(this.throttle, this.throttleDeadzone, CMD.backward, CMD.forward, commands);

    this.#applyGamepad(commands);
    this.#applyGyro(commands);
    this.#refreshGyroStatus();
    this.#refreshDebug();
  }

  /** Lets the simulation mirror its pause state into the pause button label. */
  setPaused(paused) {
    if (this.paused === paused) return;
    this.paused = paused;
    const button = document.getElementById('mobile-pause-button');
    if (button) button.textContent = paused ? 'Resume' : 'Pause';
  }

  /** Release every held input (window blur, tab hide, pointer cancels). */
  releaseAll() {
    this.joystick.x = 0;
    this.joystick.y = 0;
    this.throttle = 0;
    this.activeCommands.clear();
    this.joystickPointerId = null;
    this.throttlePointerId = null;
    this.#resetJoystickKnob();
    this.#resetThrottleThumb();
  }

  // Gyro --------------------------------------------------------------------

  /** Toggle gyro attitude control. Must be called from a user gesture
   *  handler so iOS's motion-sensor permission prompt can appear. */
  async toggleGyro() {
    if (this.gyroEnabled) {
      this.#stopGyro();
      return this.gyroEnabled;
    }
    const permission = await this.#requestGyroPermission();
    if (!permission.granted) {
      this.#setGyroButton('Gyro: N/A', true);
      this.#showGyroStatus(permission.reason === 'denied'
        ? 'Gyro permission denied'
        : 'No gyroscope on this device');
      return this.gyroEnabled;
    }
    this.gyroEnabled = true;
    this.gyroSeenEvent = false;
    this.gyroTilt = null;
    this.captureGyroNeutral = true; // first event becomes the neutral pose
    this.#setGyroButton('Gyro: On');
    this.#showGyroStatus('Hold phone level, then tap Calibrate');
    this.#clearGyroNoticeTimer();
    this.gyroNoticeTimer = window.setTimeout(() => {
      if (this.gyroEnabled && !this.gyroSeenEvent) {
        this.#showGyroStatus('No gyro events — opened Debug with details');
        // Surface the reason automatically; nobody should have to guess.
        if (!this.debugVisible) this.toggleDebug();
      }
    }, 2500);
    return this.gyroEnabled;
  }

  /** Re-capture the neutral pose so the current holding position reads zero. */
  calibrateGyro() {
    if (!this.gyroEnabled) return;
    this.captureGyroNeutral = true;
    this.gyroTilt = null;
    this.#showGyroStatus('Recentered');
  }

  async #requestGyroPermission() {
    const DeviceOrientation = window.DeviceOrientationEvent;
    if (!DeviceOrientation) return { granted: false, reason: 'unavailable' };
    // iOS 13+ gates motion sensors behind an explicit prompt that must run
    // inside the button's user gesture.
    if (typeof DeviceOrientation.requestPermission === 'function') {
      try {
        const state = await DeviceOrientation.requestPermission();
        return { granted: state === 'granted', reason: 'denied' };
      } catch (error) {
        console.warn('DeviceOrientation permission request failed:', error);
        return { granted: false, reason: 'denied' };
      }
    }
    return { granted: true };
  }

  #stopGyro() {
    this.gyroEnabled = false;
    this.gyroTilt = null;
    this.gyroNeutralPose = null;
    this.gyroNeutralQuaternion = null;
    this.#clearGyroNoticeTimer();
    this.#setGyroButton('Gyro: Off');
    this.#showGyroStatus(null);
  }

  #clearGyroNoticeTimer() {
    if (this.gyroNoticeTimer) {
      window.clearTimeout(this.gyroNoticeTimer);
      this.gyroNoticeTimer = null;
    }
  }

  // Fires for every deviceorientation / deviceorientationabsolute event from
  // page load, whether or not the gyro toggle is on, so the debug panel can
  // distinguish "browser/OS blocks the sensors" from "gyro not enabled".
  #recordOrientation(event, type) {
    const diag = this.diag;
    if (type === 'absolute') {
      diag.absoluteCount += 1;
      diag.preferAbsolute = true; // compass-corrected stream wins when present
    } else {
      diag.orientationCount += 1;
    }
    diag.lastOrientationAt = performance.now();
    diag.lastOrientation = {
      alpha: event.alpha,
      beta: event.beta,
      gamma: event.gamma,
      absolute: event.absolute,
      interval: event.interval,
      type
    };
    if (!this.gyroEnabled) return;
    if (type === 'relative' && diag.preferAbsolute) return;
    this.#processOrientation(event);
  }

  #recordMotion(event) {
    const diag = this.diag;
    diag.motionCount += 1;
    diag.lastMotionAt = performance.now();
    diag.lastMotion = {
      alpha: event.rotationRate?.alpha ?? null,
      beta: event.rotationRate?.beta ?? null,
      gamma: event.rotationRate?.gamma ?? null,
      interval: event.interval
    };
  }

  #processOrientation(event) {
    if (event.alpha === null && event.beta === null && event.gamma === null) return;
    this.gyroSeenEvent = true;
    this.lastScreenAngle = getScreenAngleDeg();
    const quaternion = deviceOrientationQuaternion(
      event.alpha ?? 0,
      event.beta ?? 0,
      event.gamma ?? 0,
      this.lastScreenAngle
    );

    // "Which way is down" (the accelerometer's job): the world up vector
    // expressed in the device's screen frame. The browser fuses this into
    // the orientation's tilt channels, so it is drift-free and completely
    // independent of the compass heading. One axis each means tilting the
    // phone at an angle never mixes roll into pitch or vice versa.
    const up = AXIS_TMP.set(0, 1, 0).applyQuaternion(
      INVERSE_QUAT_TMP.copy(quaternion).invert()
    );
    this.lastGravityUp = { x: up.x, y: up.y, z: up.z };
    // +pitch = top edge tipped away from you (commands pitch up, see #applyGyro)
    const pitch = asinDeg(up.z);
    // +roll = right edge dipped down (steering wheel turned right)
    const roll = asinDeg(-up.x);

    if (this.captureGyroNeutral || !this.gyroNeutralPose) {
      this.gyroNeutralPose = { pitch, roll };
      this.gyroNeutralQuaternion = quaternion.clone();
      this.captureGyroNeutral = false;
      this.gyroTilt = { pitch: 0, yaw: 0, roll: 0 };
      return;
    }

    // Yaw is the only axis gravity cannot see: project the neutral-relative
    // rotation onto the vertical axis. Measuring about gravity (instead of
    // the facing heading) means a steering-wheel tilt — whose rotation axis
    // is horizontal — contributes nothing to yaw no matter how you recline.
    const delta = DELTA_QUAT_TMP.copy(quaternion).multiply(
      NEUTRAL_INV_QUAT_TMP.copy(this.gyroNeutralQuaternion).invert()
    );
    const yaw = quaternionToRotationVector(delta).y * (180 / Math.PI); // + = turned left

    this.gyroTilt = {
      pitch: pitch - this.gyroNeutralPose.pitch,
      yaw,
      roll: roll - this.gyroNeutralPose.roll
    };
  }

  #applyGyro(commands) {
    if (!this.gyroEnabled || !this.gyroTilt) return;
    const tilt = this.gyroTilt;

    // Flight-stick feel, driven by the gravity vector and the vertical-axis
    // turn angle:
    //   tilt top edge away = pitch up
    //   twist left         = yaw left
    //   steer wheel right (right edge dips) = roll right
    // Pitch and yaw fire continuously once past their deadzone; roll is
    // deliberately weak (see below). The gyro is authoritative for attitude
    // axes: inside a deadzone it releases both opposing commands, and past
    // it, it overrides whatever a gamepad stick was holding for that axis.
    const applyTilt = (degrees, negativeCommand, positiveCommand) => {
      if (degrees > this.gyroDeadzoneDeg) {
        commands.delete(negativeCommand);
        commands.add(positiveCommand);
      } else if (degrees < -this.gyroDeadzoneDeg) {
        commands.delete(positiveCommand);
        commands.add(negativeCommand);
      } else {
        commands.delete(negativeCommand);
        commands.delete(positiveCommand);
      }
    };
    applyTilt(tilt.pitch, CMD.pitchDown, CMD.pitchUp);
    applyTilt(tilt.yaw, CMD.yawRight, CMD.yawLeft);

    // Roll is deliberately weak: the command only pulses for a fraction of
    // each cycle (duty cycling), so the average roll torque is a small
    // fraction of what pitch and yaw apply.
    const roll = tilt.roll;
    const opposite = roll > 0 ? CMD.rollLeft : CMD.rollRight;
    const command = roll > 0 ? CMD.rollRight : CMD.rollLeft;
    const cyclePosition = (performance.now() % this.rollPulsePeriodMs) / this.rollPulsePeriodMs;
    const firing = Math.abs(roll) > this.gyroDeadzoneDeg
      && cyclePosition < this.rollDutyCycle;
    commands.delete(opposite);
    if (firing) commands.add(command);
    else commands.delete(command);
  }

  #refreshGyroStatus() {
    if (!this.gyroEnabled || !this.gyroTilt) return;
    const now = performance.now();
    if (now - (this.lastGyroStatusAt ?? 0) < 100) return; // 10 Hz is plenty for DOM text
    this.lastGyroStatusAt = now;
    const tilt = this.gyroTilt;
    const format = (value) => `${value >= 0 ? '+' : ''}${value.toFixed(1)}°`;
    this.#showGyroStatus(`P ${format(tilt.pitch)}  Y ${format(tilt.yaw)}  R ${format(tilt.roll)}`);
  }

  #setGyroButton(text, disabled = false) {
    const button = document.getElementById('mobile-gyro-toggle');
    if (!button) return;
    button.textContent = text;
    button.disabled = disabled;
  }

  #showGyroStatus(text) {
    const status = document.getElementById('mobile-gyro-status');
    if (!status) return;
    if (text) {
      status.textContent = text;
      status.hidden = false;
    } else {
      status.hidden = true;
    }
  }

  // Debug panel ---------------------------------------------------------------

  toggleDebug() {
    this.debugVisible = !this.debugVisible;
    const panel = document.getElementById('mobile-debug-panel');
    if (panel) panel.hidden = !this.debugVisible;
    const button = document.getElementById('mobile-debug-button');
    if (button) button.textContent = this.debugVisible ? 'Debug: On' : 'Debug';
    if (this.debugVisible) this.#refreshDebug(true);
  }

  #refreshDebug(force = false) {
    if (!this.debugVisible) return;
    const now = performance.now();
    if (!force && now - (this.lastDebugAt ?? 0) < 250) return; // 4 Hz is plenty
    this.lastDebugAt = now;
    const text = document.getElementById('mobile-debug-text');
    if (text) text.textContent = this.getDebugText();
  }

  /** Everything needed to diagnose "the gyro/joystick does nothing", as
   *  plain text. Also callable from the console on desktop:
   *  copy(window.mobileControls.getDebugText()). */
  getDebugText() {
    const diag = this.diag;
    const lines = [];
    const ago = (at) => (at ? `${Math.round(performance.now() - at)}ms ago` : 'never');
    const angle = (value) => (value === null || value === undefined ? 'null' : Number(value).toFixed(1));

    lines.push('SatSim control debug');
    lines.push(`page: ${window.location.href}`);
    lines.push(`secure context: ${window.isSecureContext} (sensors are blocked on insecure origins by Chrome-based browsers; Firefox allows them more often)`);
    lines.push(`browser: ${navigator.userAgent}`);

    const Orientation = window.DeviceOrientationEvent;
    lines.push(`DeviceOrientationEvent: ${typeof Orientation}` +
      (Orientation && typeof Orientation.requestPermission === 'function' ? ' (needs permission request)' : ''));
    const policy = document.featurePolicy ?? document.permissionsPolicy;
    if (policy && typeof policy.allowsFeature === 'function') {
      lines.push(`feature policy allow: gyroscope=${policy.allowsFeature('gyroscope')} accelerometer=${policy.allowsFeature('accelerometer')} magnetometer=${policy.allowsFeature('magnetometer')}`);
    }

    const seconds = ((performance.now() - diag.startedAt) / 1000).toFixed(0);
    lines.push(`sensor events in the last ${seconds}s since page load:`);
    lines.push(`  deviceorientation: ${diag.orientationCount} (last ${ago(diag.lastOrientationAt)})`);
    lines.push(`  deviceorientationabsolute: ${diag.absoluteCount}${diag.preferAbsolute ? ' — used for control' : ''}`);
    lines.push(`  devicemotion: ${diag.motionCount} (last ${ago(diag.lastMotionAt)})`);
    const last = diag.lastOrientation;
    if (last) {
      lines.push(`  last orientation: alpha=${angle(last.alpha)} beta=${angle(last.beta)} gamma=${angle(last.gamma)} absolute=${last.absolute} type=${last.type} dt=${last.interval ?? '?'}ms`);
    }
    const motion = diag.lastMotion;
    if (motion) {
      lines.push(`  last motion rate: a=${angle(motion.alpha)} b=${angle(motion.beta)} g=${angle(motion.gamma)} dt=${motion.interval ?? '?'}ms`);
    }

    if (diag.orientationCount + diag.absoluteCount + diag.motionCount === 0) {
      lines.push('NO SENSOR EVENTS AT ALL. Usual causes:');
      lines.push('  - Chrome-based browser on an insecure origin (http LAN address) — use the HTTPS server');
      lines.push('  - Firefox: check about:config device.sensors.enabled = true, and that Android Settings > Apps > Firefox has motion/sensors allowed');
      lines.push('  - iOS: sensors stay silent until the Gyro button grants permission');
      lines.push('  - Desktop without sensors, or a browser window that is not focused');
    } else if (!this.gyroEnabled) {
      lines.push('sensors are alive — tap Gyro to enable attitude control');
    }

    lines.push(`gyro: enabled=${this.gyroEnabled} neutral=${this.gyroNeutralPose ? 'captured' : (this.captureGyroNeutral ? 'pending first event' : 'no')}`);
    const tilt = this.gyroTilt;
    lines.push(`tilt: P ${tilt ? tilt.pitch.toFixed(1) : '--'}° Y ${tilt ? tilt.yaw.toFixed(1) : '--'}° R ${tilt ? tilt.roll.toFixed(1) : '--'}° (deadzone ${this.gyroDeadzoneDeg}°, roll duty ${Math.round(this.rollDutyCycle * 100)}%)`);
    const gravity = this.lastGravityUp;
    lines.push(`gravity up (screen frame): ${gravity ? `x=${gravity.x.toFixed(2)} y=${gravity.y.toFixed(2)} z=${gravity.z.toFixed(2)}` : '--'} | screen angle: ${this.lastScreenAngle}°`);
    lines.push(`held commands: ${[...this.activeCommands].sort().join(' ') || '(none)'}`);
    lines.push(`joystick: x=${this.joystick.x.toFixed(2)} y=${this.joystick.y.toFixed(2)} | throttle: ${this.throttle.toFixed(2)}`);
    const pad = this.#getGamepad();
    lines.push(`gamepad: ${pad ? `${pad.id} axes=[${(pad.axes ?? []).map(value => Math.round(value * 100) / 100).join(', ')}]` : 'none'}`);
    return lines.join('\n');
  }

  // Touch UI ----------------------------------------------------------------

  #setupTouchUI() {
    const container = document.getElementById('mobile-controls');
    if (!container) return;
    container.hidden = false;

    this.#setupJoystick();
    this.#setupThrottle();

    const wireButton = (id, handler) => {
      document.getElementById(id)?.addEventListener('click', (event) => {
        event.currentTarget.blur();
        handler();
      });
    };
    wireButton('mobile-gyro-toggle', () => this.toggleGyro());
    wireButton('mobile-gyro-calibrate', () => this.calibrateGyro());
    wireButton('mobile-pause-button', () => this.onPauseToggle?.());
    wireButton('mobile-stop-button', () => this.onStop?.());
    wireButton('mobile-reset-button', () => this.onReset?.());
    wireButton('mobile-camera-button', () => this.onCameraCycle?.());
    wireButton('mobile-debug-button', () => this.toggleDebug());
    wireButton('mobile-debug-close', () => this.toggleDebug());
    this.setPaused(this.paused);
  }

  #setupJoystick() {
    const base = document.getElementById('mobile-joystick');
    const knob = document.getElementById('mobile-joystick-knob');
    if (!base || !knob) return;
    this.joystickKnob = knob;
    this.joystickPointerId = null;

    const applyPointer = (event) => {
      const rect = base.getBoundingClientRect();
      const range = rect.width / 2;
      if (range <= 0) return;
      const rawX = (event.clientX - (rect.left + range)) / range;
      const rawY = (event.clientY - (rect.top + rect.height / 2)) / range;
      // Clamp the knob to the base circle, then report a deadzone-rescaled
      // vector as the actual input.
      const clampedMagnitude = Math.min(1, Math.hypot(rawX, rawY));
      const angle = Math.atan2(rawY, rawX);
      const clampedX = Math.cos(angle) * clampedMagnitude;
      const clampedY = Math.sin(angle) * clampedMagnitude;
      const { x, y } = applyRadialDeadzone(clampedX, clampedY, this.joystickDeadzone);
      this.joystick.x = x;
      this.joystick.y = y;
      // 0.56 keeps the knob's edge inside the base at full deflection
      // (knob is 44% of the base diameter).
      knob.style.transform =
        `translate(-50%, -50%) translate(${clampedX * range * 0.56}px, ${clampedY * range * 0.56}px)`;
    };

    base.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.joystickPointerId = event.pointerId;
      base.setPointerCapture(event.pointerId);
      applyPointer(event);
    });
    base.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this.joystickPointerId) return;
      applyPointer(event);
    });
    const release = (event) => {
      if (event.pointerId !== this.joystickPointerId) return;
      this.joystickPointerId = null;
      this.joystick.x = 0;
      this.joystick.y = 0;
      this.#resetJoystickKnob();
    };
    base.addEventListener('pointerup', release);
    base.addEventListener('pointercancel', release);
  }

  #resetJoystickKnob() {
    if (this.joystickKnob) this.joystickKnob.style.transform = 'translate(-50%, -50%)';
  }

  #setupThrottle() {
    const track = document.getElementById('mobile-throttle');
    const thumb = document.getElementById('mobile-throttle-thumb');
    if (!track || !thumb) return;
    this.throttleThumb = thumb;
    this.throttlePointerId = null;

    const applyPointer = (event) => {
      const rect = track.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = 1 - (event.clientY - rect.top) / rect.height; // top = +1 (forward)
      this.throttle = Math.min(1, Math.max(-1, ratio * 2 - 1));
      const thumbRange = rect.height - thumb.offsetHeight;
      thumb.style.top = `${(1 - (this.throttle + 1) / 2) * thumbRange}px`;
    };

    track.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.throttlePointerId = event.pointerId;
      track.setPointerCapture(event.pointerId);
      // No easing while dragging; the CSS transition is only for the
      // spring-back to center on release.
      thumb.style.transition = 'none';
      applyPointer(event);
    });
    track.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this.throttlePointerId) return;
      applyPointer(event);
    });
    const release = (event) => {
      if (event.pointerId !== this.throttlePointerId) return;
      this.throttlePointerId = null;
      this.throttle = 0; // spring back: no thrust when released
      thumb.style.transition = '';
      this.#resetThrottleThumb();
    };
    track.addEventListener('pointerup', release);
    track.addEventListener('pointercancel', release);
  }

  #resetThrottleThumb() {
    if (!this.throttleThumb) return;
    const track = document.getElementById('mobile-throttle');
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const thumbRange = rect.height - this.throttleThumb.offsetHeight;
    this.throttleThumb.style.top = `${thumbRange / 2}px`;
  }

  // Gamepad -----------------------------------------------------------------

  #setupGamepadHotplug() {
    window.addEventListener('gamepadconnected', (event) => {
      this.activeGamepadIndex = event.gamepad.index;
      this.#showGamepadToast(`Gamepad connected: ${event.gamepad.id}`);
    });
    window.addEventListener('gamepaddisconnected', (event) => {
      if (event.gamepad.index !== this.activeGamepadIndex) return;
      this.activeGamepadIndex = null;
      this.#showGamepadToast('Gamepad disconnected');
    });
  }

  #getGamepad() {
    if (!navigator.getGamepads) return null;
    const pads = navigator.getGamepads();
    if (this.activeGamepadIndex !== null) {
      const pad = pads[this.activeGamepadIndex];
      if (pad && pad.connected) return pad;
      this.activeGamepadIndex = null;
    }
    // Fall back to the first connected pad (covers browsers that only expose
    // a pad after its first button press).
    for (const pad of pads) {
      if (pad && pad.connected) {
        this.activeGamepadIndex = pad.index;
        return pad;
      }
    }
    return null;
  }

  // Standard-gamepad mapping (what Xbox-style pads report in browsers):
  // axes: 0/1 left stick, 2/3 right stick; buttons: 4 LB, 5 RB, 6 LT, 7 RT,
  // 12-15 D-pad, 0 A, 9 Start.
  #applyGamepad(commands) {
    const pad = this.#getGamepad();
    if (!pad) return;
    const dz = this.gamepadStickDeadzone;
    const axes = pad.axes ?? [];

    // Left stick mirrors the on-screen joystick.
    addAxisCommand(axes[0] ?? 0, dz, CMD.strafeLeft, CMD.strafeRight, commands);
    addAxisCommand(-(axes[1] ?? 0), dz, CMD.down, CMD.up, commands);

    // Right stick: yaw on X, pitch on Y (push forward = pitch up, matching
    // the reversed gyro pitch).
    addAxisCommand(axes[2] ?? 0, dz, CMD.yawLeft, CMD.yawRight, commands);
    addAxisCommand(axes[3] ?? 0, dz, CMD.pitchUp, CMD.pitchDown, commands);

    const buttons = pad.buttons ?? [];
    const pressed = (index) => Boolean(buttons[index]?.pressed);
    const trigger = (index) => buttons[index]?.value ?? 0;

    // Triggers drive forward/backward translation.
    if (trigger(7) > this.gamepadTriggerDeadzone) commands.add(CMD.forward);
    if (trigger(6) > this.gamepadTriggerDeadzone) commands.add(CMD.backward);

    // Bumpers roll the spacecraft; the D-pad mirrors the joystick.
    if (pressed(4)) commands.add(CMD.rollLeft);
    if (pressed(5)) commands.add(CMD.rollRight);
    if (pressed(12)) commands.add(CMD.up);
    if (pressed(13)) commands.add(CMD.down);
    if (pressed(14)) commands.add(CMD.strafeLeft);
    if (pressed(15)) commands.add(CMD.strafeRight);

    // Couch-friendly extras: Start pauses, A stops all motion. Deliberate
    // edge-triggering so holding the button fires once, not every frame.
    // The rest of the keyboard shortcuts stay keyboard-only on purpose (no
    // accidental simulation resets from a stray face button).
    if (pressed(9) && !this.startButtonWasPressed) this.onPauseToggle?.();
    if (pressed(0) && !this.aButtonWasPressed) this.onStop?.();
    this.startButtonWasPressed = pressed(9);
    this.aButtonWasPressed = pressed(0);
  }

  #showGamepadToast(text) {
    const toast = document.getElementById('mobile-gamepad-toast');
    if (!toast) {
      console.info(text);
      return;
    }
    toast.textContent = text;
    toast.hidden = false;
    this.#clearGamepadToastTimer();
    this.gamepadToastTimer = window.setTimeout(() => {
      toast.hidden = true;
      this.gamepadToastTimer = null;
    }, 4000);
  }

  #clearGamepadToastTimer() {
    if (this.gamepadToastTimer) {
      window.clearTimeout(this.gamepadToastTimer);
      this.gamepadToastTimer = null;
    }
  }
}
