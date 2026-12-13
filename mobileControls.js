// mobileControls.js — touch flight controls for phones/tablets, plus gamepad
// support for any device (e.g. an Xbox-style controller on desktop).
//
// Touch UI (only rendered on coarse-pointer / touch devices):
//   - Translation stick, bottom-left: side-to-side (+X/-X) and up/down
//     (+Y/-Y) translation.
//   - Attitude stick, bottom-right: up/down = pitch (push forward = pitch
//     down, flight stick), left/right = yaw (inverted: push right = yaw
//     left).
//   - Roll slider, top-left: drag right = roll left, drag left = roll right
//     (inverted).
//   - Forward/backward slider, right edge: push up = forward (+Z), pull
//     down = backward (-Z). Springs back to center (no thrust) on release.
//   - Buttons, top-center, one row: camera cycle, pause/resume, stop, reset.
//
// Parabolic actuation: every analog input ramps with a duty cycle. After
// the deadzone the input magnitude is normalized to 0..1, squared, and used
// as the fraction of each pulse period that the thrusters fire. Small
// nudges therefore pulse the thrusters briefly (proportionally smaller
// thrust) and only a full-arm input holds them continuously.
//
// Gamepad (standard mapping; works alongside or instead of the touch UI):
//   - Left stick: translation; right stick: yaw + pitch (same directions
//     and same parabolic ramp as the attitude stick)
//   - RT / LT: forward / backward; LB / RB: roll; D-pad: translation
//   - Start: pause/resume; A: stop
// Everything here emits the same legacy command tokens as the keyboard
// bindings (controlBindings.js) and is merged into isKeyActive() in
// simulation.js, so all inputs fire thrusters through the normal fuel path
// and respect thruster disables, fine-control mode, and autopilot merging.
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

// Deadzones and periods. Every analog axis must travel past its deadzone
// before any thruster command is held.
const JOYSTICK_DEADZONE = 0.18;        // fraction of translation-stick travel
const ATTITUDE_DEADZONE = 0.18;        // fraction of attitude-stick travel
const THROTTLE_DEADZONE = 0.12;        // fraction of slider travel around center
const ROLL_SLIDER_DEADZONE = 0.12;     // fraction of roll-slider travel
const GAMEPAD_STICK_DEADZONE = 0.18;   // 0..1 stick deflection
const GAMEPAD_TRIGGER_DEADZONE = 0.15; // 0..1 trigger pull
const PULSE_PERIOD_MS = 120;           // parabolic duty-cycle period

// Radially rescale a stick vector so movement starts smoothly at the edge
// of the deadzone instead of jumping from zero to the deadzone radius.
function applyRadialDeadzone(x, y, deadzone) {
  const magnitude = Math.hypot(x, y);
  if (magnitude <= deadzone) return { x: 0, y: 0 };
  const rescaled = Math.min(1, (magnitude - deadzone) / (1 - deadzone)) / magnitude;
  return { x: x * rescaled, y: y * rescaled };
}

// Signed axis -> thruster commands, ramped by the parabolic duty cycle.
// Past the deadzone, |value| is normalized to 0..1, squared, and used as
// the fraction of the pulse period the command fires — small inputs are
// proportionally smaller.
function pulseAxis(value, deadzone, negativeCommand, positiveCommand, commands) {
  const magnitude = Math.abs(value);
  if (magnitude <= deadzone) {
    commands.delete(negativeCommand);
    commands.delete(positiveCommand);
    return;
  }
  const rescaled = Math.min(1, (magnitude - deadzone) / (1 - deadzone));
  const duty = rescaled * rescaled;
  const phase = (performance.now() % PULSE_PERIOD_MS) / PULSE_PERIOD_MS;
  const command = value > 0 ? positiveCommand : negativeCommand;
  commands.delete(value > 0 ? negativeCommand : positiveCommand);
  if (phase < duty) commands.add(command);
  else commands.delete(command);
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

    // Live input state: each analog axis is -1..1 after deadzone rescaling.
    this.joystick = { x: 0, y: 0 };   // translation stick
    this.attitude = { x: 0, y: 0 };   // pitch/yaw stick
    this.throttle = 0;                // -1 backward .. +1 forward
    this.rollTrim = 0;                // -1 roll left .. +1 roll right
    this.activeCommands = new Set();  // rebuilt every update()

    // Tunables (console-adjustable via window.mobileControls).
    this.joystickDeadzone = JOYSTICK_DEADZONE;
    this.attitudeDeadzone = ATTITUDE_DEADZONE;
    this.throttleDeadzone = THROTTLE_DEADZONE;
    this.rollSliderDeadzone = ROLL_SLIDER_DEADZONE;
    this.gamepadStickDeadzone = GAMEPAD_STICK_DEADZONE;
    this.gamepadTriggerDeadzone = GAMEPAD_TRIGGER_DEADZONE;
    this.pulsePeriodMs = PULSE_PERIOD_MS;

    // UI / device state -----------------------------------------------------
    this.isTouchUI = detectTouchDevice();
    this.paused = true;
    this.activeGamepadIndex = null;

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

    // Translation stick: push up = +Y translate, push right = -X translate.
    pulseAxis(this.joystick.y, this.joystickDeadzone, CMD.up, CMD.down, commands);
    pulseAxis(this.joystick.x, this.joystickDeadzone, CMD.strafeLeft, CMD.strafeRight, commands);

    // Attitude stick: push up = pitch down (flight stick), push right =
    // yaw left (inverted).
    pulseAxis(this.attitude.y, this.attitudeDeadzone, CMD.pitchDown, CMD.pitchUp, commands);
    pulseAxis(this.attitude.x, this.attitudeDeadzone, CMD.yawLeft, CMD.yawRight, commands);

    // Sliders: forward (+Z), roll (drag right = roll left, inverted).
    pulseAxis(this.throttle, this.throttleDeadzone, CMD.backward, CMD.forward, commands);
    pulseAxis(this.rollTrim, this.rollSliderDeadzone, CMD.rollRight, CMD.rollLeft, commands);

    this.#applyGamepad(commands);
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
    this.attitude.x = 0;
    this.attitude.y = 0;
    this.throttle = 0;
    this.rollTrim = 0;
    this.activeCommands.clear();
    this.joystickPointerId = null;
    this.attitudePointerId = null;
    this.throttlePointerId = null;
    this.rollPointerId = null;
    this.#resetKnob(this.joystickKnob);
    this.#resetKnob(this.attitudeKnob);
    this.#resetThrottleThumb();
    this.#resetRollThumb();
  }

  // Touch UI ----------------------------------------------------------------

  #setupTouchUI() {
    const container = document.getElementById('mobile-controls');
    if (!container) return;
    container.hidden = false;

    this.#setupStick('mobile-joystick', 'mobile-joystick-knob',
      this.joystick, this.joystickDeadzone, 'joystickPointerId', 'joystickKnob');
    this.#setupStick('mobile-attitude-stick', 'mobile-attitude-knob',
      this.attitude, this.attitudeDeadzone, 'attitudePointerId', 'attitudeKnob');
    this.#setupVerticalSlider('mobile-throttle', 'mobile-throttle-thumb',
      'throttle', this.throttleDeadzone, 'throttlePointerId', 'throttleThumb');
    this.#setupHorizontalSlider('mobile-roll-slider', 'mobile-roll-thumb',
      'rollTrim', this.rollSliderDeadzone, 'rollPointerId', 'rollThumb');

    const wireButton = (id, handler) => {
      document.getElementById(id)?.addEventListener('click', (event) => {
        event.currentTarget.blur();
        handler();
      });
    };
    wireButton('mobile-pause-button', () => this.onPauseToggle?.());
    wireButton('mobile-stop-button', () => this.onStop?.());
    wireButton('mobile-reset-button', () => this.onReset?.());
    wireButton('mobile-camera-button', () => this.onCameraCycle?.());
    this.setPaused(this.paused);
  }

  /** Shared wiring for a virtual stick: pointer events -> radial deadzone ->
   *  knob visual -> state vector. */
  #setupStick(baseId, knobId, state, deadzone, pointerKey, knobKey) {
    const base = document.getElementById(baseId);
    const knob = document.getElementById(knobId);
    if (!base || !knob) return;
    this[knobKey] = knob;
    this[pointerKey] = null;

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
      const { x, y } = applyRadialDeadzone(clampedX, clampedY, deadzone);
      state.x = x;
      state.y = y;
      knob.style.transform =
        `translate(-50%, -50%) translate(${clampedX * range * 0.56}px, ${clampedY * range * 0.56}px)`;
    };

    base.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this[pointerKey] = event.pointerId;
      base.setPointerCapture(event.pointerId);
      applyPointer(event);
    });
    base.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this[pointerKey]) return;
      applyPointer(event);
    });
    const release = (event) => {
      if (event.pointerId !== this[pointerKey]) return;
      this[pointerKey] = null;
      state.x = 0;
      state.y = 0;
      this.#resetKnob(knob);
    };
    base.addEventListener('pointerup', release);
    base.addEventListener('pointercancel', release);
  }

  #resetKnob(knob) {
    if (knob) knob.style.transform = 'translate(-50%, -50%)';
  }

  /** Vertical slider (right edge): top = +1, bottom = -1, springs to center. */
  #setupVerticalSlider(trackId, thumbId, valueKey, deadzone, pointerKey, thumbKey) {
    const track = document.getElementById(trackId);
    const thumb = document.getElementById(thumbId);
    if (!track || !thumb) return;
    this[thumbKey] = thumb;
    this[pointerKey] = null;

    const applyPointer = (event) => {
      const rect = track.getBoundingClientRect();
      if (rect.height <= 0) return;
      const value = 1 - (2 * (event.clientY - rect.top)) / rect.height; // top = +1
      this[valueKey] = Math.min(1, Math.max(-1, value));
      const travel = rect.height - thumb.offsetHeight;
      thumb.style.top = `${(1 - (this[valueKey] + 1) / 2) * travel}px`;
    };

    track.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this[pointerKey] = event.pointerId;
      track.setPointerCapture(event.pointerId);
      // No easing while dragging; the CSS transition is only for the
      // spring-back to center on release.
      thumb.style.transition = 'none';
      applyPointer(event);
    });
    track.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this[pointerKey]) return;
      applyPointer(event);
    });
    const release = (event) => {
      if (event.pointerId !== this[pointerKey]) return;
      this[pointerKey] = null;
      this[valueKey] = 0; // spring back: no thrust when released
      thumb.style.transition = '';
      this.#resetThrottleThumb();
    };
    track.addEventListener('pointerup', release);
    track.addEventListener('pointercancel', release);
  }

  /** Horizontal slider (top-left): right = +1, left = -1, springs to center. */
  #setupHorizontalSlider(trackId, thumbId, valueKey, deadzone, pointerKey, thumbKey) {
    const track = document.getElementById(trackId);
    const thumb = document.getElementById(thumbId);
    if (!track || !thumb) return;
    this[thumbKey] = thumb;
    this[pointerKey] = null;

    const applyPointer = (event) => {
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const value = (2 * (event.clientX - rect.left)) / rect.width - 1; // right = +1
      this[valueKey] = Math.min(1, Math.max(-1, value));
      const travel = rect.width - thumb.offsetWidth;
      thumb.style.left = `${((this[valueKey] + 1) / 2) * travel}px`;
    };

    track.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this[pointerKey] = event.pointerId;
      track.setPointerCapture(event.pointerId);
      thumb.style.transition = 'none';
      applyPointer(event);
    });
    track.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this[pointerKey]) return;
      applyPointer(event);
    });
    const release = (event) => {
      if (event.pointerId !== this[pointerKey]) return;
      this[pointerKey] = null;
      this[valueKey] = 0; // spring back: no roll when released
      thumb.style.transition = '';
      this.#resetRollThumb();
    };
    track.addEventListener('pointerup', release);
    track.addEventListener('pointercancel', release);
  }

  #resetThrottleThumb() {
    if (!this.throttleThumb) return;
    const track = document.getElementById('mobile-throttle');
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const travel = rect.height - this.throttleThumb.offsetHeight;
    this.throttleThumb.style.top = `${travel / 2}px`;
  }

  #resetRollThumb() {
    if (!this.rollThumb) return;
    const track = document.getElementById('mobile-roll-slider');
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const travel = rect.width - this.rollThumb.offsetWidth;
    this.rollThumb.style.left = `${travel / 2}px`;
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
  // 12-15 D-pad, 0 A, 9 Start. Sticks ramp with the same parabolic duty
  // cycle as the touch controls; buttons and triggers are on/off.
  #applyGamepad(commands) {
    const pad = this.#getGamepad();
    if (!pad) return;
    const dz = this.gamepadStickDeadzone;
    const axes = pad.axes ?? [];

    // Left stick mirrors the translation stick.
    pulseAxis(axes[0] ?? 0, dz, CMD.strafeLeft, CMD.strafeRight, commands);
    pulseAxis(axes[1] ?? 0, dz, CMD.up, CMD.down, commands);

    // Right stick mirrors the attitude stick (push forward = pitch down,
    // inverted yaw like the touch stick).
    pulseAxis(axes[2] ?? 0, dz, CMD.yawRight, CMD.yawLeft, commands);
    pulseAxis(axes[3] ?? 0, dz, CMD.pitchDown, CMD.pitchUp, commands);

    const buttons = pad.buttons ?? [];
    const pressed = (index) => Boolean(buttons[index]?.pressed);
    const trigger = (index) => buttons[index]?.value ?? 0;

    // Triggers drive forward/backward translation.
    if (trigger(7) > this.gamepadTriggerDeadzone) commands.add(CMD.forward);
    if (trigger(6) > this.gamepadTriggerDeadzone) commands.add(CMD.backward);

    // Bumpers roll the spacecraft; the D-pad mirrors the left stick.
    if (pressed(4)) commands.add(CMD.rollLeft);
    if (pressed(5)) commands.add(CMD.rollRight);
    if (pressed(12)) commands.add(CMD.up);
    if (pressed(13)) commands.add(CMD.down);
    if (pressed(14)) commands.add(CMD.strafeLeft);
    if (pressed(15)) commands.add(CMD.strafeRight);

    // Couch-friendly extras: Start pauses, A stops all motion. Deliberate
    // edge-triggering so holding the button fires once, not every frame.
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




