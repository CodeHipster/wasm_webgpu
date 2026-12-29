// Particles are stored as fixed-point i32: [x, y, prev_x, prev_y], world position * 2^shift.
// Layout must match PARTICLE_STRUCT in shader-structs.js.
// The initial layouts below are built in world units (diameters) and converted once in _toFixed().
export default class ParticleBuffer {
  // particleCount is the number of particles to start with, capacity the number the buffers have room for.
  // min/max are the allowed particle centre bounds, in world units.
  constructor(device, particleCount, capacity, shift, min, max) {
    this.device = device;
    this.scale = 2 ** shift;
    this.initialCount = particleCount;
    this.particleCount = particleCount; // live particles, grows with append()
    this.capacity = capacity;
    this.min = min;
    this.max = max;
    this._gpuBuffer = this._buffer(device, particleCount, capacity, min, max);
    this._gpuColorBuffer = this._colorBuffer(device, capacity)
  }

  gpuBuffer() {
    return this._gpuBuffer;
  }

  buildDebugBuffer(pass) {
    return new ParticleDebugBuffer(this.device, this._gpuBuffer.size, this.scale, pass, () => this.particleCount);
  }

  _colorBuffer(device, particleCount) {
    // Create particle color buffer
    const bufferSize = particleCount * 4 * 4; // 4 floats for each color (float is 4 bytes)
    const particleBuffer = device.createBuffer({
      label: 'particle color buffer',
      size: bufferSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    });

    // Initialize particle colors
    let colors = new Float32Array(particleCount * 4);
    colors.fill(1.0); // make all white

    // rgba format
    colors[0] = 1.0; // particle 1 is red
    colors[1] = 0.0;
    colors[2] = 0.0;
    colors[3] = 1.0;
    colors[4] = 0.0;
    colors[5] = 1.0; // particle 2 is green
    colors[6] = 0.0;
    colors[7] = 1.0;

    device.queue.writeBuffer(particleBuffer, 0, colors);

    return particleBuffer;
  }

  // World units -> fixed point. Doubles in, so offsets like 1/256 survive until the final rounding.
  _toFixed(world) {
    return Int32Array.from(world, v => Math.round(v * this.scale));
  }

  // Add particles after the live ones. worldData is flat [x, y, prev_x, prev_y] in world units
  // and has to fit in the remaining capacity.
  append(worldData) {
    this.device.queue.writeBuffer(this._gpuBuffer, this.particleCount * 16, this._toFixed(worldData));
    this.particleCount += worldData.length / 4;
  }

  // Back to the initial number of particles, scattered over the box at rest.
  randomize() {
    this.particleCount = this.initialCount;
    const particleData = this._randomParticles(this.particleCount, this.min, this.max);
    this.device.queue.writeBuffer(this._gpuBuffer, 0, this._toFixed(particleData));
  }

  _buffer(device, particleCount, capacity, min, max) {
    // Create particle buffer (shared between compute & render)
    const bufferSize = capacity * 4 * 2 * 2; // 4 i32 for x,y, current pos and previous pos
    const particleBuffer = device.createBuffer({
      label: 'particle buffer',
      size: bufferSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    });

    // Initialize particle positions
    let particleData = this._randomParticles(particleCount, min, max);
    // let particleData = this._particleCollision(max);
    // let particleData = this._singleParticle(max);
    device.queue.writeBuffer(particleBuffer, 0, this._toFixed(particleData));

    return particleBuffer;
  }

  _singleParticle(max){
    let particleData = new Float64Array(1 * 4);
    let x = max / 2
    let y = max / 2

    // position
    particleData[0 * 4] = x;
    particleData[0 * 4 + 1] = y;
    particleData[0 * 4 + 2] = x;
    particleData[0 * 4 + 3] = y;

    return particleData;
  }

  _particleCollision(max) {
    let particleData = new Float64Array(2 * 4);
    let x = max / 2
    let y = max-1;

    // position
    particleData[0 * 4] = x -1;
    particleData[0 * 4 + 1] = y;
    // previousPosition, moving at x unit per second.
    particleData[0 * 4 + 2] = particleData[0 * 4] - 1 / 256;
    particleData[0 * 4 + 3] = y;

    // position
    particleData[1 * 4] = x + 1;
    particleData[1 * 4 + 1] = y;
    // previousPosition, moving at x unit per second.
    particleData[1 * 4 + 2] = particleData[1 * 4] + 1 / 256;
    particleData[1 * 4 + 3] = y;

    return particleData;
  }

  _stackedParticles(particleCount, min, max) {
    let particleData = new Float64Array(particleCount * 4);
    let x = min + 1;
    let y = max - 1;
    let step = 1 * 3;
    for (let i = 0; i < particleCount; i++) {
      // Store as flat data in an array
      if (x >= max) { x = min - 1; } // roll over to next line
      if (y <= min) { y = max - 1; x += step; }
      // position
      particleData[i * 4] = x;
      particleData[i * 4 + 1] = y;
      // previousPosition, start at the same location, which means there is no initial velocity.
      particleData[i * 4 + 2] = x;
      particleData[i * 4 + 3] = y;
      y -= step
    }
    return particleData;
  }

  _alignedParticles(particleCount, min, max) {
    let particleData = new Float64Array(particleCount * 4);
    let x = min + 1;
    let y = max - 1;
    let step = 1 / 2;
    for (let i = 0; i < particleCount; i++) {
      // Store as flat data in an array
      if (x >= max) { x = min - 1; y -= step; } // roll over to next line
      if (y <= min) { y = max - 1 }
      // position
      particleData[i * 4] = x;
      particleData[i * 4 + 1] = y;
      // previousPosition, start at the same location, which means there is no initial velocity.
      particleData[i * 4 + 2] = x;
      particleData[i * 4 + 3] = y;
      x += step
    }
    return particleData;
  }

  _randomParticles(particleCount, min, max) {
    let particleData = new Float64Array(particleCount * 4);
    const range = max - min;
    for (let i = 0; i < particleCount; i++) {
      var x = min + Math.random() * range; // x in [min, max)
      var y = min + Math.random() * range; // y in [min, max)

      // Store as flat data in an array
      // position
      particleData[i * 4] = x;
      particleData[i * 4 + 1] = y;
      // previousPosition, start at the same location, which means there is no initial velocity.
      particleData[i * 4 + 2] = x;
      particleData[i * 4 + 3] = y;
    }
    return particleData;
  }
}

class ParticleDebugBuffer {
  // liveCount returns the number of particles to log, the rest of the buffer is unused.
  constructor(device, size, scale, pass, liveCount) {
    this.liveCount = liveCount;
    this.scale = scale;
    this._gpuBuffer = this._createGpuBuffer(device, size, pass);
  }

  gpuBuffer() {
    return this._gpuBuffer;
  }

  _createGpuBuffer(device, size, pass) {
    // create a buffer on the GPU to get a copy of the results
    return device.createBuffer({
      label: `particle debug buffer for ${pass}`,
      size: size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }

  async debugLog(pass) {
    console.log(`### logging particles from ${pass} ###`)
    const length = this.liveCount() * 4;
    await this._gpuBuffer.mapAsync(GPUMapMode.READ);
    const debugParticle = new Int32Array(this._gpuBuffer.getMappedRange().slice()); //copy data
    this._gpuBuffer.unmap(); // give control back to gpu
    for (let i = 0; i < length; i = i + 4) {
      const x = debugParticle[i];
      const y = debugParticle[i + 1];
      const px = debugParticle[i + 2]; //previous x
      const py = debugParticle[i + 3]; //previous y
      console.log(`particle: ${i / 4} 
\tfixed     x: ${(x).toString().padStart(12, ' ')}, \ty:${(y).toString().padStart(12, ' ')}
\tworld     x: ${(x / this.scale).toString().padStart(12, ' ')}, \ty:${(y / this.scale).toString().padStart(12, ' ')}
\tdiff      x: ${((x - px)).toString().padStart(12, ' ')}, \ty:${((y - py)).toString().padStart(12, ' ')} (fixed)`);
    }
  }
}