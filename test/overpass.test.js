import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildQuery,
  parseElements,
  shouldRefetch,
  OverpassClient,
  OverpassError,
} from '../js/overpass.js';

const CHAIN = { label: "McDonald's", wikidata: 'Q38076', pattern: "McDonald'?s" };

const CONFIG = {
  searchRadiusM: 5000,
  refetchAfterMovingM: 500,
  minRefetchIntervalMs: 60_000,
  retryAfterFailureMs: 15_000,
  overpassTimeoutMs: 25_000,
  overpassEndpoints: ['https://a.example/api', 'https://b.example/api'],
};

test('buildQuery emits valid-looking Overpass QL', () => {
  const query = buildQuery({ lat: 51.5074, lon: -0.1278, radiusM: 5000, chain: CHAIN });

  assert.match(query, /^\[out:json\]\[timeout:25\];/);
  assert.match(query, /amenity"="fast_food/);
  assert.match(query, /around:5000,51\.507400,-0\.127800/);
  assert.ok(query.trim().endsWith('out center;'));
});

test('buildQuery unions wikidata, brand and name clauses', () => {
  const query = buildQuery({ lat: 0, lon: 0, radiusM: 1000, chain: CHAIN });

  assert.match(query, /"brand:wikidata"="Q38076"/);
  assert.match(query, /\["brand"~"McDonald'\?s",i\]/);
  assert.match(query, /\["name"~"McDonald'\?s",i\]/);
  assert.equal(query.split('nwr').length - 1, 3);
});

test('buildQuery omits the wikidata clause when the chain has no ID', () => {
  const query = buildQuery({
    lat: 0,
    lon: 0,
    radiusM: 1000,
    chain: { label: 'Local', pattern: 'Local' },
  });

  assert.doesNotMatch(query, /brand:wikidata/);
  assert.equal(query.split('nwr').length - 1, 2);
});

test('buildQuery escapes quotes so a stray character cannot break the query', () => {
  const query = buildQuery({
    lat: 0,
    lon: 0,
    radiusM: 1000,
    chain: { label: 'x', pattern: 'say "hi"' },
  });

  assert.match(query, /say \\"hi\\"/);
});

test('parseElements reads nodes, ways and relations alike', () => {
  const parsed = parseElements({
    elements: [
      { type: 'node', id: 1, lat: 51.5, lon: -0.1, tags: { name: 'Node Branch' } },
      { type: 'way', id: 2, center: { lat: 51.6, lon: -0.2 }, tags: { name: 'Way Branch' } },
      { type: 'relation', id: 3, center: { lat: 51.7, lon: -0.3 }, tags: { brand: 'Rel Brand' } },
    ],
  });

  assert.equal(parsed.length, 3);
  assert.deepEqual(
    parsed.map((p) => p.name),
    ['Node Branch', 'Way Branch', 'Rel Brand']
  );
  assert.equal(parsed[1].lat, 51.6);
});

test('parseElements drops elements with no usable coordinates', () => {
  const parsed = parseElements({
    elements: [
      { type: 'way', id: 1, tags: { name: 'No geometry' } },
      { type: 'node', id: 2, lat: 51.5, lon: -0.1, tags: {} },
    ],
  });

  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, 'Unnamed');
});

test('parseElements deduplicates elements matched by several clauses', () => {
  // The unioned query can return the same outlet up to three times.
  const element = { type: 'node', id: 7, lat: 1, lon: 2, tags: { name: 'Dupe' } };
  const parsed = parseElements({ elements: [element, element, element] });

  assert.equal(parsed.length, 1);
});

test('parseElements tolerates junk responses', () => {
  assert.deepEqual(parseElements(null), []);
  assert.deepEqual(parseElements({}), []);
  assert.deepEqual(parseElements({ elements: 'nope' }), []);
});

test('shouldRefetch always fetches with a cold cache and no prior attempt', () => {
  assert.equal(shouldRefetch(null, { lat: 0, lon: 0 }, 0, CONFIG), true);
});

test('shouldRefetch backs off after a failure instead of retrying every tick', () => {
  // Regression: a failed lookup leaves no cache, so the old rule ("no cache =>
  // fetch") let every GPS tick retry and stampede the mirrors into 429s.
  const attemptAt = 1_000_000;
  const position = { lat: 51.5, lon: -0.1 };

  assert.equal(
    shouldRefetch(null, position, attemptAt + 2_000, CONFIG, attemptAt),
    false,
    'must not retry two seconds after a failure'
  );

  assert.equal(
    shouldRefetch(null, position, attemptAt + 16_000, CONFIG, attemptAt),
    true,
    'must retry once the backoff has elapsed'
  );
});

test('shouldRefetch keeps the movement rule once results are cached', () => {
  // A recent failed attempt must not block a legitimate movement-driven
  // refresh when we already have good data to fall back on.
  const cache = { origin: { lat: 51.5, lon: -0.1 }, fetchedAt: 0 };
  const attemptAt = 120_000;

  assert.equal(
    shouldRefetch(cache, { lat: 51.506, lon: -0.1 }, attemptAt + 1_000, CONFIG, attemptAt),
    true
  );
});

test('shouldRefetch respects the minimum interval even after a long walk', () => {
  const cache = { origin: { lat: 51.5, lon: -0.1 }, fetchedAt: 0 };

  // 2 km away but only 10 s later: the rate limit wins.
  const far = { lat: 51.52, lon: -0.1 };
  assert.equal(shouldRefetch(cache, far, 10_000, CONFIG), false);
});

test('shouldRefetch waits for meaningful movement', () => {
  const cache = { origin: { lat: 51.5, lon: -0.1 }, fetchedAt: 0 };
  const now = 120_000;

  // ~110 m north: not worth a new query.
  assert.equal(shouldRefetch(cache, { lat: 51.501, lon: -0.1 }, now, CONFIG), false);

  // ~670 m north: past the threshold.
  assert.equal(shouldRefetch(cache, { lat: 51.506, lon: -0.1 }, now, CONFIG), true);
});

test('OverpassClient falls through to the next mirror on failure', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('a.example')) throw new Error('down');
    return {
      ok: true,
      json: async () => ({
        elements: [{ type: 'node', id: 1, lat: 51.5, lon: -0.1, tags: { name: 'B' } }],
      }),
    };
  };

  const client = new OverpassClient(CONFIG, CHAIN, { fetchImpl });
  const results = await client.near({ lat: 51.5, lon: -0.1 });

  assert.deepEqual(calls, ['https://a.example/api', 'https://b.example/api']);
  assert.equal(results.length, 1);
});

test('OverpassClient treats a non-OK status as a mirror failure', async () => {
  const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
  const client = new OverpassClient(CONFIG, CHAIN, { fetchImpl });

  await assert.rejects(() => client.near({ lat: 0, lon: 0 }), OverpassError);
});

test('OverpassClient serves cached results instead of re-querying', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, json: async () => ({ elements: [] }) };
  };

  const client = new OverpassClient(CONFIG, CHAIN, { fetchImpl });
  await client.near({ lat: 51.5, lon: -0.1 });
  await client.near({ lat: 51.5001, lon: -0.1 });
  await client.near({ lat: 51.5002, lon: -0.1 });

  assert.equal(calls, 1, 'must not query on every GPS tick');
});

test('OverpassClient keeps serving stale results when the network dies', async () => {
  let shouldFail = false;
  const fetchImpl = async () => {
    if (shouldFail) throw new Error('offline');
    return {
      ok: true,
      json: async () => ({
        elements: [{ type: 'node', id: 1, lat: 51.5, lon: -0.1, tags: { name: 'Cached' } }],
      }),
    };
  };

  const client = new OverpassClient(CONFIG, CHAIN, { fetchImpl });
  await client.near({ lat: 51.5, lon: -0.1 });

  shouldFail = true;
  const results = await client.near({ lat: 51.5, lon: -0.1 }, { force: true });

  assert.equal(results.length, 1);
  assert.equal(results[0].name, 'Cached');
});

test('OverpassClient shares a single in-flight request', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { ok: true, json: async () => ({ elements: [] }) };
  };

  const client = new OverpassClient(CONFIG, CHAIN, { fetchImpl });
  await Promise.all([
    client.near({ lat: 51.5, lon: -0.1 }),
    client.near({ lat: 51.5, lon: -0.1 }),
    client.near({ lat: 51.5, lon: -0.1 }),
  ]);

  assert.equal(calls, 1);
});

test('OverpassClient throttles retries after a failure', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    throw new Error('offline');
  };

  const client = new OverpassClient(CONFIG, CHAIN, { fetchImpl });
  const position = { lat: 51.5, lon: -0.1 };

  await assert.rejects(() => client.near(position));
  const afterFirst = calls;

  // Simulate a burst of GPS ticks immediately after the failure.
  for (let i = 0; i < 5; i++) {
    await client.near(position).catch(() => {});
  }

  assert.equal(calls, afterFirst, 'must not re-query all mirrors on every tick');
});

test('OverpassClient reports which mirrors failed and why', async () => {
  const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
  const client = new OverpassClient(CONFIG, CHAIN, { fetchImpl });

  const error = await client.near({ lat: 0, lon: 0 }).catch((e) => e);

  assert.equal(error.name, 'OverpassError');
  assert.equal(error.causes.length, CONFIG.overpassEndpoints.length);
  assert.match(error.causes[0].error.message, /429/);
});

test('willQuery reflects the backoff so the UI can stop claiming to search', async () => {
  const fetchImpl = async () => {
    throw new Error('offline');
  };
  const client = new OverpassClient(CONFIG, CHAIN, { fetchImpl });
  const position = { lat: 51.5, lon: -0.1 };

  assert.equal(client.willQuery(position), true, 'true before any attempt');

  await client.near(position).catch(() => {});

  assert.equal(client.willQuery(position), false, 'false while backing off');
  assert.equal(
    client.willQuery(position, Date.now() + 16_000),
    true,
    'true again once the backoff expires'
  );
});
