// Repeatable runs for comparing engine changes and stability limits. Open the page with ?scenario=<name>.
// They fill the box with a seeded faucet and step as fast as the GPU allows, then log all stability samples.
//
// Runs are close, but not identical: the order in which GPU threads finish changes the collisions a little.
export const SCENARIOS = {
  // Settles into a quiet pile: overlap (99th percentile) stays below ~15%, at most 4 particles per cell.
  stable: { size: 512, rate: 5000, stepsPerSecond: 200, solverIterations: 4, fillSteps: 5000, settleSteps: 3000 },
  // Too little solving for the size of the steps: the pile explodes soon after the first particles land.
  exploding: { size: 512, rate: 5000, stepsPerSecond: 100, solverIterations: 1, fillSteps: 2500, settleSteps: 1500 },
};

// Resolves to the stability samples. Pressing start or reset on the page ends the run early.
export async function runScenario(engine, { rate, fillSteps, settleSteps, solverIterations, stepsPerSecond }) {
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

// mulberry32
function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
