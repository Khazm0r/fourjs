import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { animate, compactScene, dump, exec, formatMetric, Scene } from '../src';
import { resolve } from '../src/schema';

function open(text: string, library = '') {
  const s = new Scene();
  expect(exec(s, text, { library })).toBe('ok r1');
  return s;
}

describe('metric scenes', () => {
  it('runs every scene in the new guides', () => {
    for (const guide of ['metric', 'render-05', 'materials-05', 'symmetry']) {
      const doc = readFileSync(`docs/${guide}.md`, 'utf8');
      const snippets = [...doc.matchAll(/```four\r?\n([\s\S]*?)```/g)];
      expect(snippets.length).toBeGreaterThan(0);
      for (const [, snippet] of snippets) open(snippet!);
    }
  });
  it('resolves material palettes in plain and metric commands, local to an invocation', () => {
    const s = open('+key box &brass; metric; s300y400&brass', 'mat brass #ffcf78 metal=.53 rough=.21');
    const sphere = [...s.nodes.values()].find(n => n.type === 'sphere')!;
    for (const n of [s.nodes.get('key')!, sphere]) {
      expect(resolve(n)).toMatchObject({ color: '#ffcf78', metal: .53, rough: .21 });
    }
    expect(resolve(sphere)['pos']).toEqual([0, .4, 0]);
    expect(exec(s, 'mat ink #123; +copy box &brass')).toMatch(/^err L2 /);
    expect(s.nodes.has('copy')).toBe(false);
    expect(dump(open(exec(s, 'get')).nodes)).toEqual(dump(s.nodes));
  });

  it('packs equal widths, RGB and offsets, then restores millimetres and signs', () => {
    const src = [
      'metric', 'mat ink #142337', 'dial:y340T-8Y30', 'c200/50#ff000a',
      'b121/53/11#0000ffx-20d74X90m400', 'glyph i b20/10/42', 'stamp ink 110 38 iii-72+0+72 i0',
      ':', 'gR4 s21#ff0000x330j', 'endmetric', 'camera 3 2 4',
    ].join('\n');
    const packed = formatMetric(src, true);
    expect(packed).toContain('C2005255000010');
    expect(packed).toContain('iii-72000072');
    expect(formatMetric(packed)).toBe(src);
    const s = open(packed);
    expect(dump(s.nodes)).toEqual(dump(open(src).nodes));
    expect(resolve(animate(s.nodes, 2).get('dial')!)['rot']).toEqual([0, -60, 0]);
    expect([...s.nodes.values()].filter(n => n.type === 'sphere')).toHaveLength(8);
    expect([...s.nodes.values()].filter(n => n.type === 'box')).toHaveLength(5);
  });

  it('keeps named scopes and regular commands alongside metric placements', () => {
    const scene = open('metric; base:; rotor:y200; s40#abcN5x200; :base; axle:; b50/60/70#fabG2,3x150z120; spin rotor,axle 12; :; +ground plane 10');
    expect(scene.nodes.get('axle')!.props['parent']).toBe('base');
    expect(scene.nodes.get('ground')!.props['parent']).toBeUndefined();
    const nodes = animate(scene.nodes, 3);
    for (const id of ['rotor', 'axle']) expect(resolve(nodes.get(id)!)['rot']).toEqual([0, 90, 0]);
    expect([...nodes.values()].filter(n => n.type === 'box')).toHaveLength(6);
    expect([...nodes.values()].filter(n => n.type === 'sphere')).toHaveLength(5);
  });

  it('round-trips the complete example with the same ordered nodes and all tracks', () => {
    const text = readFileSync('examples/aurelia.four', 'utf8').trim().replace(/\r\n/g, '\n');
    const { source, before, after } = compactScene(text);
    expect(after).toBeLessThan(before);
    expect(formatMetric(source)).toBe(text);
    const s = open(source);
    expect(dump(s.nodes)).toEqual(dump(open(text).nodes));
    expect([...s.nodes.values()].filter(n => n.type === 'anim')).toHaveLength(12);
  });
});
