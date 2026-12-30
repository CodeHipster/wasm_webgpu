// A web page can't see if the computer is throttled because of heat. perf-test.sh writes the thermal pressure
// level of macOS to this file: 0 is normal, higher means the CPU and GPU are slowed down.
const LEVEL_FILE = "./thermal-level.tmp";
const POLL_MS = 2000;
const COOL_MS = 20000; // has to stay normal this long before measuring again

// true or false, or undefined when the level isn't available (the page wasn't opened by perf-test.sh).
export async function throttled() {
  const response = await fetch(LEVEL_FILE, { cache: "no-store" }).catch(() => undefined);
  const level = response?.ok ? parseInt(await response.text(), 10) : NaN;
  return isNaN(level) ? undefined : level > 0;
}

// Resolves right away when not throttled, otherwise after the computer has recovered.
export async function waitUntilCool() {
  if (!await throttled()) return;
  console.log('maximum: throttled because of heat, waiting');
  let coolSince = performance.now();
  while (performance.now() - coolSince < COOL_MS) {
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
    if (await throttled()) coolSince = performance.now();
  }
}
