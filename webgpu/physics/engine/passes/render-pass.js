import { GLOBALS_STRUCT, PARTICLE_STRUCT } from "../shader-structs.js";

const shader = /*wgsl*/`
  ${GLOBALS_STRUCT}  
  ${PARTICLE_STRUCT}
  @group(0) @binding(0) var<storage, read> particles: array<Particle>;
  @group(0) @binding(1) var<uniform> globals: GlobalVars;
  @group(0) @binding(2) var<storage, read> colors: array<vec4f>;

  struct VertexOutput {
      @builtin(position) position: vec4f,
      @location(0) color: vec4f,
  };

  @vertex
  fn vs_main(@builtin(vertex_index) index: u32) -> VertexOutput {
      var out: VertexOutput;
      let particle = particles[index];
      // Both in fixed point units per step; the scale cancels out in the ratio.
      let velocity = vec2f(particle.position - particle.prev_position);
      let dist_sq = dot(velocity, velocity);
      // Fully blue at rest, fully white at or above the speed reached after 2 s of free fall
      // (reference precomputed on the CPU from steps/s, see globals-buffer.js).
      let color_scale = min(dist_sq * globals.inv_ref_speed_sq, 1.0);
      let white = vec4f(1.0, 1.0, 1.0, 1.0);
      let blue = vec4f(0.0, 0.0, 1.0, 1.0);
      let color = colors[index];

      // Scale to clip space [-1,1]
      // World [0, SIZE) -> clip space [-1, 1)
      let world = vec2f(particle.position) * globals.inv_scale;
      let f_pos = world / (f32(globals.size) * 0.5) - 1.0;
      out.position = vec4<f32>(f_pos, 0.0, 1.0); // Normalize to clip space
      out.color = mix(blue, white, color_scale);
      return out;
  }

  @fragment
  fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
      return in.color;
  }`

export default class RenderPass {

  constructor(device, textureFormat, globalsBuffer, particleBuffer, colorBuffer, particleCount) {
    this.vertexBuffer = particleBuffer; // Using the particle buffer as input for the vertex shader
    this.particleCount = particleCount;
    this.pipeline = this._renderPipeline(device, textureFormat)
    this.bindGroup = this._renderBindGroup(device, globalsBuffer, particleBuffer, colorBuffer, this.pipeline)
  }

  pass(commandEncoder, context) {
    const textureView = context.getCurrentTexture().createView();
    const pass = commandEncoder.beginRenderPass({
      colorAttachments: [{
        view: textureView,
        loadOp: "clear",
        storeOp: "store",
        clearValue: [0, 0, 0, 1] // Black background
      }]
    });

    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.draw(this.particleCount);
    pass.end();
  }
  
  _renderPipeline(device, textureFormat) {
    const module = device.createShaderModule({
      label: 'render-pass.js',
      code: shader,
    });

    return device.createRenderPipeline({
      layout: "auto",
      vertex: {
        module: module,
        entryPoint: "vs_main",
      },
      fragment: {
        module: module,
        entryPoint: "fs_main",
        targets: [{ format: textureFormat }]
      },
      primitive: { topology: "point-list" } // Telling webgpu that our vertexes are points and don't need triangle interpolation for the fragment shader
    });
  }

  _renderBindGroup(device, globalsBuffer, particleBuffer, colorBuffer, pipeline) {
    return device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: particleBuffer } },
        { binding: 1, resource: { buffer: globalsBuffer } },
        { binding: 2, resource: { buffer: colorBuffer } },
      ]
    });
  }
}