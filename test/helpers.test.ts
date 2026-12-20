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
  it('uses the animated parents and current dimensions of both meshes throughout a batch', () => {
    const s = scene(`+lift group; +lift/base box
      +raise anim target=lift prop=pos.y from=3 to=5
      +grow anim target=base prop=size.y from=4 to=6
      +rig group; +stretch anim target=rig prop=scale.y from=2 to=1
      +rig/b box on=base; +rig/c sphere r=.75 on=b`);
    expect(exec(s, 'bounds base b c')).toBe(
      'base min=-.5,1,-.5 max=.5,5,.5\nb min=-.5,5,-.5 max=.5,7,.5\nc min=-.75,7,-.75 max=.75,10,.75',
    );
    expect(exec(s, '=b on=base; =raise from=6; =b size.y=2 on=base; -grow; =c on=base; bounds b c'))
      .toBe('b min=-.5,8,-.5 max=.5,12,.5\nc min=-.75,6.5,-.75 max=.75,9.5,.75\nok r2');
  });

  it('preserves track priority when an animation is the parent of a copied mesh', () => {
    const s = scene(`+a anim prop=size.y from=2; +a/c box; =a target=c
      +z anim target=c prop=size.y from=4; +h ^a; =h_c bottom=0`);
    expect(exec(s, 'bounds h_c')).toBe('h_c min=-.5,0,-.5 max=.5,4,.5');
    expect(exec(s, '+u box; +v ^u on=v')).toBe("err L2 'v' cannot rest on itself");
  });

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
    expect(exec(s, '+x box bottom=0 on=out')).toBe('err L1 use bottom or on, not both');
    expect(exec(s, '+x box bottom=abc')).toBe("err L1 bad number 'abc' for bottom");
    expect(exec(s, '=l bottom=0')).toBe("err L1 unknown prop 'bottom' on light");
    expect(exec(s, '=g bottom=0')).toBe("err L1 unknown prop 'bottom' on group");
  });
});

describe('camera fit', () => {
  it('frames everything while keeping the viewing direction', () => {
    const s = scene('+a box pos=10,0,0 size=2; +b box pos=14,0,0 size=2; +cam camera pos=0,0,5 target=0 fov=60; =cam fit=all');
    // Centre 12,0,0. In a 16:9 frame the widest corner (3 to the side, 1 in front) needs
    // 1 + 3 / (tan 30 deg * 16/9) = 3.92, times the 8 % margin.
    expect(exec(s, 'get cam')).toBe('+cam camera pos=12,0,4.24 target=12,0,0 fov=60');
    const v = exec(s, 'view', { aspect: 16 / 9 });
    expect(v).not.toContain('offscreen');
    expect(v).toMatch(/^a \d+% x=/m);
    expect(v).toMatch(/^b \d+% x=/m);
  });

  it('frames one node with its children, in the same line as other props', () => {
    const s = scene('+far box pos=100,0,0; +g group pos=0,1,0; +g/a sphere r=1; +cam camera fov=40 fit=g');
    expect(exec(s, 'view', { aspect: 16 / 9 })).toMatch(/^a \d+%/);
    expect(exec(s, 'view far')).toBe('offscreen far');
  });

  it('ignores planes for fit=all unless there is nothing else', () => {
    const s = scene('+floor plane size=200; +a box size=2 bottom=0; +cam camera pos=0,0,5 target=0 fov=60 fit=all');
    expect(exec(s, 'get cam')).toBe('+cam camera pos=0,1,2.95 target=0,1,0 fov=60');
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
    expect(exec(s, '+a2 ^a')).toBe("err L1 cannot copy 'a': its child 'b' would become 'a2_b', which exists; rename one");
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
    expect(exec(s, 'help wedge')).toBe('wedge size=1 rise=+x|-x|+z|-z | ramp inside size, full height on the rise side, floor level opposite');
    expect(exec(s, 'help prism')).toBe('prism size=1 ridge=z|x | gable inside size: full width at the bottom, ridge on top along that axis');
    expect(exec(s, 'help camera')).toContain('fit=all|id');
    expect(exec(s, 'help')).toContain('bottom=y');
  });
});

describe('second round of agent feedback', () => {
  it('fit fills the frame it is given', () => {
    // A row of boxes 14 wide and 2 high, seen from the front.
    const src = '+a box size=2 pos=-6,1,0; +b box size=2 pos=6,1,0; +cam camera pos=0,1,9 target=0,1,0 fit=all';
    const wide = new Scene();
    exec(wide, src, { aspect: 16 / 9 });
    const v = exec(wide, 'view', { aspect: 16 / 9 });
    const x0 = Number(/^a \d+% x=([\d.]+):/m.exec(v)![1]);
    const x1 = Number(/^b \d+% x=[\d.]+:([\d.]+)/m.exec(v)![1]);
    expect(x0).toBeLessThan(0.1);
    expect(x1).toBeGreaterThan(0.9);
    expect(v).not.toContain('offscreen');
    // In a tall frame the same scene needs the camera further back, and still fits.
    const tall = new Scene();
    exec(tall, src, { aspect: 0.5 });
    expect(exec(tall, 'view', { aspect: 0.5 })).not.toContain('offscreen');
    const z = (s: Scene): number => Number(/pos=[^,]+,[^,]+,([\d.]+)/.exec(exec(s, 'get cam'))![1]);
    expect(z(tall)).toBeGreaterThan(z(wide) * 2);
  });

  it('bounds without ids leaves out the ground, like fit=all', () => {
    const s = scene('+floor plane size=40; +a box bottom=0');
    expect(exec(s, 'bounds')).toBe('scene min=-.5,0,-.5 max=.5,1,.5');
    expect(exec(s, 'bounds floor')).toBe('floor min=-20,0,-20 max=20,0,20');
    expect(exec(scene('+floor plane size=4'), 'bounds')).toBe('scene min=-2,0,-2 max=2,0,2');
  });

  it('on centres a node on the other one and works across groups', () => {
    const s = scene('+trunk cylinder r=.15 h=1.2 xz=5,-1 bottom=0; +crown cone r=.9 h=2 on=trunk');
    expect(exec(s, 'get crown')).toBe('+crown cone pos=5,2.2,-1 r=.9 h=2');
    // A given position is kept, only the height is taken from the other node.
    expect(exec(s, '+bird sphere r=.1 xz=5.5,-1 on=crown; get bird')).toBe('+bird sphere pos=5.5,3.3,-1 r=.1\nok r2');
    // Into a moved and scaled group: the flag ends up on the crown in world space.
    expect(exec(s, '+g group pos=10,0,0 scale=2; +g/flag box size=.1 on=crown; bounds flag')).toBe(
      'flag min=4.9,3.2,-1.1 max=5.1,3.4,-.9\nok r3',
    );
    expect(exec(s, '=crown on=crown')).toBe("err L1 'crown' cannot rest on itself");
  });

  it('xz sets a position without a height', () => {
    const s = scene('+a box xz=3,-2 bottom=0; +g group xz=1,1');
    expect(exec(s, 'get')).toBe('+a box pos=3,.5,-2\n+g group pos=1,0,1');
    expect(exec(s, '=a xz=7')).toBe('ok r2');
    expect(exec(s, 'get a')).toBe('+a box pos=7,.5,7');
    expect(exec(s, '+l light xz=1,2')).toBe("err L1 unknown prop 'xz' on light");
  });

  it('turns a wedge with rise and keeps size in the node axes', () => {
    // 4 long in X or Z, 1 high, 2 wide. The camera looks along -Z; frame at z=0 spans -5..5.
    const cam = '+cam camera pos=0,0,5 target=0 fov=90';
    const at = (s: Scene, x: number, y: number): string => exec(s, `pick ${0.5 + x / 10},${0.5 - y / 10}`, { aspect: 1 });
    const plusX = scene(`${cam}; +w wedge size=4,1,.001`);
    expect(at(plusX, 1.6, 0.2)).toMatch(/^w /); // high side on the right
    expect(at(plusX, -1.6, 0.2)).toBe('none');
    const minusX = scene(`${cam}; +w wedge size=4,1,.001 rise=-x`);
    expect(at(minusX, -1.6, 0.2)).toMatch(/^w /);
    expect(at(minusX, 1.6, 0.2)).toBe('none');
    // Rising toward the camera (+Z): seen from the front it is a full 2 x 1 rectangle,
    // and its box is still 2 wide in X and 4 long in Z.
    const plusZ = scene(`${cam}; +w wedge size=2,1,4 rise=+z`);
    expect(exec(plusZ, 'bounds w')).toBe('w min=-1,-.5,-2 max=1,.5,2');
    expect(exec(plusZ, 'pick .5,.5', { aspect: 1 })).toBe('w d=3 at=0,0,2');
    // Rising away from the camera: the front edge is at floor level, so the ray travels up the slope.
    const minusZ = scene(`${cam}; +w wedge size=2,1,4 rise=-z`);
    expect(exec(minusZ, 'pick .5,.5', { aspect: 1 })).toBe('w d=5 at=0,0,0');
  });

  it('turns a prism with ridge', () => {
    const s = scene('+cam camera pos=0,0,5 target=0 fov=90; +p prism size=4,2,1 ridge=x');
    // Ridge along X: from the front the gable is a slope, so the top front edge is cut away.
    expect(exec(s, 'bounds p')).toBe('p min=-2,-1,-.5 max=2,1,.5');
    expect(exec(s, 'pick .5,.42', { aspect: 1 })).toMatch(/^p d=[\d.]+ at=0,\.[\d]+,\.[\d]+$/);
    expect(exec(s, 'pick .5,.58', { aspect: 1 })).toMatch(/^p /);
    expect(exec(s, '=p ridge=y')).toBe("err L1 ridge 'y' not recognized; use z|x");
  });

  it('view names what hides a hidden node', () => {
    const s = scene('+cam camera pos=0,0,5 target=0 fov=90; +wall box size=4,4,.1; +back sphere pos=0,0,-2 r=.5');
    expect(exec(s, 'view', { aspect: 1 })).toMatch(/\nhidden back<wall\n/);
    expect(exec(s, 'view back', { aspect: 1 })).toBe('hidden back<wall');
  });

  it('queries look at second 0 unless asked, so they repeat', () => {
    const s = scene('+b box; +a anim target=b prop=pos.x to=10 dur=10');
    expect(exec(s, 'bounds b', { time: 5 })).toBe('b min=-.5,-.5,-.5 max=.5,.5,.5');
    expect(exec(s, 'at now bounds b', { time: 5 })).toBe('b min=4.5,-.5,-.5 max=5.5,.5,.5');
    expect(exec(s, 'at 2 bounds b', { time: 5 })).toBe('b min=1.5,-.5,-.5 max=2.5,.5,.5');
  });

  it('help all is the whole reference in one reply', () => {
    const all = exec(new Scene(), 'help all').split('\n');
    expect(all[0]).toContain('+id type');
    expect(all).toContain('cone r=.5 h=1 | axis Y, tip up, centred on pos');
    expect(all.filter((l) => /^(box|sphere|cylinder|plane|cone|wedge|prism|group|light|camera|anim|scene) /.test(l)).length).toBe(12);
  });
});

describe('camera fit across scales', () => {
  it('keeps millimetre objects in view, also under a scaled camera rig', () => {
    for (const commands of [
      '+b box size=.001; +cam camera pos=0,0,1 near=.0001 fit=b',
      '+g group scale=1000; +b box; +g/cam camera pos=0,0,1 fit=b',
      '+b box size=.1,.1,2; +cam camera pos=0,0,5 near=.2 fit=b',
    ]) {
      const s = scene(commands);
      expect(exec(s, 'pick .5,.5')).toMatch(/^b d=/);
      expect(exec(scene(exec(s, 'get')), 'pick .5,.5')).toBe(exec(s, 'pick .5,.5'));
    }
  });

  it('reports an animation that would override a necessary far-plane extension', () => {
    const s = scene('+b box size=20; +c camera; +a anim target=c prop=far from=5 to=10');
    expect(exec(s, '=c fit=b')).toBe("err L1 far of 'c' is driven by anim 'a'; remove it or set from/to");
    expect(s.rev).toBe(1);
  });

  it('checks the local axis actually moved by a world-space lift', () => {
    const s = scene('+base box; +g group rot.z=90; +g/b box; +a anim target=b prop=pos.x');
    expect(exec(s, '=b pos.z=0 on=base')).toBe("err L1 pos.x of 'b' is driven by anim 'a'; remove it or set from/to");
  });
});
