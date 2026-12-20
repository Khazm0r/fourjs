import { expect, it } from 'vitest';
import { World, Terrain, exec, chunks, species } from '../src';
const land = '+land terrain size=100,100 steps=32 seed=43 height=15';
function make(input: string) {
  const w = new World();
  expect(exec(w, input)).toBe('ok');
  return w;
}
it('uses the rendered diagonal and handles the last corner', () => {
  const t = new Terrain('land', { steps: '2', size: '2,2' });
  t.heights.set([0, 2, 0, 4, 12, 0, 0, 0, 7]);
  expect(t.sample(-.75, -.75).y).toBe(1.5);
  expect(t.sample(-.25, -.25).y).toBe(7.5);
  expect(t.sample(1, 1).y).toBe(7);
  expect(() => t.sample(-1.1, 0)).toThrow();
});
it('respects exclusions, slopes, water and spacing across species', () => {
  const w = make(land + '; +sea water level=3; +woods biome surface=land slope=0..32 altitude=2..10 density=.75; reserve center=0,0 radius=10; scatter pine count=100 biome=woods spacing=2; scatter oak count=100 biome=woods spacing=2');
  const points = [...w.plants.values()];
  expect(points.length).toBe(200);
  expect(chunks(w).flatMap(c => c.plants)).toHaveLength(200);
  for (const [i, t] of points.entries()) {
    expect(t.y).toBeGreaterThanOrEqual(3);
    expect(t.y).toBeLessThanOrEqual(10);
    expect(w.terrain!.sample(t.x, t.z).slope).toBeLessThanOrEqual(32);
    expect(Math.hypot(t.x, t.z)).toBeGreaterThanOrEqual(10);
    expect(points.slice(0, i).every(p => Math.hypot(t.x - p.x, t.z - p.z) >= 2)).toBe(true);
  }
});
it('replays all species, edits, replacement and clearing with stable ids', () => {
  const w = make(land + ';' + species.map(k => 'scatter ' + k + ' count=10').join(';'));
  expect(w.exec('=oak* leaves.color=#ffaa22; -pine_1; replace pine oak chance=1; remove type=grass radius=100')).toBe('ok');
  expect(w.plants.get('oak_2')?.color).toBe(0xffaa22);
  expect(w.plants.get('pine_2')?.kind).toBe('oak');
  expect(w.plants.size).toBe(69);
  expect(make(w.save()).plants).toEqual(w.plants);
});
it('previews destructive fixes and grounds displaced objects', () => {
  const w = make(land + '; scatter bush count=4; =bush_1 y=-9; =bush_2 y=90; =bush_3 xz=0,0; =bush_4 xz=0,0');
  expect(w.check()).toMatchObject({ underground: 1, floating: 1, collisions: 1 });
  expect(w.exec('preview collisions')).toBe('remove 1 bush_4');
  expect(w.plants.size).toBe(4);
  w.exec('fix floating; fix underground; fix collisions');
  expect(w.check()).toMatchObject({ underground: 0, floating: 0, collisions: 0 });
  w.exec('+lake water level=100');
  expect(w.exec('fix underwater')).toBe('remove 3');
  const restored = new World();
  expect(restored.exec(w.save())).toBe('ground 1\nground 1\nremove 1\nremove 3');
  expect(restored.plants).toEqual(w.plants);
  expect(restored.plants.size).toBe(0);
});
it.each(['scatter pine count=100 area=1,1', 'scatter oak scale=3..1', 'scatter rose', 'scatter pine biome=wrong', 'scatter pine count=100001', '+other terrain', 'fix unknown', 'scatter rock seed=NaN'])('rolls back %s', bad => {
  const w = make(land);
  expect(w.exec('scatter pine; ' + bad)).toMatch(/^err/);
  expect(w.save()).toBe(land);
  expect(w.plants.size).toBe(0);
});
