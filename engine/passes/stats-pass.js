import { GLOBALS_STRUCT, PARTICLE_STRUCT, GRID_FNS, VELOCITY_FNS } from "../shader-structs.js";

// Overlap: linear buckets of 1% of a diameter.
const OVERLAP_BUCKETS = 100;
// Speed: logarithmic buckets, because jitter (~1e-4 diameters per step) and impacts (~0.75) are far apart.
// The first bucket starts at 2^SPEED_MIN_LOG2 diameters per step and holds everything below it too.
const SPEED_MIN_LOG2 = -16;
const SPEED_BUCKETS_PER_OCTAVE = 8;
const SPEED_BUCKETS = 160; // up to 2^4 diameters per step
// Atomics are integers, so the max overlap is stored as fixed point.
const MAX_SCALE = 2 ** 20;
const HEADER = 3; // u32 values before the histograms

const shader = /*wgsl*/`
  struct Stats {
    max_overlap: atomic<u32>, // fixed point, MAX_SCALE
    speed_limited: atomic<u32>, // particles that will be slowed down by the speed limit in the next step
    max_per_cell: atomic<u32>,
    overlap: array<atomic<u32>, ${OVERLAP_BUCKETS}>,
    speed: array<atomic<u32>, ${SPEED_BUCKETS}>,
  };

  const MAX_SCALE: f32 = ${MAX_SCALE};

  @group(0) @binding(0) var<storage, read> particles: array<Particle>;
  @group(0) @binding(1) var<uniform> globals: GlobalVars;
  @group(0) @binding(2) var<storage, read> grid: array<u32>;
  @group(0) @binding(3) var<storage, read> grid_count: array<u32>;
  @group(0) @binding(4) var<storage, read_write> stats: Stats;

  ${GLOBALS_STRUCT}
  ${PARTICLE_STRUCT}
  ${GRID_FNS}
  ${VELOCITY_FNS}

  @compute @workgroup_size(64)
  fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= globals.particle_count) { return; }
    let p = particles[id.x];
    let grid_position = positionOnGrid(p.position);

    // The smallest distance is the deepest overlap, so one sqrt() at the end is enough.
    var min_sq = 1.0;
    for (var i: u32 = 0; i < 9; i = i + 1) {
      let cell = grid_position + offsets[i];
      if (!insideGrid(cell)) { continue; }
      let cell_index = cellIndex(cell);
      let count = grid_count[cell_index];
      // Not capped, so it shows dropped particles. Load first: nearly all threads can skip the write,
      // and thousands of threads writing the same value is slow. Same for the other maximums.
      if (i == OWN_CELL && count > atomicLoad(&stats.max_per_cell)) { atomicMax(&stats.max_per_cell, count); }

      let first = cell_index * MAX_PARTICLES_PER_CELL;
      for (var c: u32 = 0; c < min(count, MAX_PARTICLES_PER_CELL); c = c + 1) {
        let other = grid[first + c];
        // Compare the index, not the distance: a distance of 0 to another particle is the worst overlap.
        if (other == id.x) { continue; }
        let diff = vec2f(p.position - particles[other].position) * globals.inv_scale;
        min_sq = min(min_sq, dot(diff, diff));
      }
    }

    // Particles without contact are falling. They say nothing about the pile.
    if (min_sq >= 1) { return; }

    let overlap = 1 - sqrt(min_sq);
    let speed = length(vec2f(p.position - p.prev_position) * globals.inv_scale);
    let speed_bucket = (log2(max(speed, exp2(${SPEED_MIN_LOG2}.0))) - ${SPEED_MIN_LOG2}.0) * ${SPEED_BUCKETS_PER_OCTAVE}.0;

    let overlap_fixed = u32(overlap * MAX_SCALE);
    if (overlap_fixed > atomicLoad(&stats.max_overlap)) { atomicMax(&stats.max_overlap, overlap_fixed); }
    // The gravity pass of the next step does the same check on the same values, so this count is exact
    // and the gravity pass itself doesn't have to count anything.
    if (speed_sq(next_velocity(p)) > MAX_SPEED * MAX_SPEED) { atomicAdd(&stats.speed_limited, 1); }
    atomicAdd(&stats.overlap[min(u32(overlap * ${OVERLAP_BUCKETS}.0), ${OVERLAP_BUCKETS - 1}u)], 1);
    atomicAdd(&stats.speed[min(u32(max(speed_bucket, 0)), ${SPEED_BUCKETS - 1}u)], 1);
  }
`;

// Measures how stable the pile is. Only runs on sampled steps, see Engine._sampleDue.
//
// It reuses the grid of the last solver iteration, instead of sorting again. The collision pass has moved
// particles since, so a neighbour can be missed, but only when its last push was larger than the overlap.
// Deep overlaps, the ones that matter, are always found.
export default class StatsPass {

  constructor(device, globalsBuffer, particleBuffer, gridBuffer, gridCountBuffer, workgroupCount) {
    const size = 4 * (HEADER + OVERLAP_BUCKETS + SPEED_BUCKETS);
    this.statsBuffer = device.createBuffer({
      label: 'stats buffer',
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.readBuffer = device.createBuffer({
      label: 'stats read buffer',
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    this.pipeline = this._pipeline(device);
    this.bindGroup = this._bindGroup(device, globalsBuffer, particleBuffer, gridBuffer, gridCountBuffer);
    this.workgroupCount = workgroupCount;
    this.pending = false; // the read buffer is in use, a new sample has to wait
    this.clear();
  }

  // Forget the latest sample, and ignore one that is still being read.
  clear() {
    this.latest = undefined;
    this._generation = (this._generation ?? 0) + 1;
  }

  pass(commandEncoder) {
    commandEncoder.clearBuffer(this.statsBuffer);

    const pass = commandEncoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(this.workgroupCount);
    pass.end();

    commandEncoder.copyBufferToBuffer(this.statsBuffer, 0, this.readBuffer, 0, this.readBuffer.size);
  }

  // Call after submitting the pass. Resolves to the sample, or undefined if clear() was called meanwhile.
  async read(step) {
    const generation = this._generation;
    this.pending = true;
    try {
      await this.readBuffer.mapAsync(GPUMapMode.READ);
      const data = new Uint32Array(this.readBuffer.getMappedRange().slice());
      this.readBuffer.unmap();
      if (generation !== this._generation) return undefined;
      this.latest = parse(data, step);
      return this.latest;
    } finally {
      this.pending = false;
    }
  }

  _pipeline(device) {
    const module = device.createShaderModule({ label: 'stats-pass.js', code: shader });
    return device.createComputePipeline({
      layout: "auto",
      compute: { module, entryPoint: "main" }
    });
  }

  _bindGroup(device, globalsBuffer, particleBuffer, gridBuffer, gridCountBuffer) {
    return device.createBindGroup({
      label: 'stats-bindgroup',
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: particleBuffer } },
        { binding: 1, resource: { buffer: globalsBuffer } },
        { binding: 2, resource: { buffer: gridBuffer } },
        { binding: 3, resource: { buffer: gridCountBuffer } },
        { binding: 4, resource: { buffer: this.statsBuffer } },
      ]
    });
  }
}

// Overlap is a fraction of a diameter, speed is in diameters per step, speedLimited a fraction of the contacts.
function parse(data, step) {
  const overlaps = data.subarray(HEADER, HEADER + OVERLAP_BUCKETS);
  const contacts = overlaps.reduce((sum, n) => sum + n, 0); // particles that overlap at least one other
  const speeds = data.subarray(HEADER + OVERLAP_BUCKETS);
  const speedBucket = percentileBucket(speeds, contacts, 0.5);
  return {
    step,
    contacts,
    overlapP99: contacts ? (percentileBucket(overlaps, contacts, 0.99) + 1) / OVERLAP_BUCKETS : 0, // upper edge
    overlapMax: data[0] / MAX_SCALE,
    speedMedian: contacts ? 2 ** (SPEED_MIN_LOG2 + (speedBucket + 0.5) / SPEED_BUCKETS_PER_OCTAVE) : 0,
    speedLimited: contacts ? data[1] / contacts : 0,
    maxPerCell: data[2],
  };
}

function percentileBucket(histogram, total, fraction) {
  let seen = 0;
  for (let i = 0; i < histogram.length; i++) {
    seen += histogram[i];
    if (seen >= total * fraction) return i;
  }
  return histogram.length - 1;
}
