import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeDegrees,
  angleDifference,
  haversineDistance,
  initialBearing,
  findNearest,
  formatDistance,
  compassPoint,
} from '../js/geo.js';

/** Assert `actual` is within `tolerance` of `expected`. */
function close(actual, expected, tolerance, message) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    message ?? `expected ${actual} to be within ${tolerance} of ${expected}`
  );
}

test('normalizeDegrees wraps into [0, 360)', () => {
  assert.equal(normalizeDegrees(0), 0);
  assert.equal(normalizeDegrees(360), 0);
  assert.equal(normalizeDegrees(370), 10);
  assert.equal(normalizeDegrees(-10), 350);
  assert.equal(normalizeDegrees(-370), 350);
  assert.equal(normalizeDegrees(725), 5);
});

test('angleDifference takes the short way round', () => {
  assert.equal(angleDifference(0, 10), 10);
  assert.equal(angleDifference(10, 0), -10);

  // The wrap case that breaks naive subtraction.
  assert.equal(angleDifference(359, 1), 2);
  assert.equal(angleDifference(1, 359), -2);

  assert.equal(angleDifference(0, 180), 180);
  close(angleDifference(0, 181), -179, 1e-9);
});

test('haversineDistance matches known separations', () => {
  const london = { lat: 51.5074, lon: -0.1278 };
  const paris = { lat: 48.8566, lon: 2.3522 };

  // Published great-circle distance is ~343 km.
  close(haversineDistance(london, paris), 343_000, 3_000);

  // Identical points are zero, not NaN.
  assert.equal(haversineDistance(london, london), 0);
});

test('haversineDistance is accurate at walking scale', () => {
  const origin = { lat: 51.5, lon: -0.1 };

  // 0.001° of latitude is ~111.2 m anywhere on Earth.
  const northOf = { lat: 51.501, lon: -0.1 };
  close(haversineDistance(origin, northOf), 111.2, 0.5);

  // A degree of longitude shrinks by cos(latitude).
  const eastOf = { lat: 51.5, lon: -0.099 };
  close(haversineDistance(origin, eastOf), 111.2 * Math.cos((51.5 * Math.PI) / 180), 0.5);
});

test('initialBearing returns cardinal directions correctly', () => {
  const origin = { lat: 0, lon: 0 };

  close(initialBearing(origin, { lat: 1, lon: 0 }), 0, 1e-6, 'due north');
  close(initialBearing(origin, { lat: 0, lon: 1 }), 90, 1e-6, 'due east');
  close(initialBearing(origin, { lat: -1, lon: 0 }), 180, 1e-6, 'due south');
  close(initialBearing(origin, { lat: 0, lon: -1 }), 270, 1e-6, 'due west');
});

test('initialBearing matches a known long-haul bearing', () => {
  const london = { lat: 51.5074, lon: -0.1278 };
  const paris = { lat: 48.8566, lon: 2.3522 };

  // London -> Paris initial bearing is ~148°.
  close(initialBearing(london, paris), 148, 1.5);
});

test('initialBearing output is always normalised', () => {
  const origin = { lat: 51.5, lon: -0.1 };
  for (let i = 0; i < 360; i += 7) {
    const rad = (i * Math.PI) / 180;
    const target = {
      lat: origin.lat + 0.01 * Math.cos(rad),
      lon: origin.lon + 0.01 * Math.sin(rad),
    };
    const bearing = initialBearing(origin, target);
    assert.ok(bearing >= 0 && bearing < 360, `bearing ${bearing} out of range`);
  }
});

test('findNearest picks the closest point and reports its bearing', () => {
  const origin = { lat: 51.5, lon: -0.1 };
  const points = [
    { lat: 51.55, lon: -0.1, name: 'far north' },
    { lat: 51.505, lon: -0.1, name: 'near north' },
    { lat: 51.4, lon: -0.1, name: 'far south' },
  ];

  const nearest = findNearest(origin, points);

  assert.equal(nearest.point.name, 'near north');
  assert.equal(nearest.index, 1);
  close(nearest.distance, 556, 10);
  close(nearest.bearing, 0, 1e-6);
});

test('findNearest returns null for an empty list', () => {
  assert.equal(findNearest({ lat: 0, lon: 0 }, []), null);
});

test('formatDistance tightens precision as you close in', () => {
  assert.equal(formatDistance(7), '7 m');
  assert.equal(formatDistance(212), '210 m');
  assert.equal(formatDistance(1400), '1.4 km');
  assert.equal(formatDistance(23_000), '23 km');
  assert.equal(formatDistance(NaN), '—');
});

test('compassPoint buckets bearings to eight points', () => {
  assert.equal(compassPoint(0), 'N');
  assert.equal(compassPoint(44), 'NE');
  assert.equal(compassPoint(90), 'E');
  assert.equal(compassPoint(180), 'S');
  assert.equal(compassPoint(270), 'W');
  assert.equal(compassPoint(359), 'N', 'wraps back to north');
});
