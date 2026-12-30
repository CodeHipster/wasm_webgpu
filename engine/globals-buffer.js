// TODO: split globals up in multiple buffers that better match the compute & render passes;
// Layout must match GLOBALS_STRUCT in shader-structs.js.

// Particles render fully white at the speed reached after this many seconds of free fall.
const REFERENCE_SECONDS = 2;

export default class GlobalsBuffer{

  // gravity is in world units (diameters) per second², min/max are in world units.
  constructor(device, gravity, size, shift, min, max, stepsPerSecond, particleCount, stiffness){
    this.device = device;
    this.gravity = gravity;
    this.size = size;
    this.shift = shift;
    this.scale = 2 ** shift;
    this.min = Math.round(min * this.scale);
    this.max = Math.round(max * this.scale);
    this.particleCount = particleCount;
    this.stiffness = stiffness;
    this.buffer = this._buffer(device)
    this.setStepsPerSecond(stepsPerSecond);
  }

  // dt = 1 / stepsPerSecond, so the gravity step changes with it. Rewrites the uniform buffer.
  setStepsPerSecond(stepsPerSecond) {
    this.stepsPerSecond = stepsPerSecond;
    // Verlet adds acceleration * dt² each step. Precomputed so the shader only does an integer add.
    const exact = this.gravity.map(g => g * this.scale / (stepsPerSecond * stepsPerSecond));
    this.gravityStep = exact.map(Math.round);
    // At high step rates (or large SIZE, fewer fraction bits) the step gets small and rounding shows.
    exact.forEach((e, i) => {
      if (e !== 0 && Math.abs(this.gravityStep[i] - e) / Math.abs(e) > 0.01) {
        console.warn(`gravity step ${e.toFixed(3)} rounds to ${this.gravityStep[i]} at ${stepsPerSecond} steps/s: gravity is off by more than 1%`);
      }
    });
    // Render pass colors particles by speed relative to free fall after REFERENCE_SECONDS.
    // Velocity is per step (position - prev_position), and free fall adds gravityStep to it each
    // step, so after N steps it is N * gravityStep. Uses the rounded step, which is what the GPU integrates.
    const n = REFERENCE_SECONDS * stepsPerSecond;
    const refSq = this.gravityStep.reduce((sum, g) => sum + (g * n) ** 2, 0);
    this.invRefSpeedSq = 1 / Math.max(refSq, 1); // avoid dividing by 0 without gravity
    this._write();
  }

  // Number of live particles, the shaders ignore the rest of the particle buffer.
  setParticleCount(particleCount) {
    this.particleCount = particleCount;
    this._write();
  }

  // Fraction (0..1) of the overlap that collision resolves per solver iteration.
  setStiffness(stiffness) {
    this.stiffness = stiffness;
    this._write();
  }

  _buffer(device) {
    const globalsBufferSize =
      2 * 4 + // gravity_step: vec2i
      2 * 4 + // min, max: i32
      4 +     // size: i32
      4 +     // shift: u32
      4 +     // scale: f32
      4 +     // inv_scale: f32
      4 +     // inv_ref_speed_sq: f32
      4 +     // particle_count: u32
      4 +     // stiffness: f32
      4       // padding to a multiple of 16
      ;
    return device.createBuffer({
      label: 'globals buffer',
      size: globalsBufferSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  _write() {
    const data = new ArrayBuffer(this.buffer.size);
    const ints = new Int32Array(data);
    const uints = new Uint32Array(data);
    const floats = new Float32Array(data);

    ints.set(this.gravityStep, 0);
    ints.set([this.min, this.max], 2);
    ints[4] = this.size;
    uints[5] = this.shift;
    floats[6] = this.scale;
    floats[7] = 1 / this.scale;
    floats[8] = this.invRefSpeedSq;
    uints[9] = this.particleCount;
    floats[10] = this.stiffness;

    // Queued writes are ordered after work already submitted, so a running simulation picks it up next step.
    this.device.queue.writeBuffer(this.buffer, 0, data);
  }

  debugLog(){
    console.log(`Global variables:
    gravity (world/s²): x: ${this.gravity[0]}, y: ${this.gravity[1]}
    gravity step (fixed): x: ${this.gravityStep[0]}, y: ${this.gravityStep[1]}
    min (fixed): ${this.min}
    max (fixed): ${this.max}
    fraction bits: ${this.shift} (scale ${this.scale})
    stepsPerSecond: ${this.stepsPerSecond}
    particles: ${this.particleCount}
    stiffness: ${this.stiffness}
    grid-size: ${this.size}`);
  }
}
