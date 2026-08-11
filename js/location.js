/**
 * location.js — thin wrapper over navigator.geolocation.watchPosition.
 *
 * Exists so the rest of the app deals in plain { lat, lon, accuracy } objects
 * and never has to think about the Geolocation API's callback shape or its
 * numeric error codes.
 */

/** Map a GeolocationPositionError to something worth showing a human. */
export function describeGeolocationError(error) {
  switch (error?.code) {
    case 1: // PERMISSION_DENIED
      return 'Location permission denied. Enable it in your browser settings and reload.';
    case 2: // POSITION_UNAVAILABLE
      return 'Location unavailable — no GPS fix yet. Try moving outdoors.';
    case 3: // TIMEOUT
      return 'Timed out waiting for a location fix.';
    default:
      return error?.message || 'Could not get your location.';
  }
}

export class LocationWatcher {
  constructor({ config, onPosition, onError } = {}) {
    this.options = config?.geolocation ?? { enableHighAccuracy: true };
    this.onPosition = onPosition ?? (() => {});
    this.onError = onError ?? (() => {});
    this.watchId = null;
  }

  get isSupported() {
    return typeof navigator !== 'undefined' && 'geolocation' in navigator;
  }

  start() {
    if (this.watchId !== null) return;
    if (!this.isSupported) {
      this.onError(new Error('Geolocation is not supported by this browser.'));
      return;
    }

    this.watchId = navigator.geolocation.watchPosition(
      (position) => {
        this.onPosition({
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          accuracy: position.coords.accuracy,
          timestamp: position.timestamp,
        });
      },
      (error) => this.onError(new Error(describeGeolocationError(error)), error),
      this.options
    );
  }

  stop() {
    if (this.watchId === null) return;
    navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
  }
}
