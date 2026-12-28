import { GLOBALS_STRUCT, PARTICLE_STRUCT, CLAMP_TO_BOX_FN } from "../shader-structs.js";

const shader = /*wgsl*/`
  const MAX_PARTICLES_PER_CELL: u32 = 30; // 1024 * 1024 * 30 * 4 bytes is close to the 128MiB max storage size, so SIZE <= 1024
  const offsets = array<vec2<i32>, 9>(
    vec2(-1, -1), vec2(0, -1), vec2(1, -1),  // Top neighbors
    vec2(-1, 0), vec2(0, 0), vec2(1, 0),     // Left and Right
    vec2(-1, 1), vec2(0, 1), vec2(1, 1)      // Bottom neighbors
  );

  // Storage Buffers
  @group(0) @binding(0) var<storage, read_write> particles: array<Particle>; 
  @group(0) @binding(1) var<uniform> globals: GlobalVars;
  @group(0) @binding(2) var<storage, read_write> grid: array<u32>; // Stores particle indices, up to 30 per cell
  @group(0) @binding(3) var<storage, read_write> grid_count: array<atomic<u32>>; // Particle count per cell
  @group(0) @binding(5) var<storage, read_write> collision_count: atomic<u32>; 

  ${GLOBALS_STRUCT}
  ${PARTICLE_STRUCT}
  ${CLAMP_TO_BOX_FN}
  // Get byte index of grid[0 -> SIZE] in the array
  // The array is concatenated rows
  // with each cell taking (x + y) * 30 bytes.
  // pos is expected to be a position on the grid [0,SIZE]
  fn arrayIndexOffset(array_index: u32) -> u32 {
    return array_index * MAX_PARTICLES_PER_CELL; 
  }

  fn arrayIndex(grid_pos: vec2i) -> u32 {
    return u32(grid_pos.x + (grid_pos.y * globals.size));
  }

  // Positions are non-negative fixed point, so the shift equals floor(position / scale).
  fn positionOnGrid(pos: vec2i) -> vec2i {
    return pos >> vec2u(globals.shift);
  }

  // Displacement for p1 caused by overlapping p2 (zero if they don't touch).
  // Each particle of a pair computes its own half, so the pair is pushed apart symmetrically.
  // Returned in world units (diameters).
  fn displacement(p1: Particle, p2: Particle) -> vec2f {
    // Subtract in fixed point (exact, can't overflow: positions are < 2^30), then convert only the
    // small difference to f32. Multiplying by a power of two is exact, so precision is the same
    // everywhere in the box, unlike subtracting two large f32 positions.
    let diff = vec2f(p1.position - p2.position) * globals.inv_scale;
    let sq_diff = dot(diff, diff);

    // Each particle has a diameter of 1, so they collide when their distance < 1.
    // Compare squared values to avoid a sqrt() for the common no-hit case.
    // sq_diff == 0 is the particle itself (or an exact overlap, which has no direction).
    if (sq_diff >= 1 || sq_diff == 0) { return vec2f(0, 0); }

    // This does not take the case into account where particles could move past eachothers center.
    // When this happens particles will be pushed away from eachother in a direction aligning with their current velocity.
    let distance = sqrt(sq_diff);
    // (diff / distance) is the unit direction, (1 - distance) the overlap.
    // Move half the overlap (the neighbour moves the other half), at 50% for stability.
    // The corrections from all neighbours are summed (Jacobi). In a packed pile every particle has
    // ~6 contacts, and above ~50% the summed pushes overshoot, so the jitter grows every step
    // until the pile explodes. The solver iterations in engine.js make up for the softer push.
    return diff * ((1 - distance) / distance * 0.5 * 0.5);
  }

  @compute @workgroup_size(64)
  fn main(@builtin(global_invocation_id) id: vec3<u32>) {
      if(id.x >= arrayLength(&particles)){return;}

      let particle_index = id.x;
      let p = particles[particle_index];
      let grid_position = positionOnGrid(p.position);

      // Sum the displacement from every neighbour, then write once.
      // Each thread only writes its own particle: no write races and no atomics on positions.
      var total = vec2f(0, 0);
      var hits: u32 = 0;
      for (var i: u32 = 0; i < 9; i = i + 1) {
        let cell = grid_position + offsets[i];
        // A u32 cast turns -1 into a huge value, so one compare per axis checks both bounds.
        if (u32(cell.x) >= u32(globals.size) || u32(cell.y) >= u32(globals.size)) { continue; }

        let count_index = arrayIndex(cell);
        let flat_grid_index = arrayIndexOffset(count_index);
        // The grid is not modified in this pass, so the atomic load is safe.
        let n_count = min(atomicLoad(&grid_count[count_index]), MAX_PARTICLES_PER_CELL);

        for (var c: u32 = 0; c < n_count; c = c + 1) {
          let d = displacement(p, particles[grid[flat_grid_index + c]]);
          if (d.x != 0 || d.y != 0) { hits = hits + 1; }
          total = total + d;
        }
      }

      if (hits > 0) {
        atomicAdd(&collision_count, hits);
        // Collision can push a particle out of the box. Clamp like the gravity pass does, so the
        // grid lookups never see a position outside [0, SIZE).
        // Back to fixed point. round() instead of a truncating cast, so small pushes aren't shrunk towards 0.
        let push = vec2i(round(total * globals.scale));
        particles[particle_index].position = clamp_to_box(p.position + push, particle_index);
      }
  }
`

export default class CollisionPass {

  constructor(device, globalsBuffer, particleBuffer, gridBuffer, gridCountBuffer, particleCount, workgroupCount) {
    this.pipeline = this._pipeline(device);
    this.collisionCountBuffer = this._collisionCountBuffer(device);
    this.collisionCountDebugBuffer = this._collisionCountDebugBuffer(device)

    this.bindGroup = this._bindGroup(device, globalsBuffer, particleBuffer, gridBuffer, gridCountBuffer, this.collisionCountBuffer, this.pipeline);
    this.workgroupCount = workgroupCount;
  }

  debug(on, physicsScale) {
    this.physicsScale = physicsScale;
    this._debug = on;
  }

  async debugLog() {
    if (!this._debug) {
      console.log("debug not enabled on CollisionPass")
      return;
    }

    console.log("### logging displacements ###")

    await this.collisionCountDebugBuffer.mapAsync(GPUMapMode.READ);
    const collisionCount = new Uint32Array(this.collisionCountDebugBuffer.getMappedRange().slice()); //copy data
    this.collisionCountDebugBuffer.unmap(); // give control back to gpu
    console.log(`collisions: ${collisionCount[0]}`);
  }

  pass(commandEncoder) {
    // wipe buffers to remove data from previous pass
    commandEncoder.clearBuffer(this.collisionCountBuffer);

    const pass = commandEncoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(this.workgroupCount);
    pass.end();

    if (this._debug) {
      // Encode a command to copy the results to a mappable buffer.
      commandEncoder.copyBufferToBuffer(this.collisionCountBuffer, 0, this.collisionCountDebugBuffer, 0, this.collisionCountDebugBuffer.size);
    }
  }

  _pipeline(device) {
    const module = device.createShaderModule({
      label: 'collision-pass.js',
      code: shader,
    });

    return device.createComputePipeline({
      layout: "auto",
      compute: { module: module, entryPoint: "main" }
    });
  }

  _bindGroup(device, globalsBuffer, particleBuffer, gridBuffer, gridCountBuffer, collisionCountBuffer, pipeline) {
    return device.createBindGroup({
      label: 'collision-bindgroup',
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: particleBuffer } },
        { binding: 1, resource: { buffer: globalsBuffer } },
        { binding: 2, resource: { buffer: gridBuffer } },
        { binding: 3, resource: { buffer: gridCountBuffer } },
        { binding: 5, resource: { buffer: collisionCountBuffer } },
      ]
    });
  }

  _collisionCountBuffer(device) {
    // create a buffer on the GPU to get a copy of the results
    return device.createBuffer({
      label: 'collision count buffer',
      size: 8, // 1 u32 of 4 bytes. and empty space because the minimum is 8
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
  }

  _collisionCountDebugBuffer(device) {
    // create a buffer on the GPU to get a copy of the results
    return device.createBuffer({
      label: 'collision count debug buffer',
      size: 8, // 1 u32 of 4 bytes. and empty space because the minimum is 8
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }
}