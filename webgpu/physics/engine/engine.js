import GlobalsBuffer from "./globals-buffer.js";
import ParticleBuffer from "./particle-buffer.js";
import CollisionPass from "./passes/collision-pass.js";
import UpdateGravityClipPass from "./passes/update-gravity-clip-pass.js";
import GridSortPass from "./passes/grid-sort-pass.js";
import RenderPass from "./passes/render-pass.js";

export default class Engine {

  constructor(device, textureFormat, particleCount, size) {
    this.size = size
    this.device = device;
    this.particleCount = particleCount;

    const particlesPerCell = 30;

    const renderScale = this.size / 2; // to scale position back into clip space (-1,1)
    // The world is [0, size). Keeping positions non-negative makes the int cast in the
    // grid lookups equal to floor(), which keeps those lookups cheap and unbiased.
    const min = 0; // inclusive
    const max = this.size; // exclusive
    this.stepsPerSecond = 256 // run the verlet integrator at 256 frames per second
    this._speed = 100; // speed in percentage on which the simulation runs
    this.step = 0;
    // Collision is a Jacobi-style solver: one iteration only pushes information one particle further.
    // In a deep pile that isn't enough to hold up the weight above, so particles get crushed together
    // and the overlap turns into velocity (explosions). Several iterations per step keep piles stiff.
    this.solverIterations = 4;

    // Physics steps submitted to the GPU that haven't finished yet.
    // setInterval keeps submitting even when the GPU can't keep up, so a growing number means a backlog.
    this.stepsInFlight = 0;
    this.maxStepsInFlight = 0; // peak since the last resetMaxStepsInFlight()

    const workgroupCount = this.particleCount / 64 + 1

    // const gravity = [0, 0];
    const gravity = [0, -10] // in units per second
    this.globalsBuffer = new GlobalsBuffer(device, gravity, size, renderScale, min, max, this.stepsPerSecond)
    const globalsGpuBuffer = this.globalsBuffer.buffer;

    this.particleBuffer = new ParticleBuffer(device, particleCount, this.size, min, max);
    const particleGpuBuffer = this.particleBuffer.gpuBuffer();
    const colorBuffer = this.particleBuffer._gpuColorBuffer;

    this.gravityPass = new UpdateGravityClipPass(device, globalsGpuBuffer, this.particleBuffer, workgroupCount);
    this.renderPass = new RenderPass(device, textureFormat, globalsGpuBuffer, particleGpuBuffer, colorBuffer, particleCount);

    this.gridSortPass = new GridSortPass(device, globalsGpuBuffer, particleGpuBuffer, workgroupCount, size, particlesPerCell)

    const gridBuffer = this.gridSortPass.gridBuffer;
    const gridCountBuffer = this.gridSortPass.gridCountBuffer;
    this.collisionPass = new CollisionPass(device, globalsGpuBuffer, particleGpuBuffer, gridBuffer, gridCountBuffer, particleCount, workgroupCount);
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

  speed(percentage) {
    this._speed = percentage;
    if(this.physicsInterval){
      clearInterval(this.physicsInterval);
      this.start();
    }
  }

  start() {
    this.debug(false)
    this.physicsInterval = setInterval(this.physicsLoop, (1000 / (this.stepsPerSecond * (this._speed / 100))));
  }

  stop() {
    clearInterval(this.physicsInterval);
    this.physicsInterval = undefined;
  }

  singleStep() {
    if (!this.physicsInterval) { // if not running
      this.physicsLoop();
    }
  }

  stepTo(target){
    if (!this.physicsInterval && target > this.step) { // if not running
      // disable debug while quickstepping
      const prevDebug = this._debug
      this.debug(false)
      const steps = target - this.step;
      for (let i = 0; i < steps; i++) {
        this.physicsLoop();
      }
      this.debug(prevDebug)
    }
  }

  // Separate physics loop from rendering, so they can run independently.
  // The render loop is tied to the requestAnimationFrame
  // The physics loop has no dependency. But we want to have a higher call rate to have less artifacts in the physics.
  physicsLoop = async () => {
    this.step++;
    const commandEncoder = this.device.createCommandEncoder();

    // Gravity pass 
    this.gravityPass.pass(commandEncoder);

    for (let i = 0; i < this.solverIterations; i++) {
      // Grid sort pass (re-sort, the previous iteration moved particles)
      this.gridSortPass.pass(commandEncoder);

      // Collision pass
      this.collisionPass.pass(commandEncoder);
    }

    this.device.queue.submit([commandEncoder.finish()]);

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