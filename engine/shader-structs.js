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
    stiffness: f32,      // fraction of the overlap that collision resolves per solver iteration, 0..1
    // 4 bytes of padding (implicit) to reach 48 bytes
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
// Each particle gets its own wall, up to 1/16 of a diameter inside the box. With one exact wall, every
// clamped particle shares the same x (or y): their pushes are then purely along the wall, so a
// perfectly aligned column forms and nothing (fixed point is exact) ever knocks it over.
//
// The offset for y is the inverse of the one for x: a particle that can get deeper into a corner sideways
// gets less deep vertically. With the same offset for both, the particles with offset 0 all end up on one
// point in the corner. Nothing separates particles at exactly the same position, so they stack up there.
//
// The inset only moves walls inwards, so grid lookups still stay within [0, SIZE).
export const CLAMP_TO_BOX_FN = /*wgsl*/`
  fn clamp_to_box(pos: vec2i, particle_index: u32) -> vec2i {
    // Knuth hash of the index: every fixed-point value within 1/16 diameter (65536 values at size 1024).
    let h = (particle_index * 2654435761u) >> (36u - globals.shift); // shift is 8..29, see fixed-point.js
    let max_inset = (1u << (globals.shift - 4u)) - 1u;
    let inset = vec2i(vec2u(h, max_inset - h));
    return clamp(pos, vec2i(globals.min) + inset, vec2i(globals.max) - inset);
  }
`;

// Speed limit in diameters per step. A particle that passes the center of another one within a step is pushed further in
// the direction it was going, so without a limit it keeps speeding up. See decision 15 in decisions.md.
export const MAX_SPEED = 0.75;

// The Verlet step: velocity plus gravity, before and after the speed limit. In fixed point per step.
// Shared by the gravity pass, which applies the limit, and the stats pass, which counts how often that happens.
// Needs a module-scope `globals: GlobalVars`.
export const VELOCITY_FNS = /*wgsl*/`
  const MAX_SPEED: f32 = ${MAX_SPEED};

  fn next_velocity(p: Particle) -> vec2i {
    return p.position - p.prev_position + globals.gravity_step;
  }

  // Squared, in diameters per step. A sqrt() is only needed for the few particles above the limit.
  fn speed_sq(velocity: vec2i) -> f32 {
    let v = vec2f(velocity) * globals.inv_scale;
    return dot(v, v);
  }

  // Below the limit the velocity is returned as it was, so integration stays exact.
  fn limit_velocity(velocity: vec2i) -> vec2i {
    let sq = speed_sq(velocity);
    if (sq <= MAX_SPEED * MAX_SPEED) { return velocity; }
    return vec2i(round(vec2f(velocity) * (MAX_SPEED / sqrt(sq))));
  }
`;

// Slots per grid cell. Particles that do not fit are left out of collision. With 8, a grid of size 2048 exactly fits
// the default 128 MiB storage buffer limit. See decision 9 in decisions.md.
export const MAX_PARTICLES_PER_CELL = 8;

// Grid lookups, shared by every pass that uses the grid. Needs a module-scope `globals: GlobalVars`.
// The grid is an array of rows. Each cell has MAX_PARTICLES_PER_CELL slots, starting at
// cellIndex(cell) * MAX_PARTICLES_PER_CELL.
export const GRID_FNS = /*wgsl*/`
  const MAX_PARTICLES_PER_CELL: u32 = ${MAX_PARTICLES_PER_CELL};
  const OWN_CELL: u32 = 4; // index in offsets
  const offsets = array<vec2<i32>, 9>(
    vec2(-1, -1), vec2(0, -1), vec2(1, -1),
    vec2(-1, 0), vec2(0, 0), vec2(1, 0),
    vec2(-1, 1), vec2(0, 1), vec2(1, 1)
  );

  // Positions are non-negative fixed point, so the shift equals floor(position / scale).
  fn positionOnGrid(pos: vec2i) -> vec2i {
    return pos >> vec2u(globals.shift);
  }

  // A u32 cast turns -1 into a huge value, so one compare per axis checks both bounds.
  fn insideGrid(cell: vec2i) -> bool {
    return u32(cell.x) < u32(globals.size) && u32(cell.y) < u32(globals.size);
  }

  fn cellIndex(cell: vec2i) -> u32 {
    return u32(cell.x + cell.y * globals.size);
  }
`;
