import FPSTracker from "./fps.js";
import setupCanvas from "./canvas.js";
import setupDevice from "./device.js";
import Engine from "./engine/engine.js";
import Controls from "./debug-controls.js";
import { SCENARIOS, runScenario } from "./scenarios.js";

// This is the size of pixels in the canvas
// the size of the box in which the pixels live
// and the size of the grid for detecting collisions
// Must be a power of two (positions are fixed point with a power-of-two scale, see engine/fixed-point.js).
// The grid buffer (4 * SIZE² * 8 bytes) caps it at 2048 on a 128 MiB storage-buffer limit.
// Override with ?size=512 in the URL.
const params = new URLSearchParams(location.search);
// A repeatable test run, for example ?scenario=stable. See scenarios.js.
const scenario = SCENARIOS[params.get("scenario")];
const SIZE = Number(params.get("size") ?? scenario?.size ?? 1024)

async function main() {

  var fps = new FPSTracker();
  
  const context = setupCanvas(SIZE);
  const presentationFormat = navigator.gpu.getPreferredCanvasFormat(); 
  const device = await setupDevice(context, presentationFormat);
  
  const engine = new Engine(device, presentationFormat, SIZE);
  // Override with ?stiffness=60 in the URL (percentage). Also works for scenarios, to compare their stability.
  if (params.has("stiffness")) engine.setStiffness(Number(params.get("stiffness")));
  if (!scenario) engine.start(); // the box is empty until the first faucet is placed
  const controls = new Controls(engine, fps, context.canvas);
  controls.addControlsToPage();
  
  async function renderLoop(timestamp) {
    fps.update(timestamp);
    controls.update()
    engine.render(context);
    requestAnimationFrame(renderLoop);
  }

  requestAnimationFrame(renderLoop);

  if (scenario) console.table(await runScenario(engine, scenario));
}

main();


