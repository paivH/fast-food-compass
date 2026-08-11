/**
 * compass.js — the view layer. Owns every DOM write; owns no logic.
 *
 * One thing here is less obvious than it looks: the arrow tracks a *continuous*
 * rotation, not the raw 0–360 bearing. If you write `rotate(359deg)` and then
 * `rotate(1deg)`, a CSS transition takes the long way round and the arrow
 * visibly spins 358° backwards. Accumulating the shortest signed delta instead
 * keeps the motion physical.
 */

import { angleDifference, formatDistance, compassPoint, normalizeDegrees } from './geo.js';

export class CompassView {
  constructor(root = document) {
    this.el = {
      arrow: root.getElementById('arrow'),
      distance: root.getElementById('distance'),
      target: root.getElementById('target-name'),
      status: root.getElementById('status'),
      notice: root.getElementById('notice'),
      enable: root.getElementById('enable-button'),
      dial: root.getElementById('dial'),
      chain: root.getElementById('chain-label'),
    };

    this.rotation = 0;
    this.hasRotation = false;
  }

  setChainLabel(label) {
    if (this.el.chain) this.el.chain.textContent = label;
  }

  /** Show or hide the iOS "enable compass" gesture button. */
  showEnableButton(visible) {
    if (!this.el.enable) return;
    this.el.enable.hidden = !visible;
  }

  /**
   * Point the arrow at `bearing` (true north) given the device is facing
   * `heading`. Passing a null heading leaves the arrow where it is but marks it
   * inactive, so a dropped sensor reading does not fling the needle.
   */
  setArrow(bearing, heading) {
    if (!this.el.arrow) return;

    const active = Number.isFinite(bearing) && Number.isFinite(heading);
    this.el.arrow.classList.toggle('is-inactive', !active);
    if (!active) return;

    const target = normalizeDegrees(bearing - heading);

    if (!this.hasRotation) {
      this.rotation = target;
      this.hasRotation = true;
    } else {
      this.rotation += angleDifference(normalizeDegrees(this.rotation), target);
    }

    this.el.arrow.style.transform = `rotate(${this.rotation.toFixed(1)}deg)`;
    this.el.arrow.setAttribute(
      'aria-label',
      `Target is ${compassPoint(bearing)}, ${Math.round(target)} degrees ${
        target < 180 ? 'clockwise' : 'anticlockwise'
      } from straight ahead`
    );
  }

  /**
   * Counter-rotate the dial so its N marker keeps pointing at real north.
   *
   * The rotation is also published as a custom property so the N/E/S/W glyphs
   * can cancel it out and stay upright. A physical compass card really does
   * carry its letters upside down at times, but on a phone read at arm's
   * length that is just unreadable.
   */
  setDial(heading) {
    if (!this.el.dial || !Number.isFinite(heading)) return;

    const rotation = -heading;
    this.el.dial.style.transform = `rotate(${rotation.toFixed(1)}deg)`;
    this.el.dial.style.setProperty('--dial-rot', `${rotation.toFixed(1)}deg`);
  }

  setDistance(metres) {
    if (!this.el.distance) return;
    this.el.distance.textContent = Number.isFinite(metres) ? formatDistance(metres) : '—';
  }

  setTargetName(name) {
    if (this.el.target) this.el.target.textContent = name ?? '';
  }

  setStatus(text) {
    if (this.el.status) this.el.status.textContent = text ?? '';
  }

  /**
   * Transient advisory line — magnetic interference, poor GPS, stale data.
   * Passing null clears it.
   */
  setNotice(text, tone = 'warn') {
    if (!this.el.notice) return;
    this.el.notice.textContent = text ?? '';
    this.el.notice.hidden = !text;
    this.el.notice.dataset.tone = tone;
  }
}
