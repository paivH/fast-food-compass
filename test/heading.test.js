/**
 * Tests for the parts of the heading pipeline that do not need a device:
 * the event-to-heading conversion, and the declination maths applied to it.
 *
 * The listener plumbing in HeadingSource is deliberately not tested here —
 * it can only be verified on real hardware over HTTPS.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { readHeadingFromEvent } from '../js/heading.js';
import { dipoleDeclination, resolveDeclination, magneticToTrue } from '../js/declination.js';

test('iOS webkitCompassHeading is used as-is', () => {
  const reading = readHeadingFromEvent({ webkitCompassHeading: 90, webkitCompassAccuracy: 5 });

  assert.equal(reading.heading, 90);
  assert.equal(reading.isTrueNorth, true, 'iOS already corrects to true north');
  assert.equal(reading.accuracy, 5);
});

test('iOS readings with negative accuracy are rejected', () => {
  // Safari signals an invalid compass with a negative accuracy value.
  assert.equal(readHeadingFromEvent({ webkitCompassHeading: 90, webkitCompassAccuracy: -1 }), null);
});

test('iOS is preferred over alpha when both are present', () => {
  const reading = readHeadingFromEvent({ webkitCompassHeading: 30, alpha: 200 });
  assert.equal(reading.heading, 30);
  assert.equal(reading.isTrueNorth, true);
});

test('Android alpha is inverted into a clockwise compass heading', () => {
  // alpha counts anticlockwise from north, so heading = 360 - alpha.
  assert.equal(readHeadingFromEvent({ alpha: 0 }).heading, 0);
  assert.equal(readHeadingFromEvent({ alpha: 90 }).heading, 270);
  assert.equal(readHeadingFromEvent({ alpha: 270 }).heading, 90);
});

test('Android readings are flagged as magnetic, not true, north', () => {
  assert.equal(readHeadingFromEvent({ alpha: 45 }).isTrueNorth, false);
});

test('screen rotation is folded into the heading', () => {
  assert.equal(readHeadingFromEvent({ alpha: 0 }, 90).heading, 90);
  assert.equal(readHeadingFromEvent({ webkitCompassHeading: 350 }, 20).heading, 10);
});

test('events with no orientation data yield null', () => {
  assert.equal(readHeadingFromEvent({}), null);
  assert.equal(readHeadingFromEvent({ alpha: null }), null);
  assert.equal(readHeadingFromEvent({ beta: 10, gamma: 20 }), null);
});

test('resolveDeclination defaults to no correction', () => {
  assert.equal(resolveDeclination(51.5, -0.1, {}), 0);
  assert.equal(resolveDeclination(51.5, -0.1, { mode: 'none' }), 0);
  assert.equal(resolveDeclination(51.5, -0.1, { mode: 'nonsense' }), 0);
});

test('resolveDeclination returns the manual value when configured', () => {
  assert.equal(resolveDeclination(0, 0, { mode: 'manual', manualDegrees: -3.5 }), -3.5);
  assert.equal(resolveDeclination(0, 0, { mode: 'manual', manualDegrees: NaN }), 0);
});

test('dipoleDeclination is signed and bounded', () => {
  for (let lat = -80; lat <= 80; lat += 20) {
    for (let lon = -180; lon < 180; lon += 30) {
      const d = dipoleDeclination(lat, lon);
      assert.ok(d > -180 && d <= 180, `declination ${d} out of range at ${lat},${lon}`);
    }
  }
});

test('dipoleDeclination is near zero along the pole meridian', () => {
  // Directly south of the geomagnetic pole, magnetic and true north coincide.
  assert.ok(Math.abs(dipoleDeclination(40, -72.7)) < 0.5);
});

test('magneticToTrue applies the correction and wraps', () => {
  assert.equal(magneticToTrue(10, 5), 15);
  assert.equal(magneticToTrue(358, 5), 3, 'wraps past north');
  assert.equal(magneticToTrue(2, -5), 357, 'wraps back past north');
});
