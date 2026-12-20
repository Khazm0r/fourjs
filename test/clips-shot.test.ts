import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scene, exec, animate, renderImage, pick, activeCamera, VERSION } from '../src';
import { perspective } from '../src/math';
import { renderPng } from '../mcp/shot';
import { encodePng } from '../mcp/png';

describe('camera clip ranges', () => {
  it('can preserve a horizontal frame across portrait and square renders, rays and camera fits', () => {
    const s = new Scene();
    expect(exec(s, '+b box pos.x=4; +cam camera pos=0,0,5 fov=90 minAspect=1')).toBe('ok r1');
    expect(activeCamera(s.nodes, .5).half).toBeCloseTo(2);
    expect(activeCamera(s.nodes, 2).half).toBeCloseTo(1);
    expect(pick(s.nodes, .5, .9, .5)?.id).toBe('b');
    const projection = perspective(90, .5, .1, 1000, 1);
    expect([projection[0], projection[5]]).toEqual([1, .5]);
    // Power-of-two dimensions give exactly representable sample centres.
    // Otherwise an edge ray can land on either side of a box corner.
    const square = renderImage(s.nodes, 64, 64, 1).data;
    const tall = renderImage(s.nodes, 64, 128, 1).data;
    expect(tall.subarray(32 * 64 * 3, 96 * 64 * 3)).toEqual(square);
    expect(exec(s, '=cam minAspect=0; check visibility', { aspect: .5 })).toBe('offscreen b\nok r2');
    expect(exec(s, '+left box pos.x=-4; =cam minAspect=1 fit=all', { aspect: .5 })).toBe('ok r3');
    expect(activeCamera(s.nodes, .5).eye).toEqual([0, 0, 5.4]);
    expect(exec(s, 'check visibility', { aspect: .5 })).toBe('clear');
  });

  it('rejects equal and reversed planes and leaves the previous revision intact', () => {
    const s = new Scene();
    const before = s.nodes;
    expect(exec(s, '+ok box; +bad camera near=1 far=1; +wrong camera near=5 far=1')).toBe(
      "err L2 camera 'bad' needs near < far (max near=1, min far=1)\nerr L3 camera 'wrong' needs near < far (max near=5, min far=1)",
    );
    expect(s.nodes).toBe(before);
    expect(() => perspective(50, 1, 1, 1)).toThrow('near < far');
    expect(exec(s, '+c camera near=1 far=2')).toBe('ok r1');
    expect(exec(s, '=c near=3; =c far=4')).toBe('ok r2');
    expect(exec(s, '+copy ^c far=3')).toContain("camera 'copy' needs near < far");
    expect(exec(s, '=c near=4')).toContain('near < far');
    expect(s.rev).toBe(2);
  });

  it('checks animated extrema and later camera changes together at commit', () => {
    const s = new Scene();
    expect(exec(s, '+c camera far=10; +a anim target=c prop=near from=.2 to=2 delay=3')).toBe('ok r1');
    expect(exec(s, '+b anim target=c prop=far from=9 to=1')).toContain('max near=2, min far=1');
    expect(exec(s, '=a to=10')).toContain('near < far');
    expect(exec(s, '=c far=2')).toContain('near < far');
    expect(exec(s, '=c far=2; -a')).toBe('ok r2');
    expect(exec(s, '=c near=3; -c')).toBe('ok r3');
  });
});

describe('PNG export', () => {
  it('renders the same timed frames from an actual .four file via the CLI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fourjs-shot-'));
    const input = join(dir, 'animated scene.four'), output = join(dir, 'result.png');
    const s = new Scene();
    const commands = '+errand sphere; +cam camera pos=0,0,5; +a anim target=errand prop=pos.x from=1.5 to=-1.5 dur=2; ls';
    try {
      expect(exec(s, commands)).toMatch(/^errand:sphere .+\nok r1$/);
      writeFileSync(input, commands);
      for (const time of [0, 1]) {
        const args = ['node_modules/vite-node/vite-node.mjs', 'bench/shot.ts', input, output, '64'];
        if (time) args.push(String(time));
        execFileSync(process.execPath, args, { timeout: 15_000 });
        const expected = encodePng(64, 36, renderImage(animate(s.nodes, time), 64, 36).data);
        expect(readFileSync(output)).toEqual(expected);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 35_000);

  it('samples the first keyframe and the requested time identically to the renderer', () => {
    expect(VERSION).toBe('0.5.0');
    const s = new Scene();
    exec(s, '+b box; +cam camera pos=0,0,6; +a anim target=b prop=pos.x from=1.5 to=-1.5 dur=2');
    const expected = (t: number) => encodePng(64, 36, renderImage(animate(s.nodes, t), 64, 36).data);
    expect(renderPng(s.nodes, 64, 36)).toEqual(expected(0));
    expect(renderPng(s.nodes, 64, 36, 1)).toEqual(expected(1));
    expect(expected(0)).not.toEqual(expected(1));
    for (const t of [-1, NaN, Infinity]) expect(() => renderPng(s.nodes, 64, 36, t)).toThrow('time');
  });
});
