import FPSTracker from "./fps.js";
import setupCanvas from "./canvas.js";
import setupDevice from "./device.js";
import Engine from "./engine/engine.js";
import Controls from "./debug-controls.js";

// This is the size of pixels in the canvas
// the size of the box in which the pixels live
// and the size of the grid for detecting collisions
// Must be a power of two (positions are fixed point with a power-of-two scale, see engine/fixed-point.js).
// The grid buffer (4 * SIZE² * 30 bytes) caps it at 1024 on a 128 MiB storage-buffer limit.
// Override with ?size=512 in the URL.
const params = new URLSearchParams(location.search);
const SIZE = Number(params.get("size") ?? 1024)

// const PARTICLE_COUNT = 8_388_608; // max buffer size
// const PARTICLE_COUNT = 1024 * 1023 * 4 -1; // max for compute dispatch groups
// Override with ?particles=50000 in the URL.
const PARTICLE_COUNT = Number(params.get("particles") ?? 700000)

async function main() {

  var fps = new FPSTracker();
  
  const context = setupCanvas(SIZE);
  const presentationFormat = navigator.gpu.getPreferredCanvasFormat(); 
  const device = await setupDevice(context, presentationFormat);
  
  const engine = new Engine(device, presentationFormat, PARTICLE_COUNT, SIZE);
  engine.debug(false);
  const controls = new Controls(engine, fps, context.canvas);
  controls.addControlsToPage();
  
  async function renderLoop(timestamp) {
    fps.update(timestamp);
    controls.update()
    engine.render(context);
    requestAnimationFrame(renderLoop);
  }

  requestAnimationFrame(renderLoop);
}

main();


