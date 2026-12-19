import { describe, expect, it } from 'vitest';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';
import { animate } from '../src/anim';
import { coerce, TYPES } from '../src/schema';
import type { Op, PropSpec } from '../src/types';

function scene(src: string): Scene {
  const s = new Scene();
  const r = exec(s, src);
  if (r.startsWith('err')) throw new Error(r);
  return s;
}

const run = (src: string): string => exec(new Scene(), src);

describe('prop keys are own properties', () => {
  it('reports members of Object.prototype as unknown props', () => {
    const s = new Scene();
    expect(exec(s, '+b box __defineGetter__=1')).toBe("err L1 unknown prop '__defineGetter__' on box");
    expect(exec(s, '+a box constructor=1 toString=2 valueOf=3')).toBe(
      "err L1 unknown prop 'constructor' on box | unknown prop 'toString' on box | unknown prop 'valueOf' on box",
    );
    expect(s.rev).toBe(0);
  });

  it('never throws from apply', () => {
    const s = new Scene();
    const ops: Op[] = [{ op: 'add', id: 'c', type: 'box', props: JSON.parse('{"__proto__":1}') as Record<string, number> }];
    expect(s.apply(ops)).toEqual({ ok: false, errors: [{ index: 0, msg: "unknown prop '__proto__' on box" }] });
  });

  it('ignores an anim whose prop names a member of Object.prototype', () => {
    const nodes = new Map(scene('+b box').nodes);
    nodes.set('k', { id: 'k', type: 'anim', props: { target: 'b', prop: 'constructor' } });
    expect(animate(nodes, 0)).toBe(nodes);
  });
});

describe('reserved ids', () => {
  it('rejects none, all and now', () => {
    const s = new Scene();
    expect(exec(s, '+none group')).toBe("err L1 'none' is a reserved word");
    expect(exec(s, '+all box')).toBe("err L1 'all' is a reserved word");
    expect(exec(s, '+g group; +g/now box')).toBe("err L2 'now' is a reserved word");
    expect(s.rev).toBe(0);
  });
});

describe('scale', () => {
  it('must not be 0 in any component', () => {
    const s = scene('+a box');
    expect(exec(s, '+b box scale=1,0,1')).toBe('err L1 scale must not be 0');
    expect(exec(s, '=a scale.x=0')).toBe('err L1 scale must not be 0');
    expect(exec(s, '+g group scale=0')).toBe('err L1 scale must not be 0');
    expect(exec(s, '=a scale=-1,2,.5')).toBe('ok r2');
    expect(() => coerce(TYPES.box['scale'] as PropSpec, [1, 1, 0], 'scale')).toThrow('scale must not be 0');
  });
});

describe('lights', () => {
  it('allows 8 and rejects a ninth, also as a copy', () => {
    const s = scene('+l1 light; +l2 light; +l3 light; +l4 light; +l5 light; +l6 light; +l7 light; +l8 light');
    expect(exec(s, '+l9 light')).toBe('err L1 at most 8 lights');
    expect(exec(s, '+l9 ^l1')).toBe('err L1 at most 8 lights');
    expect(exec(s, '+b box')).toBe('ok r2');
    expect(exec(s, '-l1; +l9 light')).toBe('ok r3');
  });
});

describe('del', () => {
  it('accepts an id that an earlier del of the batch already removed', () => {
    const s = scene('+a box; +a/b box; +c box');
    expect(exec(s, '-a,b; ls')).toBe('c:box\nok r2');
    expect(exec(s, '-c; -c')).toBe('ok r3');
    expect(exec(s, '-c')).toBe("err L1 no node 'c'");
  });
});

describe('prop=none on an anim', () => {
  it('clears the prop', () => {
    const s = scene('+b box; +w anim target=b prop=pos.y');
    expect(exec(s, '=w prop=none; get w')).toBe('+w anim target=b\nok r2');
    expect(run('+w3 anim prop=none; get w3')).toBe('+w3 anim\nok r1');
  });

  it('makes diff replay a reset prop', () => {
    const s = new Scene();
    exec(s, '+a anim');
    exec(s, '=a prop=r');
    exec(s, 'undo');
    const d = exec(s, 'diff 2');
    expect(d).toBe('=a prop=none');
    exec(s, '=a prop=r');
    exec(s, d);
    expect(exec(s, 'get')).toBe('+a anim');
  });
});

describe('what an anim may drive', () => {
  it('needs a mesh, group, light or camera as target', () => {
    expect(run('+b box; +m anim target=b prop=pos.x; +k anim target=m prop=to')).toBe(
      "err L3 target must be a mesh, group, light or camera, 'm' is an anim",
    );
    const s = scene('+a anim');
    expect(exec(s, '=a target=a')).toBe("err L1 target must be a mesh, group, light or camera, 'a' is an anim");
    expect(exec(s, '=a target=scene prop=ambient')).toBe("err L1 target must be a mesh, group, light or camera, 'scene' is a scene");
    expect(run('+g group; +l light; +c camera; +a anim target=g prop=rot.y; +b anim target=l prop=intensity; +d anim target=c prop=fov from=30 to=60')).toBe('ok r1');
  });

  it('keeps from and to inside the range of the driven prop', () => {
    expect(run('+c camera; +f anim target=c prop=fov from=0 to=0')).toBe(
      'err L2 from=0: fov=0 out of range 1..179 | to=0: fov=0 out of range 1..179',
    );
    expect(run('+bx box; +z anim target=bx prop=size.y to=2')).toBe('err L2 from=0: size must be > 0');
    expect(run('+s sphere; +z anim target=s prop=r from=1 to=-2')).toBe('err L2 to=-2: r must be > 0');
    expect(run('+bx box; +z anim target=bx prop=scale.x to=2')).toBe('err L2 from=0: scale must not be 0');
    expect(run('+bx box; +z anim target=bx prop=metal from=.5 to=2')).toBe('err L2 to=2: metal=2 out of range 0..1');
    expect(run('+bx box; +z anim target=bx prop=size.y from=1 to=2')).toBe('ok r1');
  });

  it('checks the range again when the target or the prop changes', () => {
    const s = scene('+b box; +c sphere; +a anim target=b prop=pos.x from=-1');
    expect(exec(s, '=a target=c prop=r')).toBe('err L1 from=-1: r must be > 0');
    expect(exec(s, '=a prop=size.x')).toBe('err L1 from=-1: size must be > 0');
  });
});

describe('on', () => {
  it('rests on the mesh itself, not on what is below it', () => {
    expect(
      run('+top box size=2,.1,1 bottom=1\n+top/p1 box size=.2 on=top xz=-.5,0\n+top/p2 box size=.2 on=top xz=.5,0\n+p3 box size=.2 on=top xz=0,.3\nbounds p2 p3'),
    ).toBe('p2 min=.4,1.1,-.1 max=.6,1.3,.1\np3 min=-.1,1.1,.2 max=.1,1.3,.4\nok r1');
    expect(run('+t box; +t/v box size=.2 pos=0,.6,0; +c box on=t; get c')).toBe('+c box pos=0,1,0\nok r1');
  });

  it('is idempotent on an ancestor', () => {
    const s = scene('+a box; +a/b box pos=0,5,0');
    expect(exec(s, '=b on=a; get b')).toBe('+a/b box pos=0,1,0\nok r2');
    expect(exec(s, '=b on=a; get b')).toBe('+a/b box pos=0,1,0\nok r3');
  });

  it('rejects a descendant and itself', () => {
    const s = scene('+a box; +a/g group; +g/b box pos=0,2,0');
    expect(exec(s, '=a on=b')).toBe("err L1 'a' cannot rest on its own descendant 'b'");
    expect(exec(s, '=a on=a')).toBe("err L1 'a' cannot rest on itself");
    expect(s.rev).toBe(1);
  });

  it('touches the top in world space under a rotated, scaled or mirrored parent', () => {
    expect(run('+g group rot=0,0,90; +t box pos=3,0,0; +g/b box on=t; bounds b')).toBe('b min=2.5,.5,-.5 max=3.5,1.5,.5\nok r1');
    expect(run('+g group scale=1,-1,1; +t box; +g/b box on=t; bounds b')).toBe('b min=-.5,.5,-.5 max=.5,1.5,.5\nok r1');
    expect(run('+g group pos=1,2,3 scale=2; +t box pos=4,0,0 size=1,2,1; +g/b sphere on=t; bounds b')).toBe('b min=3,1,-1 max=5,3,1\nok r1');
    // Not centred: only the height changes in world space, whichever way the parent is turned.
    expect(run('+g group rot=0,0,90; +t box pos=3,0,0; +g/b box pos=0,1,0 on=t; bounds b')).toBe('b min=-1.5,.5,-.5 max=-.5,1.5,.5\nok r1');
  });

  it('counts the rotation of the placed mesh', () => {
    expect(run('+t box; +b box rot=0,0,45 on=t; bounds b')).toBe('b min=-.7071,.5,-.5 max=.7071,1.9142,.5\nok r1');
  });

  it('centres whenever the line itself gives neither pos nor xz', () => {
    const s = scene('+t box pos=3,0,3; +a box; +b box pos=0,.5,0; +c box pos=9,9,9');
    expect(exec(s, '=a on=t; =b on=t; get a b')).toBe('+a box pos=3,1,3\n+b box pos=3,1,3\nok r2');
    expect(exec(s, '=a on=t xz=0,1; =b on=t pos.x=2; get a b')).toBe('+a box pos=0,1,1\n+b box pos=2,1,3\nok r3');
    expect(exec(s, '+d ^c on=t; +e ^c on=t pos=5,0,5; get d e')).toBe('+d box pos=3,1,3\n+e box pos=5,1,5\nok r4');
  });

  it('measures the scene at second 0, like bounds', () => {
    expect(run('+a box; +k anim target=a prop=pos.y from=5 to=6; +b box on=a; bounds a b')).toBe(
      'a min=-.5,4.5,-.5 max=.5,5.5,.5\nb min=-.5,5.5,-.5 max=.5,6.5,.5\nok r1',
    );
  });
});

describe('bottom', () => {
  it('uses the size the mesh has at second 0', () => {
    const s = scene('+b box; +k anim target=b prop=size.y from=2 to=4');
    expect(exec(s, '=b bottom=0; bounds b')).toBe('b min=-.5,0,-.5 max=.5,2,.5\nok r2');
  });
});

describe('fit', () => {
  it('stores pos and target in the space of the camera parent', () => {
    const s = new Scene();
    exec(s, '+g group pos=10,0,0; +b box; +g/c camera fit=all');
    expect(exec(s, 'get c')).toBe('+g/c camera pos=-8.89,.83,1.67 target=-10,0,0');
    expect(exec(s, 'view')).toBe('b 24% x=.28:.7 y=.2:.95\nbg 76%');
    const t = scene('+g group pos=0,0,5 rot=0,90,0 scale=2; +b box; +g/c camera pos=0,0,3 fit=b');
    expect(exec(t, 'view')).toMatch(/^b \d+% x=\.\d+:\.\d+ y=\.\d+:\.\d+\nbg/);
  });

  it('raises far to twice the distance to the farthest corner when the content is beyond it', () => {
    const s = scene('+big box size=5000; +c camera fit=big');
    const far = s.nodes.get('c')?.props['far'] as number;
    const pos = s.nodes.get('c')?.props['pos'] as number[];
    // The farthest corner lies 2500 * (4 + 3 + 6) / |4,3,6| behind the centre.
    expect(far).toBeCloseTo(2 * (Math.hypot(pos[0] ?? 0, pos[1] ?? 0, pos[2] ?? 0) + (2500 * 13) / Math.hypot(4, 3, 6)), 0);
    expect(exec(s, 'view big')).toBe('big 24% x=.28:.7 y=.2:.95');
    expect(run('+b box; +c camera fit=all; get c')).toBe('+c camera pos=1.11,.83,1.67\nok r1');
  });

  it('all leaves out planes and invisible meshes, wherever they are', () => {
    const s = scene('+a box; +x box pos=100,0,0 visible=0; +g group visible=0; +g/h box pos=-50,0,0; +a/p plane size=500; +c camera fit=all');
    expect(exec(s, 'get c')).toBe('+c camera pos=1.11,.83,1.67');
    expect(exec(s, '=a visible=0; =c fit=all')).toBe('err L2 nothing to fit');
  });

  it('frames the scene as it is at second 0', () => {
    const r = run(
      '+a box\n+k anim target=a prop=pos.y from=5 to=6\n+b box on=a\n+cam camera pos=0,0,20 target=0 fov=30\n=scene cam=cam\n=cam fit=all\nget cam\nview',
    );
    expect(r).toContain('+cam camera pos=0,5.5,4.57 target=0,5.5,0 fov=30');
    expect(r).not.toContain('offscreen');
  });
});

describe('copies', () => {
  it('replace the id prefix of the source, so copies of copies keep short ids', () => {
    const s = scene('+h1 group; +h1/body box; +h1_spin anim target=h1 prop=rot.y to=360; +bob anim target=body prop=pos.y');
    exec(s, '+h2 ^h1 xz=3,0');
    exec(s, '+h3 ^h2 xz=6,0');
    expect(exec(s, 'ls')).toBe(
      'h1:group body:box@h1 h1_spin:anim bob:anim h2:group h2_body:box@h2 h2_spin:anim h2_bob:anim h3:group h3_body:box@h3 h3_spin:anim h3_bob:anim',
    );
    expect(exec(s, 'get h3_spin h3_bob')).toBe('+h3_spin anim target=h3 prop=rot.y to=360\n+h3_bob anim target=h3_body prop=pos.y');
  });

  it('copy an anim once and point it at the copied node', () => {
    const s = scene('+A anim; +A/b box; =A target=b prop=pos.x; +o box');
    exec(s, '+A2 ^A');
    exec(s, '+A3 ^A target=o');
    expect(exec(s, 'ls')).toBe('A:anim b:box@A o:box A2:anim A2_b:box@A2 A3:anim A3_b:box@A3');
    expect(s.nodes.get('A2')?.props['target']).toBe('A2_b');
    expect(s.nodes.get('A3')?.props['target']).toBe('o');
  });
});

describe('undo and redo with a count beyond the history', () => {
  it('move as far as possible', () => {
    const s = new Scene();
    exec(s, '+a box');
    exec(s, '+b box');
    exec(s, '+c box');
    expect(exec(s, 'undo 5')).toBe('ok r0');
    expect(exec(s, 'undo')).toBe('err L1 nothing to undo');
    expect(exec(s, 'redo 2')).toBe('ok r2');
    expect(exec(s, 'redo 9')).toBe('ok r3');
    expect(exec(s, 'redo 9')).toBe('err L1 nothing to redo');
    expect(s.undo(0)).toEqual({ ok: false, errors: [{ index: 0, msg: "bad count '0'" }] });
  });
});

describe('a parent/id path used as an id', () => {
  it('says that ids are flat and names the id', () => {
    const s = scene('+h1 group; +h1/roof prism; +h2 ^h1 pos=5,0,0');
    expect(exec(s, '=h1/roof color=blue')).toBe("err L1 no node 'h1/roof'; ids are flat, use 'roof'");
    expect(exec(s, '+b box on=h1/roof')).toBe("err L1 no node 'h1/roof'; ids are flat, use 'roof'");
    expect(exec(s, '=h1/rof color=blue')).toBe("err L1 no node 'h1/rof'; did you mean 'roof'?");
    expect(run('+eorb group; +eorb/earth sphere; +eorb/earth/morb group')).toBe("err L3 no node 'eorb/earth'; ids are flat, use 'earth'");
  });
});

describe('a placement helper on a prop an anim drives', () => {
  it('is an error and writes nothing', () => {
    const s = scene('+a box; +b box; +c camera; +k anim target=b prop=pos.y from=5 to=6');
    const driven = "err L1 pos.y of 'b' is driven by anim 'k'; remove it or set from/to";
    expect(exec(s, '=b on=a')).toBe(driven);
    expect(exec(s, '=b bottom=0')).toBe(driven);
    expect(s.rev).toBe(1);
    expect(exec(s, 'get b')).toBe('+b box');
    expect(exec(s, '=k prop=pos.x; =b xz=1,2')).toBe("err L2 pos.x of 'b' is driven by anim 'k'; remove it or set from/to");
    expect(exec(s, '=k prop=pos.z; =b on=a')).toBe("err L2 pos.z of 'b' is driven by anim 'k'; remove it or set from/to");
    expect(exec(s, '=k target=c prop=target.y; =c fit=a')).toBe(
      "err L2 target.y of 'c' is driven by anim 'k'; remove it or set from/to",
    );
    expect(exec(s, '=k target=c prop=pos.x; =c fit=all')).toBe("err L2 pos.x of 'c' is driven by anim 'k'; remove it or set from/to");
  });

  it('counts only the components the helper writes', () => {
    const s = scene('+a box pos=3,0,3; +b box; +c camera; +k anim target=b prop=pos.x from=5 to=6');
    expect(exec(s, '=b bottom=2; get b')).toBe('+b box pos=0,2.5,0\nok r2');
    expect(exec(s, '=b on=a pos.z=3; get b')).toBe('+b box pos=0,1,3\nok r3');
    expect(exec(s, '=k prop=pos.y; =b xz=1,2; get b')).toBe('+b box pos=1,1,2\nok r4');
    expect(exec(s, '=k prop=rot.y; =b on=a')).toBe('ok r5');
    expect(exec(s, '=k target=c prop=fov from=40 to=60; =c fit=a')).toBe('ok r6');
  });
});

describe('a copy whose derived ids clash', () => {
  it('names the two source nodes that would get the same id', () => {
    const s = scene('+g group; +g/b box; +g/g_b box');
    expect(exec(s, '+h ^g')).toBe("err L1 cannot copy 'g': 'b' and 'g_b' would both become 'h_b'; rename one");
    expect(s.rev).toBe(1);
  });

  it('names the source node whose id is taken by an unrelated node', () => {
    expect(run('+g group; +g/b box; +h_b sphere; +h ^g')).toBe(
      "err L4 cannot copy 'g': its child 'b' would become 'h_b', which exists; rename one",
    );
  });

  it('says the same for the anims that are copied along', () => {
    expect(run('+g group; +g/b box; +k anim target=b prop=rot.y; +g_k anim target=g prop=rot.y; +h ^g')).toBe(
      "err L5 cannot copy 'g': 'k' and 'g_k' would both become 'h_k'; rename one",
    );
    expect(run('+g group; +k anim target=g prop=rot.y; +h_k box; +h ^g')).toBe(
      "err L4 cannot copy 'g': its anim 'k' would become 'h_k', which exists; rename one",
    );
  });
});

describe('fit and the far plane', () => {
  it('raises far behind the farthest corner of the content', () => {
    const s = scene('+big box size=450; +c camera fit=big');
    const far = s.nodes.get('c')?.props['far'] as number;
    // The camera sits 976.5 from the centre and the far corner lies 374.5 behind it.
    expect(far).toBeCloseTo(2 * (976.54 + 374.5), 0);
    expect(exec(s, 'view')).toBe('big 24% x=.28:.7 y=.2:.95\nbg 76%');
  });

  it('leaves far alone when the content ends before it', () => {
    const s = scene('+b box size=4; +c camera fit=b');
    expect(s.nodes.get('c')?.props['far']).toBeUndefined();
  });
});

describe('an anim on a prop that must not be 0', () => {
  it('refuses ends of opposite sign', () => {
    const s = scene('+s sphere');
    expect(exec(s, '+z anim target=s prop=scale.x from=-1 to=1')).toBe('err L1 scale.x from -1 to 1 passes through 0');
    expect(exec(s, '+z anim target=s prop=scale.y from=.5 to=-2 loop=once')).toBe('err L1 scale.y from .5 to -2 passes through 0');
    expect(exec(s, '+z anim target=s prop=scale.x from=0 to=1')).toBe('err L1 from=0: scale must not be 0');
    expect(exec(s, '+z anim target=s prop=scale.x from=-1 to=-2')).toBe('ok r2');
    expect(exec(s, '=z to=3')).toBe('err L1 scale.x from -1 to 3 passes through 0');
    expect(exec(s, '+p anim target=s prop=pos.x from=-1 to=1')).toBe('ok r3');
  });
});

describe("a path named 'none'", () => {
  it('is only the bare word that clears it', () => {
    const s = scene('+w anim prop=rot.y');
    expect(exec(s, '=w prop=none.x')).toBe("err L1 bad prop 'none.x'; use a prop name such as rot.y or r");
    expect(exec(s, '=w prop=none; get w')).toBe('+w anim\nok r2');
  });
});

describe('a non-zero number that rounds to 0 where 0 is not allowed', () => {
  it('names the smallest step', () => {
    expect(run('+b sphere r=2e-6')).toBe('err L1 r=2e-6 is below the smallest step .0001');
    expect(run('+b box scale=.00001,1,1')).toBe('err L1 scale=.00001 is below the smallest step .0001');
    expect(run('+b box scale=-.00001')).toBe('err L1 scale=-.00001 is below the smallest step .0001');
    expect(run('+b box size.y=.00004')).toBe('err L1 size.y=.00004 is below the smallest step .0001');
    expect(() => coerce(TYPES.box['size'] as PropSpec, [1, 1e-7, 1], 'size')).toThrow('size=1e-7 is below the smallest step .0001');
  });

  it('keeps the plain message for a real 0 and rounds where 0 is allowed', () => {
    expect(run('+b sphere r=0')).toBe('err L1 r must be > 0');
    expect(run('+b box scale=0,1,1')).toBe('err L1 scale must not be 0');
    expect(run('+b box pos=.00001,1,1; get b')).toBe('+b box pos=0,1,1\nok r1');
    expect(run('+b sphere r=.00005; get b')).toBe('+b sphere r=.0001\nok r1');
  });
});

describe('a placement helper on a copy whose anim came along', () => {
  it('is an error like on the original', () => {
    const s = new Scene();
    expect(exec(s, '+a box\n+b box\n+k anim target=b prop=pos.y from=5 to=6')).toBe('ok r1');
    expect(exec(s, '+h ^b on=a')).toBe("err L1 pos.y of 'h' is driven by anim 'h_k'; remove it or set from/to");
    expect(exec(s, '+h ^b bottom=0')).toBe("err L1 pos.y of 'h' is driven by anim 'h_k'; remove it or set from/to");
    expect(s.rev).toBe(1);
    // A helper that writes other components is fine.
    expect(exec(s, '+h ^b xz=3,3; get h h_k')).toBe('+h box pos=3,0,3\n+h_k anim target=h prop=pos.y from=5 to=6\nok r2');
  });
});
