import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearSceneCache, compactScene, dump, exec, Scene, type ExecOptions, type SceneNode } from '../src';

const source = '+item box pos=1,2,3; +row box *128 x2';

function open(input = source, options?: ExecOptions) {
  const scene = new Scene();
  expect(exec(scene, input, options)).toBe('ok r1');
  return scene;
}

// Parsing allocates a new node. A replay can reuse the frozen object.
function item(scene: Scene) {
  const node = scene.nodes.get('item');
  if (!node) throw new Error('missing item');
  return node;
}

afterEach(() => {
  clearSceneCache();
  vi.restoreAllMocks();
});

describe('initial scene replay', () => {
  it('does not seed a new scene from a modified revision-zero map', () => {
    const s = new Scene();
    (s.nodes as Map<string, SceneNode>).set('local', { id: 'local', type: 'box', props: {} });
    expect(exec(s, source)).toBe('ok r1');
    expect(s.nodes.has('local')).toBe(true);
    expect(open().nodes.has('local')).toBe(false);
  });
  it('detaches the cached map from the original and every replay, including generated nodes', () => {
    const first = open();
    const expected = dump(first.nodes);
    const node = item(first);
    expect(Object.isFrozen(node)).toBe(true);
    expect(Object.isFrozen(node.props)).toBe(true);
    expect(Object.isFrozen(node.props['pos'])).toBe(true);
    // A JS caller can still modify the Map behind the ReadonlyMap type.
    (first.nodes as Map<string, SceneNode>).delete('item');
    const second = open();
    expect(item(second)).toBe(node);
    expect(dump(second.nodes)).toEqual(expected);
    (second.nodes as Map<string, SceneNode>).delete('row_1');
    const third = open();
    expect(third.nodes).not.toBe(second.nodes);
    expect(dump(third.nodes)).toEqual(expected);
    expect(first.nodes.has('row_1')).toBe(true);
  });

  it('keeps edits, undo, redo and notifications local to each scene', () => {
    const first = open();
    const second = new Scene();
    const revisions: number[] = [];
    second.onChange(() => revisions.push(second.rev));
    expect(exec(second, source)).toBe('ok r1');
    const snapshot = second.nodes;
    expect(exec(first, '-item')).toBe('ok r2');
    expect(exec(second, '=item x7')).toBe('ok r2');
    expect(first.nodes.has('item')).toBe(false);
    expect(item(second).props['pos']).toEqual([7, 2, 3]);
    expect(exec(second, 'undo 2')).toBe('ok r0');
    expect([...second.nodes.keys()]).toEqual(['scene']);
    expect(exec(second, 'redo')).toBe('ok r1');
    expect(second.nodes).toBe(snapshot);
    expect(item(second)).toBe(item(open()));
    expect(revisions).toEqual([1, 2, 0, 1]);
    expect(first.rev).toBe(2);
  });

  it.each([false, true])('isolates nested listener edits and reports the outer revision (warm=%s)', warm => {
    if (warm) open();
    const scene = new Scene();
    const replies: string[] = [];
    scene.onChange(() => {
      if (scene.rev === 1) replies.push(exec(scene, '=item y8'));
    });
    expect(exec(scene, source)).toBe('ok r1');
    expect(replies).toEqual(['ok r2']);
    expect(item(scene).props['pos']).toEqual([1, 8, 3]);
    expect(item(open()).props['pos']).toEqual([1, 2, 3]);
  });

  it('allocates a fresh revision after undo to zero and discards the old redo branch', () => {
    const scene = open();
    const node = item(scene);
    expect(exec(scene, 'undo')).toBe('ok r0');
    expect(exec(scene, source)).toBe('ok r2');
    expect(item(scene)).toBe(node);
    expect(scene.at(1)).toBeUndefined();
    expect(exec(scene, 'redo')).toBe('err L1 nothing to redo');
    expect(exec(scene, 'undo')).toBe('ok r0');
    expect(exec(scene, 'redo')).toBe('ok r2');
  });

  it('uses the normalized aspect for camera fit and the exact component library', () => {
    const input = source + '; +cam camera fit=all';
    const wide = open(input);
    expect(item(open(input, { aspect: NaN }))).toBe(item(wide));
    const narrow = open(input, { aspect: .5 });
    expect(exec(narrow, 'get cam')).not.toBe(exec(wide, 'get cam'));
    const withPart = source + '; +part pin';
    const box = open(withPart, { library: 'def pin | group | box' });
    const ball = open(withPart, { library: 'def pin | group | sphere' });
    expect(box.nodes.get('part_p0')?.type).toBe('box');
    expect(ball.nodes.get('part_p0')?.type).toBe('sphere');
    expect(exec(new Scene(), withPart)).toMatch(/^err L3 /);
  });

  it('bypasses both lookup and insertion when disabled and drops the previous entry on clear', () => {
    const node = item(open());
    expect(item(open(source, { cache: false }))).not.toBe(node);
    expect(item(open())).toBe(node);
    clearSceneCache();
    expect(item(open())).not.toBe(node);
  });

  it('verifies compacted scenes independently without replacing the open document', () => {
    const node = item(open());
    const apply = vi.spyOn(Scene.prototype, 'apply');
    const result = compactScene(source, { cache: true });
    expect(result.after).toBeLessThan(result.before);
    expect(apply.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(item(open())).toBe(node);
  });

  it('retains a single eligible document, skipping small or oversized batches', () => {
    const node = item(open());
    open('+a sphere');
    open(source + ' '.repeat(65536));
    open(source, { library: ' '.repeat(65536) });
    open('+a box *8192 x2; +b box *8192 z2');
    expect(item(open())).toBe(node);
    open(source + '; +extra box');
    expect(item(open())).not.toBe(node);
  });

  it('never applies an initial snapshot to live edits or stores a live revision or failed batch', () => {
    const first = open();
    const live = open('+prior box');
    expect(exec(live, source)).toBe('ok r2');
    expect(live.nodes.has('prior')).toBe(true);
    expect(exec(live, source)).toMatch(/^err L1 /);
    expect(live.rev).toBe(2);
    const invalid = new Scene();
    expect(exec(invalid, source + '; =item rough=2')).toMatch(/^err L3 /);
    expect(invalid.rev).toBe(0);
    expect(item(open())).toBe(item(first));
  });

  it('repeats soft query errors even when the edits commit', () => {
    const node = item(open());
    for (const query of ['ls x', 'get nonexistent']) {
      const input = source + '; ' + query;
      const reply = exec(new Scene(), input);
      expect(reply).toMatch(/^err L3 .+\nok r1$/);
      expect(exec(new Scene(), input)).toBe(reply);
    }
    expect(item(open())).toBe(node);
  });

  it('recomputes time-dependent query replies on every call', () => {
    const node = item(open());
    const input = source + '; +b box; +a anim target=b prop=pos.x to=10 dur=10; at now bounds b';
    expect(exec(new Scene(), input, { time: 0 })).toBe('b min=-.5,-.5,-.5 max=.5,.5,.5\nok r1');
    expect(exec(new Scene(), input, { time: 5 })).toBe('b min=4.5,-.5,-.5 max=5.5,.5,.5\nok r1');
    expect(item(open())).toBe(node);
  });
});
