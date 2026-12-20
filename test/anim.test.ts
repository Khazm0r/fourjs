import { describe, it, expect } from 'vitest';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';
import { animate, hasAnimations } from '../src/anim';
import { resolve } from '../src/schema';

function scene(src: string): Scene {
  const s = new Scene();
  const r = exec(s, src);
  if (r.startsWith('err')) throw new Error(r);
  return s;
}

const value = (s: Scene, t: number, id: string, prop: string): unknown => resolve(animate(s.nodes, t).get(id)!)[prop];

describe('animate', () => {
  it('returns the stored scene untouched when nothing is animated', () => {
    const s = scene('+b box');
    expect(hasAnimations(s.nodes)).toBe(false);
    expect(animate(s.nodes, 3)).toBe(s.nodes);
  });

  it('drives one component and repeats by default', () => {
    const s = scene('+b box pos=1,2,3; +spin anim target=b prop=rot.y to=360 dur=4');
    expect(value(s, 0, 'b', 'rot')).toEqual([0, 0, 0]);
    expect(value(s, 1, 'b', 'rot')).toEqual([0, 90, 0]);
    expect(value(s, 5, 'b', 'rot')).toEqual([0, 90, 0]);
    expect(value(s, 1, 'b', 'pos')).toEqual([1, 2, 3]);
    // The stored scene does not change.
    expect(resolve(s.nodes.get('b')!)['rot']).toEqual([0, 0, 0]);
  });

  it('drives a plain number', () => {
    const s = scene('+b sphere; +grow anim target=b prop=r from=1 to=3 dur=2');
    expect(value(s, 1, 'b', 'r')).toBe(2);
  });

  it('supports once, pingpong, delay and easing', () => {
    const s = scene(
      '+b box; +a anim target=b prop=pos.x to=10 dur=2 loop=once; +c anim target=b prop=pos.y to=10 dur=2 loop=pingpong; +d anim target=b prop=pos.z to=10 dur=2 delay=1 ease=in loop=once',
    );
    expect(value(s, 1, 'b', 'pos')).toEqual([5, 5, 0]); // d has not started: z keeps its stored value
    expect(value(s, 2, 'b', 'pos')).toEqual([10, 10, 2.5]); // d: half a second in, (1/2)^2
    expect(value(s, 3, 'b', 'pos')).toEqual([10, 5, 10]);
    expect(value(s, 52, 'b', 'pos')).toEqual([10, 0, 10]);
  });

  it('lets several animations move different components of one vector', () => {
    const s = scene('+b box; +a anim target=b prop=pos.x to=4 dur=4; +c anim target=b prop=pos.z to=8 dur=4');
    expect(value(s, 1, 'b', 'pos')).toEqual([1, 0, 2]);
  });

  it('moves children with an animated parent', () => {
    const s = scene('+g group; +g/b box pos=2,0,0; +a anim target=g prop=rot.y to=360 dur=4');
    expect(exec(s, 'at 1 bounds b')).toBe('b min=-.5,-.5,-2.5 max=.5,.5,-1.5');
    expect(exec(s, 'bounds b')).toBe('b min=1.5,-.5,-.5 max=2.5,.5,.5');
  });
});

describe('anim in the language', () => {
  it('prints and replays like any node', () => {
    const s = scene('+b box; +spin anim target=b prop=rot.y to=360 dur=4 loop=pingpong');
    expect(exec(s, 'get spin')).toBe('+spin anim target=b prop=rot.y to=360 dur=4 loop=pingpong');
    expect(exec(s, 'ls')).toBe('b:box spin:anim');
    const t = new Scene();
    exec(t, exec(s, 'get'));
    expect(exec(t, 'get')).toBe(exec(s, 'get'));
  });

  it('rejects a prop the target does not have as a number', () => {
    const s = scene('+b box; +c sphere');
    expect(exec(s, '+a anim target=b prop=spin to=1')).toBe("err L1 unknown prop 'spin' on box");
    expect(exec(s, '+a anim target=b prop=rot to=1')).toBe('err L1 rot is not a number; use rot.x');
    expect(exec(s, '+a anim target=b prop=rit.y')).toBe("err L1 unknown prop 'rit' on box; did you mean 'rot'?");
    expect(exec(s, '+a anim target=c prop=r.x')).toBe('err L1 r has no components');
    expect(exec(s, '+a anim target=b prop=color')).toBe('err L1 color is not a number');
    expect(exec(s, '+a anim target=b prop=Rot.y')).toBe("err L1 bad prop 'Rot.y'; use a prop name such as rot.y or r");
    expect(exec(s, '+a anim target=b prop=pos.x dur=0')).toBe('err L1 dur must be > 0');
    expect(s.rev).toBe(1);
  });

  it('checks again when the target changes', () => {
    const s = scene('+b box; +c sphere; +a anim target=c prop=r from=1 to=2');
    expect(exec(s, '=a target=b')).toBe("err L1 unknown prop 'r' on box");
  });

  it('stops when its target is removed', () => {
    const s = scene('+b box; +a anim target=b prop=pos.x to=2');
    expect(exec(s, '-b; get a')).toBe('+a anim prop=pos.x to=2\nok r2');
    expect(animate(s.nodes, 1).get('a')).toBeDefined();
  });

  it('looks at second 0 by default, at a chosen moment with `at`, at the host clock with `at now`', () => {
    const s = scene('+cam camera pos=0,0,5 target=0 fov=90; +b box; +a anim target=b prop=pos.x to=100 dur=10 loop=once');
    expect(exec(s, 'pick .5,.5', { aspect: 1 })).toBe('b d=4.5 at=0,0,.5');
    expect(exec(s, 'pick .5,.5', { aspect: 1, time: 5 })).toBe('b d=4.5 at=0,0,.5');
    expect(exec(s, 'at now pick .5,.5', { aspect: 1, time: 5 })).toBe('none');
    expect(exec(s, 'at 5 pick .5,.5', { aspect: 1 })).toBe('none');
    expect(exec(s, 'at 0 view', { aspect: 1, time: 5 })).toContain('b ');
    expect(exec(s, 'at 5 view', { aspect: 1 })).toBe('offscreen b\nbg 100%');
    expect(exec(s, 'at x view')).toBe('err L1 expected at <seconds|now> bounds|pick|view|check|distance|nearest ..');
    expect(exec(s, 'at 2 ls')).toBe('err L1 expected at <seconds|now> bounds|pick|view|check|distance|nearest ..');
  });

  it('documents itself', () => {
    expect(exec(new Scene(), 'help anim')).toBe('anim target=none prop=none from=0 to=1 dur=1 delay=0 loop=repeat|once|pingpong ease=linear|in|out|inout | drives target.prop from..to, both legal values of it; the stored scene is not changed');
  });
});
