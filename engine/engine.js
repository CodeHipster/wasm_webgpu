import GlobalsBuffer from "./globals-buffer.js";
import ParticleBuffer from "./particle-buffer.js";
import CollisionPass from "./passes/collision-pass.js";
import UpdateGravityClipPass from "./passes/update-gravity-clip-pass.js";
import GridSortPass from "./passes/grid-sort-pass.js";
import StatsPass from "./passes/stats-pass.js";
import RenderPass from "./passes/render-pass.js";
import Faucet from "./faucet.js";
import { fractionBits } from "./fixed-point.js";
import { MAX_PARTICLES_PER_CELL, MAX_SPEED } from "./shader-structs.js";

// Physics steps that can be queued on the GPU at the same time.
const MAX_QUEUED_STEPS = 8;

export default class Engine {

  constructor(device, textureFormat, size) {
    this.size = size
    this.device = device;

    // Positions are stored as fixed-point i32 (world * 2^shift) and math is done in f32.
    // SIZE must be a power of two, so that shift is an integer: see fixed-point.js.
    this.shift = fractionBits(size);
    this._checkGridFits(device, size);

    // The world is [0, size). Keeping positions non-negative makes (position >> shift)
    // equal to floor(), which keeps the grid lookups cheap and unbiased.
    // Particle centres stay 1 diameter away from the walls.
    const min = 1; // in world units (diameters)
    const max = this.size - 1;
    this.stepsPerSecond = 200 // run the verlet integrator at 200 steps per second. dt = 1 / stepsPerSecond
    this._speed = 100; // speed in percentage on which the simulation runs
    this.step = 0;
    // Collision is a Jacobi-style solver: one iteration only pushes information one particle further.
    // In a deep pile that isn't enough to hold up the weight above, so particles get crushed together
    // and the overlap turns into velocity (explosions). Several iterations per step keep piles stiff.
    this.solverIterations = 2;
    // Percentage of the overlap that one solver iteration resolves. Higher holds up piles better, but the pushes
    // of all neighbours are summed, so too high overshoots and makes deep piles explode. See collision-pass.js.
    this.stiffness = 50;

    // Physics steps submitted to the GPU that haven't finished yet.
    // _tick stops submitting above MAX_QUEUED_STEPS, so this stays small; at the cap the GPU is the bottleneck.
    this.stepsInFlight = 0;
    this.maxStepsInFlight = 0; // peak since the last resetMaxStepsInFlight()

    // Buffers can't grow, so reserve room for all the particles that faucets can add:
    // 1.5 per cell, within what a single dispatch and buffer can handle. A box of tightly packed particles
    // without overlap holds about 1.15 per cell, so the last part only fits by compressing the pile.
    const maxPerDispatch = device.limits.maxComputeWorkgroupsPerDimension * 64;
    const maxPerBuffer = Math.floor(Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize) / 16);
    this.maxParticles = Math.min(Math.floor(1.5 * size * size), maxPerDispatch, maxPerBuffer);
    this.faucets = [];
    this.faucetRate = 5000; // particles per simulated second, for each faucet

    // The box starts empty, faucets are the only way to add particles.
    // _syncParticleCount keeps these up to date.
    const particleCount = 0;
    const workgroupCount = 0;

    // const gravity = [0, 0];
    const gravity = [0, -10] // in units per second²
    // Faucet particles start at half the speed of a fall over half the box height.
    // A lower speed needs a larger nozzle for the same rate, see faucet.js.
    this.faucetSpeed = Math.sqrt(2 * 10 * size / 2) / 2;
    // At 50 steps/s piles got compressed (over 60% overlap). Faucets also have to stay below the speed limit:
    // otherwise particles are slowed down right after they leave the nozzle, and end up on top of each other.
    this.minStepsPerSecond = Math.max(100, Math.ceil(this.faucetSpeed / MAX_SPEED));
    this.globalsBuffer = new GlobalsBuffer(device, gravity, size, this.shift, min, max, this.stepsPerSecond, particleCount, this.stiffness / 100)
    const globalsGpuBuffer = this.globalsBuffer.buffer;

    this.particleBuffer = new ParticleBuffer(device, this.maxParticles, this.shift, min, max);
    const particleGpuBuffer = this.particleBuffer.gpuBuffer();
    const colorBuffer = this.particleBuffer._gpuColorBuffer;

    this.gravityPass = new UpdateGravityClipPass(device, globalsGpuBuffer, this.particleBuffer, workgroupCount);
    this.renderPass = new RenderPass(device, textureFormat, globalsGpuBuffer, particleGpuBuffer, colorBuffer, particleCount);

    this.gridSortPass = new GridSortPass(device, globalsGpuBuffer, particleGpuBuffer, workgroupCount, size)

    const gridBuffer = this.gridSortPass.gridBuffer;
    const gridCountBuffer = this.gridSortPass.gridCountBuffer;
    this.collisionPass = new CollisionPass(device, globalsGpuBuffer, particleGpuBuffer, gridBuffer, gridCountBuffer, particleCount, workgroupCount);
    this.statsPass = new StatsPass(device, globalsGpuBuffer, particleGpuBuffer, gridBuffer, gridCountBuffer, workgroupCount);
    this.monitoring = true; // measure stability, see setMonitoring()
    this.onStats = undefined; // called with every new stability sample
    this.lastSample = undefined; // promise, resolves after onStats has handled the last sample
    this.random = Math.random; // used by new faucets. Replace it with a seeded one for repeatable runs
  }

  // Live particles, all added by faucets.
  get particleCount() {
    return this.particleBuffer.particleCount;
  }

  _workgroupCount(particleCount) {
    return Math.ceil(particleCount / 64);
  }

  // Tell the shaders, dispatches and draw call how many particles are live now.
  _syncParticleCount() {
    this.globalsBuffer.setParticleCount(this.particleCount);
    const workgroupCount = this._workgroupCount(this.particleCount);
    this.gravityPass.workgroupCount = workgroupCount;
    this.gridSortPass.workgroupCount = workgroupCount;
    this.collisionPass.workgroupCount = workgroupCount;
    this.statsPass.workgroupCount = workgroupCount;
    this.renderPass.particleCount = this.particleCount;
  }

  // Position in world units, the direction can have any length but 0.
  // Pours while the physics runs, until the particle buffer is full.
  addFaucet(x, y, dirX, dirY) {
    this.faucets.push(this._faucet(x, y, dirX, dirY));
  }

  // The half circle a faucet would get, without adding it: { x, y, radius } in world units.
  previewFaucet(x, y, dirX, dirY) {
    return this._faucet(x, y, dirX, dirY).nozzle(this.faucetRate, this.faucetSpeed);
  }

  _faucet(x, y, dirX, dirY) {
    return new Faucet(x, y, dirX, dirY, this.particleBuffer.min, this.particleBuffer.max, this.random);
  }

  removeFaucets() {
    this.faucets = [];
  }

  // Particles per simulated second, for each faucet.
  setFaucetRate(particlesPerSecond) {
    this.faucetRate = particlesPerSecond;
  }

  // Add the particles the faucets pour during one step. Queued writes land before the step's submit.
  _runFaucets() {
    const before = this.particleCount;
    for (const faucet of this.faucets) {
      const room = this.maxParticles - this.particleCount;
      if (room === 0) break;
      const particles = faucet.emit(this.faucetRate, this.stepsPerSecond, this.faucetSpeed, room);
      if (particles.length > 0) this.particleBuffer.append(particles);
    }
    if (this.particleCount !== before) this._syncParticleCount();
  }

  // The grid holds MAX_PARTICLES_PER_CELL u32 indices for each of the SIZE² cells.
  _checkGridFits(device, size) {
    const gridBytes = 4 * size * size * MAX_PARTICLES_PER_CELL;
    const limit = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
    if (gridBytes > limit) {
      throw new Error(`SIZE ${size} needs a ${gridBytes} byte grid buffer, the device allows ${limit}`);
    }
  }

  running(){
    return this.physicsInterval !== undefined
  }

  debug(on) {
    this._debug = on;
    this.gridSortPass.debug(on)
    this.gravityPass.debug(on)
    this.collisionPass.debug(on)
  }

  // Slow motion: runs fewer steps per real second, dt stays the same.
  speed(percentage) {
    this._speed = percentage;
    this._restart();
  }

  // Changes dt (= 1 / stepsPerSecond) and so the gravity step.
  // Velocity is implicit (position - prev_position, per step), so moving particles change speed
  // with the step rate. Resting piles are unaffected. Not lower than minStepsPerSecond.
  setStepsPerSecond(stepsPerSecond) {
    this.stepsPerSecond = Math.max(stepsPerSecond, this.minStepsPerSecond);
    this.globalsBuffer.setStepsPerSecond(this.stepsPerSecond);
    this._restart();
  }

  // Grid-sort + collision passes per step. Takes effect on the next step.
  setSolverIterations(iterations) {
    this.solverIterations = iterations;
  }

  // Percentage, above 0 and up to 100. Takes effect on the next step.
  setStiffness(percentage) {
    if (!(percentage > 0 && percentage <= 100)) throw new RangeError(`stiffness must be above 0 and at most 100, got ${percentage}`);
    this.stiffness = percentage;
    this.globalsBuffer.setStiffness(percentage / 100);
  }

  // Turn the stability measurements on or off.
  setMonitoring(on) {
    this.monitoring = on;
    this.statsPass.clear();
  }

  // The latest stability sample (see parse() in stats-pass.js), undefined when there is none.
  get stats() {
    return this.statsPass.latest;
  }

  // Twice per simulated second. Counted in steps, so a slow GPU doesn't change how often it samples.
  _sampleDue() {
    const interval = Math.max(1, Math.round(this.stepsPerSecond / 2));
    return this.monitoring && this.particleCount > 0 && this.step % interval === 0 && !this.statsPass.pending;
  }

  // Back to an empty box: remove the faucets and all particles, and restart the step count.
  reset() {
    this._stepRun = undefined; // cancel stepTo
    this.removeFaucets();
    this.particleBuffer.clear();
    this.statsPass.clear();
    this._syncParticleCount();
    this.step = 0;
    this._restart();
  }

  _restart() {
    if (this.physicsInterval) {
      this.stop();
      this.start();
    }
  }

  start() {
    this._stepRun = undefined; // cancel stepTo
    this.debug(false)
    // Browsers clamp setInterval to ~4ms, so one step per tick can't reach more than ~250 steps/s.
    // Instead tick at most every 4ms and run however many steps are due by now.
    const target = this.targetStepsPerSecond();
    this._loopStart = performance.now();
    this._loopSteps = 0;
    this.physicsInterval = setInterval(this._tick, Math.max(4, 1000 / target));
  }

  _tick = () => {
    const due = Math.floor((performance.now() - this._loopStart) * this.targetStepsPerSecond() / 1000);
    const owed = due - this._loopSteps;
    // Don't queue more work than the GPU is getting through: keep at most MAX_QUEUED_STEPS in flight.
    // Steps that don't fit are dropped, not caught up later, so a slow GPU means slow motion
    // (the red physics indicator) instead of an ever-growing backlog and a frozen render loop.
    const steps = Math.max(0, Math.min(owed, MAX_QUEUED_STEPS - this.stepsInFlight));
    this._loopSteps += owed - steps; // drop the debt that doesn't fit
    for (let i = 0; i < steps; i++) {
      this.physicsLoop();
    }
    this._loopSteps += steps;
  }

  stop() {
    clearInterval(this.physicsInterval);
    this.physicsInterval = undefined;
  }

  singleStep() {
    if (!this.physicsInterval && !this._stepRun) { // if not running
      this.physicsLoop();
    }
  }

  // Run to a step as fast as the GPU allows. Resolves when it is there, or when start() or reset() cancels it.
  async stepTo(target) {
    if (this.physicsInterval || this._stepRun || target <= this.step) return;
    const run = this._stepRun = {};
    // disable debug while quickstepping
    const prevDebug = this._debug
    this.debug(false)
    while (this._stepRun === run && this.step < target) {
      if (this.stepsInFlight >= MAX_QUEUED_STEPS) {
        // Don't queue everything at once: rendering would freeze, and stability samples would be skipped
        // because the previous one can't be read yet.
        await this.device.queue.onSubmittedWorkDone();
      } else {
        this.physicsLoop();
      }
    }
    if (this._stepRun === run) this._stepRun = undefined;
    if (!this.physicsInterval) this.debug(prevDebug)
  }

  // Separate physics loop from rendering, so they can run independently.
  // The render loop is tied to the requestAnimationFrame
  // The physics loop has no dependency. But we want to have a higher call rate to have less artifacts in the physics.
  physicsLoop = async () => {
    this.step++;
    this._runFaucets();
    const commandEncoder = this.device.createCommandEncoder();

    // Gravity pass 
    this.gravityPass.pass(commandEncoder);

    for (let i = 0; i < this.solverIterations; i++) {
      // Grid sort pass (re-sort, the previous iteration moved particles)
      this.gridSortPass.pass(commandEncoder);

      // Collision pass
      this.collisionPass.pass(commandEncoder);
    }

    const sample = this._sampleDue();
    if (sample) this.statsPass.pass(commandEncoder);

    this.device.queue.submit([commandEncoder.finish()]);

    // Not awaited, the physics never waits for the result.
    if (sample) this.lastSample = this.statsPass.read(this.step).then(stats => { if (stats) this.onStats?.(stats); });

    this.stepsInFlight++;
    this.maxStepsInFlight = Math.max(this.maxStepsInFlight, this.stepsInFlight);
    // Resolves once all work submitted so far is done, so these resolve in submit order.
    this.device.queue.onSubmittedWorkDone().then(() => this.stepsInFlight--);

    if (this._debug) {
      console.log(`\nStep: ${this.step}`)
      this.globalsBuffer.debugLog();
      // Debug logging, we have to log after finishing the command encoder. 
      // This will make sure the debug buffers are read after the physics logic is applied and the debug buffers are filled.
      await this.gravityPass.debugLog();
      await this.gridSortPass.debugLog();
      await this.collisionPass.debugLog();
    }
  }

  // The number of steps per second the simulation should run at; below this it runs in slow motion.
  targetStepsPerSecond() {
    return this.stepsPerSecond * (this._speed / 100);
  }

  resetMaxStepsInFlight() {
    this.maxStepsInFlight = this.stepsInFlight;
  }

  render(context) {
    const commandEncoder = this.device.createCommandEncoder();

    // Render Pass (Draw Particles)
    this.renderPass.pass(commandEncoder, context);

    this.device.queue.submit([commandEncoder.finish()]);
  }
}