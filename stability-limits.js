// Above these the pile is unstable. Based on the scenarios in scenarios.js, see decisions.md.
export const STABILITY_LIMITS = {
  overlapP99: 0.25, // fraction of a diameter
  overlapMax: 0.5,
  speedMedian: 0.3, // diameters per step
  speedLimited: 0.01, // fraction of the touching particles
  maxPerCell: 8,
};
