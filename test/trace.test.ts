import { describe, it, expect } from 'vitest';
import { inflateSync } from 'node:zlib';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';
import { renderImage } from '../src/trace';
import { encodePng } from '../mcp/png';

function scene(src: string): Scene {
  const s = new Scene();
  const r = exec(s, src);
  if (r.startsWith('err')) throw new Error(r);
  return s;
}

const pixel = (img: { width: number; data: Uint8Array }, x: number, y: number): number[] =>
  Array.from(img.data.subarray((y * img.width + x) * 3, (y * img.width + x) * 3 + 3));

const byte = (linear: number) => Math.round(255 * (1.055 * linear ** (1 / 2.4) - 0.055));

describe('renderImage', () => {
  it('rejects invalid frame sizes and sample counts before rendering', () => {
    const { nodes } = new Scene();
    expect(() => renderImage(nodes, 1.5, 2)).toThrow('positive integers');
    expect(() => renderImage(nodes, 0, 2)).toThrow('positive integers');
    expect(() => renderImage(nodes, 2, 1, Infinity)).toThrow('finite');
  });

  it('fills an empty scene with the background colour', () => {
    const img = renderImage(scene('=scene bg=#804020').nodes, 8, 4);
    expect(img.data.length).toBe(8 * 4 * 3);
    expect(pixel(img, 0, 0)).toEqual([0x80, 0x40, 0x20]);
    expect(pixel(img, 7, 3)).toEqual([0x80, 0x40, 0x20]);
  });

  it('shades a lit surface as the shader does', () => {
    // At normal incidence with unit roughness, GGX contributes F0 / 4.
    // Diffuse gets the remaining 96% of the light at the dielectric surface.
    const s = scene('+cam camera pos=0,0,5 target=0; +w box size=20,20,1 color=white rough=1; +l light dir=0,0,-1 intensity=.5; =scene ambient=0');
    const expected = byte(.5 * (.96 + .04 / 4 * (1 + .04 * 2.259)));
    expect(pixel(renderImage(s.nodes, 9, 9, 1), 4, 4)).toEqual([expected, expected, expected]);
  });

  it('tints metallic highlights without adding diffuse ambient to a conductor', () => {
    const s = scene('camera 0 0 5; box #f00 metal=1 rough=.5; +l light dir=0,0,-1 intensity=.1; =scene ambient=1');
    const red = byte(.1 * 4 * (1 + 2.259 / 16));
    expect(pixel(renderImage(s.nodes, 1, 1, 1), 0, 0)).toEqual([red, 0, 0]);
    exec(s, '=l intensity=0');
    expect(pixel(renderImage(s.nodes, 1, 1, 1), 0, 0)).toEqual([0, 0, 0]);
  });

  it('returns the original dark sRGB channels under unit diffuse ambient', () => {
    const s = scene('camera 0 0 5; box #010b21; light intensity=0; =scene ambient=1');
    expect(pixel(renderImage(s.nodes, 1, 1, 1), 0, 0)).toEqual([1, 11, 33]);
  });

  it('increases dielectric reflectance at grazing incidence and keeps mirror highlights finite', () => {
    const s = scene('+cam camera 0 0 5 target=0,0,.5; +w box #000 rough=.7; +l light dir=0,0,-1 intensity=.1; =scene ambient=0');
    const red = () => pixel(renderImage(s.nodes, 1, 1, 1), 0, 0)[0]!;
    const front = red();
    exec(s, '=cam pos=4,0,2; =l dir=4,0,-1.5');
    expect(red()).toBeGreaterThan(front * 2);
    exec(s, '=w rough=0');
    expect(red()).toBe(255);
    exec(s, '=l kind=point pos=0,0,.5');
    expect(red()).toBe(0);
  });

  it('leaves a surface facing away from the light at ambient level', () => {
    const s = scene('+cam camera pos=0,0,5 target=0; +w box size=20,20,1 color=white; +l light dir=0,0,1; =scene ambient=.2');
    const expected = byte(0.2);
    expect(pixel(renderImage(s.nodes, 9, 9), 4, 4)[0]).toBe(expected);
  });

  it('draws the nearer object and respects visibility', () => {
    const s = scene('+cam camera pos=0,0,5 target=0; +back box pos=0,0,-2 size=20,20,1 color=blue; +front sphere r=1 color=red; =scene ambient=1');
    const centre = pixel(renderImage(s.nodes, 9, 9), 4, 4);
    expect(centre[0]).toBeGreaterThan(200);
    expect(centre[2]).toBeLessThan(80);
    exec(s, '=front visible=0');
    const behind = pixel(renderImage(s.nodes, 9, 9), 4, 4);
    expect(behind[2]).toBeGreaterThan(200);
    expect(behind[0]).toBeLessThan(80);
  });

  it('smooths edges with several rays per pixel', () => {
    // The frame spans x -15..15 at the wall; the wall ends at x=0, in the middle of the centre pixel.
    const s = scene('+cam camera pos=0,0,5 target=0 fov=90; +w box pos=-10,0,0 size=20,20,.001 color=white; =scene ambient=1 bg=#000');
    const img = renderImage(s.nodes, 3, 1, 4);
    expect(pixel(img, 0, 0)[0]).toBe(255);
    expect(pixel(img, 2, 0)[0]).toBe(0);
    expect(pixel(img, 1, 0)[0]).toBeGreaterThan(100);
    expect(pixel(img, 1, 0)[0]).toBeLessThan(155);
  });
});

describe('encodePng', () => {
  it('writes a valid 8-bit RGB PNG', () => {
    const rgb = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9]);
    const png = encodePng(2, 2, rgb);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(png.readUInt32BE(16)).toBe(2);
    expect(png.readUInt32BE(20)).toBe(2);
    expect([png[24], png[25]]).toEqual([8, 2]);
    const idatLength = png.readUInt32BE(33);
    expect(png.subarray(37, 41).toString('ascii')).toBe('IDAT');
    const raw = inflateSync(png.subarray(41, 41 + idatLength));
    expect([...raw]).toEqual([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 9, 9, 9]);
    expect(png.subarray(png.length - 8, png.length - 4).toString('ascii')).toBe('IEND');
  });
});

describe('shadows', () => {
  // Camera straight above a white floor, sun shining straight down, a small box floating over the centre.
  const BASE = '+cam camera pos=0,10,0 target=0 fov=60; +floor plane size=40 color=white rough=1; =scene ambient=.2';
  const ambient = byte(0.2);
  // Floor right of the box: the box covers x -1..1, the frame at the floor spans about -5.8..5.8.
  const floorAt = (s: Scene): number => pixel(renderImage(s.nodes, 21, 21), 13, 10)[0]!;
  const litFloor = (s: Scene): number => pixel(renderImage(s.nodes, 21, 21), 18, 10)[0]!;

  it('darkens what a sun cannot reach down to ambient', () => {
    // The sun leans along +X, so the box at the centre throws its shadow to the right.
    const s = scene(`${BASE}; +l light dir=1,-1,0; +b box pos=0,2,0 size=2,.2,2`);
    expect(floorAt(s)).toBe(ambient);
    expect(litFloor(s)).toBeGreaterThan(ambient + 60);
  });

  it('can be switched off per light', () => {
    const s = scene(`${BASE}; +l light dir=1,-1,0 shadow=0; +b box pos=0,2,0 size=2,.2,2`);
    expect(floorAt(s)).toBe(litFloor(s));
  });

  it('lets only the first sun cast one', () => {
    // The first sun shines straight down and puts the shadow under the box, out of sight.
    // If the second, leaning sun cast one too, the spot to the right would lose its light.
    const one = scene(`${BASE}; +l light dir=0,-1,0 intensity=.3; +m light dir=1,-1,0 intensity=.3; +b box pos=0,2,0 size=2,.2,2`);
    expect(Math.abs(floorAt(one) - litFloor(one))).toBeLessThanOrEqual(2);
  });

  it('gives point lights no shadow', () => {
    const s = scene(`${BASE}; +l light kind=point pos=-6,6,0 intensity=40; +b box pos=0,2,0 size=2,.2,2`);
    const img = renderImage(s.nodes, 21, 21);
    expect(pixel(img, 13, 10)[0]).toBeGreaterThan(ambient + 20);
  });

  it('does not let a flat floor shadow itself', () => {
    const s = scene(`${BASE}; +l light dir=1,-3,.5`);
    const img = renderImage(s.nodes, 21, 21);
    for (const [x, y] of [[1, 1], [10, 10], [19, 19], [3, 17]] as const) expect(pixel(img, x, y)[0]).toBeGreaterThan(ambient + 60);
  });
});
