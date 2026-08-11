/**
 * app.js — wiring. Holds the small amount of shared state and connects the
 * position stream, the POI lookup, the heading stream and the view.
 *
 * Deliberately the only module that knows about all of the others.
 */

import { CONFIG, ACTIVE_CHAIN } from './config.js';
import { findNearest } from './geo.js';
import { resolveDeclination, magneticToTrue } from './declination.js';
import { LocationWatcher } from './location.js';
import { OverpassClient } from './overpass.js';
import { HeadingSource, needsPermission, isSupported } from './heading.js';
import { CompassView } from './compass.js';

const state = {
  position: null,
  heading: null,
  isTrueNorth: false,
  target: null,
  searching: false,

  /**
   * Geolocation failures only. POI failures deliberately live on the Overpass
   * client instead, because only it knows whether a call actually hit the
   * network. Both used to share one field that every position update cleared,
   * and with enableHighAccuracy those ticks arrive constantly — so the POI
   * error was wiped a fraction of a second after it appeared and the screen
   * sat on "Looking for…" with nothing to explain itself.
   */
  positionError: null,
  /**
   * Set once orientation is permitted, so the compass can be restarted after
   * backgrounding without asking again. On iOS the permission survives for the
   * page's lifetime, but re-requesting outside a tap would fail — so we must
   * remember rather than re-ask.
   */
  compassEnabled: false,
};

const view = new CompassView(document);
const overpass = new OverpassClient(CONFIG, ACTIVE_CHAIN);

/* ------------------------------------------------------------------------ */
/* Rendering                                                                  */
/* ------------------------------------------------------------------------ */

function render() {
  if (state.target) {
    view.setTargetName(state.target.point.name);
    view.setDistance(state.target.distance);
    view.setArrow(state.target.bearing, state.heading);
  } else {
    view.setDistance(NaN);
    view.setArrow(NaN, NaN);
  }

  view.setDial(state.heading);
  view.setStatus(describeStatus());
}

function describeStatus() {
  if (state.positionError) return state.positionError;
  if (!state.position) return 'Waiting for a location fix…';
  if (state.searching) return `Looking for ${ACTIVE_CHAIN.label}…`;

  // Ranked below "searching" so a transient failure mid-retry does not shout,
  // but above the empty-result message — "none nearby" would be a lie when the
  // lookup never actually succeeded.
  if (overpass.lastError) return describeOverpassFailure(overpass.lastError);

  if (!state.target) return `No ${ACTIVE_CHAIN.label} within ${CONFIG.searchRadiusM / 1000} km.`;
  if (state.heading === null) return 'Waiting for compass…';
  return 'Follow the arrow';
}

/* ------------------------------------------------------------------------ */
/* Position → nearest outlet                                                  */
/* ------------------------------------------------------------------------ */

async function handlePosition(position) {
  state.position = position;

  // Only the position error clears here. The POI error must survive GPS ticks
  // or it is never on screen long enough to read.
  state.positionError = null;

  // Recompute against cached results immediately: the target and distance
  // should track every GPS tick even when we do not re-query Overpass.
  updateTarget();

  // Flag the search before the first paint, so the very first fix shows
  // "Looking for…" rather than a bare dash. Do not claim to be searching if
  // the client is in its post-failure backoff and will not actually query.
  state.searching = overpass.results.length === 0 && overpass.willQuery(position);
  render();

  try {
    await overpass.near(position);
  } catch (error) {
    // The client records the failure itself; nothing to store here. Rethrowing
    // or stashing a copy is what let a later throttled call clear it.
    console.error(error);
  } finally {
    state.searching = false;
    updateTarget();
    render();
  }
}

/** Turn an Overpass failure into something diagnosable from the screen. */
function describeOverpassFailure(error) {
  const causes = error?.causes ?? [];
  if (!causes.length) return error?.message || 'Could not reach OpenStreetMap.';

  const reasons = [...new Set(causes.map((c) => c.error?.message || 'failed'))];
  return `OpenStreetMap lookup failed (${causes.length} mirrors): ${reasons.join(', ')}. Retrying shortly.`;
}

function updateTarget() {
  if (!state.position) return;
  state.target = findNearest(state.position, overpass.results);
}

function handlePositionError(error) {
  state.positionError = error.message;
  render();
}

/* ------------------------------------------------------------------------ */
/* Heading                                                                    */
/* ------------------------------------------------------------------------ */

function handleHeading(reading) {
  // iOS hands back true north already; Android's alpha is magnetic.
  if (reading.isTrueNorth || !state.position) {
    state.heading = reading.heading;
  } else {
    const declination = resolveDeclination(
      state.position.lat,
      state.position.lon,
      CONFIG.declination
    );
    state.heading = magneticToTrue(reading.heading, declination);
  }
  state.isTrueNorth = reading.isTrueNorth;

  if (reading.isStuck) {
    view.setNotice(
      'Compass looks stuck — magnetic interference. Step away from metal or electronics, or wave the phone in a figure of eight.'
    );
  } else if (reading.poorAccuracy) {
    view.setNotice('Compass needs calibrating — move the phone in a figure of eight.');
  } else {
    view.setNotice(null);
  }

  render();
}

function handleHeadingStatus(status, detail) {
  switch (status) {
    case 'denied':
      view.setNotice('Compass permission denied. Reload the page to try again.');
      view.showEnableButton(true);
      break;
    case 'unsupported':
      view.setNotice(
        'No compass on this device. Open this page on a phone over HTTPS — orientation sensors need a secure context.'
      );
      break;
    case 'silent':
      view.setNotice(
        'No compass data. On Android this can mean the device has no magnetometer; on desktop it is expected.'
      );
      break;
    case 'active':
      view.setNotice(null);
      view.showEnableButton(false);
      break;
    default:
      break;
  }
  if (detail) console.warn('heading status', status, detail);
  render();
}

const heading = new HeadingSource({
  config: CONFIG,
  onHeading: handleHeading,
  onStatus: handleHeadingStatus,
});

const locationWatcher = new LocationWatcher({
  config: CONFIG,
  onPosition: handlePosition,
  onError: handlePositionError,
});

/* ------------------------------------------------------------------------ */
/* Start-up                                                                   */
/* ------------------------------------------------------------------------ */

/**
 * iOS refuses DeviceOrientationEvent.requestPermission() unless it is called
 * from inside a real user gesture, so the button is the entry point there.
 * Everywhere else we can start immediately.
 */
async function enableCompass() {
  const granted = await heading.requestPermission();
  if (!granted) return;

  state.compassEnabled = true;
  heading.start();
}

function init() {
  view.setChainLabel(ACTIVE_CHAIN.label);
  view.showEnableButton(needsPermission());

  document.getElementById('enable-button')?.addEventListener('click', enableCompass);

  locationWatcher.start();

  // Platforms without a permission gate can start listening straight away.
  if (!needsPermission() && isSupported()) {
    state.compassEnabled = true;
    heading.start();
  }

  // Pause sensors while backgrounded; they are a meaningful battery draw.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      heading.stop();
      locationWatcher.stop();
      return;
    }

    locationWatcher.start();

    // Restart on the strength of the permission we already hold. Checking
    // needsPermission() here instead would strand iOS users with a dead
    // compass after every trip to the home screen.
    if (state.compassEnabled) heading.start();
  });

  render();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // Relative path keeps this working under a GitHub Pages project subpath.
    navigator.serviceWorker.register('sw.js').catch((error) => {
      console.warn('Service worker registration failed:', error);
    });
  });
}
