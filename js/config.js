/**
 * config.js — every tunable in one place.
 *
 * The chain is a hardcoded constant for this MVP; a picker UI is explicitly
 * out of scope. Swapping chains is a one-line change to ACTIVE_CHAIN.
 */

/**
 * Known chains. `wikidata` is the most reliable identifier when OSM mappers
 * have set `brand:wikidata`, but tagging is inconsistent in the wild, so the
 * Overpass query unions the wikidata match with case-insensitive regex matches
 * on `brand` and `name`. That means a wrong or missing wikidata ID degrades
 * to name matching rather than returning nothing.
 *
 * `pattern` is an Overpass (POSIX) regex, matched case-insensitively.
 * Keep it anchored-ish and specific enough not to swallow unrelated shops.
 */
export const CHAINS = {
  mcdonalds: {
    label: "McDonald's",
    wikidata: 'Q38076',
    pattern: "McDonald'?s",
  },
  burgerking: {
    label: 'Burger King',
    wikidata: 'Q177054',
    pattern: 'Burger King',
  },
  kfc: {
    label: 'KFC',
    wikidata: 'Q524757',
    pattern: 'KFC|Kentucky Fried Chicken',
  },
  subway: {
    label: 'Subway',
    wikidata: 'Q244457',
    pattern: 'Subway',
  },
};

/** The one chain this build points at. */
export const ACTIVE_CHAIN = CHAINS.mcdonalds;

export const CONFIG = {
  /** Overpass search radius around the user, metres. */
  searchRadiusM: 5000,

  /**
   * How far the user must move before we re-query Overpass. Guards the public
   * instances against a request per GPS tick, which would get us rate-limited
   * within a minute of walking.
   */
  refetchAfterMovingM: 500,

  /** Hard floor between Overpass calls regardless of movement, milliseconds. */
  minRefetchIntervalMs: 60_000,

  /**
   * Backoff after a failed lookup. Without this the empty cache lets every GPS
   * tick retry, which stampedes the mirrors into rate-limiting us. Shorter than
   * minRefetchIntervalMs so a one-off blip still recovers quickly.
   */
  retryAfterFailureMs: 15_000,

  /** Passed straight to navigator.geolocation.watchPosition. */
  geolocation: {
    enableHighAccuracy: true,
    maximumAge: 5_000,
    timeout: 20_000,
  },

  /** See smoothing.js. Lower alpha = smoother but laggier arrow. */
  smoothing: {
    alpha: 0.15,
    snapDegrees: 90,
  },

  /** Interference detection — see AngleActivityMonitor. */
  activity: {
    windowMs: 8_000,
    minSpreadDegrees: 1.5,
  },

  /**
   * Magnetic declination handling. Read the long comment in declination.js
   * before changing this.
   *
   *   'none'   — no correction (default; correct to within ~1° across the UK
   *              and much of western Europe, where declination is near zero)
   *   'manual' — use `manualDegrees`, east-positive. Look yours up once at
   *              https://ngdc.noaa.gov/geomag/calculators/magcalc.shtml
   *   'dipole' — rough built-in model. Can be 25° wrong. See declination.js.
   */
  declination: {
    mode: 'none',
    manualDegrees: 0,
  },

  /**
   * Overpass mirrors, tried in order. Public instances go down and rate-limit
   * independently, so a fallback is not optional in practice.
   */
  overpassEndpoints: [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ],

  /** Per-endpoint request timeout, milliseconds. */
  overpassTimeoutMs: 25_000,
};
