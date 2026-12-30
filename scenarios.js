import { STABILITY_LIMITS } from "./stability-limits.js";
import { waitUntilCool, throttled } from "./thermal.js";

// Repeatable runs for comparing engine changes and stability limits. Open the page with ?scenario=<name>.
// They fill the box with a seeded faucet and step as fast as the GPU allows, then log all stability samples.
//
// Runs are close, but not identical: the order in which GPU threads finish changes the collisions a little.
export const SCENARIOS = {
  // Settles into a quiet pile: overlap (99th percentile) stays below ~15%, at most 4 particles per cell.
  stable: { size: 512, rate: 5000, stepsPerSecond: 200, solverIterations: 4, fillSteps: 5000, settleSteps: 3000 },
  // Too little solving for the size of the steps: the pile explodes soon after the first particles land.
  exploding: { size: 512, rate: 5000, stepsPerSecond: 100, solverIterations: 1, fillSteps: 2500, settleSteps: 1500 },
  // Finds the max number of particles, for performance.md. Takes a few minutes, run it with ./perf-test.sh.
  maximum: {
    run: runMaximum, size: 1024, rate: 5000, stepsPerSecond: 200, solverIterations: 2,
    batch: 100000, settleSteps: 3000, observeSteps: 500,
  },
};

// Resolves to the stability samples. Pressing start or reset on the page ends the run early.
export function runScenario(engine, scenario) {
  return (scenario.run ?? runFill)(engine, scenario);
}

async function runFill(engine, { rate, fillSteps, settleSteps, solverIterations, stepsPerSecond }) {
  const samples = [];
  const { random, onStats } = engine;
  engine.stop();
  engine.reset();
  engine.random = seededRandom(1);
  engine.onStats = sample => samples.push({ particles: engine.particleCount, ...sample });
  engine.setStepsPerSecond(stepsPerSecond);
  engine.setSolverIterations(solverIterations);
  engine.setFaucetRate(rate);

  // Top centre, pointing down. The faucet moves itself inside the box.
  engine.addFaucet(engine.size / 2, engine.size, 0, -1);
  await engine.stepTo(fillSteps);
  if (engine.step === fillSteps) { // not ended early
    engine.removeFaucets();
    await engine.stepTo(fillSteps + settleSteps);
  }
  await engine.lastSample;

  engine.random = random;
  engine.onStats = onStats;
  return samples;
}

// The max overlap is left out: two particles at exactly the same position never separate, so a single
// pair keeps it at 100%, however stable the rest of the pile is.
const MAXIMUM_METRICS = ['overlapP99', 'speedMedian', 'speedLimited', 'maxPerCell'];

// Adds particles in batches. After each batch the faucet stops and the pile settles, because landing particles
// cross the limits in any pile. Then it observes a fixed number of steps. The definitions are in performance.md.
// Resolves to one row per batch, and ends when the pile is unstable and the GPU is too slow, or the box is full.
async function runMaximum(engine, { rate, batch, settleSteps, observeSteps, solverIterations, stepsPerSecond }) {
  const rows = [];
  const { random, onStats } = engine;
  let samples = [];
  let cancelled = false;
  const step = async steps => {
    const target = engine.step + steps;
    await engine.stepTo(target);
    await engine.device.queue.onSubmittedWorkDone();
    await engine.lastSample;
    cancelled ||= engine.step !== target; // start or reset was pressed
  };
  engine.stop();
  engine.reset();
  engine.random = seededRandom(1);
  engine.onStats = sample => samples.push(sample);
  engine.setStepsPerSecond(stepsPerSecond);
  engine.setSolverIterations(solverIterations);
  engine.setFaucetRate(rate);

  let unstable = false, slow = false;
  while (!cancelled && !(unstable && slow) && engine.particleCount < engine.maxParticles) {
    engine.addFaucet(engine.size / 2, engine.size, 0, -1);
    await step(Math.round(batch / rate * stepsPerSecond));
    engine.removeFaucets();
    await step(settleSteps);

    // Heat only changes the speed. Measure that again when the GPU was throttled meanwhile.
    let speed, hot;
    for (let attempt = 0; attempt < 5 && !cancelled; attempt++) {
      await waitUntilCool();
      samples = [];
      const start = performance.now();
      await step(observeSteps);
      speed = observeSteps * 1000 / (performance.now() - start);
      hot = await throttled();
      if (!hot) break;
    }
    if (cancelled) break;

    const crossed = MAXIMUM_METRICS.filter(key => samples.every(s => s[key] > STABILITY_LIMITS[key]));
    unstable ||= crossed.length > 0;
    slow ||= speed < stepsPerSecond;
    const lowest = key => Math.min(...samples.map(s => s[key])); // above the limit = unstable
    const row = {
      particles: engine.particleCount, stiffness: engine.stiffness, stepsPerSecond: Math.round(speed), samples: samples.length,
      overlapP99: lowest('overlapP99'), speedMedian: lowest('speedMedian'), speedLimited: lowest('speedLimited'),
      maxPerCell: lowest('maxPerCell'), overlapMax: lowest('overlapMax'),
      crossed: crossed.join(' '), throttled: hot ?? 'unknown',
    };
    rows.push(row);
    console.log(`maximum: ${JSON.stringify(row)}`);
  }
  console.log('maximum: done');

  engine.random = random;
  engine.onStats = onStats;
  return rows;
}

// mulberry32
function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
