# Performance log

How many particles the engine can handle before the pile becomes unstable, and before the GPU fails to keep up
with the requested steps/s. Add new entries at the top. Tag the commit that was measured as `perf-YYYY-MM-DD`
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
| Max speed | 1 diameter per step |
| Max particles per cell | 8 |

Max overlap is logged, but doesn't count: two particles at exactly the same position never separate, so one
such pair keeps it at 100%.

**Too slow:** fewer steps/s than requested during the 500 observed steps. The max is the last batch that reached it.

**Heat:** the script reads the thermal pressure level of macOS. The test waits while the computer is throttled,
until it has been normal for 20 seconds, and measures the speed again if it was throttled at the end of a measurement.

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
