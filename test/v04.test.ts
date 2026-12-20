import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Scene, exec, dump, compactScene, animate, diffNodes, tokenCount } from '../src';
import { resolve } from '../src/schema';
import { inputs } from '../bench/v04-inputs';

function open(source: string) {
  const scene = new Scene();
  expect(exec(scene, source)).toBe('ok r1');
  return scene;
}

function position(s: Scene, id: string) { return resolve(s.nodes.get(id)!)['pos']; }

describe('0.4 scenes', () => {
  it('runs the 0.4 guide, README introduction and pavilion with replayable output', () => {
    const snippets = (file: string) => Array.from(
      readFileSync(file, 'utf8').matchAll(/```four\r?\n([\s\S]*?)```/g), m => m[1]!,
    );
    const examples = snippets('docs/scenes-04.md');
    expect(examples.length).toBeGreaterThanOrEqual(3);
    for (const text of [...examples, snippets('README.md')[0]!, readFileSync('examples/pavilion.four', 'utf8')]) {
      const s = open(text);
      expect(dump(open(exec(s, 'get')).nodes)).toEqual(dump(s.nodes));
    }
  });

  it('reserves explicit names, accepts spaced dimensions and preserves the generated ids on replay', () => {
    const s = open('box 1 2 3; +_0 plane 4 5; camera 0 0 6; +_3 sphere .2');
    expect(exec(s, 'ls')).toBe('_1:box _0:plane _2:camera _3:sphere');
    expect(exec(s, 'sphere .1')).toBe('ok r2');
    expect(s.nodes.has('_4')).toBe(true);
    expect(dump(open(exec(s, 'get')).nodes)).toEqual(dump(s.nodes));
  });

  it('uses the parent for implicit copies even after lowering nested meshes and motion', () => {
    const s = open('+g group rz~-30:30 | box 2 | sphere .25 y1; +h x2');
    expect(s.nodes.get('h')!.type).toBe('group');
    expect(s.nodes.get('h_p0')!.props['parent']).toBe('h');
    expect(s.nodes.get('h_rz')!.props['target']).toBe('h');
    expect(animate(s.nodes, 1).get('h')!.props['rot']).toEqual([0, 0, 30]);
  });

  it('moves each copy independently and samples both directions', () => {
    const s = open('+p box 3 .2 .1 rx~60/2 *5 y.3');
    expect(position(s, 'p_4')).toEqual([0, 1.2, 0]);
    expect(exec(s, '=p_1_rx to=80')).toBe('ok r2');
    for (const t of [1, 3, 5]) {
      expect(animate(s.nodes, t).get('p_1')!.props['rot']).toEqual([40, 0, 0]);
      expect(animate(s.nodes, t).get('p_2')!.props['rot']).toEqual([30, 0, 0]);
    }
  });

  it('uses XYZ ordering in volumes and XZ in a two-axis grid', () => {
    const s = open('+p sphere *3,2,4 1,-2,3; +q box *3,2 1,-2');
    expect(position(s, 'p_3')).toEqual([0, -2, 0]);
    expect(position(s, 'p_6')).toEqual([0, 0, 3]);
    expect(position(s, 'p_23')).toEqual([2, -2, 9]);
    expect(position(s, 'q_3')).toEqual([0, 0, -2]);
  });

  it('supports positive and negative arcs and a single sample without repeating full-circle endpoints', () => {
    const s = open('+a box arc 3 2 in; +b box arc 3 2 out arc=-180; +c box arc 1 3 start=90; +d box; circle d 4 2');
    expect(position(s, 'a_1')).toEqual([0, 0, 2]);
    expect(position(s, 'a_2')).toEqual([-2, 0, 0]);
    expect(position(s, 'b_1')).toEqual([0, 0, -2]);
    expect(position(s, 'c')).toEqual([0, 0, 3]);
    expect(position(s, 'd_3')).toEqual([0, 0, -2]);
  });

  it('allows stepped and measured heights, with top, centre or base alignment', () => {
    const s = open('+t cylinder .1 4 *4 .5 h-.5 top; +a box sy2 *3 z-2 h.5 base; +b box heights 2,1.2,11 2; +c cone heights 253');
    expect(position(s, 't_3')).toEqual([1.5, .75, 0]);
    expect(position(s, 'a_2')).toEqual([0, 1, -4]);
    expect(position(s, 'b_2')).toEqual([4, 5.5, 0]);
    expect(position(s, 'c_1')).toEqual([1, 2.5, 0]);
  });
});

describe('parametric components', () => {
  const def = 'def pin h c | stack | cylinder .2 $h $c | sphere .3 #faa';
  it('rejects oversized substitutions before creating any part nodes', () => {
    const scene = new Scene();
    const large = 'def big v | group | box ' + '$v '.repeat(64_000);
    expect(exec(scene, large + '; big ' + '1'.repeat(64))).toMatch(/^err L2 scene expansion limit exceeded/);
    expect(scene.rev).toBe(0);
  });
  it('keeps definitions local and instances editable across undo, redo, diff and save', () => {
    const s = open(def + '; +a pin 2 #acf x-1; +b pin 1 #bed x1');
    const old = s.nodes;
    expect(position(s, 'a_p1')).toEqual([0, 2.3, 0]);
    expect(position(s, 'b_p1')).toEqual([0, 1.3, 0]);
    expect(exec(s, 'pin 4 #fee')).toContain('unknown command');
    expect(exec(s, '=a_p1 #abc')).toBe('ok r2');
    const t = open(dump(old).join(';'));
    exec(t, diffNodes(old, s.nodes).join(';'));
    expect(dump(t.nodes)).toEqual(dump(s.nodes));
    expect(exec(s, 'undo')).toBe('ok r1');
    expect(s.nodes).toBe(old);
    expect(exec(s, 'redo')).toBe('ok r2');
    expect(exec(s, 'get b_p1')).toContain('#faa');
  });
  it('accepts an explicit library across calls and a layout on the resulting group', () => {
    const s = new Scene();
    expect(exec(s, '+row pin 3 #fed *4 x2', { library: def })).toBe('ok r1');
    expect(position(s, 'row_3')).toEqual([6, 0, 0]);
    expect(position(s, 'row_3_p1')).toEqual([0, 3.3, 0]);
    expect(exec(s, '+two pin 2 #abc', { library: def })).toBe('ok r2');
    expect(exec(s, 'sphere', { library: '+b box' })).toContain('library accepts only def');
    expect(s.rev).toBe(2);
  });
  it.each([
    'def box h | group | sphere $h', 'def a c c | stack | sphere .1', 'def a h | group | box $x',
    'def a h | group | a $h', 'stack | -g', 'group | box parent=g', 'stack | box bottom=1',
    'box rx~bad', 'box ry~30 ry~45', 'box sx~-1:1', 'box *0', 'box *21,25,22', 'box *2,2,2 1,0,1',
    'box *2,2,2 mask=even', 'box arc 4 0', 'box arc 3 1 arc=361', 'box heights 203',
    'sphere heights 123', 'box *4 h-1', 'box *2 heights=1,2 dh=1', 'box *3 heights=1,2',
    '+a box *3 ids=a,a,c', '+a box *3 ids=x,b,c', '+a box *3 ids=a,b,g',
    '+a box *3 ids=a,b,c prefix=z', 'cylinder .1 2 h~1:2 *5 h.1', 'box rx45 *3 h.2 top',
  ])('rejects invalid input atomically on the original line: %s', invalid => {
    const scene = open('+g group');
    const before = scene.nodes;
    expect(exec(scene, '+t group | sphere .2 | box 2; ' + invalid)).toMatch(/^err L2 /);
    expect(scene.nodes).toBe(before);
  });
});

describe('pattern discovery', () => {
  it.each(Object.keys(inputs))('uses only the flat dump to reconstruct %s', id => {
    const scene = new Scene();
    expect(exec(scene, inputs[id]!)).toContain('ok r1');
    const expanded = exec(scene, 'get');
    const result = compactScene(expanded);
    expect(result.after).toBeLessThan(result.before);
    expect(dump(open(result.source).nodes)).toEqual(dump(scene.nodes));
  });
  it('preserves arbitrary ids and sparse edits on a regular row', () => {
    const long = ['red', 'fox', 'ice', 'cloud', 'ray', 'blue'].map((name, i) =>
      `+${name} box size=2,3,4 pos=${i * 3},0,0 color=${i === 3 ? '#abc' : '#f33'}`).join('\n');
    const report = compactScene(long + '; bounds cloud');
    expect(report.source).toContain('ids=red,fox,ice,cloud,ray,blue');
    expect(report.source).toContain('=cloud #abc');
    const s = new Scene();
    expect(exec(s, report.source)).toEqual(exec(new Scene(), long + '; bounds cloud'));
    expect(dump(s.nodes)).toEqual(dump(open(long).nodes));
  });
  it('retains the original when a near-miss or reordered edit would change a node', () => {
    for (const source of [
      '+a box; +a_1 box x1; +a_2 box x2.001; +a_3 box x3',
      '+p box *8; =p_3 ry25; -p_4; +other cylinder',
      'camera @0,0,6; box #abc; =scene bg=#246',
    ]) {
      const short = compactScene(source);
      expect(tokenCount(short.source)).toBeLessThanOrEqual(tokenCount(source));
      expect(dump(open(short.source).nodes)).toEqual(dump(open(source).nodes));
    }
  });
});
