# Fast Food Compass

A static PWA that points an arrow at the nearest branch of one fast food chain,
with live distance. No backend, no database, no API keys, no accounts.

This is the MVP and stepping stone toward a later two-person location-sharing
"partner compass" app. The bearing, heading and compass-rendering code is
written to be lifted directly into that project — see
[Reusing this](#reusing-this-in-the-partner-compass-project).

---

## Status

| Area | State |
|---|---|
| Geometry, smoothing, Overpass query/cache logic | Done, 50 unit tests passing |
| App shell, PWA manifest, service worker, icons | Done, verified in a headless browser |
| Overpass query against the live API | Verified — 10 real outlets in central London |
| Bearing → arrow pipeline in a browser | Verified against synthetic sensor events |
| **Compass heading on a real phone** | **Not verified — needs you and a handset** |

The heading pipeline is the one part that cannot be tested anywhere except a
real device on HTTPS. Everything it depends on (the bearing maths, the angle
smoothing, the event→heading conversion) *is* covered by tests, so if the arrow
misbehaves on-device the problem is almost certainly platform behaviour rather
than arithmetic.

---

## Quick start

```bash
npm test          # run the unit suite (no dependencies, uses node:test)
npm run serve     # static server on http://localhost:8080
npm run icons     # regenerate the PNG icon set
```

`npm run serve` is only good for checking layout and module loading. **The
compass will not work over plain HTTP or on desktop** — device orientation
requires a secure context and actual sensors. To test properly, deploy (below)
and open the HTTPS URL on your phone.

---

## Deploying to GitHub Pages

The repo *is* the site — there is no build step.

1. Push to `main`.
2. Repository → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. `.github/workflows/deploy.yml` runs the tests, then publishes the repo root.

The site then lives at `https://<user>.github.io/<repo>/`. Every path in the
project is relative precisely so it works from that subdirectory — if you ever
add an absolute `/foo` path, it will break on Pages.

---

## How it works

```
watchPosition ──► OverpassClient ──► findNearest ──► bearing ─┐
   (location.js)     (overpass.js)      (geo.js)              │
                                                              ├─► arrow rotation
DeviceOrientation ──► readHeadingFromEvent ──► AngleSmoother ─┘     (compass.js)
   (heading.js)          (heading.js)          (smoothing.js)
```

Arrow rotation is simply `target bearing − device heading`, both measured
clockwise from true north.

| File | Responsibility |
|---|---|
| `js/geo.js` | Haversine distance, initial bearing, nearest-of, formatting. Pure. |
| `js/smoothing.js` | Angular low-pass filter and interference detection. Pure. |
| `js/declination.js` | Magnetic→true north correction. Pure. |
| `js/overpass.js` | Query building, mirror failover, movement-based caching. |
| `js/heading.js` | iOS/Android device orientation, normalised to one reading. |
| `js/location.js` | `watchPosition` wrapper. |
| `js/compass.js` | All DOM writes. No logic. |
| `js/app.js` | Wiring and shared state. |
| `js/config.js` | Every tunable, including which chain is active. |

### Changing the chain

`js/config.js`:

```js
export const ACTIVE_CHAIN = CHAINS.burgerking;
```

Four chains are pre-defined. A picker UI is deliberately out of scope for this
MVP. Each chain carries a `brand:wikidata` ID plus a name/brand regex, and the
query unions all three — so inconsistent OSM tagging (or a wrong wikidata ID)
degrades to name matching instead of returning nothing.

The query uses `nwr` (nodes *and* ways *and* relations) with `out center`
rather than querying nodes alone. This is not belt-and-braces: of the 10
McDonald's found within 1.5 km of Charing Cross, **6 were mapped as ways** —
building outlines rather than points. A node-only query would silently miss
most branches.

---

## Things that will bite you

**iOS permission must come from a real tap.**
`DeviceOrientationEvent.requestPermission()` rejects unless it is called
synchronously inside a genuine user gesture. That is the entire reason the
"Enable compass" button exists — it is shown only on platforms that gate
orientation this way. Do not add an `await` before the `requestPermission()`
call in `enableCompass()`; that spends the gesture and the prompt silently
fails.

**iOS and Android disagree about north.**
Safari's `webkitCompassHeading` is already true-north corrected by the OS.
Android's `alpha` is anticlockwise from *magnetic* north, so it needs both
`360 - alpha` and a declination correction. `readHeadingFromEvent` normalises
both into one shape and flags which you got via `isTrueNorth`.

**Declination is not what you would guess — read this before enabling it.**
The obvious offline approach (a centered tilted-dipole model) is badly wrong
over Europe. Measured against known values, it lands:

| | model | actual | error |
|---|---|---|---|
| London | −15.0° | ~+0.6° | ~16° |
| Stockholm | −17.7° | ~+7.5° | ~25° |
| New York | +0.3° | ~−13° | ~13° |
| Seattle | +11.8° | ~+15.4° | ~4° |

A 25° error points the arrow at the wrong side of the street. Real declination
across the UK and much of western Europe is within a degree or two of zero, so
**doing nothing beats the dipole model** in exactly the places this was likely
to be used first. Hence `declination.mode` defaults to `'none'`.

If you are somewhere declination actually matters, look it up once at
[NOAA](https://ngdc.noaa.gov/geomag/calculators/magcalc.shtml) or
[BGS](https://geomag.bgs.ac.uk/data_service/models_compass/gma_calc.html) and set:

```js
declination: { mode: 'manual', manualDegrees: 15.4 }   // east-positive
```

That is accurate, offline, private, and stable across a whole city. Doing it
*properly* worldwide means shipping the World Magnetic Model's ~180
coefficients; `resolveDeclination` is the seam to drop that in behind, and no
call site would change.

**Never smooth angles as plain numbers.**
Averaging 359° and 1° arithmetically gives 180° — the arrow flips backwards
every time you face north. `AngleSmoother` filters the unit vector
`(cos θ, sin θ)` instead. There is a regression test for exactly this.

**CSS rotation must be unwrapped.**
Writing `rotate(359deg)` then `rotate(1deg)` makes the arrow spin 358° the
wrong way. `CompassView` accumulates the shortest signed delta into a
continuous angle rather than writing the raw bearing.

**Overpass will rate-limit you.**
Public instances return 429 freely (this was hit repeatedly while developing).
Mitigations, all already in place: three mirrors tried in order, a 500 m
movement threshold before re-querying, a 60 s hard floor between calls, a
shared in-flight promise, and stale-results-on-failure so a rejected request
never blanks the screen.

One quirk worth knowing if you test the API outside a browser: `overpass-api.de`
returns **406 Not Acceptable** to requests with no `User-Agent`. Browsers always
send one, so the app is unaffected — but `curl`/Node probes need the header set
explicitly.

**Magnetic interference is real.** `AngleActivityMonitor` watches for a heading
that has not moved more than 1.5° in 8 seconds and surfaces an on-screen note
suggesting a figure-of-eight calibration. iOS's `webkitCompassAccuracy` is also
surfaced, and a negative value is treated as "no reading" rather than as north.

---

## Reusing this in the partner compass project

`geo.js`, `smoothing.js`, `declination.js`, `heading.js` and `compass.js` have
no knowledge of fast food, Overpass, or each other's internals — they only ever
exchange `{ lat, lon }` objects and plain angles. To retarget the compass at a
person instead of a burger, swap the one line in `app.js` that decides the
target position and leave the rest alone.

What will need to be new in that project: the transport for the other person's
position, the encryption around it, and pairing. None of it touches these
modules.

---

## Testing on a phone

1. Deploy to Pages and open the HTTPS URL on the handset.
2. Grant location, then tap **Enable compass** (iOS).
3. Sanity-check north: the dial's `N` marker should stay pointing at real north
   as you turn. If it lags, lower `smoothing.alpha`; if it jitters, raise it.
4. Walk 50 m and confirm the distance readout tracks.
5. Face the target's real direction and confirm the arrow points straight up.

If the arrow is consistently off by a fixed amount, that is a declination or
screen-orientation issue, not a bearing bug — check `declination.mode` first.

---

## Licence & attribution

MIT. POI data © [OpenStreetMap](https://www.openstreetmap.org/copyright)
contributors, served via [Overpass](https://overpass-api.de/). The
OpenStreetMap attribution in the footer is a licence condition — leave it in.
