# TODO

## bugs
size < 20 makes the particles fall up?

simulation explodes when pressure gets high (deep piles) - DONE
  - summed (Jacobi) collision push of 80% overshoots with ~6 contacts per particle; lowered to 50%
  - one solver iteration per step can't hold up a deep pile; now several grid-sort + collision iterations per step (default 2, see decisions.md)
  - clamp to the box after collision too, so grid lookups stay in bounds

particles stack up in a single grid cell - DONE
  - seen at size 1024, 200 steps/s, 2 iterations, one faucet at 20.000 particles/s: in some runs a cell reaches 100-200 particles
  - not in every run, and also on the engine from before the stability monitoring
  - only in the bottom corners. The wall offset was the same for x and y, so all particles with offset 0 were clamped to
    exactly the same point, and particles at the same position never push each other (sq_diff == 0 in collision-pass.js)
  - above 30 per cell the rest is dropped from collision, which makes the stack grow faster. It isn't the cause
  - fixed with an inverse wall offset for x and y, and more offset values, see decisions.md

particles move too fast in heavy pours - DONE
  - seen at size 1024, 200 steps/s, 2 iterations, one faucet at 34.000 particles/s pouring straight down: max speed was about
    4 - 6 diameters per step
  - cause: a particle that passes the center of another one within a step is pushed further in the direction it was
    already going, so it speeds up instead of bouncing back
  - fixed with a speed limit of 0.75 diameters per step in update-gravity-clip-pass.js, see decision 15 in decisions.md

## Goal
verlet integration between particles and the bounding box

## Steps

### 1000 x 1000 pixels - DONE
The canvas will be 1000x1000 pixels.
The box in which the particles live will be 1000x1000
This means we will have to do a translation in the vertex shader to map it to -1, 1

### integer values for pixel positions - DONE
since we have a max value of 1000 and a min of 0. we can scale the positions to be integer values
This will give us the benefit to do atomic adds on position if multiple particles exert force at the same time.

u32 max: 4_294_967_295, so we can have the position between 100_000 & 4.1mil. (leaving a bit of space for particles to move outside of the clamp area?)

so scale is: 4_000_000 / SIZE. e.g. 4_000
position is: (pos - 100_000) / scale. e.g. (1_700_000 - 100_000) / 4_000 = 400
scaled position is: (pos * scale) + 100_000

### sort pixels into grid - DONE

grid = 1000x1000
each cell has space for 30 pixels
the cells will contain id's to the particle in the particles array
A separate storage will keep track of the nr of particles in a cell in an atomic way.

Storage requirements for the grid are 1_000_000 * 30 * 4 = 120_000_000 bytes. The max storage = 128Mib = 134_217_728 bytes
So this should fit as an upper limit. We will have to check what the performance says about this in regards of memory misses.

### collision detection - DONE

check for collision with the 9 cells around. using the previously constructed grid.

Keep a separate atomic storage for x,y displacements for particles. 
When calculating displacement add to storage

on the next pass, apply displacement to each particle.

take extra care with integer overflow. When using squared distance, the values can easily overflow.
The maximum distance 2 particles can be is when they are diagonally in opposite cells.
e.g. cell 0 & 8 or 6 & 2. the squared distance will be 3 * 3 + 3 * 3 = 18

[0][1][2]
[3][4][5]
[6][7][8]

The units will be multiplied by the physics scale. And the physicsScale in turn is dependant on the size of the grid.
for a grid size of 1000, the physics scale = 4_000_768
((12_002_304 * 12_002_304) + (12_002_304 * 12_002_304)) = 2.881106e+14
Which is too big to fit into a i32, which is 2_147_483_647 (2.1e+9)

So we will have to loose some precision and scale down the values when comparing distances.
This can be done efficiently using bitwise shifts. Every shift divides by 2.

Shifting 9 times (/512) gives us:
((23442 * 23442) + (23442 * 23437)) = 1_098_937_518 (8 shifts would still overflow.)

Extra: Take velocity into account when particles collide. So that when we have a collision where the centers have already passed eachother, there is no slingshot, but a correct bounce.
  - use cross product of velocity and diff? if positive or negative should tell us on which side it is. add a whole diameter to diff to compensate.

#### debugging collision detection - DONE
- DONE - add color to particles
- render on a different scale, maybe use a different renderer https://webgpufundamentals.org/webgpu/lessons/webgpu-points.html
- render circles (see "zoom in, with circles when particles are large enough")
- DONE make engine manually steppable
- DONE log velocity
- DONE log physics scale values
- DONE be able to run until specific frame

### have the boundry pushback before clipping - DONE

### have correct physics even if particle moves beyond the halfway point. - DONE

### add colors to pixels based on velocity - DONE

### deploy online
Was deployed before, but has to be done again when we are finished. The page moved from webgpu/physics/ to the root.

### build it completely in floats - DONE (went for hybrid approach)
- change buffers to floats, except particle displacement which is used in collision detection.
  - will have to determine how to scale to loose the least precision. 
- change calculations to floats
- do collision detection with a grid of 3x3 and do 9 collision passes.
  - investigate potential overhead of having 9 passes compared to 1.

### store as ints, compute in floats - DONE
- positions are fixed-point i32 with a power-of-two scale: shift = 30 - log2(SIZE)
  - integration, gravity and clamping are exact integer adds
  - grid lookup is position >> shift
  - collision subtracts in ints, converts the small diff to f32, rounds the push back to fixed point
- SIZE can be any power of two (?size= in the url). The device asks for the adapter's max buffer size, so 2048 (tested) and 4096 (untested) fit the grid.
- same throughput as the float engine, precision is the same everywhere in the box

### only add particles with faucets - DONE
The box starts empty and faucets are the only way to add particles, see decisions.md.
- "Add faucet" button, then press on the canvas, drag to aim and release. A click without dragging points down
- the faucet is a half circle, all particles move in the same direction
- performance tests need a full box: at the default 5000 particles/s, one faucet takes over 3 minutes to add 1M particles. Use a higher rate or several faucets. One faucet can add at most about 34.000 particles/s at size 1024

### separate faucets from the engine
Faucets are one of the uses of the engine, the engine should not have to know about them.
- now engine.js has the faucet list, faucetRate and faucetSpeed, addFaucet / previewFaucet / removeFaucets, and runs them in every step (_runFaucets)
- the engine only needs a general way to add particles, and a hook at the start of each step, so that adding particles stays in sync with the steps
- maybe use cases can request limits on the engine. For example, faucets need a minimum steps/s to stay below the speed limit
  (minStepsPerSecond, now calculated from faucetSpeed in engine.js). The engine combines the requests with its own minimum
- also used by scenarios.js, debug-controls.js and faucet-placer.js

### use observable controls for the engine
So it is easy for the control visuals to update when state changes in the engine.

### make engine controllable
- size
- stiffness - DONE (stiffness % input, default 50, with a warning above 50%)
  - ?stiffness=70 in the url, also for scenarios. ./perf-test.sh 70 finds the max number of particles with it
  - still to do: tune it together with the solver iterations, see "find the optimal solver iterations and steps/s"
- ips - DONE (steps/s input, plus solver iterations and a reset button)
- fps
- pixel faucet on click/touch - DONE ("Add faucet" button, particles/s input, default 5000)

### zoom in, with circles when particles are large enough
Zoom in on a part of the grid. The zoom level decides how particles are drawn: single pixels when individual particles are barely visible, circles when they are large enough to see the shape.

Zoom:
- scroll / pinch to zoom around the cursor, drag to pan, and a button to reset to the full box
- camera uniform (center + zoom), only used by render-pass.js. The physics doesn't know about it
- subtract the camera center in fixed point, before converting to f32, so positions stay precise when zoomed in far
- faucet clicks have to go through the camera too (faucet-placer.js now assumes the full box is visible), and a drag should only pan when "add faucet" mode is off

Level of detail, based on pixels per particle diameter (canvas pixels / visible diameters):
- below ~3 pixels: points, 1 vertex and 1 pixel per particle, as it is now
  - points are always 1 pixel, so there are gaps between particles when a diameter is 2-3 pixels. Keep the canvas at 1 pixel per visible diameter in this mode, like now, and let css scale it up
- above ~3 pixels: circles, with the canvas matched to the screen resolution
  - one triangle around the circle (3 vertices) instead of a quad of 2 triangles (6 vertices)
  - fragment shader discards pixels outside the circle, no blending
  - color is calculated per particle, pass it with flat interpolation
- two render pipelines, pick one per frame on the cpu. No per particle check in the shader
- tune the switch point, and avoid flickering between the two when zooming around it

Performance:
- particles outside the view are clipped, but still cost vertex work. If that is too slow, use the grid to only draw the visible cells
- the full view should be as fast as before. Compare fps and steps/s for: full view, just above the switch point (worst case, most circles visible), and zoomed in far

### add mobile accelerometer input for gravity

### detect refreshrate of browser instead of assuming 60
Sadly we can't get the refreshrate from the browser. So we will have to run a second refresh cycle to get the value.
Maybe round off to nearest standard. 60/90/120/144 etc

### monitor engine stability - DONE
Separate stats-pass.js, twice per simulated second, with a button to turn it off. See decisions.md.
- measured on particles that touch another one, falling particles say nothing about the pile:
  - overlap depth of the deepest contact, 99th percentile and max: solver can't hold the pile
  - median speed: jitter
  - how many particles are slowed down by the speed limit: particles are pushed too hard
- max particles per cell: above 8, grid-sort-pass.js drops particles from collision
- shown below the gpu backlog, red above the limits in debug-controls.js
- repeatable test runs: ?scenario=stable and ?scenario=exploding (scenarios.js), samples are logged to the console

Left to do:
- costs 0.3-0.4% at the defaults, but 0.7-0.8% with 1 solver iteration (800k particles, M3 Max). The limit is 0.5%
- use it to find the fewest solver iterations that keep the 99th percentile overlap low.
  At size 1024 stay below ~1.2M particles: above that the box is too full to avoid overlap

### find the optimal solver iterations and steps/s
Find the combination that holds the most particles without explosions, compression or particles moving too fast.
- now 200 steps/s with 2 iterations: stable up to 900k particles, while the GPU keeps up until 1.4M (performance.md)
- so there is GPU time left to spend on more iterations or more steps/s
- the best combination is where the stability limit and the speed limit meet
- run the maximum scenario (perf-test.sh) for several combinations, also with different stiffness (?stiffness= works already).
  Make steps/s and iterations url parameters first

### explore dynamic stiffness per particle
Now every particle uses the same stiffness. Too high overshoots, because the pushes of all neighbours are summed, and too low
compresses the pile. Maybe each particle can get its own stiffness, from values that are already known in collision-pass.js:
- number of contacts (hits): fewer contacts can take a higher stiffness without overshooting. Known after the loop over the
  neighbours, so it only scales the summed push
- total overlap, or how much the pushes cancel each other out: a particle squeezed from all sides versus one pushed to one side
- speed (position - prev_position): softer for fast particles, to dampen jitter
- number of particles in the surrounding cells: how crowded it is

Watch out for:
- two touching particles with a different stiffness don't push each other equally, which can make a pile drift or gain speed
- it runs in the busiest loop, so compare steps/s before and after
- compare with the best fixed stiffness (./perf-test.sh 70 was stable up to 1.0M particles in a single run, 50 up to 900k), and also
  during a heavy pour

### optimize the number of slots per grid cell - DONE
From 30 to 8, so that size 2048 fits the default 128 MiB buffer limit. See decision 9 in decisions.md.
- 8 slots is as stable as 30 and about 10 - 15% faster, see performance.md
- defined in one place: MAX_PARTICLES_PER_CELL in shader-structs.js
- alternative: a compact sorted list without empty slots, at the cost of extra passes

### only count collisions in debug mode
Every colliding particle does an atomicAdd on the same collision_count, but the value is only read by debugLog().
In a packed pile that is nearly every particle, so it may cause contention.
- compile the counter into the collision shader only when debug is on
- compare steps/s before and after

### improve memory locality by reordering particles
Collision reads neighbours with particles[grid[...]]. Particles close together in the box can be far apart in the buffer, so this probably causes many cache misses.
- periodically reorder the particle buffer by grid cell (not needed every step, particles move slowly between cells)
- also evens out the work: neighbouring threads get similarly crowded cells, so less waiting on the slowest one
- can't be done in place, needs a second particle buffer
- compare steps/s before and after, including the cost of the reorder itself

### maybe migrate the javascript to WASM
As a learning opportunity, not for performance: the physics and rendering already run on the GPU, the javascript only sets things up and submits the work.
- the shaders stay WGSL
- e.g. Rust with wasm-bindgen, the old wasm-demo is still in the git history (85241b1)
- adds a build step and dependencies, which goes against decision 11 in decisions.md. Update that decision if we do this

### profile gpu




