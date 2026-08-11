import test from 'node:test';
import assert from 'node:assert/strict';

import { AngleSmoother, AngleActivityMonitor } from '../js/smoothing.js';
import { angleDifference } from '../js/geo.js';

test('AngleSmoother has no value until fed', () => {
  const smoother = new AngleSmoother();
  assert.equal(smoother.hasValue, false);
  assert.equal(smoother.value, null);
});

test('AngleSmoother adopts the first sample exactly', () => {
  const smoother = new AngleSmoother({ alpha: 0.1 });
  const value = smoother.push(123.4);

  // No easing up from zero — the first reading is the truth we start from.
  assert.ok(Math.abs(angleDifference(value, 123.4)) < 1e-6);
});

test('AngleSmoother converges toward a steady input', () => {
  const smoother = new AngleSmoother({ alpha: 0.2 });
  smoother.push(0);
  for (let i = 0; i < 100; i++) smoother.push(90);

  assert.ok(Math.abs(angleDifference(smoother.value, 90)) < 0.5);
});

test('AngleSmoother filters across the 0/360 wrap without flipping', () => {
  // This is the regression that motivates vector smoothing: averaging 350 and
  // 10 arithmetically gives 180, i.e. the arrow pointing exactly backwards.
  const smoother = new AngleSmoother({ alpha: 0.5, snapDegrees: 180 });
  smoother.push(350);
  const value = smoother.push(10);

  // True answer is 0 (=360). Anything near 180 means the wrap broke it.
  assert.ok(
    Math.abs(angleDifference(value, 0)) < 1,
    `expected ~0/360, got ${value}`
  );
});

test('AngleSmoother stays in range across a full rotation of noisy input', () => {
  const smoother = new AngleSmoother({ alpha: 0.3 });
  for (let i = 0; i < 720; i++) {
    const value = smoother.push(i % 360);
    assert.ok(value >= 0 && value < 360, `value ${value} out of range`);
  }
});

test('AngleSmoother snaps instead of easing through a big jump', () => {
  const smoother = new AngleSmoother({ alpha: 0.1, snapDegrees: 90 });
  smoother.push(0);
  const value = smoother.push(180);

  // With easing this would sit near 0; snapping puts it at the new heading.
  assert.ok(Math.abs(angleDifference(value, 180)) < 1e-6);
});

test('AngleSmoother ignores non-finite samples', () => {
  const smoother = new AngleSmoother({ alpha: 0.5 });
  smoother.push(45);
  smoother.push(NaN);
  smoother.push(undefined);

  assert.ok(Math.abs(angleDifference(smoother.value, 45)) < 1e-6);
});

test('AngleActivityMonitor stays quiet while its window fills', () => {
  const monitor = new AngleActivityMonitor({ windowMs: 1000, minSpreadDegrees: 2 });
  monitor.push(10, 0);
  monitor.push(10, 100);

  assert.equal(monitor.isStuck(200), false, 'must not warn on a partial window');
});

test('AngleActivityMonitor flags a frozen heading', () => {
  const monitor = new AngleActivityMonitor({ windowMs: 1000, minSpreadDegrees: 2 });
  for (let t = 0; t <= 1000; t += 50) monitor.push(42, t);

  assert.equal(monitor.isStuck(1000), true);
});

test('AngleActivityMonitor does not flag a moving heading', () => {
  const monitor = new AngleActivityMonitor({ windowMs: 1000, minSpreadDegrees: 2 });
  for (let t = 0, deg = 0; t <= 1000; t += 50, deg += 5) monitor.push(deg, t);

  assert.equal(monitor.isStuck(1000), false);
});

test('AngleActivityMonitor drops samples older than its window', () => {
  const monitor = new AngleActivityMonitor({ windowMs: 1000, minSpreadDegrees: 2 });

  // Old, wildly different samples must not count toward the current spread.
  for (let t = 0; t <= 500; t += 50) monitor.push(t % 360, t);
  for (let t = 2000; t <= 3000; t += 50) monitor.push(42, t);

  assert.equal(monitor.isStuck(3000), true);
});
