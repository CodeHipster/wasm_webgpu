# Decision log

Design decisions for the physics engine, and the reasons behind them. Add new decisions at the bottom.

## 1. Store positions as integers, compute collisions in floats

**Decision:** positions are fixed-point `i32` with a power-of-two scale. The collision math runs in `f32`.

**Why:**
- **Performance:** adding particles to the grid is cheap. The cell of a particle is a bit shift
  (`position >> shift`), without any float conversion or rounding.
- **Precision:** a float has less precision the larger the number gets, so particles far from the
  origin, towards the far edges of the box, are less accurate. With too little accuracy the engine
  becomes unstable: particles "quantum tunnel", clipping through each other instead of colliding.
  Integers have the same precision everywhere in the box.

At `SIZE = 1024`, an `f32` position has 2^14 steps per particle diameter near the far edge. The
fixed-point format has 2^20 everywhere.

**How the two combine:** collision subtracts two positions as integers, which is exact, and only
converts the small difference to `f32`. Floats are precise for small numbers, and they avoid the
overflow problems that squared distances have in integers.

**Consequences:**
- `SIZE` has to be a power of two.
- Never subtract two positions in `f32`, that brings the precision loss back.

## 2. One particle size, equal to the grid cell size

**Decision:** every particle has a diameter of 1, and a grid cell is 1 x 1.

**Why:** a collision check only has to look at 9 cells: the particle's own cell and the 8 around it.
Two particles touch when their centers are less than 1 diameter apart, so a particle can never
touch one whose center is more than one cell away.

**Consequences:**
- Mixing particle sizes isn't possible without changing the grid. Cells would have to be as large as
  the largest particle, so with many small particles each cell holds more of them to check.
- `SIZE` sets both the size of the box in particle diameters and the number of grid cells per side.

## 3. Draw the particles in a shader

**Decision:** particles are drawn by a WebGPU render pipeline (`render-pass.js`), not with the
browser's own drawing technologies, such as canvas 2D, SVG or DOM elements.

**Why:** performance. The browser's drawing technologies can't handle this number of particles. They
need work on the CPU for every particle, every frame. They would also need the positions copied back
from the GPU, where the physics runs. The vertex shader reads the particle buffer directly, so all
particles are drawn with a single draw call and nothing is copied.

**Consequences:**
- Particles are drawn as points (`point-list`), which in WebGPU are always 1 pixel. Drawing larger
  particles or circles means drawing a quad (two triangles) per particle.
- Anything that changes how a particle looks, such as the color by velocity, has to be written in WGSL.

## 4. Each particle only moves itself

**Decision:** when two particles collide, each one calculates and applies its own half of the push. A
thread never writes to a particle other than its own.

**Why:** thousands of threads run at the same time. When threads also moved the other particle, two of
them could write to the same particle and only the last write survived. The lost pushes made all
particles drift to the bottom left. Writing only your own particle needs no atomics on positions.

**Consequences:**
- Every pair is calculated twice, once from each side.
- A neighbor may already have moved in the same pass, because positions are read from and written to the
  same buffer. The effect is minor and has no fixed direction. A second position buffer would solve it.

## 5. Softer pushes, repeated several times per step

**Decision:** a collision only corrects 50% of the overlap by default (`stiffness`, adjustable while running). The grid sort and collision passes are
repeated a number of times per step (`solverIterations`).

**Why:** a particle in a pile touches about 6 others, and all their pushes are added up. At 80% the
total was too much: the jitter grew every step until the pile exploded. A softer push is stable, but
one pass only reaches the direct neighbors, which isn't enough to hold up a deep pile. Repeating it is.

**Consequences:**
- The grid is rebuilt for every iteration, because the previous one moved particles. This makes the
  number of iterations one of the main performance settings.
- Too few iterations lets deep piles compress, which can make them explode again.

## 6. Physics runs separately from rendering, and slows down when the GPU can't keep up

**Decision:** physics has its own loop with a fixed time step, independent of the frame rate. At most
8 steps are queued on the GPU. Steps that don't fit are dropped, not caught up later.

**Why:**
- Small time steps give more accurate physics, so it runs more often than the screen refreshes.
- With a fixed time step the physics doesn't depend on the screen's refresh rate.
- Without a limit, a slow GPU gets an ever-growing queue, which freezes the rendering.

**Consequences:**
- On a slow GPU the simulation runs in slow motion, instead of becoming less accurate or freezing.
- Velocity is stored as distance per step, so changing the steps per second while running also changes
  the speed of moving particles.

## 7. Every particle has a slightly different wall

**Decision:** the wall is up to 1/16 of a diameter further inwards, depending on the particle's index.
Decision 14 describes how the offset is divided over x and y.

**Why:** with one exact wall, all particles against it get exactly the same x (or y). They then only
push each other along the wall and stack into a perfectly straight column. Integer positions are
exact, so no rounding error ever knocks it over.

**Consequences:**
- The offset is based on the index and not random, so a particle always has the same wall.
- Every pass that moves particles has to use the shared `clamp_to_box`.

## 8. Verlet integration

**Decision:** a particle stores its current and previous position. Its velocity is the difference
between the two and isn't stored.

**Why:** performance and simplicity. Moving a particle is a few integer additions. When a collision
pushes a particle, its velocity changes along with it, so the collision pass only has to write a
position. No separate velocity update is needed.

It takes 16 bytes per particle. That is low, but the same as storing a position and a velocity, so memory
is not what sets it apart from other simple methods.

**Consequences:**
- Pushing overlapping particles apart also adds speed. A large overlap gives a large speed, which is
  how piles explode.
- Bounciness and friction can't be set directly, they would have to be added by changing the previous position.

## 9. A fixed 8 slots per grid cell

**Decision:** every grid cell has room for 8 particle indices, whether they are used or not. It used to be 30, a
starting value.

**Why:**
- Fixed slots keep adding a particle simple: one atomic add gives the slot.
- Without overlap at most 4 particles fit in a cell. Settled piles reach 5 at most, also when they are compressed, and
  the heaviest pour into a corner reached 7 (see decision 14).
- At `SIZE = 2048` the grid takes exactly 128 MiB, the default buffer limit. At `SIZE = 1024` it takes 32 MiB,
  instead of 120 MiB.
- Only exploding piles go over 8. Skipping particles makes those less accurate, which is acceptable: the simulation
  is already wrong at that point.

**Measured** with 10 slots, on an M3 Max with the scenarios in `scenarios.js`, one run each:

| | 30 slots | 10 slots |
|---|---|---|
| `stable`: max particles per cell | 4 | 4 |
| `maximum`: overlap (99th percentile) at 800,000 / 900,000 particles | 24% / 26% | 23% / 26% |
| `maximum`: max particles per cell after settling, up to 1.2 million | 5 | 5 |
| `maximum`: steps/s at 800,000 particles | 386 | 424 |

10 slots was 6 - 12% faster from 400,000 to 1.1 million particles. The speeds in both runs had unexplained dips, so
this is an indication.

8 slots was measured later, in 3 runs against 3 with 30 slots: about 10 - 15% faster, the same overlap, and at most 5
particles per cell after settling. See the entry of 2026-12-30 18:59 in `performance.md`.

**Consequences:**
- Particles that don't fit in a full cell are silently skipped by their neighbors' collision checks. So this limit
  doesn't prevent crowded cells, it makes them push apart less.
- The warning limit is also 8 particles per cell, so the warning appears when particles are being skipped, not before.

## 10. 200 steps per second with 2 solver iterations (for now)

**Decision:** the defaults are 200 steps per second and 2 solver iterations per step.

**Why:** it looks stable with more than 1 million particles, without GPU lag on an M3 MacBook.

**Revisit:** when engine stability can be measured (see "monitor engine stability" in `todo.md`). So
far it is only judged by eye and on one machine. Fast particles are the main risk: a fall over the full
height at `SIZE = 1024` reaches about 0.7 diameter per step, while passing through other particles
becomes a risk above roughly 0.25.

## 11. Plain JavaScript, without a build step or libraries

**Decision:** the project is plain ES modules that use the browser's WebGPU interface directly.

**Why:** simplicity and reliability. JavaScript and the WebGPU interface rarely change in ways that
break existing code, and there are no dependencies to keep up to date.

**Consequences:**
- There are no type checks, and shader errors only show up when the page runs.
- The page needs a browser with WebGPU support.

## 12. Faucets are the only way to add particles

**Decision:** the box starts empty and is no longer filled with random particles. Particles are only
added by faucets that the user places and aims.

**Why:** it's more fun, and more stable for the engine, because less potential energy is introduced at
one time. A random start also places particles on top of each other, and that overlap turns into speed.

A faucet is a half circle with the round side at the back, and all its particles move in the same
direction. They get a small random
offset, but always leave the faucet at least 1 diameter apart.

**Consequences:**
- A higher rate needs a larger half circle. It can't be larger than the box, which limits the rate of one
  faucet to about 34,000 particles per second at `SIZE = 1024`.
- Filling the box for a performance test takes time.
- A faucet doesn't notice particles that are already in front of it, so a blocked faucet still causes overlap.

## 13. Stability is measured in a separate pass, twice per simulated second

**Decision:** `stats-pass.js` measures overlap, speed and particles per cell every `stepsPerSecond / 2` steps.
It can be turned off. It may cost at most 0.5% of the physics throughput.

**Why:**
- A separate pass keeps the collision pass free of measuring code. A second version of the collision pass with
  the measurements built in would be cheaper, but is more error-prone to maintain. The grid lookups are shared
  (`GRID_FNS` in `shader-structs.js`).
- Counting steps instead of time keeps the samples consistent when the engine slows down.
- Missing the start of an explosion is fine, its effects are still visible in later samples.
- It reuses the grid of the last solver iteration. Sorting again would add to the cost, and only shallow
  overlaps can be missed: a neighbor has to be pushed further than the overlap to leave the searched cells.
- Only particles that touch another one count for overlap and speed. Otherwise a faucet's falling particles
  hide what happens in the pile.

**Warning limits**, chosen between the two scenarios in `scenarios.js` (the values while pouring and settling):

| | stable | exploding | limit |
|---|---|---|---|
| Overlap, 99th percentile | up to 17% | 59 - 81% | 25% |
| Overlap, max | up to 32% | 71 - 100% | 50% |
| Median speed (diameters per step) | up to 0.16 | 0.10 - 0.40 | 0.3 |
| Slowed down by the speed limit | 0% | 0.1 - 10% | 1% |
| Max particles per cell | 4 | 3 - 22 | 8 |

Measured again after the speed limit was added (decision 15), which makes explosions less violent. The overlap is now the
clearest sign of one, the other metrics are not above their limit in every sample.

**Consequences:**
- The cost is relative to the physics: 0.3 - 0.4% at the defaults with 800,000 particles on an M3 Max, but
  0.7 - 0.8% with 1 solver iteration. Fewer steps per second also make it relatively more expensive.
- Speeds are per step, so they change with the steps per second.

## 14. The wall offset for y is the inverse of the one for x

**Decision:** a particle with a small wall offset for x gets a large one for y, and the other way around. The offset
can be any fixed-point value within 1/16 of a diameter: 65,536 values at `SIZE = 1024`, half of that each time `SIZE`
doubles. It used to be the same for x and y, with 16 values.

**Why:** particles stacked up in the bottom corners, up to 218 in one grid cell.
- A particle pushed into a corner is clamped on both axes. With 16 offsets, the same for x and y, there were only 16
  points to end up on. Offset 0 was the deepest on both axes, so its particles pushed the others out of the corner.
- Particles at exactly the same position never push each other, because there is no direction to push in. So they never
  left that point, and more kept arriving.
- With the inverse, no point is the deepest on both axes. One particle always has room to move sideways, and the other
  to move up.
- With more values, particles rarely share a point in the first place.

**Alternatives:**
- Pushing particles at the same position apart in a direction based on their indices. This also works, but it adds a
  check to the busiest loop, and only breaks up stacks after they form.
- Different offsets for x and y with 16 values each. Particles still ended up on the deepest point, only slower.

**Measured** at `SIZE = 1024` with one faucet at 34,000 particles/s aimed at a bottom corner, up to 1 million particles:

| | same offset | inverse offset |
|---|---|---|
| Max particles per cell, at the end | 206 - 218 | 6 - 7 |
| Particles at exactly the same position | 366 - 405 | 0 |

**Consequences:**
- No measurable cost: 99.7% of the previous steps/s, with a margin of 0.8%. The offset is calculated from the index, so
  it takes no memory.
- Two particles at exactly the same position still never separate. That is now rare, but not impossible.

## 15. Particles can't move faster than 0.75 diameters per step

**Decision:** the gravity pass limits the speed of every particle to 0.75 diameters per step (`MAX_SPEED` in
`shader-structs.js`). The stats pass measures how many particles are slowed down by it, which replaces the max speed as a
stability metric. Steps per second can't be set below 100.

**Why:** in heavy pours some particles reached 4 - 6 diameters per step. Collisions only look at the positions at the end
of a step. When a particle passes the center of another one within a step, the push points in the direction it was already
going, so it speeds up instead of bouncing back. A faster particle passes more centers, so it keeps speeding up. 98% of
the speed gained by particles above 1 diameter per step came from these collisions.

At 0.75, falling particles at `SIZE = 1024` and 200 steps/s are practically never slowed down: they reach about 0.76 at
the bottom, including the speed of the faucet.

**Measured** in a test version, at `SIZE = 1024` with one faucet at 34,000 particles/s pouring straight down for 3,000 steps, then settling
for 1,500. The values are the highest of the samples, taken every 500 steps:

| | no limit | 4 solver iterations | 400 steps/s | limit of 0.75 |
|---|---|---|---|---|
| Max speed (diameters per step) | 5.8 | 6.2 | 0.4 | 1.1 |
| Particles above 1 diameter per step | 1,793 of 427,000 | 1,084 | 0 | 2 |

The max is above 0.75 with the limit, because collisions still push particles after it is applied. The next step limits
them again, so it doesn't add up. The run with 400 steps/s took twice the steps, and was sampled every 1,000 steps.

The limit has no measurable cost: 100.6% of the steps/s without it, with a margin of about 2% (12 interleaved
measurements of 300 steps each, 800,000 particles, M3 Max).

**How it is counted:** the gravity pass doesn't count anything, because it runs for every particle in every step. The
stats pass runs at the end of a sampled step, and does the same check on the same values as the gravity pass of the next
step, with the same code (`VELOCITY_FNS`). So the count is exact. It matched a separate count on the CPU.
- Only particles that touch another one count, like for the other metrics. Particles that fall at the speed limit, which
  is normal in large boxes or with few steps per second, say nothing about the pile.
- It is a fraction of the touching particles. Settled piles are at 0%, a heavy pour is mostly below 0.2%, and an exploding
  pile is mostly at 2 - 10%. The first few particles to land can go above the limit of 1% for a moment.

**Alternatives:**
- Accepting the fast particles. They were at most 0.4% of the particles and the pile recovered by itself, but the limit is
  small and free.
- More steps per second. Works, but twice the steps cost twice the GPU time.
- More solver iterations. Doesn't help, because the push still points the wrong way.

**Consequences:**
- Falling particles have a maximum speed: 150 diameters per second at 200 steps/s, and less with fewer steps/s. At
  `SIZE = 2048` that slows down the last part of a fall over the full height.
- Faucets have to pour slower than the limit, otherwise particles stack up at the nozzle. That needs 68 steps/s at
  `SIZE = 1024`, 96 at 2048 and 135 at 4096. The minimum is 100, or higher when the faucet needs it.
- The minimum doesn't make a pile stable. At 100 steps/s and 2 solver iterations the overlap at `SIZE = 1024` was still
  above its limit.
