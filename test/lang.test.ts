import { describe, it, expect } from 'vitest';
import { Scene } from '../src/scene';
import { exec, diffNodes, dump } from '../src/lang';

function make(...batches: string[]): Scene {
  const s = new Scene();
  for (const b of batches) {
    const r = exec(s, b);
    if (r.startsWith('err')) throw new Error(r);
  }
  return s;
}

describe('edits', () => {
  it('updates copy relationships across adds, reparenting, deletes and id reuse', () => {
    const s = make('+g group; +h ^g; +g/b box; +a anim target=b prop=rot.y; +j ^g; +k ^j');
    expect(exec(s, 'get k_b k_a')).toBe('+k/k_b box\n+k_a anim target=k_b prop=rot.y');
    expect(exec(s, '=b parent=h; +m ^g; +n ^h; -h,n; +h group; +p ^h')).toBe('ok r2');
    expect(exec(s, 'ls')).toBe('g:group a:anim j:group j_b:box@j j_a:anim k:group k_b:box@k k_a:anim m:group n_a:anim h:group p:group');
  });

  it('counts copied lights and discards all the edits if a copy would exceed the limit', () => {
    const s = make('+g group; +g/a light; +g/b light; +g2 ^g; +g3 ^g2');
    const before = s.nodes;
    expect(exec(s, '+g4 ^g; +g5 ^g4; get g5')).toBe('err L2 at most 8 lights');
    expect(s.nodes).toBe(before);
    expect(exec(s, '-g2; +g4 ^g; +g5 ^g4')).toBe('ok r2');
  });

  it('copies, queries and removes a hierarchy deeper than the JavaScript call stack', () => {
    const levels = Array.from({ length: 10_000 }, (_, i) => `+n${i}/n${i + 1} group`);
    const s = make(['+n0 group', ...levels, '+n10000/leaf box'].join(';'));
    expect(exec(s, '+h ^n0; get h_leaf h')).toBe('+h group\n+h_n10000/h_leaf box\nok r2');
    expect(exec(s, 'bounds h')).toBe('h min=-.5,-.5,-.5 max=.5,.5,.5');
    expect(exec(s, '-n0,h,leaf,h_leaf; ls')).toBe('empty\nok r3');
  });

  it('adds, sets and removes with exact replies', () => {
    const s = new Scene();
    expect(exec(s, '+floor plane size=20 color=#888888')).toBe('ok r1');
    expect(exec(s, '=floor rough=.9')).toBe('ok r2');
    expect(exec(s, 'get')).toBe('+floor plane color=#888 rough=.9 size=20');
    expect(exec(s, '-floor')).toBe('ok r3');
    expect(exec(s, 'get')).toBe('empty');
  });

  it('accepts a space after the sigil', () => {
    const s = new Scene();
    expect(exec(s, '+ a box\n= a color=red\n+ b sphere')).toBe('ok r1');
    expect(exec(s, 'get')).toBe('+a box color=#f00\n+b sphere');
    expect(exec(s, '- a')).toBe('ok r2');
    expect(exec(s, 'ls')).toBe('b:sphere');
  });

  it('splits on ; and newlines, skips blanks, one revision per batch', () => {
    const s = new Scene();
    expect(exec(s, '+a box; +b sphere r=1\n\n ;; ls ')).toBe('a:box b:sphere\nok r1');
    expect(s.rev).toBe(1);
  });

  it('sets and removes several ids at once', () => {
    const s = make('+a box;+b box;+c box;+d box');
    expect(exec(s, '=a,b color=red metal=1')).toBe('ok r2');
    expect(exec(s, 'get a b c')).toBe('+a box color=#f00 metal=1\n+b box color=#f00 metal=1\n+c box');
    expect(exec(s, '-a,b')).toBe('ok r3');
    expect(exec(s, 'ls')).toBe('c:box d:box');
    expect(exec(s, '- c d')).toBe('ok r4');
    expect(exec(s, 'ls')).toBe('empty');
  });

  it('sets a single component', () => {
    const s = make('+a box', '=a pos.y=2');
    expect(exec(s, 'get')).toBe('+a box pos=0,2,0');
  });

  it('removes descendants', () => {
    const s = make('+car group;+body box parent=car;+w box parent=body;+x box');
    expect(exec(s, 'ls')).toBe('car:group body:box@car w:box@body x:box');
    expect(exec(s, '-car;ls')).toBe('x:box\nok r2');
  });

  it('returns nothing for an empty batch', () => {
    const s = new Scene();
    expect(exec(s, ' \n ; ')).toBe('');
    expect(s.rev).toBe(0);
  });
});

describe('errors', () => {
  it('only suppresses missing ids after the syntax error that explains them', () => {
    expect(exec(new Scene(), '-x; +x; -x')).toBe("err L1 no node 'x'\nerr L2 expected +id type");
    expect(exec(new Scene(), 'get x; +x; get x')).toBe("err L1 no node 'x'\nerr L2 expected +id type");
  });

  it('reports every problem with its statement number and changes nothing', () => {
    const s = make('+a box');
    let fired = 0;
    s.onChange(() => fired++);
    const r = exec(s, '+c box size=2\n\n+b bx\n=a colour=red;lst\n=a size\n=a rough=2');
    expect(r).toBe(
      [
        "err L2 unknown type 'bx'; did you mean 'box'?",
        "err L3 unknown prop 'colour' on box; did you mean 'color'?",
        "err L4 unknown command 'lst'; did you mean 'ls'?",
        "err L5 expected key=value, got 'size'",
        'err L6 rough=2 out of range 0..1',
      ].join('\n'),
    );
    expect(s.rev).toBe(1);
    expect(fired).toBe(0);
    expect(exec(s, 'ls')).toBe('a:box');
  });

  it('maps errors of multi-id statements to their line', () => {
    const s = make('+aa box');
    expect(exec(s, '+b box\n=aa,zzzzz color=red\n-qqqqq,aa')).toBe("err L2 no node 'zzzzz'\nerr L3 no node 'qqqqq'");
    expect(s.rev).toBe(1);
  });

  it('scene errors alone', () => {
    const s = make('+car group;+body box parent=car');
    expect(exec(s, '+car box')).toBe("err L1 'car' already exists");
    expect(exec(s, '=car parent=body')).toBe('err L1 parent would create a cycle');
    expect(exec(s, '=scene cam=body')).toBe("err L1 cam must reference a camera, 'body' is a box");
    expect(exec(s, '-scene')).toBe("err L1 cannot remove 'scene'");
    expect(exec(s, '+s sphere r=abc')).toBe("err L1 bad number 'abc' for r");
    expect(exec(s, '+s box size=0')).toBe('err L1 size must be > 0');
    expect(exec(s, '+s box color=redd')).toBe("err L1 color 'redd' not recognized; did you mean 'red'?");
    expect(s.rev).toBe(1);
  });

  it('parse errors', () => {
    const s = new Scene();
    expect(exec(s, '+a box size')).toBe("err L1 expected key=value, got 'size'");
    expect(exec(s, '+a')).toBe('err L1 expected +id type');
    expect(exec(s, '+')).toBe('err L1 expected +id type');
    expect(exec(s, '=')).toBe('err L1 expected =id key=value');
    expect(exec(s, '=a')).toBe("err L1 expected key=value after 'a'");
    expect(exec(s, '-')).toBe('err L1 expected -id');
    expect(exec(s, 'ls x')).toBe('err L1 ls takes no arguments');
    expect(exec(s, 'frobnicate')).toBe("err L1 unknown command 'frobnicate'");
    expect(s.rev).toBe(0);
  });

  it('does not report follow-up errors for a node whose add line did not parse', () => {
    const s = new Scene();
    expect(exec(s, '+a box size; =a color=red; get a')).toBe("err L1 expected key=value, got 'size'");
    expect(s.rev).toBe(0);
  });

  it('a failing query line fails only itself: the edits of the batch still apply', () => {
    const s = make('+wheel2 box');
    expect(exec(s, '+b box\nget wheel3')).toBe("err L2 no node 'wheel3'; did you mean 'wheel2'?\nok r2");
    expect(exec(s, '+c box;bounds c nope77;diff 99;ls')).toBe(
      "err L2 no node 'nope77'\nerr L3 no revision 99\nwheel2:box b:box c:box\nok r3",
    );
    expect(exec(s, 'get nope; rev')).toBe("err L1 no node 'nope'\nr3");
    expect(exec(s, 'pick 2,2; =c color=red')).toBe('err L1 expected pick u,v with both in 0..1\nok r4');
  });

  it('a failing edit still discards the whole batch', () => {
    const s = make('+wheel2 box');
    let fired = 0;
    s.onChange(() => fired++);
    expect(exec(s, '+b box;=b rough=2;get b')).toBe('err L2 rough=2 out of range 0..1');
    expect(exec(s, '=wheel2 rough=2;pick 9,9')).toBe('err L1 rough=2 out of range 0..1\nerr L2 expected pick u,v with both in 0..1');
    expect(exec(s, '+b box;lst')).toBe("err L2 unknown command 'lst'; did you mean 'ls'?");
    expect(s.rev).toBe(1);
    expect(fired).toBe(0);
  });
});

describe('queries', () => {
  it('ls, rev, empty scene', () => {
    const s = new Scene();
    expect(exec(s, 'ls;rev;get')).toBe('empty\nr0\nempty');
    expect(s.rev).toBe(0);
  });

  it('queries see the scene after the edits of their batch, output before ok', () => {
    const s = new Scene();
    expect(exec(s, 'ls\n+a box\nget a\nrev')).toBe('a:box\n+a box\nr1\nok r1');
  });

  it('get prints nodes in insertion order and scene last', () => {
    const s = make('+w box;+g group;+l light kind=point', '=w parent=g;=scene bg=black ambient=.5');
    expect(exec(s, 'get')).toBe('+w box\n+g group\n+l light kind=point\n=w parent=g\n=scene bg=#000 ambient=.5');
  });

  it('get with ids keeps the given order', () => {
    const s = make('+a box;+b sphere r=2');
    expect(exec(s, 'get b a')).toBe('+b sphere r=2\n+a box');
    expect(exec(s, 'get scene')).toBe('empty');
    exec(s, '=scene bg=#102030');
    expect(exec(s, 'get scene a')).toBe('+a box\n=scene bg=#102030');
  });

  it('get output replays into the same scene', () => {
    const s = make(
      '+floor plane size=20,30 color=#888 rough=.9',
      '+wheel cylinder r=.3 h=.2 rot=0,0,90 parent=car;+car group pos=0,.5,0'.split(';').reverse().join(';'),
      '+body box parent=car size=2,.5,1 color=orange metal=.25 visible=0',
      '+sun light dir=-1,-1,0 intensity=2;+lamp light kind=point pos=0,3,0 color=yellow',
      '+cam camera pos=5,5,5 fov=60;=scene cam=cam bg=#000 ambient=.1',
    );
    const text = exec(s, 'get');
    expect(text.split('\n')).toHaveLength(8);
    const copy = new Scene();
    expect(exec(copy, text)).toBe('ok r1');
    expect(exec(copy, 'get')).toBe(text);
    expect(dump(copy.nodes)).toEqual(text.split('\n'));
  });

  it('bounds always prints three components', () => {
    const s = make('+a box;+b box pos=1,2,3 size=2;+g group;+c sphere parent=g pos=0,5,0');
    expect(exec(s, 'bounds a')).toBe('a min=-.5,-.5,-.5 max=.5,.5,.5');
    expect(exec(s, 'bounds b a')).toBe('b min=0,1,2 max=2,3,4\na min=-.5,-.5,-.5 max=.5,.5,.5');
    expect(exec(s, 'bounds g')).toBe('g min=-.5,4.5,-.5 max=.5,5.5,.5');
    expect(exec(s, 'bounds')).toBe('scene min=-.5,-.5,-.5 max=2,5.5,4');
    expect(exec(s, '+e group;bounds e')).toBe('e empty\nok r2');
    expect(exec(new Scene(), 'bounds')).toBe('scene empty');
  });

  it('help', () => {
    const s = new Scene();
    const text = exec(s, 'help');
    expect(text.split('\n').length).toBeLessThan(15);
    for (const word of ['box', 'sphere', 'cylinder', 'plane', 'group', 'light', 'camera', 'scene', '+id', '=id', '-id', 'ls', 'get', 'bounds', 'diff', 'undo', '#rgb']) {
      expect(text).toContain(word);
    }
    expect(exec(s, 'help box')).toBe('box size=1 | centred on pos');
    expect(exec(s, 'help light')).toContain(' kind=sun|point ');
    expect(exec(s, 'help scene')).toBe('scene bg=#1a1d23 ambient=.25 cam=none | set only');
    expect(exec(s, 'help bx')).toBe("err L1 unknown type 'bx'; did you mean 'box'?");
  });
});

describe('diff', () => {
  function replayed(s: Scene, rev: number): string {
    const old = new Scene();
    const start = dump(s.at(rev)!);
    if (start.length > 0) expect(exec(old, start.join('\n'))).toMatch(/^ok r/);
    const lines = diffNodes(s.at(rev)!, s.nodes);
    if (lines.length > 0) expect(exec(old, lines.join('\n'))).toMatch(/^ok r/);
    return exec(old, 'get');
  }

  it('prints removals, additions, then changed keys', () => {
    const s = make('+a box color=red;+b sphere;+c box pos=1,0,0', '-b;+d plane;=a color=#ccc rough=1;=scene ambient=1');
    const expected = '-b\n+d plane\n=a color=#ccc rough=1\n=scene ambient=1';
    expect(exec(s, 'diff 1')).toBe(expected);
    expect(exec(s, 'diff r1')).toBe(expected);
    expect(exec(s, 'diff 2')).toBe('same');
    expect(exec(s, 'diff 0')).toBe('+a box rough=1\n+c box pos=1,0,0\n+d plane\n=scene ambient=1');
    expect(exec(s, 'diff 99')).toBe('err L1 no revision 99');
    expect(exec(s, 'diff')).toBe('err L1 expected diff <rev>');
    expect(replayed(s, 1)).toBe(exec(s, 'get'));
  });

  it('diff against the pre-batch revision inside an edit batch', () => {
    const s = make('+a box');
    expect(exec(s, '=a metal=1;diff 1')).toBe('=a metal=1\nok r2');
  });

  it('replays across removed subtrees, reparenting and retyping', () => {
    const s = make(
      '+car group;+body box parent=car;+w box parent=body;+keep sphere parent=car;+g group;+h group parent=g;+cam camera;=scene cam=cam',
      '=keep parent=none;-car;=h parent=none;=g parent=h;-cam;+cam light;+eye camera fov=70;=scene cam=eye;+body sphere r=2',
    );
    const lines = exec(s, 'diff 1').split('\n');
    expect(lines.filter((l) => l.startsWith('-'))).toEqual(['-car', '-cam']);
    expect(lines[0]).toBe('=keep parent=none');
    expect(lines).toContain('+cam light');
    expect(replayed(s, 1)).toBe(exec(s, 'get'));
    expect(replayed(s, 0)).toBe(exec(s, 'get'));
  });

  it('keeps the active camera and reattaches references after a same-type replacement', () => {
    const s = make(
      '+front camera pos=0,0,10; +side camera pos=10,0,0; +b box',
      '-front; +front camera pos=0,0,10',
    );
    expect(exec(s, 'diff 1')).toBe('-front\n+front camera pos=0,0,10');
    expect(replayed(s, 1)).toBe(exec(s, 'get'));
    const t = make(
      '+a anim; +c camera; +b box; =b parent=c; =a target=b prop=rot.y; =scene cam=c',
      '=b parent=none; -c; +c camera; =b parent=c; =scene cam=c',
    );
    expect(replayed(t, 1)).toBe(exec(t, 'get'));
    exec(t, 'undo');
    expect(replayed(t, 2)).toBe(exec(t, 'get'));
  });

  it('diffNodes of identical states is empty', () => {
    const s = make('+a box');
    expect(diffNodes(s.nodes, s.nodes)).toEqual([]);
    expect(dump(new Scene().nodes)).toEqual([]);
  });
});

describe('history', () => {
  it('undo and redo', () => {
    const s = make('+a box', '+b box', '+c box');
    expect(exec(s, 'undo')).toBe('ok r2');
    expect(exec(s, 'undo 2')).toBe('ok r0');
    expect(exec(s, 'undo')).toBe('err L1 nothing to undo');
    expect(exec(s, 'redo 3')).toBe('ok r3');
    expect(exec(s, 'redo')).toBe('err L1 nothing to redo');
    expect(exec(s, 'undo')).toBe('ok r2');
    expect(exec(s, '+d box')).toBe('ok r4');
    expect(exec(s, 'ls')).toBe('a:box b:box d:box');
  });

  it('must be the only line', () => {
    const s = make('+a box');
    expect(exec(s, '+b box\nundo')).toBe('err L2 undo must be the only line');
    expect(exec(s, 'redo;ls')).toBe('err L1 redo must be the only line');
    expect(exec(s, 'undo x')).toBe("err L1 bad number 'x' for undo");
    expect(s.rev).toBe(1);
    expect(exec(s, 'ls')).toBe('a:box');
  });
});

describe('short forms', () => {
  it('parent/id makes a child and get prints it that way', () => {
    const s = new Scene();
    expect(exec(s, '+car group; +car/body box size=2,.5,1; get body; ls')).toBe(
      '+car/body box size=2,.5,1\ncar:group body:box@car\nok r1',
    );
  });

  it('^src copies type and props, then applies overrides', () => {
    const s = new Scene();
    exec(s, '+a box pos=1,2,3 size=.1 color=brown');
    expect(exec(s, '+b ^a pos.x=5 color=#ccc; get b')).toBe('+b box pos=5,2,3 size=.1\nok r2');
  });

  it('an add without a type copies the previous add of the batch', () => {
    const s = new Scene();
    const r = exec(s, '+g group; +g/w1 cylinder pos=-.7,.25,.5 r=.25; +w2 pos.x=.7; +w3 pos.z=-.5; get w2 w3');
    expect(r).toBe('+g/w2 cylinder pos=.7,.25,.5 r=.25\n+g/w3 cylinder pos=.7,.25,-.5 r=.25\nok r1');
  });

  it('reports misuse', () => {
    const s = new Scene();
    expect(exec(s, '+a pos=1')).toBe('err L1 expected +id type');
    expect(exec(s, '+a ^nope')).toBe("err L1 no node 'nope'");
    expect(exec(s, '+a ^scene')).toBe("err L1 cannot copy 'scene'");
    expect(exec(s, '+a ^')).toBe('err L1 expected ^id');
    expect(exec(s, '+nope/a box')).toBe("err L1 no node 'nope'");
    expect(s.rev).toBe(0);
  });

  it('get output with paths replays into the same scene', () => {
    const s = new Scene();
    exec(s, '+g group pos=1,0,0; +g/a box; +a/b sphere r=1');
    const t = new Scene();
    exec(t, exec(s, 'get'));
    expect(exec(t, 'get')).toBe(exec(s, 'get'));
  });
});
