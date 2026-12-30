import { GLOBALS_STRUCT, PARTICLE_STRUCT, CLAMP_TO_BOX_FN, VELOCITY_FNS } from "../shader-structs.js";

const shader = /* wgsl */`
  ${GLOBALS_STRUCT}
  ${PARTICLE_STRUCT}
  ${CLAMP_TO_BOX_FN}
  ${VELOCITY_FNS}
  @group(0) @binding(0) var<storage, read_write> particles: array<Particle>;
  @group(0) @binding(1) var<uniform> globals: GlobalVars;

  @compute @workgroup_size(64)
  fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    if(id.x >= globals.particle_count){return;}
    let i = id.x;
        
    var p = particles[i];
    
    // Verlet integration step
    let temp = p.position;
    // All fixed point, so this is exact: no rounding, no drift. gravity_step is gravity * dt², precomputed.
    // Only particles above the speed limit are rounded.
    p.position = p.position + limit_velocity(next_velocity(p));
    p.prev_position = temp;

    // Apply boundary constraints (keep particles inside the box)
    p.position = clamp_to_box(p.position, i);

    particles[i] = p;
  }
`;

// This pass updates the particle position based on previous positions
// And applies gravity forces and the speed limit
// Then clips it to within the bounding box
export default class GravityPass {

  constructor(device, globalsBuffer, particleBuffer, workgroupCount) {
    this.pipeline = this._pipeline(device);
    this.bindGroup = this._bindGroup(device, globalsBuffer, particleBuffer.gpuBuffer(), this.pipeline);
    this.particleBuffer = particleBuffer;
    this.particleDebugBuffer = particleBuffer.buildDebugBuffer("gravity-pass");
    this.workgroupCount = workgroupCount;
  }

  pass(commandEncoder) {
    const pass = commandEncoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(this.workgroupCount);
    pass.end();
    
    if(this._debug){
      commandEncoder.copyBufferToBuffer(this.particleBuffer.gpuBuffer(), 0, this.particleDebugBuffer.gpuBuffer(), 0, this.particleDebugBuffer.gpuBuffer().size);
    }
  }

  debug(on) {
    this._debug = on;
  }

  async debugLog() {
    this.particleDebugBuffer.debugLog("gravity-pass")
  }

  _pipeline(device) {
    const module = device.createShaderModule({
      label: 'gravity-pass.js',
      code: shader,
    });

    return device.createComputePipeline({
      layout: "auto",
      compute: { module: module, entryPoint: "main" }
    });
  }

  _bindGroup(device, globalsBuffer, particleBuffer, pipeline) {
    return device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: particleBuffer } },
        { binding: 1, resource: { buffer: globalsBuffer } }]
    });
  }
}