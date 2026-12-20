import { describe, expect, it } from 'vitest';
import { Scene, exec, distanceBetween, nearest, checkScene, animate } from '../src';

function scene(code: string): Scene {
  const s = new Scene();
  expect(exec(s, code)).toBe('ok r1');
  return s;
}

describe('collision checks', () => {
  it('distinguishes contact, penetration and gaps one scene step apart on rotated grids', () => {
    for (const size of [.0001, .001, .01, .1, 1, 100, 1000, 100000]) {
      for (const offset of [0, 20, 1000, 12345]) {
        for (const rot of ['0', '0,30,0', '34,22,17', '0,45,0']) {
          const setup = `+rig group pos.x=${offset} rot=${rot}; +rig/b box bottom=0 size=${size}; grid b 8,8 step=${size}`;
          const s = scene(setup);
          expect(exec(s, 'check collisions'), setup).toBe('clear');
          expect(exec(s, `=b_1 pos.x=${size - .0001}; check collisions b`), setup).toBe('collision b b_1\nok r2');
          expect(exec(s, `=b_1 pos.x=${size + .0001}; distance b b_1`), setup).toContain('gap=.0001');
        }
      }
    }
  });

  it('distinguishes separation, touching and penetration across primitive types', () => {
    for (const shape of ['box', 'sphere', 'cone', 'cylinder', 'wedge', 'prism']) {
      const s = scene(`+a ${shape}; +b ^a pos.x=1; +floor plane`);
      expect(exec(s, 'check collisions'), shape).toBe('clear');
      expect(exec(s, '=b pos.x=.95; check collisions'), shape).toBe('collision a b\nok r2');
      expect(exec(s, '=b pos.x=0; check collisions'), shape).toBe('collision a b\nok r3');
      expect(exec(s, '=a visible=0; check collisions')).toBe('clear\nok r4');
    }
  });

  it('discards false positives from boxes around curved, rotated and sloping geometry', () => {
    for (const code of [
      '+a sphere; +b sphere pos=.8,.8,0',
      '+a box; +b sphere pos=.9,.9,0',
      '+a box size=5,.1,1 rot.z=45; +b ^a pos.y=.2',
      '+a wedge; +b wedge rot.z=180',
      '+a cone; +b cone pos=.8,.5,0',
      '+a cylinder; +b cylinder xz=.76,.76',
      '+a prism; +b sphere pos=.48,.48,0 r=.1',
    ]) {
      const s = scene(code);
      expect(exec(s, 'check collisions'), code).toBe('clear');
    }
    // At y=0 the lower cone has radius .25. The upper base has radius .5.
    const cones = scene('+a cone; +b cone pos=.75,.5,0');
    expect(exec(cones, 'check collisions')).toBe('clear');
    expect(exec(cones, '=b pos.x=.7; check collisions')).toBe('collision a b\nok r2');
  });

  it('includes external obstacles when filtering a scaled and mirrored subtree', () => {
    const s = scene('+rig group scale=-2,1,1 rot.y=90; +rig/child sphere pos.x=1; +rock box pos.z=3; +a box; +b box');
    expect(exec(s, 'check collisions rig')).toBe('collision child rock');
    expect(exec(s, 'check collisions a,b')).toBe('collision a b');
    expect(checkScene(s.nodes, 'collisions', { limit: 1 }).truncated).toBe(true);
    expect(exec(s, 'check collisions limit=1')).toContain('... more');
    expect(exec(s, 'prefab rig; check collisions')).toBe('collision a b\nok r2');
  });

  it('detects an intersection at a chosen animation time without changing state', () => {
    const s = scene('+a box; +b box; +motion anim target=b prop=pos.x from=2 to=0 dur=2 loop=once');
    const before = s.nodes;
    expect(exec(s, 'check collisions; at 1 check collisions; at 2 check collisions')).toBe('clear\nclear\ncollision a b');
    expect(exec(s, 'at now check collisions b', { time: 2 })).toBe('collision a b');
    expect(s.nodes).toBe(before);
  });
});

describe('support and height', () => {
  it('finds the highest support in a tall stack and respects filters at either end of a pair', () => {
    const s = scene('+tile box bottom=0; repeat tile 300 step=0,3,0; +ground plane; +other box pos=30,0,0');
    expect(exec(s, 'check floating tile_299')).toBe('floating tile_299 height=2');
    expect(exec(s, 'check floating limit=2')).toBe('floating tile_1 height=2\nfloating tile_2 height=2\n... more (filter ids or raise limit)');
    expect(exec(s, '=tile_298 visible=0; check floating tile_299')).toBe('floating tile_299 height=5\nok r2');
    expect(exec(s, '=tile_299 pos.y=.75; check collisions tile_299; check collisions tile')).toBe(
      'collision tile tile_299\ncollision tile tile_299\nok r3',
    );
    expect(exec(s, 'check collisions other')).toBe('clear');
  });

  it('uses the highest supporting surface, a fallback floor and an explicit tolerance', () => {
    const s = scene('+plinth box size=4,1,4 bottom=0; +shelf plane pos.y=3; +rock sphere bottom=3.32; +far box pos.x=30 bottom=1');
    expect(exec(s, 'check floating')).toBe('floating rock height=.32\nfloating far height=1');
    expect(exec(s, 'check floating rock tolerance=.33')).toBe('clear');
    expect(exec(s, 'check floating far ground=-2')).toBe('floating far height=3');
    expect(exec(s, '=shelf visible=0; check floating rock')).toBe('floating rock height=2.32\nok r2');
    expect(exec(s, '=rock on=plinth; check floating rock')).toBe('clear\nok r3');
  });

  it('measures a drop onto a slope, a curved edge and an off-centre support', () => {
    const top = '+b box pos.y=3; ';
    for (const [support, height] of [
      ['+a wedge size=4,2,4', '2.25'],
      ['+a sphere pos.x=.9', '2.2'],
      ['+a box pos.x=.99', '2'],
      ['+a cylinder pos.x=1', '2.5'],
      ['+a plane size=10 rot.z=45', '2'],
    ]) {
      expect(exec(scene(top + support), 'check floating b'), support).toBe(`floating b height=${height}`);
    }
  });

  it('allows intended contact between trunk and crown in the original forest', () => {
    const s = scene(`+tree group; +tree/trunk cylinder r=.14 h=1.6 bottom=0
      +tree/crown cone r=.8 h=2 on=trunk
      scatter tree count=500 area=100,100 spacing=2 seed=42`);
    expect(exec(s, 'check collisions; check floating')).toBe('clear\nclear');
  });
});

describe('visibility, distance and nearest', () => {
  it('names occluders and reports disabled, unseen and offscreen objects separately', () => {
    const s = scene(`+cam camera pos=0,0,10; +wall box size=5,5,.1 pos.z=2; +chest sphere
      +distant box pos.x=50; +g group visible=0; +g/off sphere; +floor plane pos.y=1
      +template box prefab=1`);
    expect(exec(s, 'check visibility chest')).toBe('hidden chest behind=wall');
    expect(exec(s, 'check visibility distant g floor')).toBe('unseen floor\noffscreen distant\ninvisible off');
    expect(exec(s, 'check visibility template')).toBe('clear');
    expect(exec(s, '=wall visible=0; check visibility chest')).toBe('clear\nok r2');
  });

  it('uses pivots in world space and shortest gaps of the represented subtrees', () => {
    const s = scene('+house group pos=1,0,2 scale=2; +house/wall box pos.x=1; +tree sphere pos=6,0,2; +house/c camera pos=1,0,0');
    expect(exec(s, 'distance house tree')).toBe('distance house tree d=5 gap=1.5');
    expect(exec(s, 'distance tree,wall')).toBe('distance tree wall d=3 gap=1.5');
    expect(exec(s, 'distance c tree')).toBe('distance c tree d=3');
    expect(exec(s, 'distance wall wall')).toBe('distance wall wall d=0 gap=0');
    expect(distanceBetween(s.nodes, 'tree', 'house')).toMatchObject({ distance: 5, gap: 1.5 });
    expect(exec(s, '=tree pos.x=4; distance house tree')).toBe('distance house tree d=3 gap=0\nok r2');
  });

  it('ranks by pivot or gap and excludes own descendants, planes, templates and hidden meshes', () => {
    const s = scene(`+player group; +player/body sphere; +floor plane; +ghost box visible=0; +p box prefab=1
      +crate box pos.x=3; +tie box pos.x=-3; +roof box pos.x=6 size=10,1,1`);
    expect(exec(s, 'nearest player')).toBe('nearest player crate d=3 gap=2');
    expect(exec(s, 'nearest player by=gap')).toBe('nearest player roof d=6 gap=.5');
    expect(exec(s, 'nearest player tie,crate')).toBe('nearest player tie d=3 gap=2');
    expect(exec(s, 'nearest player player')).toBe('none');
    expect(exec(s, 'nearest player player,body')).toBe('none');
    expect(nearest(s.nodes, 'player', ['roof'])?.to).toBe('roof');
    expect(exec(s, '-crate,tie,roof; nearest player')).toBe('none\nok r2');
  });

  it('resolves timed geometry for measurements', () => {
    const s = scene('+a box; +b sphere pos.x=3; +c box pos.x=5; +drive anim target=b prop=pos.x from=3 to=9 dur=6');
    expect(exec(s, 'at 3 distance a b; at 3 nearest a')).toBe('distance a b d=6 gap=5\nnearest a c d=5 gap=4');
    expect(nearest(animate(s.nodes, 3), 'a')?.to).toBe('c');
  });

  it('keeps query errors soft and preserves earlier errors in statement order', () => {
    const s = new Scene();
    const r = exec(s, '+a box; check collisions limit=0; check fake; nearest missing; distance scene a; distance a; rev');
    for (const line of [2,3,4,5,6]) expect(r).toContain(`err L${line} `);
    expect(r).toMatch(/r1\nok r1$/);
    expect(exec(s, 'check floating ground=Infinity')).toMatch(/^err L1 /);
    expect(exec(s, 'nearest a by=angle')).toMatch(/^err L1 /);
    expect(exec(s, 'help all')).toContain('scatter id count=n');
    expect(exec(s, 'help nearest')).toContain('by=pivot|gap');
    expect(s.rev).toBe(1);
  });
});
