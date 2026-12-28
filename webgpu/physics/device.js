// Setup GPU
export default async function setupDevice(context, presentationFormat){
  
  // Get the GPU device.
  const adapter = await navigator.gpu?.requestAdapter();
  // The grid buffer grows with SIZE² (4 * SIZE² * 30 bytes). The default limit (128 MiB) caps SIZE at 1024,
  // so ask for whatever the adapter supports. Engine checks the resulting limit against the grid it needs.
  const device = await adapter?.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
    },
  });
  if (!device) {
    throw new Error('need a browser that supports WebGPU');
  }

  // Link canvas with the device.
  context.configure({
    device,
    format: presentationFormat, // This increases performance for the device if formats are aligned.
  });

  return device
}