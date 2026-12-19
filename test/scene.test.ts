import { describe, it, expect } from 'vitest';
import { Scene } from '../src/scene';
import type { ApplyResult, Op, OpError } from '../src/types';

function errorsOf(r: ApplyResult): OpError[] {
  if (r.ok) throw new Error('expected failure');
  return r.errors;
}

function revOf(r: ApplyResult): number {
  if (!r.ok) throw new Error('expected ok, got ' + r.errors.map((e) => e.msg).join(' | '));
  return r.rev;
}

function props(s: Scene, id: string): Record<string, unknown> {
  const n = s.nodes.get(id);
  if (!n) throw new Error('missing ' + id);
  return n.props;
}

describe('Scene basics', () => {
  it('starts with only the scene node at r0', () => {
    const s = new Scene();
    expect(s.rev).toBe(0);
    expect([...s.nodes.keys()]).toEqual(['scene']);
    expect(s.nodes.get('scene')).toEqual({ id: 'scene', type: 'scene', props: {} });
  });

  it('empty batch is ok and creates no revision', () => {
    const s = new Scene();
    let calls = 0;
    s.onChange(() => calls++);
    expect(s.apply([])).toEqual({ ok: true, rev: 0 });
    expect(s.rev).toBe(0);
    expect(calls).toBe(0);
    expect(errorsOf(s.undo())[0]?.msg).toBe('nothing to undo');
  });

  it('one batch makes one revision and keeps insertion order', () => {
    const s = new Scene();
    const r = s.apply([
      { op: 'add', id: 'floor', type: 'plane' },
      { op: 'add', id: 'car', type: 'group' },
      { op: 'add', id: 'body', type: 'box', props: { parent: 'car', pos: '0,1,0' } },
    ]);
    expect(revOf(r)).toBe(1);
    expect([...s.nodes.keys()]).toEqual(['scene', 'floor', 'car', 'body']);
    expect(props(s, 'body')).toEqual({ parent: 'car', pos: [0, 1, 0] });
  });
});

describe('add', () => {
  it('rejects bad ids, duplicates, unknown types and scene', () => {
    const s = new Scene();
    s.apply([{ op: 'add', id: 'car', type: 'group' }]);
    const errs = errorsOf(
      s.apply([
        { op: 'add', id: '1x', type: 'box' },
        { op: 'add', id: 'car', type: 'box' },
        { op: 'add', id: 'a', type: 'bx' },
        { op: 'add', id: 'b', type: 'scene' },
        { op: 'add', id: 'scene', type: 'box' },
        { op: 'add', id: 'ok-1_x', type: 'box' },
      ]),
    );
    expect(errs.map((e) => e.index)).toEqual([0, 1, 2, 3, 4]);
    expect(errs[0]?.msg).toBe("bad id '1x'");
    expect(errs[1]?.msg).toBe("'car' already exists");
    expect(errs[2]?.msg).toBe("unknown type 'bx'; did you mean 'box'?");
    expect(errs[3]?.msg).toContain('scene');
    expect(errs[4]?.msg).toBe("'scene' already exists");
    expect(s.nodes.has('ok-1_x')).toBe(false);
  });

  it('a node added earlier in the batch is visible to later ops', () => {
    const s = new Scene();
    const r = s.apply([
      { op: 'add', id: 'g', type: 'group' },
      { op: 'add', id: 'b', type: 'box', props: { parent: 'g' } },
      { op: 'set', id: 'g', props: { 'pos.x': 3 } },
    ]);
    expect(r.ok).toBe(true);
    expect(props(s, 'g')).toEqual({ pos: [3, 0, 0] });
  });

  it('rejects itself as parent', () => {
    const s = new Scene();
    const errs = errorsOf(s.apply([{ op: 'add', id: 'a', type: 'box', props: { parent: 'a' } }]));
    expect(errs).toEqual([{ index: 0, msg: 'parent would create a cycle' }]);
  });
});

describe('atomicity and error reporting', () => {
  it('changes nothing when any op fails and reports every failing op', () => {
    const s = new Scene();
    s.apply([{ op: 'add', id: 'wheel2', type: 'cylinder' }]);
    const before = s.nodes;
    let calls = 0;
    s.onChange(() => calls++);
    const ops: Op[] = [
      { op: 'add', id: 'a', type: 'box' },
      { op: 'set', id: 'wheel3', props: { r: 1 } },
      { op: 'set', id: 'a', props: { colour: 'red' } },
      { op: 'set', id: 'a', props: { rough: 2 } },
      { op: 'set', id: 'a', props: { size: 0 } },
      { op: 'set', id: 'wheel2', props: { r: 'abc' } },
      { op: 'set', id: 'a', props: {} },
      { op: 'del', id: 'scene' },
      { op: 'del', id: 'nope' },
      { op: 'set', id: 'a', props: { color: 'redd' } },
    ];
    const errs = errorsOf(s.apply(ops));
    expect(errs.map((e) => e.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(errs[0]?.msg).toBe("no node 'wheel3'; did you mean 'wheel2'?");
    expect(errs[1]?.msg).toBe("unknown prop 'colour' on box; did you mean 'color'?");
    expect(errs[2]?.msg).toBe('rough=2 out of range 0..1');
    expect(errs[3]?.msg).toBe('size must be > 0');
    expect(errs[4]?.msg).toBe("bad number 'abc' for r");
    expect(errs[5]?.msg).toBe('nothing to set');
    expect(errs[6]?.msg).toBe("cannot remove 'scene'");
    expect(errs[7]?.msg).toMatch(/^no node 'nope'/);
    expect(errs[8]?.msg).toBe("color 'redd' not recognized; did you mean 'red'?");
    expect(s.nodes).toBe(before);
    expect(s.rev).toBe(1);
    expect(s.nodes.has('a')).toBe(false);
    expect(calls).toBe(0);
  });

  it('a failed add with a valid head still exists for later ops, one error per op', () => {
    const s = new Scene();
    const errs = errorsOf(
      s.apply([
        { op: 'add', id: 'a', type: 'box', props: { colour: 'red', rough: 2 } },
        { op: 'set', id: 'a', props: { metal: 1 } },
      ]),
    );
    expect(errs).toHaveLength(1);
    expect(errs[0]?.index).toBe(0);
    expect(s.nodes.has('a')).toBe(false);
  });
});

describe('set', () => {
  it('strips values equal to the default', () => {
    const s = new Scene();
    s.apply([{ op: 'add', id: 'b', type: 'box', props: { color: '#ccc', size: 1, metal: 0, pos: '0,0,0' } }]);
    expect(props(s, 'b')).toEqual({});
    s.apply([{ op: 'set', id: 'b', props: { rough: 0.2, size: 2, color: 'red' } }]);
    expect(props(s, 'b')).toEqual({ rough: 0.2, size: [2, 2, 2], color: '#f00' });
    s.apply([{ op: 'set', id: 'b', props: { rough: '.5', size: '1,1,1', color: '#cccccc', visible: 'on' } }]);
    expect(props(s, 'b')).toEqual({});
  });

  it('sets single components from the current or default value', () => {
    const s = new Scene();
    s.apply([
      { op: 'add', id: 'b', type: 'box' },
      { op: 'add', id: 'p', type: 'plane' },
      { op: 'add', id: 'c', type: 'camera' },
    ]);
    revOf(s.apply([{ op: 'set', id: 'b', props: { 'pos.y': '2', 'scale.z': 3 } }]));
    expect(props(s, 'b')).toEqual({ pos: [0, 2, 0], scale: [1, 1, 3] });
    revOf(s.apply([{ op: 'set', id: 'b', props: { 'pos.x': 1, 'pos.z': -1 } }]));
    expect(props(s, 'b')['pos']).toEqual([1, 2, -1]);
    revOf(s.apply([{ op: 'set', id: 'p', props: { 'size.y': 4 } }]));
    expect(props(s, 'p')).toEqual({ size: [10, 4] });
    revOf(s.apply([{ op: 'set', id: 'c', props: { 'pos.y': 9 } }]));
    expect(props(s, 'c')).toEqual({ pos: [4, 9, 6] });
    // back to the default removes the prop
    revOf(s.apply([{ op: 'set', id: 'b', props: { 'scale.z': 1 } }]));
    expect(props(s, 'b')).toEqual({ pos: [1, 2, -1] });
  });

  it('rejects bad component paths', () => {
    const s = new Scene();
    s.apply([
      { op: 'add', id: 'b', type: 'box' },
      { op: 'add', id: 'p', type: 'plane' },
    ]);
    const errs = errorsOf(
      s.apply([
        { op: 'set', id: 'b', props: { 'pos.w': 1 } },
        { op: 'set', id: 'p', props: { 'size.z': 1 } },
        { op: 'set', id: 'b', props: { 'rough.x': 1 } },
        { op: 'set', id: 'b', props: { 'pso.x': 1 } },
        { op: 'set', id: 'b', props: { 'pos.x': 'abc' } },
        { op: 'set', id: 'b', props: { 'size.x': 0 } },
      ]),
    );
    expect(errs.map((e) => e.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(errs[3]?.msg).toBe("unknown prop 'pso' on box; did you mean 'pos'?");
    expect(errs[4]?.msg).toBe("bad number 'abc' for pos.x");
    expect(errs[5]?.msg).toBe('size must be > 0');
  });

  it('validates refs and clears them with none', () => {
    const s = new Scene();
    s.apply([
      { op: 'add', id: 'body', type: 'box' },
      { op: 'add', id: 'cam1', type: 'camera' },
    ]);
    const errs = errorsOf(
      s.apply([
        { op: 'set', id: 'scene', props: { cam: 'body' } },
        { op: 'set', id: 'scene', props: { cam: 'cam2' } },
        { op: 'set', id: 'body', props: { parent: 'scene' } },
      ]),
    );
    expect(errs[0]).toEqual({ index: 0, msg: "cam must reference a camera, 'body' is a box" });
    expect(errs[1]).toEqual({ index: 1, msg: "no node 'cam2'; did you mean 'cam1'?" });
    expect(errs[2]?.index).toBe(2);
    revOf(s.apply([{ op: 'set', id: 'scene', props: { cam: 'cam1' } }]));
    expect(props(s, 'scene')).toEqual({ cam: 'cam1' });
    revOf(s.apply([{ op: 'set', id: 'scene', props: { cam: 'none' } }]));
    expect(props(s, 'scene')).toEqual({});
  });

  it('rejects parent cycles', () => {
    const s = new Scene();
    s.apply([
      { op: 'add', id: 'a', type: 'group' },
      { op: 'add', id: 'b', type: 'group', props: { parent: 'a' } },
      { op: 'add', id: 'c', type: 'box', props: { parent: 'b' } },
    ]);
    const errs = errorsOf(
      s.apply([
        { op: 'set', id: 'a', props: { parent: 'a' } },
        { op: 'set', id: 'a', props: { parent: 'c' } },
        { op: 'set', id: 'a', props: { parent: 'b' } },
      ]),
    );
    expect(errs).toEqual([0, 1, 2].map((index) => ({ index, msg: 'parent would create a cycle' })));
    // reparenting sideways is fine, and frees the old chain
    revOf(
      s.apply([
        { op: 'set', id: 'b', props: { parent: 'none' } },
        { op: 'set', id: 'a', props: { parent: 'c' } },
      ]),
    );
    expect(props(s, 'a')).toEqual({ parent: 'c' });
    expect(props(s, 'b')).toEqual({});
  });
});

describe('del', () => {
  it('removes descendants and clears refs to removed nodes', () => {
    const s = new Scene();
    s.apply([
      { op: 'add', id: 'rig', type: 'group' },
      { op: 'add', id: 'arm', type: 'group', props: { parent: 'rig' } },
      { op: 'add', id: 'cam', type: 'camera', props: { parent: 'arm' } },
      { op: 'add', id: 'other', type: 'box' },
      { op: 'set', id: 'scene', props: { cam: 'cam', ambient: 0.5 } },
    ]);
    const other = s.nodes.get('other');
    revOf(s.apply([{ op: 'del', id: 'rig' }]));
    expect([...s.nodes.keys()]).toEqual(['scene', 'other']);
    expect(props(s, 'scene')).toEqual({ ambient: 0.5 });
    expect(s.nodes.get('other')).toBe(other);
  });

  it('deleting a camera clears scene.cam, and a later op in the batch sees the removal', () => {
    const s = new Scene();
    s.apply([
      { op: 'add', id: 'cam', type: 'camera' },
      { op: 'set', id: 'scene', props: { cam: 'cam' } },
    ]);
    const errs = errorsOf(
      s.apply([
        { op: 'del', id: 'cam' },
        { op: 'set', id: 'cam', props: { fov: 40 } },
      ]),
    );
    expect(errs).toEqual([{ index: 1, msg: "no node 'cam'" }]);
    expect(props(s, 'scene')).toEqual({ cam: 'cam' });
    // Removing it a second time in the same batch is not an error.
    revOf(
      s.apply([
        { op: 'del', id: 'cam' },
        { op: 'del', id: 'cam' },
        { op: 'add', id: 'cam', type: 'box' },
      ]),
    );
    expect(props(s, 'scene')).toEqual({});
    expect(s.nodes.get('cam')?.type).toBe('box');
  });
});

describe('history', () => {
  it('undo and redo restore revision numbers; an edit after undo gets a fresh one', () => {
    const s = new Scene();
    expect(revOf(s.apply([{ op: 'add', id: 'a', type: 'box' }]))).toBe(1);
    expect(revOf(s.apply([{ op: 'add', id: 'b', type: 'box' }]))).toBe(2);
    expect(revOf(s.apply([{ op: 'add', id: 'c', type: 'box' }]))).toBe(3);
    expect(s.undo()).toEqual({ ok: true, rev: 2 });
    expect(s.rev).toBe(2);
    expect([...s.nodes.keys()]).toEqual(['scene', 'a', 'b']);
    expect(s.undo(2)).toEqual({ ok: true, rev: 0 });
    expect([...s.nodes.keys()]).toEqual(['scene']);
    expect(s.undo()).toEqual({ ok: false, errors: [{ index: 0, msg: 'nothing to undo' }] });
    expect(s.redo(2)).toEqual({ ok: true, rev: 2 });
    // A count beyond the history moves as far as it goes.
    expect(s.redo(2)).toEqual({ ok: true, rev: 3 });
    expect(s.redo()).toEqual({ ok: false, errors: [{ index: 0, msg: 'nothing to redo' }] });
    expect(s.rev).toBe(3);
    expect(s.undo(4)).toEqual({ ok: true, rev: 0 });
    expect(s.undo(4)).toEqual({ ok: false, errors: [{ index: 0, msg: 'nothing to undo' }] });
    expect(s.redo(3)).toEqual({ ok: true, rev: 3 });

    s.undo(2);
    expect(s.rev).toBe(1);
    expect(revOf(s.apply([{ op: 'add', id: 'd', type: 'sphere' }]))).toBe(4);
    expect(s.redo()).toEqual({ ok: false, errors: [{ index: 0, msg: 'nothing to redo' }] });
    expect(s.at(2)).toBeUndefined();
    expect(s.at(3)).toBeUndefined();
    expect(s.undo()).toEqual({ ok: true, rev: 1 });
  });

  it('a failed batch keeps the redo history', () => {
    const s = new Scene();
    s.apply([{ op: 'add', id: 'a', type: 'box' }]);
    s.undo();
    expect(s.apply([{ op: 'del', id: 'zzz' }]).ok).toBe(false);
    expect(s.redo()).toEqual({ ok: true, rev: 1 });
  });

  it('at returns kept revisions, including redoable ones', () => {
    const s = new Scene();
    s.apply([{ op: 'add', id: 'a', type: 'box' }]);
    s.apply([{ op: 'add', id: 'b', type: 'box' }]);
    s.undo();
    expect([...(s.at(0)?.keys() ?? [])]).toEqual(['scene']);
    expect(s.at(1)).toBe(s.nodes);
    expect([...(s.at(2)?.keys() ?? [])]).toEqual(['scene', 'a', 'b']);
    expect(s.at(99)).toBeUndefined();
  });

  it('keeps at most 256 revisions', () => {
    const s = new Scene();
    s.apply([{ op: 'add', id: 'a', type: 'box' }]);
    for (let i = 2; i <= 300; i++) s.apply([{ op: 'set', id: 'a', props: { 'pos.x': i } }]);
    expect(s.rev).toBe(300);
    expect(s.at(44)).toBeUndefined();
    expect(s.at(45)).toBeDefined();
    expect(s.undo(255)).toEqual({ ok: true, rev: 45 });
    expect(s.undo().ok).toBe(false);
  });
});

describe('listeners and immutability', () => {
  it('notifies after apply, undo and redo, and unsubscribes', () => {
    const s = new Scene();
    const seen: number[] = [];
    const off = s.onChange(() => seen.push(s.rev));
    s.apply([{ op: 'add', id: 'a', type: 'box' }]);
    s.apply([{ op: 'add', id: 'a', type: 'box' }]); // fails
    s.undo();
    s.redo();
    s.redo(); // fails
    expect(seen).toEqual([1, 0, 1]);
    off();
    s.apply([{ op: 'add', id: 'b', type: 'box' }]);
    expect(seen).toEqual([1, 0, 1]);
  });

  it('earlier revisions are untouched and unchanged nodes are shared', () => {
    const s = new Scene();
    s.apply([
      { op: 'add', id: 'a', type: 'box', props: { pos: '1,2,3' } },
      { op: 'add', id: 'b', type: 'box' },
    ]);
    const r1 = s.nodes;
    const a1 = r1.get('a');
    const b1 = r1.get('b');
    s.apply([{ op: 'set', id: 'a', props: { 'pos.x': 9, color: 'red' } }]);
    expect(s.nodes).not.toBe(r1);
    expect(s.at(1)).toBe(r1);
    expect(r1.get('a')).toBe(a1);
    expect(a1?.props).toEqual({ pos: [1, 2, 3] });
    expect(s.nodes.get('a')).not.toBe(a1);
    expect(s.nodes.get('a')?.props).toEqual({ pos: [9, 2, 3], color: '#f00' });
    expect(s.nodes.get('b')).toBe(b1);
    expect(s.nodes.get('scene')).toBe(r1.get('scene'));
    s.apply([{ op: 'del', id: 'a' }]);
    expect(r1.has('a')).toBe(true);
    expect(Object.isFrozen(a1)).toBe(true);
    expect(Object.isFrozen(a1?.props)).toBe(true);
  });
});

describe('several bad props in one op', () => {
  it('reports all of them in one message', () => {
    const s = new Scene();
    s.apply([{ op: 'add', id: 'ball', type: 'sphere' }]);
    const r = s.apply([{ op: 'set', id: 'ball', props: { colour: 'red', rough: '3' } }]);
    expect(r).toEqual({
      ok: false,
      errors: [{ index: 0, msg: "unknown prop 'colour' on sphere; did you mean 'color'? | rough=3 out of range 0..1" }],
    });
  });
});
