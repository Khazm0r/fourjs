import { describe, expect, it, vi } from 'vitest';
import { acquire, releaseIdle } from '../src/render/device';

function fakeDevice() {
  let lose!: () => void;
  const lost = new Promise<void>(resolve => { lose = resolve; });
  return { lost, lose, destroy: vi.fn() };
}

describe('WebGPU device leases', () => {
  it('coalesces overlapping requests and recovers after a failed request', async () => {
    const device = fakeDevice();
    const requestDevice = vi.fn(async () => device);
    const requestAdapter = vi.fn(async () => ({ requestDevice })).mockRejectedValueOnce(Error('busy'));
    const gpu = { requestAdapter } as unknown as GPU;
    await expect(acquire(gpu, vi.fn())).rejects.toThrow('busy');
    const [a, b] = await Promise.all([acquire(gpu, vi.fn()), acquire(gpu, vi.fn())]);
    expect(requestAdapter).toHaveBeenCalledTimes(2);
    expect(requestDevice).toHaveBeenCalledTimes(1);
    expect(a.device).toBe(b.device);
    a.release();
    releaseIdle(gpu);
    expect(device.destroy).not.toHaveBeenCalled();
    b.release();
    releaseIdle(gpu);
    expect(device.destroy).toHaveBeenCalledTimes(1);
  });

  it('detaches lost devices and handles delayed loss from a retired device', async () => {
    const first = fakeDevice(), second = fakeDevice(), third = fakeDevice();
    const requestDevice = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(third);
    const gpu = { requestAdapter: async () => ({ requestDevice }) } as unknown as GPU;
    const stop = vi.fn(), stopOther = vi.fn();
    const a = await acquire(gpu, stop);
    const b = await acquire(gpu, stopOther);
    a.release();
    first.lose();
    await first.lost;
    expect(stop).not.toHaveBeenCalled();
    expect(stopOther).toHaveBeenCalledTimes(1);
    b.release();
    const c = await acquire(gpu, stop);
    expect(c.device).toBe(second);
    c.release();
    releaseIdle(gpu);
    const d = await acquire(gpu, stop);
    second.lose();
    await second.lost;
    expect(stop).not.toHaveBeenCalled();
    const e = await acquire(gpu, stopOther);
    expect(e.device).toBe(third);
    expect(requestDevice).toHaveBeenCalledTimes(3);
    d.release();
    e.release();
    releaseIdle(gpu);
  });
});
