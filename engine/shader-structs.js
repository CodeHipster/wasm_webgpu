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
    particle_count: u32, // live particles. The particle buffer is larger, to leave room for faucets.
    // 8 bytes of padding (implicit) to reach 48 bytes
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

// Keeps a particle inside the box. Shared by every pass that moves particles, so the walls stay identical.
// Needs a module-scope `globals: GlobalVars` (WGSL doesn't care about declaration order).
//
// Each particle gets its own wall, 0-15/256 of a diameter inside the box. With one exact wall, every
// clamped particle shares the same x (or y): their pushes are then purely along the wall, so a
// perfectly aligned column forms and nothing (fixed point is exact) ever knocks it over.
// The inset only moves walls inwards, so grid lookups still stay within [0, SIZE).
export const CLAMP_TO_BOX_FN = /*wgsl*/`
  fn clamp_to_box(pos: vec2i, particle_index: u32) -> vec2i {
    let h = (particle_index * 2654435761u) >> 28u;    // Knuth hash of the index: 0..15
    let inset = i32(h << (globals.shift - 8u));        // shift >= 8, see fixed-point.js
    return clamp(pos, vec2i(globals.min + inset), vec2i(globals.max - inset));
  }
`;
