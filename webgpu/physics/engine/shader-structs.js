// WGSL structs shared by every shader. Keep in sync with globals-buffer.js and particle-buffer.js.

// Uniform buffer layout (48 bytes, multiple of 16). See globals-buffer.js.
export const GLOBALS_STRUCT = /*wgsl*/`
  struct GlobalVars {
    gravity_step: vec2i, // gravity per step (already multiplied by dt²), fixed point
    min: i32,            // lowest allowed particle position, fixed point
    max: i32,            // highest allowed particle position, fixed point
    size: i32,           // world size in particle diameters, a power of two. Also the grid width.
    shift: u32,          // fixed-point fraction bits: (position >> shift) is the grid cell
    scale: f32,          // 2^shift: fixed-point units per particle diameter
    inv_scale: f32,      // 1 / 2^shift: fixed point -> world units (exact, power of two)
    inv_ref_speed_sq: f32, // 1 / |velocity after 2 s of free fall|², fixed point per step. For coloring.
    // 12 bytes of padding (implicit) to reach 48 bytes
  };
`;

// Particle layout (16 bytes). Positions are fixed point: world position * 2^shift.
// Velocity is implicit: position - prev_position (Verlet).
export const PARTICLE_STRUCT = /*wgsl*/`
  struct Particle {
    position: vec2i,
    prev_position: vec2i,
  };
`;
