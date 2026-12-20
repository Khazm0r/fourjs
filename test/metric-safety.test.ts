import { describe, expect, it } from 'vitest';
import { Scene, dump, exec } from '../src';
import { formatMetric, metricRows } from '../src/metric';

describe('metric and legacy scene commands', () => {
  const defs = [
    'def mat r | group | sphere $r',
    'def metric | group | box',
    'def endmetric | group | plane',
  ].join('; ');

  it.each([false, true])('preserves lexical 0.4 part names (library %s)', external => {
    const scene = new Scene();
    const source = (external ? '' : defs + '; ') + 'mat 2; metric; endmetric';
    expect(exec(scene, source, { library: external ? defs : '' })).toBe('ok r1');
    expect(scene.nodes.get('_0_p0')!.props['r']).toBe(2);
    expect(scene.nodes.get('_1_p0')!.type).toBe('box');
    expect(scene.nodes.get('_2_p0')!.type).toBe('plane');
  });

  it('leaves ordinary part calls after a legacy metric call alone when formatting', () => {
    const source = defs + '; def sun | group | sphere; metric; sun x1 y2';
    expect(formatMetric(source, true)).toBe(source.replaceAll('; ', '\n'));
  });

  it('expands material references in shared and local definitions identically', () => {
    const library = 'mat brass #ffd040 metal=.4; def pin | group | sphere .5 &brass';
    const shared = new Scene(), inline = new Scene();
    expect(exec(shared, '+a pin', { library })).toBe('ok r1');
    expect(exec(inline, library + '; +a pin')).toBe('ok r1');
    expect(dump(shared.nodes)).toEqual(dump(inline.nodes));
    expect(shared.nodes.get('a_p0')!.props['metal']).toBe(.4);
    expect(exec(shared, '+b pin', { library: 'def pin | group | sphere .5 &brass' })).toContain('library:');
    expect(shared.rev).toBe(1);
  });

  it.each([
    ['gT2 s100#faa', 'group'],
    ['+first box; spin first -2', 'box'],
  ])('keeps the previous object as implicit copy source after %s', (body, type) => {
    const scene = new Scene();
    expect(exec(scene, 'metric; ' + body + '; +clone x3')).toBe('ok r1');
    expect(scene.nodes.get('clone')!.type).toBe(type);
    expect(scene.nodes.get('clone_ry')!.props['target']).toBe('clone');
    if (type === 'group') expect(scene.nodes.get('clone_p0')!.props['parent']).toBe('clone');
  });

  it('keeps explicit glyph styles when reusing the glyph with different inks', () => {
    const scene = new Scene();
    const source = 'metric; mat ink #aaa; mat edge #666; glyph i s20 s10#bdf s20&edge;' +
      ' stamp ink 300 700 i0; stamp edge 300 700 i0';
    expect(exec(scene, source)).toBe('ok r1');
    const colors = [...scene.nodes.values()].filter(n => n.type === 'sphere').map(n => n.props['color']);
    expect(colors).toEqual(['#aaa', '#bdf', '#666', '#666', '#bdf', '#666']);
  });

  it('distinguishes short colors followed by arcs and offsets from six-digit hex', () => {
    const scene = new Scene();
    expect(exec(scene, 'metric; s30#abcA12a400; s10#abcd120; s10#abcd12')).toBe('ok r1');
    expect(scene.nodes.get('_m0_11')!.props['color']).toBe('#abc');
    expect(scene.nodes.get('_m1')!.props['pos']).toEqual([0, 0, -.12]);
    expect(scene.nodes.get('_m2')!.props['color']).toBe('#abcd12');
  });
});

describe('metric expansion budgets', () => {
  it.each([
    'gN100x20 s12#fffN2000z20',
    'gT1R10000 ' + 's20#aaa '.repeat(9),
    'gG40,50x10z20 s10#bbbA64a500',
    'stamp ink 300 700 ' + 'i0 '.repeat(11),
  ])('rejects multiplied layouts at the source row before scene processing: %s', row => {
    const scene = new Scene();
    expect(exec(scene, '+keep box')).toBe('ok r1');
    const before = scene.nodes;
    const source = 'metric; mat ink #aaa; glyph i s1N10000x1; ' + row;
    expect(exec(scene, source)).toMatch(/^err L4 metric expansion limit exceeded/);
    expect(scene.nodes).toBe(before);
  });

  it('allows the exact layout budget and counts source nodes only once', () => {
    const rows = ['metric', ...Array(10).fill('s2#abcN10000x1'), 's2#abcN11x1'];
    const nodes = new Scene().nodes;
    expect(metricRows(rows, nodes, '').errors).toEqual([]);
    expect(metricRows([...rows, 's2#abcx1j'], nodes, '').errors).toEqual([
      { line: 13, msg: 'metric expansion limit exceeded' },
    ]);
  });

  it('bounds material substitutions before forwarding ordinary rows to assembly', () => {
    const scene = new Scene();
    const source = 'mat m #abc metal=0.' + '0'.repeat(80) + '1; +big box ' + '&m '.repeat(50_000);
    expect(exec(scene, source)).toMatch(/^err L2 metric expansion limit exceeded/);
    expect(scene.rev).toBe(0);
  });

  it('counts all child commands of a stamped glyph, including across runs', () => {
    const scene = new Scene();
    const source = 'metric; mat m #abc; glyph a ' + 's1 '.repeat(64) + '; stamp m 20 0 ' + 'a0 '.repeat(1600);
    expect(exec(scene, source)).toMatch(/^err L4 metric expansion limit exceeded/);
    expect(scene.rev).toBe(0);
  });
});
