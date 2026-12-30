# Performance log

How many particles the engine can handle before the GPU fails to keep up with the requested steps/s.
Add new entries at the top. Tag the commit that was measured as `perf-YYYY-MM-DD`, and link it in the entry.

## 2026-12-30 11:07 CET

| | |
|---|---|
| **Max particles** | **~1.3 million** |
| Size | 1024 |
| Steps/s | 200 |
| Solver iterations | 2 |
| Hardware | Apple M3 Max |
| Method | eyeballed: the count just before the GPU started to fall behind |
| Tag | `perf-2026-12-30` (commit `461e8a3`) |

Measured with one uncommitted change on top of the tag: `maxParticles` in `engine/engine.js` raised from
`SIZE²` to `1.5 * SIZE²`. The tagged commit itself stops at 1,048,576 particles at this size.
