import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Scene, exec, packPlan } from '../src';
import { countTokens as cl } from 'gpt-tokenizer/encoding/cl100k_base';
import { countTokens as o } from 'gpt-tokenizer/encoding/o200k_base';

function verify(source: string) {
  const input = new Scene(), actual = new Scene();
  expect(exec(input, source, { cache: false })).toBe('ok r1');
  const plan = packPlan(source);
  expect(exec(actual, plan, { cache: false })).toBe('ok r1');
  expect([...actual.nodes]).toEqual([...input.nodes]);
  return plan;
}

describe('standalone scene plans', () => {
  it('rebuilds the whole Aurelia graph from the published example with at least 20% fewer tokens', () => {
    const source = readFileSync('examples/aurelia.four', 'utf8');
    const plan = verify(source);
    expect(plan).toBe(readFileSync('examples/aurelia.plan.four', 'utf8').trim());
    for (const count of [cl, o]) expect(count(plan) + count('ok r1')).toBeLessThanOrEqual(2063 * .8);
  });

  it.each([
    '+a box *3', '+a box *3 2,3', '+a box *2,2', '+a box *2,2 2',
    '+a box *3 -2,0,1',
    '+wheel group; +wheel/tire cylinder 2 1; +axle ^wheel z-4; +spin anim wheel ry 0 360 2',
    '+lens camera; +sun light; +floor plane; +can cone; +ball sphere; +body cylinder',
    '=scene bg=#abc ambient=0; +lamp light kind=point intensity=0; +test box rough=0 metal=1 sx-1',
    '+blue box color=#123; +blue2 sphere color=#123; +blue3 box color=#112234',
  ])('restores normalized properties and ordering of %s', source => { verify(source); });

  it('round-trips numeric boundaries and references spanning decimal words', () => {
    const sizes = [.0001, .001, .127, .128, .255, .256, 1, 4.095, 4.096, 5.11, 5.12, 13.1071, 127, 128, 1677.7215];
    const angles = [-345, -10.5, 120, 45, 0, 360, 12.3456];
    verify(sizes.map((x, i) => `+elem${i} sphere ${x} x-${x} ry${angles[i % angles.length]}`).join(';'));
  });

  it('decodes independently even when the regular cache is enabled, then edits and undoes normally', () => {
    const data = packPlan('+a box x2 *200');
    const a = new Scene(), b = new Scene();
    const listener = vi.fn();
    a.onChange(listener);
    expect(exec(a, data + '\r\n')).toBe('ok r1');
    expect(exec(b, data)).toBe('ok r1');
    expect(a.nodes.get('a_10')).not.toBe(b.nodes.get('a_10'));
    expect(Object.isFrozen(a.nodes.get('a_10')!.props['pos'])).toBe(true);
    expect(exec(a, data)).toMatch(/^err/);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(exec(a, '=a_10 x55')).toBe('ok r2');
    expect(a.nodes.get('a_10')).not.toEqual(b.nodes.get('a_10'));
    a.undo();
    expect(a.nodes.get('a_10')).toEqual(b.nodes.get('a_10'));
    a.undo();
    expect(a.nodes.size).toBe(1);
    expect(exec(a, data)).toBe('ok r3');
  });

  it('rejects malformed, oversized and truncated words atomically', () => {
    const data = packPlan('+a group; +a/b sphere .1; +c ^a');
    const a = new Scene(), listener = vi.fn();
    a.onChange(listener);
    for (const invalid of [data + '; +x box', data + '000000000', data.slice(0,-1),
      '!1 -00000000', '!1 000000000', '!1 999999999', '!1 ' + '0'.repeat(262152)]) {
      expect(exec(a, invalid)).toMatch(/^err/);
    }
    for (let i=3; i<data.length; i+=9) expect(exec(a, data.slice(0,i))).toMatch(/^err/);
    expect(listener).not.toHaveBeenCalled();
    expect(a.rev).toBe(0);
    expect(a.nodes.size).toBe(1);
  });

  it('preserves ordinary part names and propagates errors from commit listeners', () => {
    expect(exec(new Scene(), 'plan1 1', { library: 'def plan1 r | group | sphere $r' })).toBe('ok r1');
    const a = new Scene();
    a.onChange(() => { throw Error('subscriber'); });
    expect(() => exec(a, packPlan('+unit box'))).toThrow('subscriber');
    expect(a.rev).toBe(1);
  });

  it('refuses lossy or unsupported input', () => {
    for (const text of ['+x wedge', '+x box visible=false', '+a box rough=.1234', '+c camera near=.2', '+x box size=-2']) {
      expect(() => packPlan(text)).toThrow();
    }
  });
});
