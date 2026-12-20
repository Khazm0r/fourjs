import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encode } from 'gpt-tokenizer';
import { World, compileRecipe, exec, presets, tokenCount } from '../src';
import { statements } from '../src/recipe';
import { buildings, waterways } from '../src/render/landmarks';

function world(input: string) {
  const w = new World();
  expect(exec(w, input)).toBe('ok');
  return w;
}
function example(name: string) {
  return readFileSync(new URL('../examples/' + name + '.four', import.meta.url), 'utf8').trim().replace(/\r/g, '');
}
function reduced(source: string) {
  return source.replace(/count=(\d+)/g, (_, n) => 'count=' + Number(n) / 100)
    .replace(/\b(75|25|9|12)k\b/g, (_, n) => String(Number(n) * 10)).replace('rock 3500', 'rock 35');
}
const terrain = 'terrain 500 15 32';

describe('0.3 recipe language', () => {
  it('pins version 1 presets to checked-in sources and measures the exact prompt', () => {
    expect(presets.highlands).toBe(example('highlands'));
    expect(presets.alpine).toBe(example('alpine'));
    expect(tokenCount(example('highlands'))).toBe(171);
    expect(tokenCount('use highlands')).toBe(3);
    expect(tokenCount('pine 100k')).toBe(4);
    expect(tokenCount(example('alpine'))).toBe(28);
  });
  it('matches the complete legacy Highlands recipe, including counters and object order', () => {
    const original = world(example('highlands'));
    expect(original.plants.size).toBe(124500);
    expect(original.equals(world(example('highlands-short')))).toBe(true);
    expect(original.optimize()).toEqual({source:'use highlands',before:171,after:3,verified:true});
    const result = original.optimize(true);
    expect(result.source).toBe(example('highlands-short'));
    expect(result.after).toBe(98);
    expect(result.source).not.toContain('use ');
    expect(result.after).toBe(encode(result.source).length);
    expect(original.save()).toBe(example('highlands'));
  }, 30000);
  it('handles arbitrary sizes, fractional suffixes and a named tail', () => {
    const w = world('terrain 2k 18 steps=64; pine 1.25k 3 19 palette=#123456; oak 10');
    expect(w.terrain).toMatchObject({width:2000,depth:2000,steps:64});
    expect(w.plants.size).toBe(1260);
    expect(w.plants.get('pine_1')?.color).toBe(0x123456);
    expect(w.equals(world('+land terrain size=2000,2000 height=18 steps=64; scatter pine count=1250 spacing=3 seed=19 palette=#123456; scatter oak count=10'))).toBe(true);
    expect(world('terrain 100,200; scatter log count=1k').plants.size).toBe(1000);
  });
  it('lowers all environment and biome parameters and resolves the latest zone', () => {
    const w = world('seed 12; terrain 4km2 100 48; sky 15 .2; sun 1.3; fog .01 #abcdef; water 10 .2; wind .7 60; biome north 11..95 30 .9; forest mixed 400');
    expect(w.terrain).toMatchObject({width:2000,depth:2000,steps:48,seed:12});
    expect(w).toMatchObject({time:15,clouds:.2,sun:1.3,haze:0xabcdef,fog:.01,water:10,waves:.2,wind:.7,direction:60});
    expect(w.zones.get('north')).toEqual({altitude:[11,95],slope:[0,30],density:.9,seed:12});
    expect([...w.plants.values()].every(t=>t.biome==='north')).toBe(true);
    expect(w.plants.get('oak_100')).toBeDefined();
    expect(w.plants.get('pine_300')).toBeDefined();
    expect(world(w.exec('expand')).equals(w)).toBe(true);
  });
  it('accepts versioned overrides without changing the preset for the next run', () => {
    const a=world('use timberline@1 pine=200 oak=15 seed=81');
    const b=world('seed 81; use timberline pine=200 oak=15');
    expect(a.equals(b)).toBe(true);
    expect(a.terrain?.seed).toBe(81);
    expect(a.plants.size).toBe(215);
    expect(world('use timberline pine=10 oak=0').plants.size).toBe(10);
    expect(world('highlands pine=12 oak=20 flower=0 bush=0 rock=0').plants.size).toBe(32);
    expect(presets.highlands).toBe(example('highlands'));
  });
  it('expands custom macros and keeps them usable after compact, reload and later edits', () => {
    const a=world('macro patch pine 5 | oak 3; repeat 4 use patch');
    const b=world(a.exec('compact'));
    expect(a.plants.size).toBe(32);
    expect(a.exec('use patch')).toBe('ok');
    expect(b.exec('use patch')).toBe('ok');
    expect(a.equals(b)).toBe(true);
    expect(b.plants.size).toBe(40);
    expect(world(a.expand()).equals(a)).toBe(true);
  });
  it('preserves existing IDs, spacing, groups and absolute tree counts across relative edits', () => {
    const a=world(terrain+'; forest pine=35 oak=15 spacing=4; rock 20');
    const old = [...a.plants.values()];
    expect(a.exec('trees +20%')).toBe('ok');
    expect(a.plants.size).toBe(80);
    for(const t of old)expect(a.plants.get(t.id)).toEqual(t);
    const points=[...a.plants.values()].filter(t=>t.kind!=='rock');
    expect(points.every((p,i)=>points.slice(0,i).every(q=>Math.hypot(p.x-q.x,p.z-q.z)>=4))).toBe(true);
    expect(a.exec('trees -50%')).toBe('ok');
    expect(a.plants.size).toBe(50);
    expect(a.plants.get('rock_20')).toBeDefined();
    expect(world(a.save()).equals(a)).toBe(true);
  });
  it('invalidates spatial caches after moving and deleting objects', () => {
    const a=world(terrain+'; pine 1; =pine_1 xz=0,0');
    expect(a.exec('oak 1 area=.1,.1')).toContain('placed 0/1');
    expect(a.exec('-pine_1; oak 1 area=.1,.1')).toBe('ok');
  });
  it('can query, edit and query again, committing only a valid batch', () => {
    const a = world('pine 12');
    const reply=a.exec('compact; oak 3; compact');
    expect(reply).toBe('pine 12\nforest mixed 15');
    expect(a.equals(world(reply.split('\n')[1]!))).toBe(true);
    const before=a.save();
    expect(a.exec('pine 3; check world; use missing')).toMatch(/^err/);
    expect(a.save()).toBe(before);
    expect(a.plants.size).toBe(15);
  });
  it.each([
    'use toString', 'use highlands@2', 'use alpine oak=3', 'use timberline pine=4 seed=99999999999',
    'macro grove use grove; use grove', 'macro highlands pine 1', 'repeat 1001 pine 1', 'repeat 0 oak',
    'pine 0', 'pine -3', 'pine 1.0001k', 'pine 101k', 'pine 2 spacing=0', 'pine 2 count=3',
    'pine 10 missing', 'forest mixed 10 pine=5', 'trees +2', 'seed -1', 'seed 1; terrain; seed 2',
    'biome forest 20..10', 'terrain 4km3', 'world unknown', 'lake tiny', 'river 9',
    'village medieval 0', 'village space 10', 'terrain 20; village 40', 'lake small; lake large',
  ])('rejects invalid input atomically: %s', invalid => {
    const a = new World();
    expect(a.exec(invalid)).toMatch(/^err/);
    expect(a.save()).toBe('');
    expect(a.terrain).toBeUndefined();
  });
  it('limits nested expansion before construction', () => {
    expect(()=>compileRecipe(['repeat 500 repeat 500 terrain'])).toThrow('limit');
  });
});

describe('compact and expand',()=>{
  it('retains the original state when a shorter-looking candidate would change a seed',()=>{
    const a=world('seed 77; +land terrain seed=42; +woods biome seed=1; scatter pine count=16 biome=woods seed=42');
    const b=world(a.exec('compact'));
    expect(a.equals(b)).toBe(true);
    expect(b.terrain?.seed).toBe(42);
    expect(b.zones.get('woods')?.seed).toBe(1);
    expect(a.exec('tokens')).toMatch(/^o200k_base \d+ -> \d+ verified$/);
  });
  it('recognises a preset prefix with count overrides and preserves later edits',()=>{
    const a=world(reduced(example('highlands'))+'\n=oak* color=#eea022\n-pine_5');
    const result = a.optimize();
    expect(result.source).toMatch(/^use highlands pine=750 oak=250/);
    expect(result.source).toContain('-pine_5');
    expect(world(result.source).equals(a)).toBe(true);
    expect(world(a.exec('compact portable')).equals(a)).toBe(true);
  });
  it('folds runs, repeated settings and compatible groups without growing the prompt',()=>{
    const a=world(terrain+';sky 9;sky 12;pine 25;pine 25;pine 25;pine 25');
    const result=a.optimize();
    expect(result.source).toContain('repeat 4 pine 25');
    expect(result.source).not.toContain('sky 9');
    expect(result.after).toBeLessThan(result.before);
    const b=world('+land terrain;scatter pine count=75;scatter oak count=25');
    expect(b.exec('compact')).toBe('forest mixed 100');
  });
  it('will not certify edited, unreproducible state',()=>{
    const a=world('pine 8');
    a.plants.get('pine_2')!.y += 1;
    expect(a.exec('compact')).toMatch(/^err/);
    expect(a.save()).toBe('pine 8');
  });
  it('leaves scene command order stable',()=>{
    const source='macro batch pine 4 | rock 2; terrain; use batch; =pine* scale=2; oak 3';
    const a=world(source), b=world(a.exec('compact'));
    expect([...b.plants]).toEqual([...a.plants]);
    expect(statements(a.exec('expand')).some(s=>s==='use batch')).toBe(false);
  });
});

describe('semantic terrain planning',()=>{
  it.each([1,42,81])('keeps water downhill and building sites dry (seed %i)',seed=>{
    const params='world alpine 4km2 seed='+seed;
    const a=world(params+';forest mixed 1500; lake medium; river 2; village medieval 40');
    const b=world(params+';village 40;river 2;lake;forest mixed 1500');
    expect(a.equals(b)).toBe(true);
    expect(a.check()).toMatchObject({objects:1500,houses:40,rivers:2,lakes:1,floating:0,underwater:0,collisions:0});
    const plan=a.landscape!, town=plan.village!;
    expect(plan.rivers.length).toBe(2);
    for(const path of plan.rivers) {
      expect(path.length).toBeGreaterThan(10);
      const n = a.terrain!.steps;
      expect(path.every((k, i) => !i || [1, n, n + 1].includes(Math.abs(k - path[i - 1]!)))).toBe(true);
      expect(path.every(k => plan.levels[k]! > a.terrain!.heights[k]!)).toBe(true);
      expect(path.every((k,i)=>Number.isFinite(plan.levels[k]) && (!i||plan.levels[k]!<=plan.levels[path[i-1]!]!))).toBe(true);
      expect(plan.levels[path.at(-1)!]).toBeCloseTo(plan.lake!.y,4);
    }
    expect(town.houses).toHaveLength(40);
    for(const h of town.houses) {
      expect(plan.level(h.x,h.z)).toBe(-Infinity);
      expect(a.terrain!.sample(h.x,h.z).y).toBeCloseTo(town.y,4);
    }
    expect([...a.plants.values()].every(p=>!plan.blocked(p.x,p.z))).toBe(true);
    for(const mesh of [waterways(plan),buildings(town)]) {
      expect(mesh.length).toBeGreaterThan(0);
      expect(mesh.length%18).toBe(0);
      expect(mesh.every(Number.isFinite)).toBe(true);
    }
    expect(world(a.exec('compact')).equals(a)).toBe(true);
  });
  it('supports independent features and preserves the 0.2 sea',()=>{
    const a=world('terrain 500 25 64; water 1; river 1');
    expect(a.water).toBe(1);
    expect(a.landscape?.rivers.length).toBe(1);
    expect(world('use village').landscape?.village?.houses.length).toBe(40);
    expect(world('lake small').landscape?.lake?.radius).toBeCloseTo(27.5);
  });
});
