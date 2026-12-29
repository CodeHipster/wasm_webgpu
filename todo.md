# TODO

## bugs
size < 20 makes the particles fall up?

simulation explodes when pressure gets high (deep piles) - DONE
  - summed (Jacobi) collision push of 80% overshoots with ~6 contacts per particle; lowered to 50%
  - one solver iteration per step can't hold up a deep pile; now several grid-sort + collision iterations per step (default 2, see decisions.md)
  - clamp to the box after collision too, so grid lookups stay in bounds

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

### build it completely in floats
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

### only add particles with faucets
Stop filling the box with random particles. The box starts empty and faucets are the only way to add particles.
Reason: a faucet is more fun, and more stable for the engine, because less potential energy is introduced at one time.
- remove the random start and the other initial layouts from particle-buffer.js (_singleParticle and _particleCollision are handy for debugging, decide if we keep those)
- remove PARTICLE_COUNT and ?particles= from main.js, and make sure the engine works with 0 particles
- reset empties the box, rename the "Reset (randomize)" button. Decide if it also removes the faucets, like it does now
- show a hint to click the canvas, otherwise the page starts as an empty black box
- performance tests need a full box: at the default 5000 particles/s, one faucet takes over 3 minutes to add 1M particles. Use a higher rate or several faucets
- add it to decisions.md when done

### use observable controls for the engine
So it is easy for the control visuals to update when state changes in the engine.

### make engine controllable
- size
- pixels
- stiffness
  - now hardcoded in collision-pass.js: the second 0.5 in `(1 - distance) / distance * 0.5 * 0.5` (the first 0.5 is each particle's half of the overlap)
  - move it to a stiffness f32 in GlobalVars (shader-structs.js + globals-buffer.js, mind the 16-byte alignment), so it can change while running
  - add an input to debug-controls.js, default 50%. Above ~50% deep piles can explode, so show a warning there
  - tune it together with the solver iterations, using the stability stats (see "monitor engine stability")
- ips - DONE (steps/s input, plus solver iterations and a reset button)
- fps
- pixel faucet on click/touch - DONE (click the canvas, particles/s input, default 5000)

### zoom in, with circles when particles are large enough
Zoom in on a part of the grid. The zoom level decides how particles are drawn: single pixels when individual particles are barely visible, circles when they are large enough to see the shape.

Zoom:
- scroll / pinch to zoom around the cursor, drag to pan, and a button to reset to the full box
- camera uniform (center + zoom), only used by render-pass.js. The physics doesn't know about it
- subtract the camera center in fixed point, before converting to f32, so positions stay precise when zoomed in far
- faucet clicks have to go through the camera too (debug-controls.js now assumes the full box is visible), and a drag should not add a faucet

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

### log performance of the gpu
Not sure how we can do this, but we should be able to detect if the gpu command queue is filling up, or if it is coping


### build it completely in ints

### monitor engine stability
Separate stats-pass.js that only runs when monitoring is on, about twice a second, so the collision pass stays fast.
- overlap depth (1 - distance), 99th percentile and max: solver can't hold the pile
- max speed in diameters per step: risk of particles passing through each other above ~0.25
- mean speed: jitter. A steady rise in a settled pile is the early sign of an explosion
- max particles per cell: above 30, grid-sort-pass.js silently drops particles from collision

Implementation:
- histograms with atomicAdd (percentiles, no u32 sum overflow), atomicMax for the maximums
  - atomics are needed: plain writes to shared buckets lose counts. Cheap here, because it runs ~2x per second instead of every solver iteration
- read back async, never wait on it in the physics loop. Show next to the fps counter, with a warning colour
- calibrate the limits against a stable run and an exploding run
- use it to find the fewest solver iterations that keep the 99th percentile overlap low (~10%)

### optimize the number of slots per grid cell
Now 30, a starting value. Without overlap at most 4 particles fit in a cell, so most of the grid buffer is empty.
- needs headroom for overlap: compressed piles, faucets and the random start (about 9 in the fullest cell with 1M particles at size 1024)
- 16 slots would halve the grid buffer. Check the max particles per cell first, see "monitor engine stability"
- 30 is hardcoded in engine.js, grid-sort-pass.js (shader and debug log) and collision-pass.js. Move it to one place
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




