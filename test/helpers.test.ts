// What the first agent run asked for: placement by the underside, camera framing,
// copying whole groups, and `view` for chosen nodes.

import { describe, it, expect } from 'vitest';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';

function scene(src: string): Scene {
  const s = new Scene();
  const r = exec(s, src);
  if (r.startsWith('err')) throw new Error(r);
  return s;
}

describe('bottom and on', () => {
  it('rests a mesh on a height, using the size given in the same line', () => {
    const s = scene('+a box size=1,3,1 bottom=0; +b cylinder r=.2 h=1.2 pos=4,9,0 bottom=.5; +c sphere r=.5 bottom=0; +d cone h=2 bottom=1');
    expect(exec(s, 'get')).toBe(
      '+a box pos=0,1.5,0 size=1,3,1\n+b cylinder pos=4,1.1,0 r=.2 h=1.2\n+c sphere pos=0,.5,0\n+d cone pos=0,2,0 h=2',
    );
  });

  it('stacks one mesh on another and accounts for scale', () => {
    const s = scene('+trunk cylinder r=.15 h=1.2 pos=3,0,1 bottom=0; +crown cone pos=3,0,1 r=.9 h=2 scale=1,1.5,1 on=trunk');
    expect(exec(s, 'bounds trunk crown')).toBe('trunk min=2.85,0,.85 max=3.15,1.2,1.15\ncrown min=2.1,1.2,.1 max=3.9,4.2,1.9');
  });

  it('works when changing a node and is not stored itself', () => {
    const s = scene('+a box pos=1,5,2');
    expect(exec(s, '=a size.y=4 bottom=0; get a')).toBe('+a box pos=1,2,2 size=1,4,1\nok r2');
  });

  it('reports misuse', () => {
    const s = scene('+g group; +g/in box; +out box; +l light');
    expect(exec(s, '+x box on=nope')).toBe("err L1 no node 'nope'");
    expect(exec(s, '+x box on=g')).toBe("err L1 on needs a mesh, 'g' is a group");
    expect(exec(s, '+x box on=in')).toBe("err L1 on needs 'x' and 'in' in the same group");
    expect(exec(s, '+x box bottom=0 on=out')).toBe('err L1 use bottom or on, not both');
    expect(exec(s, '+x box bottom=abc')).toBe("err L1 bad number 'abc' for bottom");
    expect(exec(s, '=l bottom=0')).toBe("err L1 unknown prop 'bottom' on light");
    expect(exec(s, '=g bottom=0')).toBe("err L1 unknown prop 'bottom' on group");
  });
});

describe('camera fit', () => {
  it('frames everything while keeping the viewing direction', () => {
    const s = scene('+a box pos=10,0,0 size=2; +b box pos=14,0,0 size=2; +cam camera pos=0,0,5 target=0 fov=60; =cam fit=all');
    // Centre 12,0,0; half diagonal of the 6 x 2 x 2 box is 3.3166; distance 3.3166 / sin(30 deg) * 1.05.
    expect(exec(s, 'get cam')).toBe('+cam camera pos=12,0,6.96 target=12,0,0 fov=60');
    const v = exec(s, 'view', { aspect: 1 });
    expect(v).not.toContain('offscreen');
    expect(v).toMatch(/^a \d+% x=\.\d+:\.\d+/m);
    expect(v).toMatch(/^b \d+% x=\.\d+:\.\d+/m);
  });

  it('frames one node with its children, in the same line as other props', () => {
    const s = scene('+far box pos=100,0,0; +g group pos=0,1,0; +g/a sphere r=1; +cam camera fov=40 fit=g');
    expect(exec(s, 'view', { aspect: 16 / 9 })).toMatch(/^a \d+%/);
    expect(exec(s, 'view far')).toBe('offscreen far');
  });

  it('ignores planes for fit=all unless there is nothing else', () => {
    const s = scene('+floor plane size=200; +a box size=2 bottom=0; +cam camera pos=0,0,5 target=0 fov=60 fit=all');
    expect(exec(s, 'get cam')).toBe('+cam camera pos=0,1,3.64 target=0,1,0 fov=60');
    const only = scene('+floor plane size=20; +cam camera pos=0,5,0 target=0 fit=all');
    expect(exec(only, 'view', { aspect: 1 })).toMatch(/^floor \d+% x=\.\d+:\.\d+/);
  });

  it('reports misuse', () => {
    const s = scene('+cam camera; +b box');
    expect(exec(s, '=cam fit=nope')).toBe("err L1 no node 'nope'");
    expect(exec(s, '=cam fit=cam')).toBe("err L1 'cam' has nothing to fit");
    expect(exec(s, '=b fit=all')).toBe("err L1 unknown prop 'fit' on box; did you mean 'rot'?");
    expect(exec(new Scene(), '+cam camera fit=all')).toBe('err L1 nothing to fit');
  });
});

describe('copying a group', () => {
  it('copies children and the animations that drive them', () => {
    const s = scene('+t group; +t/trunk cylinder r=.15 h=1.2 bottom=0; +t/crown cone r=.9 h=2 on=trunk; +sway anim target=crown prop=rot.z from=-3 to=3 loop=pingpong');
    expect(exec(s, '+t2 ^t pos=4,0,0 scale=1.5; get t2 t2_trunk t2_crown t2_sway')).toBe(
      [
        '+t2 group pos=4,0,0 scale=1.5',
        '+t2/t2_trunk cylinder pos=0,.6,0 r=.15 h=1.2',
        '+t2/t2_crown cone pos=0,2.2,0 r=.9 h=2',
        '+t2_sway anim target=t2_crown prop=rot.z from=-3 to=3 loop=pingpong',
        'ok r2',
      ].join('\n'),
    );
    expect(exec(s, 'bounds t2_trunk')).toBe('t2_trunk min=3.775,0,-.225 max=4.225,1.8,.225');
  });

  it('copies nested groups and removes them with the copy', () => {
    const s = scene('+a group; +a/b group; +b/c box');
    expect(exec(s, '+a2 ^a; ls')).toBe('a:group b:group@a c:box@b a2:group a2_b:group@a2 a2_c:box@a2_b\nok r2');
    expect(exec(s, '-a2; ls')).toBe('a:group b:group@a c:box@b\nok r3');
  });

  it('refuses when a child name is taken', () => {
    const s = scene('+a group; +a/b box; +a2_b sphere');
    expect(exec(s, '+a2 ^a')).toBe("err L1 'a2_b' already exists");
    expect(s.rev).toBe(1);
  });
});

describe('view with ids', () => {
  it('lists only the named nodes and what is below them', () => {
    const s = scene('+cam camera pos=0,0,5 target=0 fov=90; +g group; +g/a box pos=-2,0,0; +b box pos=2,0,0; +c box pos=99,0,0');
    expect(exec(s, 'view b', { aspect: 1 })).toMatch(/^b \d+% x=\.\d+:\.\d+ y=\.\d+:\.\d+$/);
    expect(exec(s, 'view g c', { aspect: 1 })).toMatch(/^a \d+% [^\n]+\noffscreen c$/);
    expect(exec(s, 'view nope')).toBe("err L1 no node 'nope'");
  });
});

describe('help', () => {
  it('says how each shape is oriented', () => {
    const s = new Scene();
    expect(exec(s, 'help wedge')).toContain('| ramp inside size: floor level at -X, full height at +X');
    expect(exec(s, 'help prism')).toContain('| gable inside size: full width at the bottom, ridge along Z');
    expect(exec(s, 'help camera')).toContain('fit=all|id');
    expect(exec(s, 'help')).toContain('bottom=y');
  });
});
