// Concurrent canvases lease one device. The final release starts an idle
// timeout so a quick remount can reuse compiled pipelines and geometry.
const IDLE_MS = 5000;
type Entry = {
  pending: Promise<GPUDevice>;
  users: Set<() => void>;
  timeout?: ReturnType<typeof setTimeout>;
  device?: GPUDevice;
};
const entries = new WeakMap<GPU, Entry>();

function forget(gpu: GPU, entry: Entry) {
  if (entries.get(gpu) === entry) entries.delete(gpu);
  clearTimeout(entry.timeout);
}

function create(gpu: GPU): Entry {
  const entry: Entry = {
    users: new Set(),
    pending: gpu.requestAdapter().then(adapter => {
      if (!adapter) throw new Error('no adapter');
      return adapter.requestDevice();
    }),
  };
  entries.set(gpu, entry);
  entry.pending.then(device => {
    entry.device = device;
    device.lost?.then(() => {
      forget(gpu, entry);
      for (const stop of [...entry.users]) stop();
    });
  }, () => forget(gpu, entry));
  return entry;
}

export function releaseIdle(gpu: GPU | undefined) {
  if (!gpu) return;
  const entry = entries.get(gpu);
  if (!entry || entry.users.size) return;
  forget(gpu, entry);
  entry.device?.destroy();
}

export async function acquire(gpu: GPU, onLoss: () => void) {
  const entry = entries.get(gpu) ?? create(gpu);
  clearTimeout(entry.timeout);
  entry.users.add(onLoss);
  const release = () => {
    if (!entry.users.delete(onLoss) || entry.users.size || entries.get(gpu) !== entry) return;
    entry.timeout = setTimeout(() => {
      if (entries.get(gpu) === entry) releaseIdle(gpu);
    }, IDLE_MS);
    // Browser timers are numbers. Node-based WebGPU hosts may exit immediately.
    if (typeof entry.timeout === 'object') entry.timeout.unref?.();
  };
  try {
    const device = await entry.pending;
    if (entries.get(gpu) !== entry) throw new Error('device lost');
    return { device, release };
  } catch (e) {
    release();
    throw e;
  }
}
