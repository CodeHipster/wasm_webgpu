# Performance log

How many particles the engine can handle before the pile becomes unstable, and before the GPU fails to keep up
with the requested steps/s. Add new entries at the top. Tag the commit on `main` that was measured as `perf-YYYY-MM-DD`
(add `-2`, `-3` for more on the same day), and link it in the entry.

## How to measure

Run `./perf-test.sh` (macOS, takes about 8 minutes). Close other programs that use the GPU. It runs the `maximum`
scenario of `scenarios.js` on the real page in headless Chrome, so rendering is included, at 60 fps.
Keep the scenario the same between entries, or mention the change in the entry.

1. One faucet at the top centre pours a batch of 100,000 particles, at 5,000 particles/s.
2. The faucet stops and the pile settles for 3,000 steps. Landing particles cross the limits in any pile.
3. The pile is observed for 500 steps, which gives 5 stability samples. The steps run as fast as the GPU allows.
4. Repeat until both limits below are found, or the box is full.

**Unstable:** the same metric is above its limit in all 5 samples, so for 500 steps in a row. The max number of
stable particles is the last batch before the first unstable one. The metrics and limits (`stability-limits.js`):

| Metric | Limit |
|---|---|
| Overlap, 99th percentile | 25% of a diameter |
| Median speed | 0.3 diameters per step |
| Slowed down by the speed limit | 1% of the particles that touch another one |
| Max particles per cell | 8 |

Entries up to 2026-12-30 used the max speed, with a limit of 1 diameter per step, instead of the speed limit metric. The
max never decided a result: the first metric to cross its limit was always the overlap.
Max overlap is logged, but doesn't count: two particles at exactly the same position never separate, so one
such pair keeps it at 100%.

**Too slow:** fewer steps/s than requested during the 500 observed steps. The max is the last batch that reached it.

**Heat:** the script reads the thermal pressure level of macOS. The test waits while the computer is throttled,
until it has been normal for 20 seconds, and measures the speed again if it was throttled at the end of a measurement.

## 2026-12-30 20:12 CET

**Change:** particles can't move faster than 0.75 diameters per step (decision 15 in `decisions.md`). The speed limit
metric replaces the max speed in the definition of unstable.
**No measurable change** in stability or speed.

| | |
|---|---|
| **Max stable particles** | **900,000** in all 3 runs (unstable at 1,000,000: overlap, 99th percentile) |
| **Max particles at full speed** | **1,300,000** (median of 3 runs: 1,200,000, 1,300,000 and 1,400,000) |
| Size | 1024 |
| Steps/s | 200 |
| Solver iterations | 2 |
| Hardware | Apple M3 Max, on AC power, not throttled |
| Method | `./perf-test.sh`, 3 runs |
| Tag | `perf-2026-12-30-4` (commit `a6cf456`) |

Steps/s of each run, and the median compared to the 8 slots runs of the previous entry:

| Particles | Steps/s | Median | Previous median | Overlap, 99th percentile |
|---|---|---|---|---|
| 500,000 | 713, 513, 691 | 691 | 665 | 19 - 20% |
| 700,000 | 512, 403, 476 | 476 | 476 | 22 - 23% |
| 800,000 | 417, 367, 429 | 417 | 423 | 23 - 24% |
| 900,000 | 387, 329, 367 | 367 | 377 | 25% |
| 1,000,000 | 333, 306, 319 | 319 | 330 | 28 - 29% |
| 1,300,000 | 161, 214, 230 | 214 | | 37 - 38% |
| 1,400,000 | -, 199, 210 | | 216 | 38 - 39% |

- The max at full speed is 100,000 lower than in the previous entry, but within the spread between runs. The first run
  dropped suddenly from 260 to 161 steps/s at 1,300,000, which didn't happen in the other two. The second run missed
  1,400,000 by 1 step/s.
- A direct comparison with and without the limit, on the same pile, found no difference (decision 15).
- No particles were slowed down by the speed limit in any of the settled piles.

## 2026-12-30 18:59 CET

**Change:** room for 8 particles per grid cell instead of 30 (`MAX_PARTICLES_PER_CELL`, decision 9 in `decisions.md`).
**Estimated gain: 10 - 15% more steps/s**, with the same stability. The grid buffer shrinks from 120 MiB to 32 MiB.

| | |
|---|---|
| **Max stable particles** | **900,000** in 2 of 3 runs, 800,000 in the other (overlap, 99th percentile, was 26% at 900,000) |
| **Max particles at full speed** | **1,400,000** (median of 3 runs: 1,300,000, 1,400,000 and 1,500,000) |
| Size | 1024 |
| Steps/s | 200 |
| Solver iterations | 2 |
| Hardware | Apple M3 Max, on AC power, not throttled |
| Method | `./perf-test.sh`, 3 runs with 8 slots and 3 with 30, on otherwise the same code |
| Tag | `perf-2026-12-30-3` |

Steps/s of each run, in the order they ran, and the gain between the medians:

| Particles | 30 slots | 8 slots | Gain | Overlap, 99th percentile: 30 / 8 slots |
|---|---|---|---|---|
| 500,000 | 615, 619, 377 | 711, 654, 665 | 8% | 20% / 20% |
| 700,000 | 440, 416, 292 | 513, 476, 462 | 14% | 22% / 22% |
| 800,000 | 363, 384, 294 | 442, 423, 400 | 17% | 23 - 24% / 23 - 24% |
| 900,000 | 340, 334, 285 | 389, 377, 350 | 13% | 25% / 25 - 26% |
| 1,000,000 | 300, 302, 258 | 343, 330, 301 | 10% | 28 - 29% / 28 - 29% |
| 1,400,000 | -, 202, - | 221, 216, 179 | | 39% / 38% |

- The settled piles never had more than 5 particles in a cell, so no particles were skipped in the samples.
- With 30 slots, the max at full speed was 1,100,000, 1,400,000 and 1,200,000 in the same session.
- The speed varies a lot between runs, so the gain is an estimate. The third run of each was the slowest at most counts,
  and some speeds drop suddenly, with 8 and with 30 slots. The cause is unknown.
- The computer slept during the first run with 8 slots and the second with 30. Their speeds don't stand out.

## 2026-12-30 13:05 CET

| | |
|---|---|
| **Max stable particles** | **900,000** (unstable at 1,000,000: overlap, 99th percentile) |
| **Max particles at full speed** | **1,400,000** (201 steps/s, at 1,500,000 it is 184) |
| Size | 1024 |
| Steps/s | 200 |
| Solver iterations | 2 |
| Hardware | Apple M3 Max, on AC power, not throttled |
| Method | `./perf-test.sh` |
| Tag | `perf-2026-12-30-2` (commit `7e1da34`) |

| Particles | Steps/s | Overlap, 99th percentile (lowest of 5 samples) |
|---|---|---|
| 500,000 | 577 | 20% |
| 700,000 | 437 | 22% |
| 800,000 | 391 | 24% |
| 900,000 | 338 | 25% |
| 1,000,000 | 307 | 28% |
| 1,200,000 | 246 | 36% |
| 1,300,000 | 224 | 37% |
| 1,400,000 | 201 | 38% |
| 1,500,000 | 184 | 40% |

- The pile doesn't explode, it gets compressed: the other metrics stay far below their limits.
- Stability is the first limit. At 900,000 particles the GPU still has room for about 1.7x the steps/s.
- The speed limit is less exact than it looks. A separate test with a faster faucet, so a different pile, ran at
  about 170 steps/s with 1,400,000 particles and about 200 with 1,300,000. In that test rendering cost about 10%.

## 2026-12-30 11:07 CET

| | |
|---|---|
| **Max particles** | **~1.3 million** |
| Size | 1024 |
| Steps/s | 200 |
| Solver iterations | 2 |
| Hardware | Apple M3 Max |
| Method | eyeballed: the count just before the GPU started to fall behind |
| Tag | `perf-2026-12-30` (commit `3f1df02`) |

This commit raised `maxParticles` from `SIZE²` to `1.5 * SIZE²`, which makes room for more than 1,048,576
particles at this size.
