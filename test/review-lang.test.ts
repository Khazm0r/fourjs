import { describe, it, expect } from 'vitest';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';

/** A scene whose anim `a` was added before its target `b`. */
function animFirst(): Scene {
  const s = new Scene();
  expect(exec(s, '+a anim; +b sphere; =a target=b prop=pos.x')).toBe('ok r1');
  return s;
}

describe('an anim stored before its target', () => {
  it('does not break batches that are checked on a copy', () => {
    const s = animFirst();
    expect(exec(s, '+c box; get c')).toBe('+c box\nok r2');
    expect(exec(s, '+d box; lst')).toBe("err L2 unknown command 'lst'; did you mean 'ls'?");
    expect(exec(s, '=b r=2; bounds b')).toBe('b min=-2,-2,-2 max=2,2,2\nok r3');
    expect(exec(s, '-a; get b')).toBe('+b sphere r=2\nok r4');
  });

  it('get replays: the target is set once it exists, and the node order is kept', () => {
    const s = animFirst();
    const g = exec(s, 'get');
    expect(g).toBe('+a anim prop=pos.x\n+b sphere\n=a target=b');
    const t = new Scene();
    expect(exec(t, g)).toBe('ok r1');
    expect(exec(t, 'get')).toBe(g);
    expect(exec(t, 'ls')).toBe(exec(s, 'ls'));
  });

  it('get replays when the target is a child of the anim', () => {
    const s = new Scene();
    exec(s, '+A anim; +A/b box; =A target=b prop=pos.x');
    const g = exec(s, 'get');
    expect(g).toBe('+A anim prop=pos.x\n+A/b box\n=A target=b');
    const t = new Scene();
    expect(exec(t, g)).toBe('ok r1');
    expect(exec(t, 'get')).toBe(g);
  });

  it('keeps the target in the + line when the target is printed first or not printed', () => {
    const s = animFirst();
    expect(exec(s, 'get a')).toBe('+a anim target=b prop=pos.x');
    expect(exec(s, 'get b a')).toBe('+b sphere\n+a anim target=b prop=pos.x');
    expect(exec(s, 'get a b')).toBe('+a anim prop=pos.x\n+b sphere\n=a target=b');
  });

  it('diff replays', () => {
    const s = new Scene();
    exec(s, '+z box');
    exec(s, '+a anim; +b sphere; =a target=b prop=pos.x; =z color=red');
    const d = exec(s, 'diff 1');
    expect(d).toBe('+a anim prop=pos.x\n+b sphere\n=a target=b\n=z color=#f00');
    const t = new Scene();
    exec(t, '+z box');
    expect(exec(t, d)).toBe('ok r2');
    expect(exec(t, 'get')).toBe(exec(s, 'get'));
  });
});

describe('get with ids', () => {
  it('prints nothing for a scene node without props', () => {
    expect(exec(new Scene(), 'get scene')).toBe('empty');
    expect(exec(new Scene(), '+a box; get scene')).toBe('empty\nok r1');
    const s = new Scene();
    exec(s, '+a box; =scene ambient=.5');
    expect(exec(s, 'get scene')).toBe('=scene ambient=.5');
    expect(exec(s, 'get scene a')).toBe('+a box\n=scene ambient=.5');
  });

  it('prints a parent before its child, otherwise in the given order', () => {
    const s = new Scene();
    exec(s, '+g group; +g/c box; +z box');
    const g = exec(s, 'get z c g');
    expect(g).toBe('+z box\n+g group\n+g/c box');
    expect(exec(new Scene(), g)).toBe('ok r1');
  });
});

describe('removing a node that the batch already removed', () => {
  it('is not an error for a descendant named on the same line', () => {
    const s = new Scene();
    exec(s, '+g group; +g/k box; +k/m box');
    expect(exec(s, '-g,k,m; ls')).toBe('empty\nok r2');
  });

  it('is not an error on a later line, also together with a query on a copy', () => {
    const s = new Scene();
    exec(s, '+g group; +g/k box; +z box');
    expect(exec(s, '-g; -k; -g; get z')).toBe('+z box\nok r2');
    expect(exec(s, '+q box; -q,q; -q; ls')).toBe('z:box\nok r3');
  });

  it('still reports ids that never existed, and removes nothing then', () => {
    const s = new Scene();
    exec(s, '+g group; +g/k box');
    expect(exec(s, '-g,k,nope')).toBe("err L1 no node 'nope'");
    expect(exec(s, '-k; +k sphere; -k; -k,zzz')).toBe("err L4 no node 'zzz'");
    expect(exec(s, 'ls')).toBe('g:group k:box@g');
  });
});

describe('an add without a type', () => {
  it('repeats the placement helpers of the previous + line', () => {
    expect(exec(new Scene(), '+a box size=2 bottom=0; +b size=4; get b')).toBe('+b box pos=0,2,0 size=4\nok r1');
    expect(exec(new Scene(), '+f box; +a box size=2 on=f; +b size=4; +c size=6; get b c')).toBe(
      '+b box pos=0,2.5,0 size=4\n+c box pos=0,3.5,0 size=6\nok r1',
    );
    expect(exec(new Scene(), '+a box xz=1,2 bottom=0; +b size=2; get b')).toBe('+b box pos=1,1,2 size=2\nok r1');
  });

  it('lets its own position or helper win', () => {
    expect(exec(new Scene(), '+a box size=2 bottom=0; +b pos.y=5; get b')).toBe('+b box pos=0,5,0 size=2\nok r1');
    expect(exec(new Scene(), '+a box size=2 bottom=0; +b bottom=3; get b')).toBe('+b box pos=0,4,0 size=2\nok r1');
    expect(exec(new Scene(), '+a box xz=1,2 bottom=0; +b pos.x=5; +c xz=7,8; get b c')).toBe(
      '+b box pos=5,.5,2\n+c box pos=7,.5,8\nok r1',
    );
  });

  it('drops the repeated xz when it gives its own on without a position', () => {
    expect(exec(new Scene(), '+a box size=2 bottom=0 xz=3,3; +b xz=5,5 size=4; +c on=a; get c')).toBe('+c box pos=3,4,3 size=4\nok r1');
  });

  it('repeats on with the position its line gave, so the copy is not centred again', () => {
    expect(exec(new Scene(), '+f box size=4 bottom=0; +a box on=f pos.x=1; +b size=.5; get b')).toBe('+b box pos=1,4.25,0 size=.5\nok r1');
    expect(exec(new Scene(), '+f box size=4 bottom=0; +a box on=f pos=1,9,1.5; +b size=.5; +c pos.z=-1; get b c')).toBe(
      '+b box pos=1,4.25,1.5 size=.5\n+c box pos=1,4.25,-1 size=.5\nok r1',
    );
    expect(exec(new Scene(), '+f box size=4 bottom=0 xz=2,2; +a box on=f; +b size=.5; get b')).toBe('+b box pos=2,4.25,2 size=.5\nok r1');
  });

  it('names the children of a copy of a copy after the new id', () => {
    expect(exec(new Scene(), '+src group; +src/k box; +a ^src pos=2; +b pos.x=1; ls; get b')).toBe(
      'src:group k:box@src a:group a_k:box@a b:group b_k:box@b\n+b group pos=1,2,2\nok r1',
    );
  });

  it('takes the helpers only from the line before it', () => {
    expect(exec(new Scene(), '+a box size=2 bottom=0; +m box size=4; +c size=6; get c')).toBe('+c box size=6\nok r1');
  });
});

describe('error reports', () => {
  it('joins the bad tokens of a line and still checks its other props', () => {
    expect(exec(new Scene(), '+a box size colour')).toBe("err L1 expected key=value, got 'size' | expected key=value, got 'colour'");
    expect(exec(new Scene(), '+a box size colr=red')).toBe(
      "err L1 expected key=value, got 'size' | unknown prop 'colr' on box; did you mean 'color'?",
    );
    const s = new Scene();
    exec(s, '+a box');
    expect(exec(s, '=a color = red')).toBe(
      "err L1 expected key=value, got 'color' | expected key=value, got '=' | expected key=value, got 'red'",
    );
    expect(exec(s, '=a sz rough=2; =a color=red')).toBe("err L1 expected key=value, got 'sz' | rough=2 out of range 0..1");
    expect(s.rev).toBe(1);
  });

  it('reports the other problems of a line that also names a node whose add failed', () => {
    expect(exec(new Scene(), '+a; +c box parent=a size=0; +d sphere r=0')).toBe(
      'err L1 expected +id type\nerr L2 size must be > 0\nerr L3 r must be > 0',
    );
    expect(exec(new Scene(), '+a box size; +c box parent=a size=0')).toBe(
      "err L1 expected key=value, got 'size'\nerr L2 size must be > 0",
    );
  });

  it('checks the ids of queries next to a line that did not parse', () => {
    expect(exec(new Scene(), '+a box size; get zzz a')).toBe("err L1 expected key=value, got 'size'\nerr L2 no node 'zzz'");
    expect(exec(new Scene(), '+a; get zzz a')).toBe("err L1 expected +id type\nerr L2 no node 'zzz'");
  });

  it('prints a problem once when several ids of a line share it', () => {
    const s = new Scene();
    exec(s, '+a box; +b box; +c sphere');
    expect(exec(s, '=a,b colr=1')).toBe("err L1 unknown prop 'colr' on box; did you mean 'color'?");
    expect(exec(s, '=a,c colr=1')).toBe(
      "err L1 a: unknown prop 'colr' on box; did you mean 'color'? | c: unknown prop 'colr' on sphere; did you mean 'color'?",
    );
  });

  it('reports __proto__ as an unknown prop', () => {
    const s = new Scene();
    exec(s, '+a box');
    expect(exec(s, '=a __proto__=5')).toBe("err L1 unknown prop '__proto__' on box");
    expect(exec(s, '+g group; +g/b box __proto__=5')).toBe("err L2 unknown prop '__proto__' on box");
    expect(s.rev).toBe(1);
  });
});

describe('bounds without ids', () => {
  it('skips planes wherever they are in the tree', () => {
    expect(exec(new Scene(), '+car box; +car/floor plane size=100; bounds; bounds car')).toBe(
      'scene min=-.5,-.5,-.5 max=.5,.5,.5\ncar min=-50,-.5,-50 max=50,.5,50\nok r1',
    );
    expect(exec(new Scene(), '+p plane; +q plane pos.x=20; bounds')).toBe('scene min=-5,0,-5 max=25,0,5\nok r1');
  });
});

describe('view', () => {
  const s = new Scene();
  exec(s, '+g group; +l light; +c camera; +h box visible=0; +m sphere; +t box size=.001 pos.x=1; +far box pos=500,0,0; +G group visible=0; +G/k box');

  it('prints unseen after hidden and before offscreen', () => {
    expect(exec(s, 'view')).toBe('m 1% x=.46:.54 y=.44:.56\nunseen t\noffscreen far\nbg 99%');
    const u = new Scene();
    exec(u, '+w box size=4,4,1 pos=0,0,3; +b sphere r=.02 pos=.5,.5,0; +t box size=.001 pos.x=4; +far box pos=500,0,0; +cam camera pos=0,0,10 target=0');
    expect(exec(u, 'view b t far')).toBe('hidden b<w\nunseen t\noffscreen far');
  });

  it('lists an invisible mesh as offscreen only when asked for by id', () => {
    expect(exec(s, 'view h')).toBe('offscreen h');
    expect(exec(s, 'view G m')).toBe('m 1% x=.46:.54 y=.44:.56\noffscreen k');
    expect(exec(s, 'view far h')).toBe('offscreen far h');
  });

  it('never answers with nothing when ids are given', () => {
    expect(exec(s, 'view g l c scene')).toBe('g nothing to see\nl nothing to see\nc nothing to see\nscene nothing to see');
    expect(exec(s, 'view g m')).toBe('m 1% x=.46:.54 y=.44:.56\ng nothing to see');
  });

  it('looks the covering node up by its own id', () => {
    const p = new Scene();
    exec(p, '+constructor box pos=0,0,-5; +b box size=3; +cam camera pos=0,0,10 target=0');
    expect(exec(p, 'view constructor')).toBe('hidden constructor<b');
  });
});

describe('a query naming a parent/id path', () => {
  it('is told to use the flat id, like an edit', () => {
    const s = new Scene();
    exec(s, '+a group; +a/b box');
    for (const cmd of ['get', 'bounds', 'view', 'at 1 bounds']) {
      expect(exec(s, `${cmd} a/b`)).toBe("err L1 no node 'a/b'; ids are flat, use 'b'");
    }
    expect(exec(new Scene(), '+a group\n+a/b box\nget a/b')).toBe("err L3 no node 'a/b'; ids are flat, use 'b'\nok r1");
    expect(exec(s, 'get x/a2')).toBe("err L1 no node 'x/a2'; did you mean 'a'?");
  });
});

describe('query ids next to an edit that fails in the scene', () => {
  it('are still checked', () => {
    expect(exec(new Scene(), '+a boxx; get zzz')).toBe("err L1 unknown type 'boxx'; did you mean 'box'?\nerr L2 no node 'zzz'");
    const s = new Scene();
    exec(s, '+old box');
    expect(exec(s, '=old colr=1; bounds old g/old odl')).toBe(
      "err L1 unknown prop 'colr' on box; did you mean 'color'?\nerr L2 no node 'g/old'; ids are flat, use 'old'\nerr L2 no node 'odl'; did you mean 'old'?",
    );
  });

  it('accept the nodes the batch adds', () => {
    const s = new Scene();
    exec(s, '+g group; +g/k box');
    expect(exec(s, '+a box; +b boxx; +h ^g; get a b h h_k')).toBe("err L2 unknown type 'boxx'; did you mean 'box'?");
    expect(s.rev).toBe(1);
  });
});

describe('a set line with several ids', () => {
  it('prints what the ids share once and names the id of the rest', () => {
    expect(exec(new Scene(), '+a box; =a,b size colr=1')).toBe(
      "err L2 expected key=value, got 'size' | a: unknown prop 'colr' on box; did you mean 'color'? | no node 'b'",
    );
    const s = new Scene();
    exec(s, '+a box; +b box; +c sphere');
    expect(exec(s, '=a,b,c rough=2 size=0')).toBe('err L1 rough=2 out of range 0..1 | a: size must be > 0 | b: size must be > 0 | c: unknown prop \'size\' on sphere');
    expect(exec(s, '=a,b sz rough=2')).toBe("err L1 expected key=value, got 'sz' | rough=2 out of range 0..1");
    expect(exec(s, '-x,y')).toBe("err L1 no node 'x' | no node 'y'");
    expect(exec(s, '=a colr=1')).toBe("err L1 unknown prop 'colr' on box; did you mean 'color'?");
  });
});

describe('a + line that fails in the scene', () => {
  it('silences the missing node on later lines, also for nodes that failed only because of it', () => {
    expect(exec(new Scene(), '+a boxx; =a color=red; +b ^a; +c box on=a; =b size=2; -a')).toBe(
      "err L1 unknown type 'boxx'; did you mean 'box'?",
    );
    expect(exec(new Scene(), '+a boxx; get a; bounds a')).toBe("err L1 unknown type 'boxx'; did you mean 'box'?");
  });

  it('leaves the other problems of those lines, and missing nodes named before it', () => {
    expect(exec(new Scene(), '-a; +a boxx; +c box parent=a size=0; -a,zz')).toBe(
      "err L1 no node 'a'\nerr L2 unknown type 'boxx'; did you mean 'box'?\nerr L3 size must be > 0\nerr L4 no node 'zz'",
    );
  });
});

describe('get keeps the insertion order', () => {
  /** A scene built by `batches`, and the scene its `get` output replays to. */
  function replayed(batches: readonly string[]): { s: Scene; t: Scene; g: string } {
    const s = new Scene();
    for (const b of batches) expect(exec(s, b)).toMatch(/^ok r\d+$/);
    const g = exec(s, 'get');
    const t = new Scene();
    expect(exec(t, g)).toBe('ok r1');
    return { s, t, g };
  }

  it('so the first camera stays the active one after a reparenting', () => {
    const { s, t, g } = replayed(['+c1 camera pos=10,0,0 target=0\n+c2 camera pos=0,0,10 target=0\n+b box size=1,1,3', '=c1 parent=c2']);
    expect(g).toBe('+c1 camera pos=10,0,0\n+c2 camera pos=0,0,10\n+b box size=1,1,3\n=c1 parent=c2');
    expect(exec(t, 'ls')).toBe('c1:camera@c2 c2:camera b:box');
    expect(exec(t, 'view')).toBe(exec(s, 'view'));
  });

  const cases: Record<string, string[]> = {
    'a chain of later parents': ['+a box; +g group; +h group', '=a parent=g; =g parent=h'],
    'a parent moved under a later node': ['+g group; +g/a box; +h group; +h/b sphere', '=g parent=h; =b parent=a'],
    'a copy with children and anims': ['+g group; +g/k box; +s anim target=k prop=rot.y to=90; +z box', '+g2 ^g pos.x=3', '=g parent=g2; =z parent=g2_k'],
    'a removed and re-added node': ['+a box; +b box; +c box', '-a; +a sphere; =b parent=a', '-c; +c group; =a parent=c'],
    'an anim before its target and its parent': ['+s anim; +x box; +y group', '=s target=x prop=pos.x; =x parent=y', '+s2 ^s target=y; -y'],
    'lights and cameras below later groups': ['+l1 light; +l2 light kind=point; +c camera; +g group', '=l1 parent=g; =c parent=l2; =l2 parent=g; =scene cam=c'],
    'a removed subtree with a re-used id': ['+g group; +g/a box; +g/b box; +t anim target=a prop=pos.y', '-g; +b box; +g group; +g/a box; =b parent=a', '=t target=g; +t2 ^t target=b'],
    'a copy of a copy reparented both ways': ['+g group; +g/k box; +k/m sphere', '+h ^g; +i ^h', '=g parent=i_k; =h parent=g'],
  };
  for (const [name, batches] of Object.entries(cases)) {
    it(`replays to the same order and nodes: ${name}`, () => {
      const { s, t, g } = replayed(batches);
      expect(exec(t, 'ls')).toBe(exec(s, 'ls'));
      expect(exec(t, 'get')).toBe(g);
    });
  }

  it('also in the nodes a diff adds, and on the copy a batch is checked on', () => {
    const s = new Scene();
    exec(s, '+z box');
    exec(s, '+c box; +g group; +s anim target=c prop=pos.x; =c parent=g; =z parent=c');
    const d = exec(s, 'diff 1');
    expect(d).toBe('+c box\n+g group\n+s anim target=c prop=pos.x\n=c parent=g\n=z parent=c');
    const t = new Scene();
    exec(t, '+z box');
    expect(exec(t, d)).toBe('ok r2');
    expect(exec(t, 'ls')).toBe(exec(s, 'ls'));
    expect(exec(s, '+n box; get n')).toBe('+n box\nok r3');
    expect(exec(s, '+m box; lst')).toBe("err L2 unknown command 'lst'; did you mean 'ls'?");
  });
});
