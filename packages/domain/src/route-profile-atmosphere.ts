import { PROFILE_MAX_FT, PROFILE_MIN_FT } from './route-profile-bounds.js';

const lapse = 6.87535e-6, exponent = 4.2561 / 2, integralPower = 1 - exponent;

/** Low-speed IAS≈CAS, standard-atmosphere TAS at the aircraft's altitude. */
export function planningTas(iasKt: number, altitudeFt: number): number {
  return iasKt * Math.pow(1 - lapse * Math.max(PROFILE_MIN_FT, Math.min(PROFILE_MAX_FT, altitudeFt)), -exponent);
}

/** Integral of TAS/IAS with respect to height. In this coordinate a constant
 * IAS and ft/min give a constant still-air distance gradient, so the existing
 * envelope solver remains exact without iterating the still-air profile. */
export const performanceHeight = (altitudeFt: number) => -Math.expm1(integralPower * Math.log1p(-lapse * altitudeFt)) / (lapse * integralPower);
export const altitudeFromPerformance = (height: number) => -Math.expm1(Math.log1p(-height * lapse * integralPower) / integralPower) / lapse;
