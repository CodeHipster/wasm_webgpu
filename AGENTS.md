# AGENTS.md

Guidance for AI agents (and humans) working in this repository.

## Vision

Run a **Verlet-integration particle physics simulation in the browser**, at massive scale.

- Original goal: 100,000 particles at 30 fps.
- That goal has been exceeded: the original integer-based WebGPU engine reached
  **400,000 particles at 60 fps** (commit `e0a372b`, "v1 is a wrap"). `main` has since moved to
  an int/float hybrid engine.
- The project started with WASM (physics) + WebGL (rendering) experiments, but the
  active direction is now **WebGPU for everything**: compute shaders for the physics and a
  render pipeline for drawing, all on the GPU, with no CPU round-trips in the hot loop.
  Those early demos are removed, but still in the git history (last present in `85241b1`).
- Next ambitions (from `todo.md`): more runtime controls (size,
  stiffness, fps), engine stability monitoring, better memory locality by reordering
  particles, mobile accelerometer gravity, refresh-rate detection, and GPU profiling.

Prefer changes that keep the simulation fully GPU-resident and scale to millions of particles.
**Many particles with a sufficiently stable engine come first, not simulation accuracy.** Sufficiently stable means
that piles hold up, don't explode, and recover by themselves after a disturbance. Small inaccuracies that few particles
have, and that disappear again, are acceptable. Don't spend GPU time on fixing them, unless they make the engine unstable.
Performance and stability both matter more than code abstraction.

## Repository layout

```
index.html            Entry page (loads main.js as an ES module)
main.js               Config (SIZE; ?size= and ?stiffness= URL overrides), wiring, render loop
canvas.js / device.js Canvas and GPUDevice setup (device requests the adapter's max buffer limits)
debug-controls.js     On-page controls: start/stop, single step, step-to, speed, steps/s, solver iterations, stiffness, reset
faucet-placer.js      "Add faucet" mode: press, drag to aim, release. Draws the preview and the hint
fps.js                FPS tracker
scenarios.js          Repeatable test runs (?scenario=stable or ?scenario=exploding), logs the stability samples
stability-limits.js   Above these a pile counts as unstable (warnings on the page, and the performance test)
thermal.js            Lets the performance test wait while the computer is throttled because of heat
perf-test.sh          Measures the max number of particles, for performance.md
todo.md               Design notes, done items, and the roadmap. Read this first
decisions.md          Decision log: design choices and the reasons behind them
performance.md        Performance log: max particles per measured version, linked to perf-* tags
engine/
  engine.js           Orchestrates the passes; physics loop vs. render loop
  fixed-point.js      Fixed-point format: fraction bits derived from SIZE (power of two)
  shader-structs.js   WGSL GlobalVars + Particle structs and grid lookups, shared by the shaders
  globals-buffer.js   Uniform buffer (gravity step, min/max, size, shift, scale, 1/scale, stiffness)
  faucet.js           Half-circle nozzle that emits particles in one direction, per physics step
  particle-buffer.js  Particle storage buffer (starts empty) + append + debug readback
  passes/
    update-gravity-clip-pass.js  Verlet integrate + gravity + speed limit + clamp to box
    grid-sort-pass.js            Bucket particle indices into a spatial grid
    collision-pass.js            Resolve collisions against the 3x3 neighbouring cells
    stats-pass.js                Measure stability (overlap, speed, speed limit, particles per cell) on sampled steps
    render-pass.js               Draw particles as points, coloured by velocity
```

## How the physics engine works

- **Two independent loops** (`engine.js`):
  - The *physics loop* ticks on `setInterval` (at most every 4 ms, the browser clamp) and runs
    as many steps as are due for `stepsPerSecond` (default 200, dt = 1/stepsPerSecond) scaled
    by `speed`%. It keeps at most 8 steps in flight on the GPU and drops steps beyond that, so a
    slow GPU shows as slow motion instead of a growing backlog. Each step encodes:
    gravity/integrate/clip → `solverIterations` × (grid sort → collision), then submits.
  - Changing steps/s rewrites the gravity step in the uniform buffer (`gravity * dt²`); moving
    particles change speed with it, because Verlet velocity is per step. `reset()` empties the
    box: it removes all particles and faucets, and sets the step count to 0.
  - The box starts empty, faucets are the only way to add particles. Faucets (`faucet.js`) append them at the start of a step with `writeBuffer`. The particle
    buffer is allocated for `engine.maxParticles` (`1.5 * SIZE²`, capped by the dispatch and buffer limits); shaders must check
    `globals.particle_count`, not `arrayLength(&particles)`, to skip the unused part.
  - The *render loop* runs on `requestAnimationFrame` and only runs the render pass.
- **Particle layout**: `[x, y, prev_x, prev_y]` per particle (16 bytes), as **fixed-point `i32`**.
  Velocity is implicit (`position - prev_position`). That's the Verlet approach.
- **Number format: store as ints, compute in floats.** A position is `world * 2^shift`, with
  `shift = 30 - log2(SIZE)` (`fixed-point.js`), so the box spans `[0, 2^30)` for every SIZE and
  leaves i32 headroom for the Verlet step. `SIZE` **must be a power of two**. Precision is the
  same everywhere in the box (1024 → 2^20 steps per diameter). Integration, gravity and clamping
  are pure integer adds (exact, no drift), only particles above the speed limit (`MAX_SPEED`, 0.75 diameters per step)
  are scaled down in floats; gravity is precomputed as `gravity * dt²` in fixed point.
  Collision subtracts in ints (exact), converts only the small difference to `f32` with
  `* inv_scale` (exact, power of two), does the math in floats, and converts the summed push
  back with `round(total * scale)`. Don't subtract two positions in f32: that's the precision
  loss this format exists to avoid.
- **World space**: a square box from `0` (inclusive) to `SIZE` (exclusive). Particles have a
  diameter of 1 world unit. The grid has one cell per unit (`SIZE × SIZE` cells). Positions are
  kept **non-negative on purpose**, so `position >> shift` acts as `floor()` for cell lookups.
  Don't reintroduce negative coordinates. The render pass maps to clip space with
  `world / (SIZE/2) - 1`, where `world = f32(position) * inv_scale`.
- **Spatial grid**: `grid` holds up to `MAX_PARTICLES_PER_CELL = 8` particle indices per cell.
  `grid_count` holds atomic per-cell counts, cleared every step. Buffer size is
  `4 * SIZE² * 8` bytes. On the default 128 MiB limit that caps SIZE at 2048; `device.js`
  requests the adapter's max (4 GiB on Apple silicon), which fits 2048 (tested) and 4096 (untested).
  `Engine._checkGridFits` throws a clear error when the grid doesn't fit.
- **Collision**: each thread checks every particle in the 9 surrounding cells, adds up its
  *own* displacement (half the overlap along the unit direction, times `stiffness`, 50% by default;
  higher values can make deep piles explode) and
  writes only its own particle once. Each pair is evaluated twice, once from each side. In
  exchange there are no write races or order bias. Never write to another thread's particle:
  last-write-wins on shared particles caused a systematic drift toward the bottom-left.
- **Shaders** are WGSL template strings tagged `/*wgsl*/` at the top of each pass file. The
  `GlobalVars` and `Particle` structs live once in `engine/shader-structs.js` and are
  interpolated into every shader. If you change a buffer layout, update `shader-structs.js` and
  `globals-buffer.js` / `particle-buffer.js` together, and keep 16-byte uniform alignment.
- **Debugging**: `engine.debug(true)` makes each pass copy its buffers into `MAP_READ` debug
  buffers and log them after each step. Use the on-page controls to single-step or step to a
  specific frame (`stepTo` is async and runs as fast as the GPU allows). Debug mode is turned off automatically by `start()` and while step-to runs.

## Branches

How changes get into `main`:

- Make every change on its own branch, never directly on `main`.
- Merge with a squash merge (`git merge --squash <branch>`, then commit), so each change is a single commit on `main`.
- Add performance tags (`perf-YYYY-MM-DD`) on `main`, to the squashed commit. Don't tag commits on a branch: they
  don't become part of `main`'s history.

Existing branches:

- `main`: the current engine, the **int/float hybrid**. Stores positions as fixed-point `i32` with
  a power-of-two scale and does the collision math in `f32` (see "Number format" above). Known
  open issues:
  - Collision reads neighbour positions from the same buffer it writes, so a neighbour may
    already have moved this step. This is minor and not directional. A double-buffered position
    buffer would make the step fully deterministic if that's ever needed.
  - The `collisions` debug count counts each pair twice (once from each side).
  - `todo.md` bug: grid size < 20 makes particles fall up (not rechecked on the hybrid engine).
- `reorganisation`: merged into `main`. Removed the demos and moved the engine from
  `webgpu/physics/` to the root. Older branches, tags and commits still have the old layout.

Older engines, kept for reference and already contained in `main`'s history:

- `integer-engine` (tag, `af6aaa3`): the last commit of the **integer-based** engine, the
  400k @ 60 fps version. Positions are scaled integers so that atomic adds could be used for
  displacement (see the overflow / bit-shift notes in `todo.md`). `v1` tags the commit before it.
- `float-based` (branch, `1711290`): the rewrite to `f32` positions. Superseded by the hybrid, which
  has the same throughput (174 vs 177 steps/s at 300k particles, 4 iterations, M3 Max) but uniform
  precision across the box.
- `int-float-hybrid` (branch): where the hybrid was built. Fully merged, same commit as `main`
  when `reorganisation` was created.

Check which branch or tag you're on before reasoning about number formats. Code and comments may
still mention the older integer scheme.

## Running

There's no build step. It's plain ES modules served statically.

```sh
cargo install miniserve            # once
miniserve . --index "index.html" -p 8080 --header "Cache-Control: no-store"   # from the repository root
# open http://localhost:8080 in a WebGPU-capable browser (recent Chrome/Edge, Safari 26+)
```

Recommended editor tooling: `cargo install cargo-wgsl` for validation, and these VS Code extensions
for highlighting WGSL and `/*wgsl*/` literals:
- https://marketplace.visualstudio.com/items?itemName=PolyMeilex.wgsl
- https://marketplace.visualstudio.com/items?itemName=ggsimm.wgsl-literal

## Conventions for agents

- There's no test suite or linter. Verify changes by running the page and
  checking the browser console for WGSL compile and validation errors. Use debug mode and
  single-stepping to check physics behaviour. Compare stability with `?scenario=stable` and
  `?scenario=exploding`; the first should show no warnings, the second should turn red.
- Keep each GPU pass in its own file under `engine/passes/`, following the existing shape:
  `constructor` (pipeline + bind group + buffers), `pass(commandEncoder)`, `debug(on)`,
  `async debugLog()`.
- Watch GPU limits: max storage buffer binding size (128 MiB), max dispatch workgroups
  (65,535 per dimension, at workgroup size 64), and uniform alignment.
- Measure the max number of particles with `./perf-test.sh` (`./perf-test.sh 70` for a stiffness of 70%), and log it in `performance.md`. The definitions of
  "unstable" and "too slow" are there too, keep using them so that entries can be compared.
- Avoid CPU readbacks in the non-debug path.
- Engine monitoring (stability metrics) may cost at most **0.5%** of physics throughput. Sample twice per
  *simulated* second: every `stepsPerSecond / 2` steps, counted in steps and not in wall time, so sampling
  stays consistent when the engine slows down. Missing the start of an explosion is fine, the fallout still
  shows up in later samples. Its small async readback is the exception to the rule above; never wait on it
  in the physics loop.
- Keep `todo.md` up to date. Mark items `- DONE` when they're completed, in the existing style.
- Record design decisions, with the reasons, in `decisions.md`.
- Don't commit unless the user explicitly asks for it. Leave the changes uncommitted, so that they can be reviewed first.
- Work on a branch and squash merge it into `main`, see "Branches".
- Commit messages are short and lowercase-ish; `WIP ...` is fine for in-progress work on a
  feature branch.
