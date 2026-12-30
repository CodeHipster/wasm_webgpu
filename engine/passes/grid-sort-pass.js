import { GLOBALS_STRUCT, PARTICLE_STRUCT, GRID_FNS, MAX_PARTICLES_PER_CELL } from "../shader-structs.js";

const shader = /*wgsl*/`
  ${GLOBALS_STRUCT}
  ${PARTICLE_STRUCT}
  // Storage Buffers
  @group(0) @binding(0) var<storage, read_write> particles: array<Particle>; 
  @group(0) @binding(1) var<uniform> globals: GlobalVars;
  @group(0) @binding(2) var<storage, read_write> grid: array<u32>; // Stores particle indices
  @group(0) @binding(3) var<storage, read_write> grid_count: array<atomic<u32>>; // Particle count per cell

  ${GRID_FNS}
  @compute @workgroup_size(64)
  fn main(@builtin(global_invocation_id) id: vec3<u32>) {
      if(id.x >= globals.particle_count){return;}

      let particle_index = id.x;

      let particle_pos = particles[particle_index].position;
      let grid_index = cellIndex(positionOnGrid(particle_pos));

      // Use atomicAdd to ensure safe writing
      let slot = atomicAdd(&grid_count[grid_index], 1);
      if (slot < MAX_PARTICLES_PER_CELL) {
        // This will make it a sparse array.
          grid[grid_index * MAX_PARTICLES_PER_CELL + slot] = particle_index;
      }
      // Particles that don't fit are dropped. stats-pass.js reports the highest count.
  }
`
export default class GridSortPass {

  constructor(device, globalsBuffer, particleBuffer, workgroupCount, size) {
    this.size = size;
    this.gridBuffer = this._gridBuffer(device, size)
    this.gridDebugBuffer = this._gridDebugBuffer(device, this.gridBuffer)
    this.gridCountBuffer = this._gridCountBuffer(device, size)
    this.gridCountDebugBuffer = this._gridCountDebugBuffer(device, this.gridCountBuffer)

    this.pipeline = this._pipeline(device);
    this.bindGroup = this._bindGroup(device, globalsBuffer, particleBuffer, this.gridBuffer, this.gridCountBuffer, this.pipeline);
    this.workgroupCount = workgroupCount;
  }

  debug(on) {
    this._debug = on;
  }

  async debugLog() {
    if (!this._debug) {
      console.log("Debug is disabled on GridSortPass.");
      return
    }

    await this.gridDebugBuffer.mapAsync(GPUMapMode.READ);
    const debugGrid = new Uint32Array(this.gridDebugBuffer.getMappedRange().slice()); //copy data to cpu memory
    this.gridDebugBuffer.unmap(); // give control back to gpu

    await this.gridCountDebugBuffer.mapAsync(GPUMapMode.READ);
    const debugGridCount = new Uint32Array(this.gridCountDebugBuffer.getMappedRange().slice()); //copy data to cpu memory
    this.gridCountDebugBuffer.unmap(); // give control back to gpu

    console.log("### logging grid ###")
    for (const [index, count] of debugGridCount.entries()) {
      if (count == 0) continue;
      const x = index % this.size;
      const y = Math.floor(index / this.size);
      console.log(`x: ${x}, y: ${y}, count:${count}`);
      for (let i = 0; i < Math.min(count, MAX_PARTICLES_PER_CELL); i++) {
        const p_index = debugGrid[index * MAX_PARTICLES_PER_CELL + i]
        console.log(`\tparticle: ${p_index} `);
      }
    }
  }

  pass(commandEncoder) {
    // Only the counts need wiping: slots past a cell's count are never read,
    // so clearing the (large) grid buffer itself is wasted bandwidth.
    commandEncoder.clearBuffer(this.gridCountBuffer);

    const pass = commandEncoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(this.workgroupCount);
    pass.end();

    if (this._debug) {
      commandEncoder.copyBufferToBuffer(this.gridBuffer, 0, this.gridDebugBuffer, 0, this.gridDebugBuffer.size);
      commandEncoder.copyBufferToBuffer(this.gridCountBuffer, 0, this.gridCountDebugBuffer, 0, this.gridCountDebugBuffer.size);
    }
  }

  _pipeline(device) {
    const gravityModule = device.createShaderModule({
      label: 'grid-sort-pass.js',
      code: shader,
    });

    return device.createComputePipeline({
      layout: "auto",
      compute: { module: gravityModule, entryPoint: "main" }
    });
  }

  _bindGroup(device, globalsBuffer, particleBuffer, grid, gridCount, pipeline) {
    return device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: particleBuffer } },
        { binding: 1, resource: { buffer: globalsBuffer } },
        { binding: 2, resource: { buffer: grid } },
        { binding: 3, resource: { buffer: gridCount } },
      ]
    });
  }

  // stores indexes to particles per cell
  _gridBuffer(device, size) {
    return device.createBuffer({
      label: 'grid buffer',
      size: 4 * size * size * MAX_PARTICLES_PER_CELL,
      // COPY_DST required for clearing buffer
      // COPY_SRC for copy to debug buffer
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
  }

  _gridDebugBuffer(device, buffer) {
    // create a buffer on the GPU to get a copy of the results
    return device.createBuffer({
      label: 'grid debug buffer',
      size: buffer.size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }

  // stores the nr of particles in a given cell as u32
  _gridCountBuffer(device, size) {
    return device.createBuffer({
      label: 'gridCount buffer',
      size: 4 * size * size,
      // COPY_DST required for clearing buffer
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
  }

  // stores the nr of particles in a given cell as u32
  _gridCountDebugBuffer(device, buffer) {
    // create a buffer on the GPU to get a copy of the results
    return device.createBuffer({
      label: 'grid count debug buffer',
      size: buffer.size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }
}

