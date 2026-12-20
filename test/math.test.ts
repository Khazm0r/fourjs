import { describe, it, expect } from 'vitest';
import {
  compose,
  identity,
  invert,
  lookAt,
  multiply,
  normalMatrix,
  normalize,
  perspective,
  scaling,
  transformDir,
  transformPoint,
} from '../src/math';
import type { Mat4, Vec3 } from '../src/math';

function expectVec(actual: Vec3, expected: Vec3, digits = 5): void {
  for (let i = 0; i < 3; i++) expect(actual[i]).toBeCloseTo(expected[i]!, digits);
}

function expectMat(actual: Mat4, expected: Mat4, digits = 4): void {
  for (let i = 0; i < 16; i++) expect(actual[i]).toBeCloseTo(expected[i]!, digits);
}

describe('compose', () => {
  it('is the identity for neutral inputs', () => {
    expect([...compose([0, 0, 0], [0, 0, 0], [1, 1, 1])]).toEqual([...identity()]);
  });

  it('stores the translation in the last column', () => {
    const m = compose([1, 2, 3], [0, 0, 0], [1, 1, 1]);
    expect([m[12], m[13], m[14], m[15]]).toEqual([1, 2, 3, 1]);
  });

  it('rotates right-handed about each axis', () => {
    expectVec(transformPoint(compose([0, 0, 0], [90, 0, 0], [1, 1, 1]), [0, 1, 0]), [0, 0, 1]);
    expectVec(transformPoint(compose([0, 0, 0], [0, 90, 0], [1, 1, 1]), [0, 0, 1]), [1, 0, 0]);
    expectVec(transformPoint(compose([0, 0, 0], [0, 0, 90], [1, 1, 1]), [1, 0, 0]), [0, 1, 0]);
  });

  it('applies Euler XYZ as Rx * Ry * Rz', () => {
    // Ry(90) takes +X to -Z, then Rx(90) takes -Z to +Y. The reverse order would give -Z.
    const r = compose([0, 0, 0], [90, 90, 0], [1, 1, 1]);
    expectVec(transformPoint(r, [1, 0, 0]), [0, 1, 0]);
    // Rz(90) takes +X to +Y, then Ry(90) keeps +Y. The reverse order would give -Z.
    expectVec(transformPoint(compose([0, 0, 0], [0, 90, 90], [1, 1, 1]), [1, 0, 0]), [0, 1, 0]);
  });

  it('scales first, then rotates, then translates', () => {
    const m = compose([1, 2, 3], [90, 90, 0], [2, 1, 1]);
    expectVec(transformPoint(m, [1, 0, 0]), [1, 4, 3]);
  });

  it('matches a hand-computed 30 degree rotation about Z', () => {
    const m = compose([0, 0, 0], [0, 0, 30], [1, 1, 1]);
    expect(m[0]).toBeCloseTo(Math.sqrt(3) / 2, 6);
    expect(m[1]).toBeCloseTo(0.5, 6);
    expect(m[4]).toBeCloseTo(-0.5, 6);
    expect(m[5]).toBeCloseTo(Math.sqrt(3) / 2, 6);
  });
});

describe('multiply', () => {
  it('applies the right operand first', () => {
    const t = compose([5, 0, 0], [0, 0, 0], [1, 1, 1]);
    const s = scaling([2, 2, 2]);
    expectVec(transformPoint(multiply(t, s), [1, 0, 0]), [7, 0, 0]);
    expectVec(transformPoint(multiply(s, t), [1, 0, 0]), [12, 0, 0]);
  });

  it('equals compose for T * R * S', () => {
    const t = compose([1, -2, 3], [0, 0, 0], [1, 1, 1]);
    const r = compose([0, 0, 0], [20, 40, 60], [1, 1, 1]);
    const s = scaling([2, 3, 4]);
    expectMat(multiply(multiply(t, r), s), compose([1, -2, 3], [20, 40, 60], [2, 3, 4]));
  });
});

describe('invert', () => {
  it('round trips a general transform', () => {
    const m = compose([1, -2, 3], [25, -40, 70], [2, 0.5, 3]);
    const inv = invert(m);
    expect(inv).not.toBeNull();
    expectMat(multiply(m, inv!), identity());
    expectMat(multiply(inv!, m), identity());
    const p: Vec3 = [0.3, -1.2, 4];
    expectVec(transformPoint(inv!, transformPoint(m, p)), p, 4);
  });

  it('round trips a projection matrix', () => {
    const m = perspective(50, 1.5, 0.1, 100);
    expectMat(multiply(m, invert(m)!), identity(), 3);
  });

  it('returns null for a singular matrix', () => {
    expect(invert(scaling([1, 0, 1]))).toBeNull();
  });
});

describe('perspective', () => {
  const near = 0.1;
  const far = 100;
  const m = perspective(90, 2, near, far);

  it('maps the near plane to depth 0 and the far plane to depth 1', () => {
    expect(transformPoint(m, [0, 0, -near])[2]).toBeCloseTo(0, 5);
    expect(transformPoint(m, [0, 0, -far])[2]).toBeCloseTo(1, 5);
    const mid = transformPoint(m, [0, 0, -1])[2];
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });

  it('maps the frustum edges to +-1 using the vertical fov and aspect', () => {
    // fov 90: at distance 1 the top edge is at y = 1 and the right edge at x = aspect.
    expectVec(transformPoint(m, [2, 1, -1]), [1, 1, transformPoint(m, [0, 0, -1])[2]]);
    expect(transformPoint(m, [-2, -1, -1])[0]).toBeCloseTo(-1, 5);
  });
});

describe('lookAt', () => {
  it('puts the target on the -Z axis at its distance', () => {
    const v = lookAt([4, 3, 6], [0, 0, 0]);
    expectVec(transformPoint(v, [0, 0, 0]), [0, 0, -Math.hypot(4, 3, 6)], 4);
    expectVec(transformPoint(v, [4, 3, 6]), [0, 0, 0], 4);
    // World up stays in the upper half of the view.
    expect(transformDir(v, [0, 1, 0])[1]).toBeGreaterThan(0);
  });

  it('keeps +X to the right when looking down -Z', () => {
    const v = lookAt([0, 0, 5], [0, 0, 0]);
    expectVec(transformPoint(v, [1, 2, 0]), [1, 2, -5]);
  });

  it('is finite and orthonormal when looking straight down', () => {
    const v = lookAt([0, 5, 0], [0, 0, 0]);
    for (const x of v) expect(Number.isFinite(x)).toBe(true);
    expectVec(transformPoint(v, [0, 0, 0]), [0, 0, -5]);
    expectVec(transformPoint(v, [1, 0, 0]), [1, 0, -5]);
    expectVec(transformPoint(v, [0, 0, -1]), [0, 1, -5]);
    expectMat(multiply(v, invert(v)!), identity());
  });

  it('is finite when looking straight up and when eye equals target', () => {
    const up = lookAt([0, -2, 0], [0, 3, 0]);
    for (const x of up) expect(Number.isFinite(x)).toBe(true);
    expectVec(transformPoint(up, [0, 3, 0]), [0, 0, -5]);
    expectVec(transformPoint(up, [1, 3, 0]), [1, 0, -5]);
    for (const x of lookAt([1, 1, 1], [1, 1, 1])) expect(Number.isFinite(x)).toBe(true);
  });
});

describe('normalMatrix', () => {
  it('keeps normals perpendicular under non-uniform scale', () => {
    const m = compose([3, 4, 5], [0, 0, 45], [4, 1, 1]);
    const n = normalMatrix(m);
    // A surface with tangent (1,1,0) and normal (1,-1,0).
    const tangent = transformDir(m, [1, 1, 0]);
    const normal = transformDir(n, [1, -1, 0]);
    expect(tangent[0] * normal[0] + tangent[1] * normal[1] + tangent[2] * normal[2]).toBeCloseTo(0, 5);
  });

  it('equals the rotation for a pure rotation and ignores translation', () => {
    const n = normalMatrix(compose([9, 9, 9], [10, 20, 30], [1, 1, 1]));
    expectMat(n, compose([0, 0, 0], [10, 20, 30], [1, 1, 1]));
  });

  it('falls back to the identity when singular', () => {
    expectMat(normalMatrix(scaling([1, 0, 1])), identity());
  });
});

describe('vectors', () => {
  it('transformDir ignores translation', () => {
    expectVec(transformDir(compose([5, 5, 5], [0, 0, 0], [2, 2, 2]), [1, 0, 0]), [2, 0, 0]);
  });

  it('normalize returns unit length and leaves zero alone', () => {
    expectVec(normalize([3, 0, 4]), [0.6, 0, 0.8]);
    expect(normalize([0, 0, 0])).toEqual([0, 0, 0]);
  });
});
