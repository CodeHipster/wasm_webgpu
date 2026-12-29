// Positions are stored as fixed-point i32: a world position (in particle diameters) times 2^shift.
// The world is [0, SIZE), so with SIZE = 2^n the largest position is 2^(POSITION_BITS).
// Keeping that at 2^30 leaves a bit of i32 headroom (2^31) for the Verlet step
// (position + velocity + gravity) before it is clamped back into the box.
export const POSITION_BITS = 30;

// Smallest number of fraction bits we accept. 2^8 = 256 steps per diameter is already coarse.
const MIN_FRACTION_BITS = 8;

// Fraction bits for a world of `size` diameters. `size` has to be a power of two,
// so the scale is a power of two too: cell lookups become a shift and int <-> float conversions are exact.
export function fractionBits(size) {
  const log2 = Math.log2(size);
  if (!Number.isInteger(log2) || size < 2) {
    throw new Error(`SIZE must be a power of two (>= 2), got ${size}`);
  }
  const shift = POSITION_BITS - log2;
  if (shift < MIN_FRACTION_BITS) {
    throw new Error(`SIZE ${size} is too large: only ${shift} fraction bits left (minimum ${MIN_FRACTION_BITS})`);
  }
  return shift;
}
