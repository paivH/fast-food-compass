/**
 * smoothing.js — jitter control for angular sensor data.
 *
 * Pure and DOM-free so it can be unit-tested in Node, and reused verbatim by
 * the partner-compass follow-up.
 *
 * The important subtlety: you cannot low-pass filter angles as plain numbers.
 * Averaging 359° and 1° arithmetically gives 180° — the arrow would swing to
 * point backwards every time the heading crossed north. Instead we filter the
 * unit vector (cos θ, sin θ) and convert back with atan2, which is continuous
 * across the wrap point.
 */

import { normalizeDegrees, angleDifference, toRadians, toDegrees } from './geo.js';

/**
 * Exponential low-pass filter over an angle, in degrees.
 *
 * `alpha` is the weight given to each new sample (0 < alpha <= 1): lower is
 * smoother but laggier. 0.15 is a reasonable starting point for the ~60 Hz
 * firehose that deviceorientation events produce.
 *
 * `snapDegrees` defeats the filter's one bad behaviour: if you physically spin
 * around, easing through 180° of interpolation looks broken. Any jump larger
 * than this threshold is applied instantly instead of eased.
 */
export class AngleSmoother {
  constructor({ alpha = 0.15, snapDegrees = 90 } = {}) {
    this.alpha = alpha;
    this.snapDegrees = snapDegrees;
    this.x = null;
    this.y = null;
  }

  /** True once at least one sample has been pushed. */
  get hasValue() {
    return this.x !== null;
  }

  /** Current smoothed angle in [0, 360), or null before the first sample. */
  get value() {
    if (!this.hasValue) return null;
    return normalizeDegrees(toDegrees(Math.atan2(this.y, this.x)));
  }

  /** Feed a raw sample (degrees); returns the new smoothed value. */
  push(degrees) {
    if (!Number.isFinite(degrees)) return this.value;

    const rad = toRadians(degrees);
    const sampleX = Math.cos(rad);
    const sampleY = Math.sin(rad);

    const isFirstSample = !this.hasValue;
    const isBigJump =
      !isFirstSample && Math.abs(angleDifference(this.value, degrees)) > this.snapDegrees;

    if (isFirstSample || isBigJump) {
      this.x = sampleX;
      this.y = sampleY;
      return this.value;
    }

    this.x += (sampleX - this.x) * this.alpha;
    this.y += (sampleY - this.y) * this.alpha;
    return this.value;
  }

  reset() {
    this.x = null;
    this.y = null;
  }
}

/**
 * Watches a stream of angles and reports whether it has gone suspiciously
 * still. A magnetometer sitting next to a laptop, a speaker magnet, or a
 * steel-framed building will often freeze or wander wildly; a compass that is
 * confidently pointing at nothing is worse than one that admits it.
 *
 * `windowMs` of samples spanning less than `minSpreadDegrees` counts as stuck.
 */
export class AngleActivityMonitor {
  constructor({ windowMs = 8000, minSpreadDegrees = 1.5 } = {}) {
    this.windowMs = windowMs;
    this.minSpreadDegrees = minSpreadDegrees;
    this.samples = [];
  }

  push(degrees, now = Date.now()) {
    if (!Number.isFinite(degrees)) return;
    this.samples.push({ degrees, at: now });
    const cutoff = now - this.windowMs;
    while (this.samples.length && this.samples[0].at < cutoff) this.samples.shift();
  }

  /**
   * True when we have a full window of samples that barely move.
   * Returns false while the window is still filling, so the UI does not flash
   * a warning during the first moments after start-up.
   */
  isStuck(now = Date.now()) {
    if (this.samples.length < 10) return false;

    const span = now - this.samples[0].at;
    if (span < this.windowMs * 0.8) return false;

    const reference = this.samples[0].degrees;
    let maxDeviation = 0;
    for (const sample of this.samples) {
      maxDeviation = Math.max(
        maxDeviation,
        Math.abs(angleDifference(reference, sample.degrees))
      );
    }
    return maxDeviation < this.minSpreadDegrees;
  }

  reset() {
    this.samples = [];
  }
}
