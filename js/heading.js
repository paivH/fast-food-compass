/**
 * heading.js — device compass heading, normalised across iOS and Android.
 *
 * This is the most platform-dependent code in the project and the part that
 * cannot be verified anywhere except a real phone on HTTPS. Desktop browsers
 * and localhost will report `unsupported` — that is expected, not a bug.
 *
 * The two platforms differ in ways that matter:
 *
 *   iOS / Safari
 *     - Requires DeviceOrientationEvent.requestPermission(), which MUST be
 *       called synchronously from a user gesture or it rejects silently.
 *     - Exposes `webkitCompassHeading`: degrees clockwise from TRUE north,
 *       already declination-corrected by the OS. Do not correct it again.
 *     - Exposes `webkitCompassAccuracy`: ± degrees; negative means invalid.
 *
 *   Android / Chrome
 *     - No permission call; listen for `deviceorientationabsolute`.
 *     - Gives `alpha`, counter-clockwise from north, so heading = 360 - alpha.
 *     - Referenced to MAGNETIC north, so the caller may want to apply
 *       declination. See declination.js.
 *
 * Consumers get a single normalised reading and a boolean saying whether it is
 * already true-north referenced, rather than having to know any of the above.
 */

import { normalizeDegrees } from './geo.js';
import { AngleSmoother, AngleActivityMonitor } from './smoothing.js';

/** Milliseconds to wait for a first event before declaring the sensor silent. */
const FIRST_EVENT_TIMEOUT_MS = 4000;

/** iOS reports `webkitCompassAccuracy` above this when it wants calibrating. */
const POOR_ACCURACY_DEGREES = 20;

/**
 * True when the platform gates orientation behind an explicit permission call
 * (iOS 13+). Used to decide whether the UI must show a "Enable compass" button.
 */
export function needsPermission() {
  return (
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof DeviceOrientationEvent.requestPermission === 'function'
  );
}

/** Basic capability check; false on desktop and on insecure origins. */
export function isSupported() {
  return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
}

/**
 * Current screen rotation in degrees, used to keep the arrow correct when the
 * device is rotated. The app is portrait-locked in the manifest, so this is
 * belt-and-braces for browsers that ignore the lock.
 */
function screenAngle() {
  if (typeof screen !== 'undefined' && screen.orientation && Number.isFinite(screen.orientation.angle)) {
    return screen.orientation.angle;
  }
  return 0;
}

/**
 * Extract a compass heading from a DeviceOrientationEvent.
 *
 * Returns { heading, isTrueNorth, accuracy } or null when the event carries no
 * usable orientation (which happens routinely — not every event is populated).
 *
 * Exported for unit testing with synthetic event objects.
 */
export function readHeadingFromEvent(event, screenAngleDeg = 0) {
  // iOS: already true north, already the value we want.
  if (Number.isFinite(event.webkitCompassHeading)) {
    const accuracy = Number.isFinite(event.webkitCompassAccuracy)
      ? event.webkitCompassAccuracy
      : null;

    // A negative accuracy means iOS considers the reading invalid.
    if (accuracy !== null && accuracy < 0) return null;

    return {
      heading: normalizeDegrees(event.webkitCompassHeading + screenAngleDeg),
      isTrueNorth: true,
      accuracy,
    };
  }

  // Android and the standard API: alpha counts counter-clockwise from north.
  if (Number.isFinite(event.alpha)) {
    return {
      heading: normalizeDegrees(360 - event.alpha + screenAngleDeg),
      isTrueNorth: false,
      accuracy: null,
    };
  }

  return null;
}

/**
 * Streams smoothed compass headings.
 *
 * Callbacks:
 *   onHeading({ heading, rawHeading, isTrueNorth, accuracy, isStuck, poorAccuracy })
 *   onStatus(status, detail)  — 'active' | 'denied' | 'unsupported' | 'silent' | 'stopped'
 */
export class HeadingSource {
  constructor({ config, onHeading, onStatus } = {}) {
    this.onHeading = onHeading ?? (() => {});
    this.onStatus = onStatus ?? (() => {});

    this.smoother = new AngleSmoother(config?.smoothing);
    this.monitor = new AngleActivityMonitor(config?.activity);

    this.status = 'idle';
    this.listening = false;
    this.eventName = null;
    this.firstEventTimer = null;
    this.sawEvent = false;

    this.handleEvent = this.handleEvent.bind(this);
  }

  /**
   * Ask for permission where required. MUST be called directly inside a user
   * gesture handler on iOS — no awaits before it, or the gesture is spent.
   *
   * Resolves true when orientation may be used.
   */
  async requestPermission() {
    if (!isSupported()) {
      this.#setStatus('unsupported');
      return false;
    }
    if (!needsPermission()) return true;

    try {
      const result = await DeviceOrientationEvent.requestPermission();
      if (result !== 'granted') {
        this.#setStatus('denied');
        return false;
      }
      return true;
    } catch (error) {
      // Thrown when not called from a genuine user gesture.
      this.#setStatus('denied', error.message);
      return false;
    }
  }

  /**
   * Begin listening. Prefers `deviceorientationabsolute`, which is the only
   * event guaranteed to be north-referenced; falls back to `deviceorientation`
   * for Safari, which does not implement the absolute variant but does supply
   * webkitCompassHeading.
   */
  start() {
    if (this.listening) return;
    if (!isSupported()) {
      this.#setStatus('unsupported');
      return;
    }

    this.eventName =
      'ondeviceorientationabsolute' in window
        ? 'deviceorientationabsolute'
        : 'deviceorientation';

    window.addEventListener(this.eventName, this.handleEvent, true);
    this.listening = true;
    this.sawEvent = false;

    // If nothing arrives, say so rather than showing a frozen arrow forever.
    this.firstEventTimer = setTimeout(() => {
      if (!this.sawEvent) this.#setStatus('silent');
    }, FIRST_EVENT_TIMEOUT_MS);
  }

  stop() {
    if (!this.listening) return;
    window.removeEventListener(this.eventName, this.handleEvent, true);
    clearTimeout(this.firstEventTimer);
    this.listening = false;
    this.smoother.reset();
    this.monitor.reset();
    this.#setStatus('stopped');
  }

  handleEvent(event) {
    const reading = readHeadingFromEvent(event, screenAngle());
    if (!reading) return;

    if (!this.sawEvent) {
      this.sawEvent = true;
      clearTimeout(this.firstEventTimer);
      this.#setStatus('active');
    }

    this.monitor.push(reading.heading);
    const smoothed = this.smoother.push(reading.heading);

    this.onHeading({
      heading: smoothed,
      rawHeading: reading.heading,
      isTrueNorth: reading.isTrueNorth,
      accuracy: reading.accuracy,
      isStuck: this.monitor.isStuck(),
      poorAccuracy:
        reading.accuracy !== null && reading.accuracy > POOR_ACCURACY_DEGREES,
    });
  }

  #setStatus(status, detail) {
    if (this.status === status) return;
    this.status = status;
    this.onStatus(status, detail);
  }
}
