import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { sceneModule } from '../bench/scene-module';
import * as runtime from '../src/scene';
import { animate, dump, exec, Scene } from '../src';

function compile(input: string) {
  const { code } = transformSync(sceneModule(input, './scene', 1.5), { format: 'cjs' });
  const result = { exports: {} as { createScene(): Scene } };
  new Function('module', 'require', code)(result, () => runtime);
  return result.exports.createScene;
}

describe('build-time scene compilation', () => {
  it('creates independent editable clocks with identical nodes and motion', () => {
    const source = readFileSync('examples/aurelia.four', 'utf8');
    const original = new Scene();
    expect(exec(original, source, { aspect: 1.5, cache: false })).toBe('ok r1');
    const createScene = compile(source);
    const first = createScene(), second = createScene();
    expect([...first.nodes]).toEqual([...original.nodes]);
    expect(dump(animate(first.nodes, 5.2))).toEqual(dump(animate(original.nodes, 5.2)));
    expect(second.nodes).not.toBe(first.nodes);
    expect(Object.isFrozen(first.nodes.get('cam')!.props['pos'])).toBe(true);
    expect(exec(first, '=cam fov=48')).toBe('ok r2');
    expect(second.nodes.get('cam')!.props['fov']).toBe(26.9);
    expect(exec(first, 'undo 2')).toBe('ok r0');
    expect(first.nodes.size).toBe(1);
    expect(exec(first, 'redo')).toBe('ok r1');
    expect(dump(first.nodes)).toEqual(dump(second.nodes));
  });

  it('fails the build on invalid commands, query output or invalid aspect', () => {
    expect(() => compile('box foo')).toThrow('err L1');
    expect(() => compile('box; ls')).toThrow('expected a single scene edit');
    expect(() => sceneModule('box', './scene', 0)).toThrow('aspect');
  });
});
