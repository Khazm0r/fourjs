// Small column-major 4x4 matrix library. Right-handed, Y up, angles in degrees.

export type Vec3 = readonly [number, number, number];
export type Mat4 = Float32Array; // column-major, 16 floats

const DEG = Math.PI / 180;

export type Matrix = Float32Array | Float64Array;

// GPU buffers use 32-bit elements. Measurements keep the same transforms in
// double precision so rounding a large translation cannot create penetration.
export function matrices<T extends Matrix>(ArrayType: new (length: number) => T) {
  function identity(): T {
    const m = new ArrayType(16);
    m[0] = 1;
    m[5] = 1;
    m[10] = 1;
    m[15] = 1;
    return m;
  }

  /** a * b */
  function multiply(a: T, b: T): T {
    const out = new ArrayType(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += a[k * 4 + r]! * b[c * 4 + k]!;
        out[c * 4 + r] = sum;
      }
    }
    return out;
  }

  /** T * R * S, where R = Rx * Ry * Rz (Euler XYZ, as in three.js). */
  function compose(pos: Vec3, rotDeg: Vec3, scale: Vec3): T {
    // Keep an unrotated transform exactly diagonal, including positive zeroes.
    if (rotDeg[0] === 0 && rotDeg[1] === 0 && rotDeg[2] === 0) {
      const m = scaling(scale);
      m.set(pos, 12);
      return m;
    }
    const a = Math.cos(rotDeg[0] * DEG);
    const b = Math.sin(rotDeg[0] * DEG);
    const c = Math.cos(rotDeg[1] * DEG);
    const d = Math.sin(rotDeg[1] * DEG);
    const e = Math.cos(rotDeg[2] * DEG);
    const f = Math.sin(rotDeg[2] * DEG);
    const [sx, sy, sz] = scale;
    const m = new ArrayType(16);
    m[0] = c * e * sx;
    m[1] = (a * f + b * e * d) * sx;
    m[2] = (b * f - a * e * d) * sx;
    m[4] = -c * f * sy;
    m[5] = (a * e - b * f * d) * sy;
    m[6] = (b * e + a * f * d) * sy;
    m[8] = d * sz;
    m[9] = -b * c * sz;
    m[10] = a * c * sz;
    m[12] = pos[0];
    m[13] = pos[1];
    m[14] = pos[2];
    m[15] = 1;
    return m;
  }

  function scaling(s: Vec3): T {
    const m = new ArrayType(16);
    m[0] = s[0];
    m[5] = s[1];
    m[10] = s[2];
    m[15] = 1;
    return m;
  }

  return { identity, multiply, compose, scaling };
}

export const { identity, multiply, compose, scaling } = matrices<Mat4>(Float32Array);

/** Vertical half extent one unit in front of the camera. Below minAspect
 * the frame expands vertically to preserve its horizontal extent. */
export function halfFrustum(fovYDeg: number, aspect: number, minAspect = 0): number {
  const half = Math.tan(fovYDeg * Math.PI / 360);
  return aspect > 0 && aspect < minAspect ? half * (minAspect / aspect) : half;
}

/** WebGPU clip space: depth 0 at near, 1 at far. The camera looks down -Z. */
export function perspective(fovYDeg: number, aspect: number, near: number, far: number, minAspect = 0): Mat4 {
  if (!(near > 0 && near < far && Number.isFinite(far))) throw new RangeError('camera needs 0 < near < far');
  const f = 1 / halfFrustum(fovYDeg, aspect, minAspect);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = far / (near - far);
  m[11] = -1;
  m[14] = near * (far / (near - far));
  return m;
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Orthographic projection for WebGPU clip space (depth 0..1), looking down -Z. */
export function ortho(left: number, right: number, bottom: number, top: number, near: number, far: number): Mat4 {
  const m = new Float32Array(16);
  m[0] = 2 / (right - left);
  m[5] = 2 / (top - bottom);
  m[10] = 1 / (near - far);
  m[12] = -(right + left) / (right - left);
  m[13] = -(top + bottom) / (top - bottom);
  m[14] = near / (near - far);
  m[15] = 1;
  return m;
}

/**
 * Camera axes for an eye looking at a target with up = +Y: unit vectors right (x), up (y)
 * and backward (z, from the target to the eye). Looking straight down puts -Z at the top
 * of the screen, straight up puts +Z there. An eye on its target looks along -Z.
 */
export function cameraAxes(eye: Vec3, target: Vec3): { x: Vec3; y: Vec3; z: Vec3 } {
  let z: Vec3 = [eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]];
  z = Math.hypot(z[0], z[1], z[2]) < 1e-12 ? [0, 0, 1] : normalize(z);
  let x = cross([0, 1, 0], z);
  if (Math.hypot(x[0], x[1], x[2]) < 1e-6) x = cross([0, 0, z[1] > 0 ? -1 : 1], z);
  x = normalize(x);
  return { x, y: cross(z, x), z };
}

/** View matrix with the axes of `cameraAxes`. */
export function lookAt(eye: Vec3, target: Vec3): Mat4 {
  const { x, y, z } = cameraAxes(eye, target);
  const m = new Float32Array(16);
  m[0] = x[0];
  m[4] = x[1];
  m[8] = x[2];
  m[1] = y[0];
  m[5] = y[1];
  m[9] = y[2];
  m[2] = z[0];
  m[6] = z[1];
  m[10] = z[2];
  m[12] = -dot(x, eye);
  m[13] = -dot(y, eye);
  m[14] = -dot(z, eye);
  m[15] = 1;
  return m;
}

/** True when the matrix mirrors (negative determinant of its upper 3x3), which reverses triangle winding. */
export function isMirrored(m: Mat4): boolean {
  const det =
    m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) +
    m[1]! * (m[6]! * m[8]! - m[4]! * m[10]!) +
    m[2]! * (m[4]! * m[9]! - m[5]! * m[8]!);
  return det < 0;
}

export function invert(m: Mat4): Mat4 | null {
  const a00 = m[0]!, a01 = m[1]!, a02 = m[2]!, a03 = m[3]!;
  const a10 = m[4]!, a11 = m[5]!, a12 = m[6]!, a13 = m[7]!;
  const a20 = m[8]!, a21 = m[9]!, a22 = m[10]!, a23 = m[11]!;
  const a30 = m[12]!, a31 = m[13]!, a32 = m[14]!, a33 = m[15]!;
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-20) return null;
  const s = 1 / det;
  const out = new Float32Array(16);
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * s;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * s;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * s;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * s;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * s;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * s;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * s;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * s;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * s;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * s;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * s;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * s;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * s;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * s;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * s;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * s;
  return out;
}

/** Inverse transpose of the upper 3x3 (translation dropped), as a Mat4. Identity if singular. */
export function normalMatrix(m: Mat4, out: Mat4 = new Float32Array(16)): Mat4 {
  const a = m[0]!, b = m[1]!, c = m[2]!;
  const d = m[4]!, e = m[5]!, f = m[6]!;
  const g = m[8]!, h = m[9]!, i = m[10]!;
  const c0 = e * i - f * h;
  const c1 = f * g - d * i;
  const c2 = d * h - e * g;
  const det = a * c0 + b * c1 + c * c2;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-20) {
    out.set(identity());
    return out;
  }
  const s = 1 / det;
  out[3] = out[7] = out[11] = out[12] = out[13] = out[14] = 0;
  // The inverse transpose is the cofactor matrix divided by the determinant.
  out[0] = c0 * s;
  out[1] = c1 * s;
  out[2] = c2 * s;
  out[4] = (c * h - b * i) * s;
  out[5] = (a * i - c * g) * s;
  out[6] = (b * g - a * h) * s;
  out[8] = (b * f - c * e) * s;
  out[9] = (c * d - a * f) * s;
  out[10] = (a * e - b * d) * s;
  out[15] = 1;
  return out;
}

/** Transforms a point (w = 1) and applies the perspective divide when the matrix is projective. */
export function transformPoint(m: Matrix, p: Vec3): Vec3 {
  const [x, y, z] = p;
  const ox = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
  const oy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
  const oz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  if (w === 1 || w === 0) return [ox, oy, oz];
  return [ox / w, oy / w, oz / w];
}

/** Transforms a direction (w = 0). The result is not normalized. */
export function transformDir(m: Mat4, d: Vec3): Vec3 {
  const [x, y, z] = d;
  return [
    m[0]! * x + m[4]! * y + m[8]! * z,
    m[1]! * x + m[5]! * y + m[9]! * z,
    m[2]! * x + m[6]! * y + m[10]! * z,
  ];
}

/** Returns the zero vector unchanged. */
export function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len === 0) return [0, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}
