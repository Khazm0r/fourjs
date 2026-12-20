import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { animate, compactScene, dump, exec, Scene, tokenCount } from '../src';

function expand(source: string) {
  const scene = new Scene();
  expect(exec(scene, source)).toBe('ok r1');
  return exec(scene, 'get');
}

function replay(input: string) {
  const report = compactScene(input);
  const original = new Scene(), replayed = new Scene();
  expect(exec(replayed, report.source)).toEqual(exec(original, input));
  expect(dump(replayed.nodes)).toEqual(dump(original.nodes));
  expect(report.before).toBe(tokenCount(input));
  expect(report.after).toBeLessThanOrEqual(report.before);
  return { ...report, original, replayed };
}

describe('symmetric scene compaction', () => {
  it.each(['x', 'y', 'z'])('infers named %s reflections around shifted centres', axis => {
    const shape = 'wedge size=1,2,3 metal=.2 rough=.4 color=#287cd5';
    const turn = axis === 'y' ? 'rx' : 'ry';
    const input = expand(`+left ${shape} ${axis}-2.25 ${turn}-18; +right ${shape} ${axis}4.75 ${turn}18 s${axis}-1`);
    const report = replay(input + '; bounds right; get left right');
    expect(report.source).toContain(`+right ^left ${axis}4.75 ${turn}18 s${axis}-1`);
    expect(report.after).toBeLessThan(report.before);
  });

  it('finds separated partners within a parent without disturbing a grid', () => {
    const input = expand(`+tile box 1 .03 1 #eed *4,4 1.15
+frame group rz15
+frame/top cylinder .51 1.7 y2 #fda
+frame/front sphere .322 z3 #5a825c
+frame/bottom cylinder .51 1.7 y-2 #fda
+frame/back sphere .322 z-3 #5a825c`);
    const { source } = replay(input);
    expect(source).toContain('*4,4');
    expect(source).toContain('+bottom ^top y-2');
    expect(source).toContain('+back ^front z-3');
  });

  it('prefers a two-placement repeat for consecutive layout IDs', () => {
    const { source } = replay(expand('+bead sphere .027 y-.7 #f9b; +bead_1 sphere .027 y.7 #f9b'));
    expect(source).toContain('*2 y1.4');
  });

  it('copies a hierarchy with animation references, default resets and sparse edits', () => {
    const input = expand(`+port group x-4.25
+port/port_fin box 1.12 .32 2.75 x.43 #eed
+port/hinge group ry15
+hinge/pin cylinder .12 .45 #cc4756
+spin anim hinge ry 15 375 12
+stbd ^port x4.25 sx-1
=stbd_fin x0 #ccc`);
    const { source, original, replayed } = replay(input + '; at 4 bounds stbd');
    expect(source).toContain('+stbd ^port x4.25 sx-1');
    expect(source).toContain('=stbd_fin x0 #ccc');
    expect(replayed.nodes.get('stbd_spin')!.props['target']).toBe('stbd_hinge');
    for (const t of [0, 3.75, 12]) expect(dump(animate(replayed.nodes, t))).toEqual(dump(animate(original.nodes, t)));
    expect(exec(replayed, '=stbd_pin #fed')).toBe('ok r2');
    expect(exec(replayed, 'get pin')).toContain('#cc4756');
  });

  it('handles shared pivots with mirrored local offsets', () => {
    const { source } = replay(expand(`+left group
+left/shaft cylinder 1.421 .72 x-4.1 #a254c7
+left/cap sphere .45 y2 #fda
+right ^left
=right_shaft x4.1`));
    expect(source).toContain('+right ^left');
    expect(source).toContain('=right_shaft x4.1');
  });

  it('preserves the current revision when finding partners inside an existing parent', () => {
    const scene = new Scene();
    expect(exec(scene, '+frame group ry30')).toBe('ok r1');
    const before = scene.nodes;
    const input = '+frame/start box size=2,3,4 pos=-3,1,2 color=#b9e; +frame/end box size=2,3,4 pos=3,1,2 color=#b9e; bounds frame';
    const { source } = compactScene(input, { scene });
    expect(scene.nodes).toBe(before);
    expect(source).toContain('+end ^start x3');
    const control = scene.fork();
    expect(exec(scene, source)).toEqual(exec(control, input));
    expect(dump(scene.nodes)).toEqual(dump(control.nodes));
  });

  it('preserves dissimilar materials, late children, targets and destination order', () => {
    for (const input of [
      '+l box 1 2 3 x-1 metal=.3; +r box 1 2 3 x1 metal=.4',
      '+l group x-1; +r group x1; +l/bolt sphere; +r/r_bolt sphere',
      '+l group x-1; +l/arm group; +a anim arm ry 0 90; +r group x1; +r/r_arm group; +r_a anim r ry 0 90',
      '+l group x-1; +l/a sphere; +l/b box; +r group x1; +r/r_b box; +r/r_a sphere',
    ]) replay(expand(input));
  });

  it('runs the documented example from the expanded scene alone', () => {
    const [_, example] = /```four\r?\n([\s\S]*?)```/.exec(readFileSync('docs/symmetry.md', 'utf8'))!;
    const { source } = replay(expand(example!));
    expect(source).toContain('+right ^left');
  });
});
