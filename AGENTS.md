# AGENTS.md

Guidance for AI agents (and humans) working in this repository.

## Vision

Run a **Verlet-integration particle physics simulation in the browser**, at massive scale.

- Original goal (see `readme.md`): 100,000 particles at 30 fps.
- That goal has been exceeded: the integer-based WebGPU engine on `main` reached
  **400,000 particles at 60 fps** (commit `e0a372b`, "v1 is a wrap").
- The project started with WASM (physics) + WebGL (rendering) experiments, but the
  active direction is now **WebGPU for everything**: compute shaders for the physics and a
  render pipeline for drawing, all on the GPU, with no CPU round-trips in the hot loop.
- Next ambitions (from `webgpu/physics/todo.md`): a float-based engine, runtime controls
  (size, particle count, stiffness, steps per second, fps, a "particle faucet" on click/touch),
  mobile accelerometer gravity, refresh-rate detection, and GPU profiling.

Prefer changes that keep the simulation fully GPU-resident and scale to millions of particles.
Performance and correctness of the physics both matter more than code abstraction.

## Repository layout

```
readme.md                 Project goal and original roadmap
wasm-demo/                Rust -> WebAssembly proof of concept (wasm-bindgen, no bundler)
  src/lib.rs              Rust source
  www/                    Static page + prebuilt demo.js / demo_bg.wasm glue
webgl-demo/               WebGL proof of concept: render many points
webgpu/
  readme.md               WGSL tooling + how to serve
  triangle/               Hello-world WebGPU render
  compute-shader/         Hello-world WebGPU compute
  particles/              First particle experiment (compute + render, fps counter)
  physics/                *** The main project: the Verlet physics engine ***
    index.html            Entry page (loads main.js as an ES module)
    main.js               Config (SIZE, PARTICLE_COUNT), wiring, render loop
    canvas.js / device.js Canvas and GPUDevice setup
    debug-controls.js     On-page controls: start/stop, single step, step-to, speed
    fps.js                FPS tracker
    todo.md               Design notes, done items, and the roadmap. Read this first
    engine/
      engine.js           Orchestrates the passes; physics loop vs. render loop
      globals-buffer.js   Uniform buffer (gravity, min/max, render scale, sps², size)
      particle-buffer.js  Particle storage buffer + initial layouts + debug readback
      passes/
        update-gravity-clip-pass.js  Verlet integrate + gravity + clamp to box
        grid-sort-pass.js            Bucket particle indices into a spatial grid
        collision-pass.js            Resolve collisions against the 3x3 neighbouring cells
        render-pass.js               Draw particles as points, coloured by velocity
```

The demos outside `webgpu/physics/` are historical stepping stones. Don't modify them unless asked.

## How the physics engine works

- **Two independent loops** (`engine.js`):
  - The *physics loop* runs on `setInterval` at `stepsPerSecond` (256), scaled by `speed`%.
    Each step encodes, in order: gravity/integrate/clip → grid sort → collision, then submits.
  - The *render loop* runs on `requestAnimationFrame` and only runs the render pass.
- **Particle layout**: `[x, y, prev_x, prev_y]` per particle (16 bytes). Velocity is
  implicit (`position - prev_position`). That's the Verlet approach.
- **World space**: a square box from `0` (inclusive) to `SIZE` (exclusive). Particles have a
  diameter of 1 world unit. The grid has one cell per unit (`SIZE × SIZE` cells). Positions are
  kept **non-negative on purpose**, so a plain `u32()`/`i32()` cast acts as `floor()` for cell
  lookups. Don't reintroduce negative coordinates. The render pass maps to clip space with
  `pos / (SIZE/2) - 1`.
- **Spatial grid**: `grid` holds up to `MAX_PARTICLES_PER_CELL = 30` particle indices per cell.
  `grid_count` holds atomic per-cell counts. Both are cleared every step. Buffer size is
  `4 * SIZE² * 30` bytes, so `SIZE ≈ 1000` is the upper limit for the 128 MiB storage-buffer cap.
- **Collision**: each thread checks every particle in the 9 surrounding cells, adds up its
  *own* displacement (half the overlap along the unit direction, at 80% for dampening) and
  writes only its own particle once. Each pair is evaluated twice, once from each side. In
  exchange there are no write races or order bias. Never write to another thread's particle:
  last-write-wins on shared particles caused a systematic drift toward the bottom-left.
- **Shaders** are WGSL template strings tagged `/*wgsl*/` at the top of each pass file. The
  `GlobalVars` and `Particle` structs are **duplicated in every shader**. If you change a buffer
  layout, update `globals-buffer.js` / `particle-buffer.js` *and every shader struct*, and
  keep 16-byte uniform alignment.
- **Debugging**: `engine.debug(true)` makes each pass copy its buffers into `MAP_READ` debug
  buffers and log them after each step. Use the on-page controls to single-step or step to a
  specific frame. Debug mode is turned off automatically by `start()` and while step-to runs.

## Branches

- `main`: the **integer-based** engine. Positions are stored as scaled `u32`/`i32` so that
  atomic adds could be used for displacement (see the overflow / bit-shift notes in `todo.md`).
  This is the stable 400k @ 60 fps version.
- `float-based`: **work in progress**. A rewrite to `f32` positions ("build it completely in
  floats" in `todo.md`). Gravity and collision work. Known open issues on this branch:
  - Collision reads neighbour positions from the same buffer it writes, so a neighbour may
    already have moved this step. This is minor and not directional. A double-buffered position
    buffer would make the step fully deterministic if that's ever needed.
  - The `collisions` debug count counts each pair twice (once from each side).
  - `todo.md` bug: grid size < 20 makes particles fall up.
  - `main.js` is set to a small debug config (`SIZE = 32`, `PARTICLE_COUNT = 64`).

Check which branch you're on before reasoning about number formats. Code and comments may
still mention the integer scheme on `float-based`.

## Running

There's no build step for the WebGPU code. It's plain ES modules served statically.

```sh
cargo install miniserve            # once
cd webgpu/physics
miniserve . --index "index.html" -p 8080
# open http://localhost:8080 in a WebGPU-capable browser (recent Chrome/Edge, Safari 26+)
```

WASM demo: `cd wasm-demo && wasm-pack build --release --target web`, then copy
`pkg/demo.js` and `pkg/demo_bg.wasm` into `www/` and serve `www/`.

Recommended editor tooling (from `webgpu/readme.md`): the VS Code WGSL extensions for
highlighting `/*wgsl*/` literals, and `cargo install cargo-wgsl` for validation.

## Conventions for agents

- There's no test suite or linter for the WebGPU code. Verify changes by running the page and
  checking the browser console for WGSL compile and validation errors. Use debug mode and
  single-stepping to check physics behaviour.
- Keep each GPU pass in its own file under `engine/passes/`, following the existing shape:
  `constructor` (pipeline + bind group + buffers), `pass(commandEncoder)`, `debug(on)`,
  `async debugLog()`.
- Watch GPU limits: max storage buffer binding size (128 MiB), max dispatch workgroups
  (65,535 per dimension, at workgroup size 64), and uniform alignment.
- Avoid CPU readbacks in the non-debug path.
- Keep `todo.md` up to date. Mark items `- DONE` when they're completed, in the existing style.
- Commit messages are short and lowercase-ish; `WIP ...` is fine for in-progress work on a
  feature branch.
