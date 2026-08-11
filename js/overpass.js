/**
 * overpass.js — OpenStreetMap POI lookup via the Overpass API.
 *
 * No API key, no account, no backend of ours in the path. The only thing any
 * third party learns is a coarse bounding area, and only when we actually
 * query — which the caching here keeps rare.
 *
 * Query building and cache policy are exported as pure functions so they can be
 * unit-tested without touching the network.
 */

import { haversineDistance } from './geo.js';

/**
 * Escape a string for safe interpolation into an Overpass QL double-quoted
 * literal. Chain patterns are developer-authored, not user input, but a stray
 * quote silently breaking the query is a miserable thing to debug.
 */
function escapeLiteral(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Build an Overpass QL query for one chain's fast-food outlets near a point.
 *
 * Three unioned clauses, because OSM brand tagging is inconsistent:
 *   1. brand:wikidata — most reliable when present
 *   2. brand regex    — common
 *   3. name regex     — catches outlets with no brand tag at all
 *
 * `nwr` covers nodes, ways and relations in one statement; `out center` gives
 * every result a single lat/lon (the centroid, for ways/relations) plus tags.
 * Duplicates across clauses are deduplicated by id in parseElements.
 */
export function buildQuery({ lat, lon, radiusM, chain, timeoutS = 25 }) {
  const around = `around:${Math.round(radiusM)},${lat.toFixed(6)},${lon.toFixed(6)}`;
  const pattern = escapeLiteral(chain.pattern);

  const clauses = [
    chain.wikidata
      ? `  nwr["amenity"="fast_food"]["brand:wikidata"="${escapeLiteral(chain.wikidata)}"](${around});`
      : null,
    `  nwr["amenity"="fast_food"]["brand"~"${pattern}",i](${around});`,
    `  nwr["amenity"="fast_food"]["name"~"${pattern}",i](${around});`,
  ].filter(Boolean);

  return [
    `[out:json][timeout:${timeoutS}];`,
    '(',
    ...clauses,
    ');',
    'out center;',
  ].join('\n');
}

/**
 * Normalise an Overpass response into { id, lat, lon, name, tags } records.
 * Elements without usable coordinates are dropped rather than producing NaN
 * bearings downstream.
 */
export function parseElements(json) {
  const elements = json && Array.isArray(json.elements) ? json.elements : [];
  const seen = new Set();
  const results = [];

  for (const element of elements) {
    const lat = element.lat ?? element.center?.lat;
    const lon = element.lon ?? element.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const key = `${element.type}/${element.id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const tags = element.tags || {};
    results.push({
      id: key,
      lat,
      lon,
      name: tags.name || tags.brand || 'Unnamed',
      tags,
    });
  }

  return results;
}

/**
 * Cache policy: should we hit Overpass again?
 *
 * Pure so the rate-limit-avoidance rules are testable — getting this wrong is
 * how you get banned from a public instance.
 *
 * `cache` is { origin: {lat, lon}, fetchedAt: number } or null.
 * `lastAttemptAt` is when we last *tried*, successful or not.
 *
 * That second parameter matters more than it looks. Throttling only on a
 * successful cache means a failed lookup leaves the cache empty, so the next
 * GPS tick a second later retries, and the next, and the next — every tick
 * hammering all three mirrors until they rate-limit us. The app then blames
 * the mirrors for a stampede it caused itself. Failures are throttled here on
 * their own, shorter, timer.
 */
export function shouldRefetch(cache, position, now, config, lastAttemptAt = 0) {
  if (!cache || !cache.origin) {
    // Never tried at all: go, without inferring a backoff from a zero stamp.
    if (!lastAttemptAt) return true;

    // Nothing cached: the only brake is the post-failure backoff.
    return now - lastAttemptAt >= (config.retryAfterFailureMs ?? 0);
  }

  if (now - cache.fetchedAt < config.minRefetchIntervalMs) return false;
  return haversineDistance(cache.origin, position) >= config.refetchAfterMovingM;
}

/** Thrown when every configured mirror has failed. */
export class OverpassError extends Error {
  constructor(message, causes) {
    super(message);
    this.name = 'OverpassError';
    this.causes = causes;
  }
}

export class OverpassClient {
  constructor(config, chain, { fetchImpl = globalThis.fetch?.bind(globalThis) } = {}) {
    this.config = config;
    this.chain = chain;
    this.fetchImpl = fetchImpl;
    this.cache = null;
    this.inFlight = null;
    this.lastAttemptAt = 0;

    /**
     * Single source of truth for "is the POI lookup currently broken".
     *
     * The client owns this rather than the caller, because only the client
     * knows whether a given `near()` call actually hit the network. A call
     * short-circuited by the backoff resolves perfectly happily with empty
     * results, and a caller that treats every resolution as success will wipe
     * the error a tick after it appears — which is exactly the bug that made
     * the screen sit on "Looking for…" with nothing to explain it.
     */
    this.lastError = null;
  }

  /** Cached results from the last successful query, or [] if none yet. */
  get results() {
    return this.cache?.results ?? [];
  }

  /**
   * Whether a call to `near` right now would actually hit the network.
   * Lets the UI avoid saying "Looking…" during a backoff when it is doing
   * nothing of the sort.
   */
  willQuery(position, now = Date.now()) {
    if (this.inFlight) return true;
    return shouldRefetch(this.cache, position, now, this.config, this.lastAttemptAt);
  }

  /**
   * Return outlets near `position`, querying only when the cache policy says
   * so. Concurrent calls share a single in-flight request.
   *
   * On failure with a warm cache, the stale results are returned rather than
   * throwing — a slightly out-of-date list beats a broken screen.
   */
  async near(position, { now = Date.now(), force = false } = {}) {
    if (!force && !shouldRefetch(this.cache, position, now, this.config, this.lastAttemptAt)) {
      return this.results;
    }
    if (this.inFlight) return this.inFlight;

    // Stamped before the request, not after, so a slow failure still holds the
    // backoff open rather than letting ticks pile in behind it.
    this.lastAttemptAt = Date.now();

    this.inFlight = this.#fetchAll(position)
      .then((results) => {
        this.cache = { origin: { ...position }, fetchedAt: Date.now(), results };
        this.lastError = null;
        return results;
      })
      .catch((error) => {
        this.lastError = error;

        if (this.cache) {
          // Keep serving stale data, but let the cache age so we retry soon.
          console.warn('Overpass query failed, using cached results:', error);
          return this.cache.results;
        }
        throw error;
      })
      .finally(() => {
        this.inFlight = null;
      });

    return this.inFlight;
  }

  /** Try each mirror in order until one answers. */
  async #fetchAll(position) {
    const query = buildQuery({
      lat: position.lat,
      lon: position.lon,
      radiusM: this.config.searchRadiusM,
      chain: this.chain,
      timeoutS: Math.round(this.config.overpassTimeoutMs / 1000),
    });

    const causes = [];

    for (const endpoint of this.config.overpassEndpoints) {
      try {
        return parseElements(await this.#post(endpoint, query));
      } catch (error) {
        causes.push({ endpoint, error });
        console.warn(`Overpass mirror failed (${endpoint}):`, error.message);
      }
    }

    throw new OverpassError('All Overpass mirrors failed', causes);
  }

  async #post(endpoint, query) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.overpassTimeoutMs);

    try {
      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: query }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }
}
