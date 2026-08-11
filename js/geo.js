/**
 * geo.js — pure geodesy helpers.
 *
 * Nothing in here touches the DOM, the network, or any device API, so every
 * function is unit-testable in Node. This module is the piece most directly
 * reused by the follow-up "partner compass" project — keep it dependency-free.
 *
 * Conventions:
 *   - Positions are plain objects: { lat, lon } in signed decimal degrees.
 *   - Bearings/headings are degrees clockwise from north, normalised to [0, 360).
 *   - Distances are metres.
 */

/** Mean Earth radius (metres), IUGG. */
export const EARTH_RADIUS_M = 6371008.8;

export const toRadians = (deg) => (deg * Math.PI) / 180;
export const toDegrees = (rad) => (rad * 180) / Math.PI;

/**
 * Wrap an angle into [0, 360).
 * Works for arbitrarily large negative or positive inputs.
 */
export function normalizeDegrees(deg) {
  const wrapped = deg % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

/**
 * Smallest signed rotation from `from` to `to`, in (-180, 180].
 * Positive means clockwise. Used to drive shortest-path arrow rotation.
 */
export function angleDifference(from, to) {
  const diff = normalizeDegrees(to - from);
  return diff > 180 ? diff - 360 : diff;
}

/**
 * Great-circle distance between two positions, in metres (haversine).
 *
 * Haversine is numerically well-behaved at the short distances this app cares
 * about (metres to a few km) and is plenty accurate for a walking compass;
 * the spherical-Earth assumption costs at most ~0.3%.
 */
export function haversineDistance(a, b) {
  const phi1 = toRadians(a.lat);
  const phi2 = toRadians(b.lat);
  const deltaPhi = toRadians(b.lat - a.lat);
  const deltaLambda = toRadians(b.lon - a.lon);

  const h =
    Math.sin(deltaPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) ** 2;

  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Initial great-circle bearing from `a` to `b`, degrees clockwise from true north.
 *
 * NOTE: this is the *initial* bearing. Along a long great-circle path the
 * bearing changes continuously, so this must be recomputed as the user moves —
 * which is exactly what the app does on every position update.
 */
export function initialBearing(a, b) {
  const phi1 = toRadians(a.lat);
  const phi2 = toRadians(b.lat);
  const deltaLambda = toRadians(b.lon - a.lon);

  const y = Math.sin(deltaLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(deltaLambda);

  return normalizeDegrees(toDegrees(Math.atan2(y, x)));
}

/**
 * Nearest entry in `points` to `origin`, by great-circle distance.
 *
 * Returns { point, distance, bearing, index } or null for an empty list.
 * Each point must expose `lat`/`lon`; any other properties are passed through
 * untouched so callers can carry their own metadata (name, address, ...).
 */
export function findNearest(origin, points) {
  let best = null;

  points.forEach((point, index) => {
    const distance = haversineDistance(origin, point);
    if (best === null || distance < best.distance) {
      best = { point, distance, index, bearing: 0 };
    }
  });

  if (best) best.bearing = initialBearing(origin, best.point);
  return best;
}

/**
 * Human-readable distance. Precision tightens as you close in, because
 * "1.4 km" is useful at range but "1400 m" is noise when you're 12 m away.
 */
export function formatDistance(metres) {
  if (!Number.isFinite(metres)) return '—';
  if (metres < 20) return `${Math.round(metres)} m`;
  if (metres < 1000) return `${Math.round(metres / 10) * 10} m`;
  if (metres < 10000) return `${(metres / 1000).toFixed(1)} km`;
  return `${Math.round(metres / 1000)} km`;
}

/**
 * Coarse compass point ("N", "NE", ...) for a bearing. Used as an accessible
 * text fallback for the arrow, which is otherwise purely visual.
 */
const COMPASS_POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export function compassPoint(bearing) {
  const index = Math.round(normalizeDegrees(bearing) / 45) % 8;
  return COMPASS_POINTS[index];
}
