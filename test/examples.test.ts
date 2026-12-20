import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Scene, exec, dump, isPrefab, view } from '../src';
import { recipes, REPAIR } from '../src/demo/examples';

function openExample(name: string, aspect = 16 / 9): Scene {
  const s = new Scene();
  const commands = readFileSync(new URL(`../examples/${name}.four`, import.meta.url), 'utf8');
  expect(exec(s, commands, { aspect })).toBe('ok r1');
  return s;
}

describe('0.1 example scenes', () => {
  it('executes each standalone batch directly from the world guide', () => {
    const guide = readFileSync(new URL('../docs/worlds.md', import.meta.url), 'utf8');
    const examples = [...guide.matchAll(/```four\r?\n([\s\S]*?)\r?\n```/g)];
    expect(examples.map((m) => exec(new Scene(), m[1]!))).toEqual([
      'clear\nclear\nok r1',
      'distance row_1 row_2 d=3 gap=1.4\nok r1',
      'clear\nok r1',
      'collision coral amber\nfloating orb height=.85\nhidden gem behind=wall\nok r1',
    ]);
  });

  it.each(['beacon-bay', 'forest', 'checks', 'starter'])('round-trips the editable %s scene and its frame', (name) => {
    const s = openExample(name);
    const copy = new Scene();
    expect(exec(copy, exec(s, 'get'))).toBe('ok r1');
    expect(dump(copy.nodes)).toEqual(dump(s.nodes));
    expect(view(copy.nodes, 16 / 9).offscreen).toEqual([]);
    expect(view(copy.nodes, .64).offscreen).toEqual([]);
  });

  it('runs every example button against the scene it belongs to', () => {
    for (const recipe of Object.values(recipes)) {
      const s = new Scene();
      expect(exec(s, recipe.source)).toBe('ok r1');
      for (const { label, command, edit } of recipe.actions) {
        expect(exec(s, command), label).not.toContain('err L');
        expect(s.rev, label).toBe(edit ? 2 : 1);
      }
    }
  });

  it('uses the dormant pine and supports the three Beacon Bay actions', () => {
    const s = openExample('beacon-bay');
    expect(isPrefab(s.nodes, 'pine')).toBe(true);
    expect(exec(s, 'distance beacon cottage')).toContain('gap=');
    expect(exec(s, 'view sail jib')).toMatch(/^sail .+\njib /);
    expect(exec(s, 'nearest boat beacon cottage by=gap')).toMatch(/^nearest boat beacon d=.+ gap=/);
  });

  it('keeps all 500 trees above ground with separated crowns', () => {
    const s = openExample('forest');
    expect([...s.nodes.values()].filter((n) => n.type === 'group')).toHaveLength(500);
    expect(exec(s, 'check collisions; check floating')).toBe('clear\nclear');
    expect(exec(s, 'nearest tree by=gap')).toMatch(/^nearest tree tree_\d+_/);
  });

  it.each([.38, .638, 1, 16 / 9])('can diagnose, repair and undo at aspect %s', (aspect) => {
    const s = openExample('checks', aspect);
    const errors = 'collision coral amber\nfloating orb height=.85\nhidden gem behind=wall';
    expect(exec(s, 'check', { aspect })).toBe(errors);
    expect(exec(s, REPAIR, { aspect })).toBe('clear\nok r2');
    expect(view(s.nodes, aspect).seen.find((n) => n.id === 'gem')?.unhidden).toBe(1);
    expect(exec(s, 'undo')).toBe('ok r1');
    expect(exec(s, 'check all scene', { aspect })).toBe(errors);
  });
});
