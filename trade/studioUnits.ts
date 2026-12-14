export type CalibrationUnits = 'm' | 'ft';

const METERS_PER_INCH = 0.0254;

export function metersToFeetInches(meters: number): { feet: number; inches: number } {
  const totalInches = Math.round(meters / METERS_PER_INCH);
  const feet = Math.floor(totalInches / 12);
  const inches = totalInches - feet * 12;
  return { feet, inches };
}

export function feetInchesToMeters(feet: number, inches: number): number | undefined {
  if (!Number.isFinite(feet) && !Number.isFinite(inches)) return undefined;
  const safeFeet = Number.isFinite(feet) && feet > 0 ? feet : 0;
  const safeInches = Number.isFinite(inches) && inches > 0 ? inches : 0;
  const totalInches = safeFeet * 12 + safeInches;
  if (totalInches <= 0) return undefined;
  return Math.round(totalInches * METERS_PER_INCH * 1000) / 1000;
}
