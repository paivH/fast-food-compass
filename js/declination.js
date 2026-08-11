/**
 * declination.js — magnetic-to-true north correction.
 *
 * Magnetometers point at magnetic north; great-circle bearings are relative to
 * true north. The difference is the magnetic declination, and it varies from
 * ~0° in western Europe to >15° on the US west coast.
 *
 * ---------------------------------------------------------------------------
 * WHY THERE IS NO BUILT-IN WORLD MODEL HERE
 * ---------------------------------------------------------------------------
 * Doing this properly means evaluating the World Magnetic Model — ~180
 * spherical-harmonic coefficients, re-issued every five years. That is a real
 * data dependency, not something to approximate casually.
 *
 * The tempting shortcut is a centered tilted-dipole model: treat the field as a
 * bar magnet and take the bearing to the geomagnetic pole. It needs no data
 * table, but it ignores the non-dipole field, which over Europe is large.
 * Measured against known declinations, `dipoleDeclination` below lands roughly:
 *
 *     London      -15.0°   (actual ~ +0.6°)    off by ~16°
 *     Stockholm   -17.7°   (actual ~ +7.5°)    off by ~25°
 *     New York     +0.3°   (actual ~ -13°)     off by ~13°
 *     Seattle     +11.8°   (actual ~ +15.4°)   off by ~4°
 *     Sydney       +8.4°   (actual ~ +12.7°)   off by ~4°
 *
 * A 25° error points the arrow at the wrong side of the street. Since real
 * declination across the UK and much of Europe is within a degree or two of
 * zero, *doing nothing* beats the dipole model over much of the world.
 *
 * Hence the default mode is 'none'. The accurate, dependency-free, and
 * privacy-preserving option is 'manual': look your local declination up once
 * (NOAA https://ngdc.noaa.gov/geomag/calculators/magcalc.shtml, or BGS
 * https://geomag.bgs.ac.uk/data_service/models_compass/gma_calc.html) and paste
 * the number into config.js. It is stable to within a fraction of a degree over
 * a whole city and drifts only a few tenths of a degree per year.
 *
 * If you later want worldwide accuracy without a manual step, drop a WMM
 * implementation in behind `resolveDeclination` — the call site never changes.
 */

import { initialBearing, normalizeDegrees } from './geo.js';

/**
 * Geomagnetic (dipole) north pole, approximate recent epoch.
 * Note this is the *dipole* pole, not the magnetic dip pole in the Arctic Ocean.
 */
const GEOMAGNETIC_POLE = { lat: 80.7, lon: -72.7 };

/**
 * Rough declination from a centered tilted-dipole field, degrees east-positive.
 *
 * For a centered dipole the horizontal field points along the great circle
 * toward the geomagnetic pole, so the declination is simply the bearing to it.
 *
 * ACCURACY IS POOR — see the table above. Provided for completeness and for
 * regions with a weak non-dipole field; not the default for good reason.
 */
export function dipoleDeclination(lat, lon) {
  const bearing = initialBearing({ lat, lon }, GEOMAGNETIC_POLE);
  return bearing > 180 ? bearing - 360 : bearing;
}

/**
 * Resolve the declination to apply at a position, in degrees east-positive.
 *
 * `config` is the `declination` block from config.js:
 *   { mode: 'none' | 'manual' | 'dipole', manualDegrees: number }
 *
 * Unknown modes fall back to 0 rather than throwing — a compass that is
 * uncorrected still works, whereas one that crashes does not.
 */
export function resolveDeclination(lat, lon, config = {}) {
  const { mode = 'none', manualDegrees = 0 } = config;

  switch (mode) {
    case 'manual':
      return Number.isFinite(manualDegrees) ? manualDegrees : 0;
    case 'dipole':
      return dipoleDeclination(lat, lon);
    case 'none':
    default:
      return 0;
  }
}

/**
 * Convert a magnetic heading to a true heading.
 * True = magnetic + declination(east-positive).
 */
export function magneticToTrue(magneticHeading, declinationDegrees) {
  return normalizeDegrees(magneticHeading + declinationDegrees);
}
