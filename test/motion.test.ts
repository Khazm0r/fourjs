import { describe, expect, it } from 'vitest';
import { Scene, exec } from '../src';
import { animationFrame } from '../src/anim';
import { cameraPose, lights } from '../src/frame';
import { multiply } from '../src/math';
import { INSTANCE_FLOATS, packInstances } from '../src/render/instances';
import { JOINT_FLOATS, MAX_JOINTS, MotionPlan } from '../src/render/motion';

function open(source: string) {
  const scene = new Scene();
  expect(exec(scene, source)).toBe('ok r1');
  return scene;
}

// Full frame sampling and repacking is the reference. Compare the GPU bytes,
// winding batches and exact caster extents, even when seeking backwards.
function checkFrames(scene: Scene, times: number[], shadows = true) {
  const plan = new MotionPlan(scene.nodes);
  const data = new Float32Array(4096).subarray(32);
  const packed = plan.pack(shadows, data);
  for (const t of times) {
    const full = animationFrame(scene.nodes, t);
    const expected = packInstances(full.meshes, shadows, new Float32Array(0));
    const sample = plan.sample(t);
    expect(sample.moving).toBe(full.moving);
    expect(cameraPose(sample.nodes)).toEqual(cameraPose(full.nodes));
    expect(lights(sample.nodes)).toEqual(lights(full.nodes));
    plan.update(packed, sample.nodes);
    const n = expected.count * INSTANCE_FLOATS;
    expect(packed.count).toBe(expected.count);
    expect(packed.batches).toEqual(expected.batches);
    expect(packed.solids).toEqual(expected.solids);
    expect(packed.casters).toEqual(expected.casters);
    expect(packed.data.subarray(0, n)).toEqual(expected.data.subarray(0, n));
  }
  return plan;
}

describe('resident WebGPU instances', () => {
  it('only caches the view when camera and light rigs are fixed', () => {
    const plan = (s: string) => new MotionPlan(open('+rig group; +track anim rig ry 0 360 6; ' + s).nodes);
    expect(plan('+rig/arm box; +cam camera; +sun light').staticView).toBe(true);
    expect(plan('+rig/arm group; +arm/eye camera').staticView).toBe(false);
    expect(plan('+rig/sun light').staticView).toBe(false);
  });
  it.each([true, false])('keeps rigid geometry resident while matching the full renderer (contained %s)', contained => {
    const scene = open(`+body group rx-25 scale=1,1.3,-1; +body/hub group y1
      +hub/rotor group z1 scale=.8,1,1.2; +rotor/a box x1 *9 .45; +rotor/b sphere .5 y.7
      +rotor/c cone .38 2; +hub/d plane 2 3; +hub/e wedge rise=+z; +hub/f prism 3 2 1 ridge=x
      +wheel anim hub ry 5 365 3; +tilt anim rotor rx 0 170 8 pingpong; +slide anim rotor x -1 1 4
      +ground plane 40 40; +wall box ${contained ? '80' : '1'}`);
    const plan = new MotionPlan(scene.nodes);
    const instances = plan.pack(true, new Float32Array(0));
    const palette = new Float32Array(MAX_JOINTS * JOINT_FLOATS);
    plan.bindPalette(palette);
    expect(plan.paletteFloats).toBe(2 * JOINT_FLOATS);
    const initial = instances.data.slice();
    for (const t of [0, .375, 4.33, 72.58, 0]) {
      const ref = packInstances(animationFrame(scene.nodes, t).meshes, true, new Float32Array(0));
      plan.update(instances, plan.sample(t).nodes);
      expect(instances.data).toEqual(initial);
      expect(instances.solids).toEqual(ref.solids);
      expect(instances.casters).toEqual(ref.casters);
      expect(instances.batches).toEqual(ref.batches);
      // Reconstruct both products from the exact layout consumed by WGSL.
      for (let i = 0; i < instances.count; i++) {
        const base = i * INSTANCE_FLOATS;
        const joint = initial[base + 3]!;
        for (const column of [0, 16]) {
          const off = base + column;
          const m = initial.slice(off, off + 16);
          m[3] = 0;
          const at = (joint - 1) * JOINT_FLOATS + column;
          const world = joint ? multiply(palette.subarray(at, at + 16), m) : m;
          const delta = Math.max(...world.map((v, k) => Math.abs(v - ref.data[off + k]!)));
          expect(delta).toBeLessThan(1e-5);
        }
      }
    }
  });

  it('uses the sparse fallback beyond the joint limit and for independent size or scale tracks', () => {
    for (const source of [
      `+a group; +a/b sphere *12; +size anim b r .1 1`,
      `+a group; +a/b sphere *12; +scale anim a sy 1 2`,
      `+a group; +a/b sphere *12; +spin anim a rx 0 360; repeat a ${MAX_JOINTS + 1} 20`,
    ]) {
      const scene = open(source);
      const plan = new MotionPlan(scene.nodes);
      const packed = plan.pack(false, new Float32Array(0));
      plan.bindPalette(new Float32Array(MAX_JOINTS * JOINT_FLOATS));
      expect(plan.paletteFloats).toBe(0);
      plan.update(packed, plan.sample(.23).nodes);
      expect(packed.data).toEqual(packInstances(animationFrame(scene.nodes, .23).meshes, false, new Float32Array(0)).data);
    }
  });

  it('coalesces adjacent moving slots and leaves static holes in the resident stream', () => {
    const s = open(`+left box; +rotor group; +rotor/a box x1; +rotor/b box z2
      +middle box; +rotor/c box y-2; +right box; +motion anim rotor ry 0 360 6`);
    const plan = checkFrames(s, [0, .1, 1, 3.18, 19, .29]);
    expect(plan.ranges).toEqual([{ first: 1, count: 2 }, { first: 4, count: 1 }]);
  });

  it.each([true, false])('tracks nested meshes and lights, including sizes and roughness (shadow %s)', shadows => {
    const s = open(`+floor plane 18 21; +a group @1,2,-3 ry-42 scale=1,2,-1
      +a/b box 2 3 4 x2; +b/c group ry29 scale=.2,.5,1.3; +c/d cone .8 1.7 rz41
      +c/e cylinder .1 4; +d/f sphere .7 y2; +b/g prism 1 4 5 ridge=x; +b/h wedge rise=+z
      +b/i plane 5 6 z8; +i/j group; +j/k box y1; +d/eye camera 2 3 4
      +b/shine light kind=point pos=1,2,3; +sun light; +spare camera
      +aa anim a ry -21 240 3; +bb anim b sx 2 4 1 once; +cc anim c z -1 1 3 pingpong
      +dd anim d h .5 2 3; +ee anim e metal .1 .9 2; +ff anim f r .4 .8 2
      +gg anim g size.x .5 1.75 4; +hh anim h rough .2 .9 1 once; +ii anim i ry 10 245 3
      +jj anim eye fov 30 55 6; +kk anim shine intensity .2 2 2; +ll anim sun dir.z -1 3 4`);
    checkFrames(s, [0, 1 / 3, 5, 90, 1, .2], shadows);
  });

  it('rebuilds the mirror runs on a delayed change of sign and when seeking back', () => {
    const s = open(`+l box; +a group; +a/b box; +a/c box sx-2; +r box
      +turn anim a sx -1 -2 1 once delay=1`);
    checkFrames(s, [0, .9, 1.5, 2, 0, 3]);
  });

  it('ignores hidden geometry and template tracks while preserving the active camera and light order', () => {
    const s = open(`+pref group prefab=1; +pref/c camera; +pref/light light
      +pref/mesh box; +p anim mesh rx 0 360 2
      +off group visible=0; +off/hidden box; +gone anim off x 1 2 3 once
      +a camera 1 2 3; +b camera 4 5 6; =scene cam=b; +sun light
      +eye anim b x 2 5 1 once; +real box; +bad anim`);
    const plan = checkFrames(s, [0, .45, 4]);
    expect(plan.ranges).toEqual([]);
  });

  it('fits a scene containing only a moving plane and stops at the last key', () => {
    checkFrames(open('+p plane 100 200; +m anim p rx -15 90 2 once'), [0, .2, 3, 1.1]);
  });
});
