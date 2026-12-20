import type { Landscape, Village } from '../landscape';
import type { Vec3 } from '../math';

// Static interleaved positions and albedo, just like the terrain surface.
class Mesh {
  private data: number[] = [];
  vertex(p: Vec3, color: number) {
    this.data.push(...p, (color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255);
  }
  triangle(a: Vec3, b: Vec3, c: Vec3, color: number) {
    this.vertex(a, color); this.vertex(b, color); this.vertex(c, color);
  }
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: number) {
    this.triangle(a, b, c, color); this.triangle(a, c, d, color);
  }
  box(x: number, y: number, z: number, w: number, h: number, d: number, color: number) {
    const p = (a: number, b: number, c: number): Vec3 => [x + a * w / 2, y + b * h, z + c * d / 2];
    for (const sign of [-1, 1]) {
      this.quad(p(sign, 0, -1), p(sign, 0, 1), p(sign, 1, 1), p(sign, 1, -1), color);
      this.quad(p(-1, 0, sign), p(1, 0, sign), p(1, 1, sign), p(-1, 1, sign), color);
    }
    this.quad(p(-1, 1, -1), p(1, 1, -1), p(1, 1, 1), p(-1, 1, 1), color);
  }
  finish() { return new Float32Array(this.data); }
}

export function waterways(plan: Landscape) {
  const mesh = new Mesh(), levels = plan.levels;
  const n = Math.sqrt(levels.length) - 1;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * (n + 1) + i;
    // The full one-vertex bank around each channel supports every
    // adjacent triangle. Do not extrapolate water over dry neighbours.
    if (levels[k] === -Infinity || levels[k + 1] === -Infinity ||
        levels[k + n + 1] === -Infinity || levels[k + n + 2] === -Infinity) continue;
    for (const index of [k, k + n + 1, k + 1, k + 1, k + n + 1, k + n + 2]) {
      const { x, z } = plan.point(index);
      mesh.vertex([x, levels[index]!, z], 0x207e94);
    }
  }
  return mesh.finish();
}

export function buildings(v: Village) {
  const m = new Mesh(), { x, y, z, half } = v;
  const wood = 0x59362a, stone = 0x948679, path = 0xcaa971;
  const offset = ((half - 5) / 8) % 2 ? 0 : 8;
  const spine = x + 8 - offset;
  m.box(spine, y, z, 3.6, .05, half * 2, path);
  for (const lane of v.lanes) m.box(x, y, lane, half * 2 - 5, .04, 3.5, path);

  for (const h of v.houses) {
    const { x: cx, z: cz, width: w, depth: d, height, facing: f } = h;
    const eave = y + height, peak = eave + d * .42, front = cz + d / 2 * f;
    const back = cz - d / 2 * f;
    const roofX = w / 2 + .55, roofZ = d / 2 + .62;
    m.box(cx, y - .3, cz, w + .25, .93, d + .25, stone);
    m.box(cx, y + .6, cz, w, height - .6, d, h.wall);
    for (const s of [-1, 1]) {
      const end = cx + s * w / 2;
      m.triangle([end, eave, cz - d / 2], [end, eave, cz + d / 2], [end, peak, cz], h.wall);
      m.quad([cx - roofX, peak, cz], [cx + roofX, peak, cz],
        [cx + roofX, eave - .5, cz + s * roofZ], [cx - roofX, eave - .5, cz + s * roofZ], h.roof);
      m.box(cx, eave - .62, cz + s * roofZ, 2 * roofX, .16, .15, wood);
      for (const side of [-1, 1]) m.box(end, y, cz + side * d / 2, .22, height, .22, wood);
      m.box(end, eave - .36, cz, .15, .22, d, wood);
      m.box(end, eave - .15, cz, .16, peak - eave, .22, wood);
      m.box(cx + s * w * .16, y + .56, back, .19, height - .56, .19, wood);
    }
    m.box(cx, peak - .1, cz, roofX * 2 + .12, .23, .23, wood);
    m.box(cx - w * .27, eave + .4, cz + .93, .76, peak - eave + .35, .76, 0x845d48);
    m.box(cx - w * .27, peak + .74, cz + .93, .93, .22, .93, stone);
    m.box(cx, y, front, 1.48, 2.45, .35, wood);
    m.box(cx, y + .16, front + f * .2, 1.12, 2.06, .12, 0x955833);
    m.box(cx, y, front + f * .49, 2, .24, 1, stone);
    if (height > 5) m.box(cx, y + 3.03, cz, w + .2, .24, d + .2, wood);
    for (let floor = 0; floor < (height > 5 ? 2 : 1); floor++) {
      for (const side of [-1, 1]) {
        const wx = cx + side * w * .29, wy = y + 1.21 + floor * 2.68;
        m.box(wx, wy, front, 1.35, 1.38, .26, wood);
        m.box(wx, wy + .13, front + f * .15, 1.09, 1.1, .1, 0xffcf70);
        m.box(wx, wy, front + f * .22, .1, 1.34, .06, wood);
        m.box(wx, wy + .69, front + f * .22, 1.28, .09, .06, wood);
        m.box(wx, wy, back, 1.3, 1.31, .19, wood);
        m.box(wx, wy + .12, back - f * .13, 1.04, 1.04, .11, 0x637581);
        m.box(wx, wy, back - f * .2, .09, 1.29, .08, wood);
        m.box(wx, wy - .09, back - f * .2, 1.56, .14, .25, wood);
        m.box(cx + side * w / 2, wy, cz, .17, 1.36, 1.2, wood);
        m.box(cx + side * (w / 2 + .1), wy + .12, cz, .14, 1.1, .95, 0xf6c978);
        m.box(cx + side * (w / 2 + .19), wy, cz, .08, 1.36, .12, wood);
      }
    }
    // A small garden on the side opposite the road.
    const garden = back - f * 1.9;
    m.box(cx, y, garden, w - .8, .13, 2.5, 0x866342);
    for (let row = -1; row <= 1; row++) {
      m.box(cx, y + .12, garden + row * .74, w - 1.15, .28, .5, row === 0 ? 0x57933d : 0x88aa44);
    }
    for (const side of [-1, 1]) {
      m.box(cx + side * (w / 2 - .2), y, garden, .18, .8, .18, wood);
      m.box(cx + side * (w / 2 - .2), y + .49, garden, .12, .16, 3.1, wood);
    }
    const lane = v.lanes.reduce((a, b) => Math.abs(a - front) < Math.abs(b - front) ? a : b);
    m.box(cx, y, (lane + front) / 2, 1.5, .03, Math.abs(lane - front), path);
  }
  // The omitted central lot is a village green with a roofed well.
  const px = x + offset, pz = z + offset;
  m.box(px, y, pz, 13, .07, 13, 0xc5ac86);
  m.box(px, y, pz, 3.5, 1.05, 2.8, stone);
  m.box(px, y + 1.05, pz, 2.9, .04, 2.2, 0x284d52);
  for (const s of [-1, 1]) {
    m.box(px + s * 1.46, y, pz, .24, 3.5, .24, wood);
    m.quad([px - 2, y + 3.8, pz], [px + 2, y + 3.8, pz],
      [px + 2, y + 2.5, pz + 1.85 * s], [px - 2, y + 2.5, pz + 1.85 * s], 0x8c4031);
  }
  return m.finish();
}
