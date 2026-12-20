import { describe, it, expect } from 'vitest';
import {
  TYPES,
  MESH_TYPES,
  COLOR_NAMES,
  coerce,
  formatNum,
  formatValue,
  formatDefault,
  isDefault,
  suggest,
  resolve,
  colorToLinear,
} from '../src/schema';
import type { NodeType, PropSpec } from '../src/types';

function spec(type: NodeType, key: string): PropSpec {
  const s = TYPES[type][key];
  if (!s) throw new Error(`no ${type}.${key}`);
  return s;
}

describe('TYPES', () => {
  it('lists props in schema order', () => {
    expect(Object.keys(TYPES.box)).toEqual([
      'pos', 'rot', 'scale', 'parent', 'visible', 'prefab', 'color', 'metal', 'rough', 'size',
    ]);
    expect(Object.keys(TYPES.sphere).slice(-1)).toEqual(['r']);
    expect(Object.keys(TYPES.cylinder).slice(-2)).toEqual(['r', 'h']);
    expect(Object.keys(TYPES.plane).slice(-1)).toEqual(['size']);
    expect(Object.keys(TYPES.group)).toEqual(['pos', 'rot', 'scale', 'parent', 'visible', 'prefab']);
    expect(Object.keys(TYPES.light)).toEqual([
      'kind', 'pos', 'dir', 'color', 'intensity', 'parent', 'visible', 'shadow',
    ]);
    expect(Object.keys(TYPES.camera)).toEqual(['pos', 'target', 'fov', 'minAspect', 'near', 'far', 'parent']);
    expect(Object.keys(TYPES.scene)).toEqual(['bg', 'ambient', 'cam']);
  });

  it('prints the help line of the spec for box', () => {
    const line = Object.entries(TYPES.box)
      .map(([k, s]) => `${k}=${formatDefault(s)}`)
      .join(' ');
    expect(line).toBe('pos=0 rot=0 scale=1 parent=none visible=1 prefab=0 color=#ccc metal=0 rough=.5 size=1');
  });

  it('has the documented defaults', () => {
    const defaults = (type: NodeType): string =>
      Object.entries(TYPES[type])
        .map(([k, s]) => `${k}=${formatDefault(s)}`)
        .join(' ');
    expect(defaults('plane')).toContain('size=10');
    expect(defaults('cylinder')).toContain('r=.5 h=1');
    expect(defaults('light')).toBe(
      'kind=sun pos=0 dir=-1,-2,-1 color=#fff intensity=1 parent=none visible=1 shadow=1',
    );
    expect(defaults('camera')).toBe('pos=4,3,6 target=0 fov=50 minAspect=0 near=.1 far=1000 parent=none');
    expect(defaults('scene')).toBe('bg=#1a1d23 ambient=.25 cam=none');
  });

  it('gives every prop a doc and marks cam as a camera ref', () => {
    for (const specs of Object.values(TYPES)) {
      for (const s of Object.values(specs)) expect(s.doc.length).toBeGreaterThan(0);
    }
    expect(spec('scene', 'cam').refType).toBe('camera');
    expect(spec('box', 'parent').refType).toBeUndefined();
  });

  it('exports the mesh types', () => {
    expect(MESH_TYPES).toEqual(['box', 'sphere', 'cylinder', 'plane', 'cone', 'wedge', 'prism']);
  });
});

describe('coerce num', () => {
  const rough = spec('box', 'rough');
  const r = spec('sphere', 'r');

  it('parses strings and numbers', () => {
    expect(coerce(rough, '.5', 'rough')).toBe(0.5);
    expect(coerce(rough, 0.25, 'rough')).toBe(0.25);
    expect(coerce(r, '2', 'r')).toBe(2);
    expect(coerce(spec('group', 'pos'), '-1.5', 'pos')).toEqual([-1.5, -1.5, -1.5]);
    expect(coerce(r, '1e1', 'r')).toBe(10);
  });

  it('rounds to the 4 decimals the format can print', () => {
    expect(coerce(rough, '0.50000001', 'rough')).toBe(0.5);
    expect(coerce(rough, 0.123456, 'rough')).toBe(0.1235);
    expect(Object.is(coerce(rough, '-0', 'rough'), 0)).toBe(true);
  });

  it('accepts inclusive range edges', () => {
    expect(coerce(rough, '0', 'rough')).toBe(0);
    expect(coerce(rough, '1', 'rough')).toBe(1);
    expect(coerce(spec('camera', 'fov'), 1, 'fov')).toBe(1);
    expect(coerce(spec('camera', 'fov'), 179, 'fov')).toBe(179);
    expect(coerce(spec('light', 'intensity'), 0, 'intensity')).toBe(0);
    expect(coerce(spec('scene', 'ambient'), '0', 'ambient')).toBe(0);
  });

  it('rejects values outside a closed range', () => {
    expect(() => coerce(rough, '2', 'rough')).toThrow('rough=2 out of range 0..1');
    expect(() => coerce(rough, -0.1, 'rough')).toThrow('rough=-.1 out of range 0..1');
    expect(() => coerce(spec('camera', 'fov'), '0', 'fov')).toThrow('fov=0 out of range 1..179');
    expect(() => coerce(spec('camera', 'fov'), 180, 'fov')).toThrow('fov=180 out of range 1..179');
  });

  it('enforces the exclusive minimum', () => {
    expect(() => coerce(r, '0', 'r')).toThrow('r must be > 0');
    expect(() => coerce(r, -1, 'r')).toThrow('r must be > 0');
    expect(() => coerce(r, '1e-7', 'r')).toThrow('r=1e-7 is below the smallest step .0001');
    expect(coerce(r, '.0001', 'r')).toBe(0.0001);
    expect(() => coerce(spec('camera', 'near'), 0, 'near')).toThrow('near must be > 0');
    expect(() => coerce(spec('cylinder', 'h'), '0', 'h')).toThrow('h must be > 0');
  });

  it('enforces an inclusive minimum without a maximum', () => {
    expect(() => coerce(spec('light', 'intensity'), '-1', 'intensity')).toThrow(
      'intensity must be >= 0',
    );
  });

  it('rejects things that are not numbers', () => {
    expect(() => coerce(r, 'abc', 'r')).toThrow("bad number 'abc' for r");
    expect(() => coerce(r, '', 'r')).toThrow("bad number '' for r");
    expect(() => coerce(r, '1,2', 'r')).toThrow("bad number '1,2' for r");
    expect(() => coerce(r, '0x10', 'r')).toThrow("bad number '0x10' for r");
    expect(() => coerce(r, NaN, 'r')).toThrow("bad number 'NaN' for r");
    expect(() => coerce(r, Infinity, 'r')).toThrow("bad number 'Infinity' for r");
    expect(() => coerce(r, true, 'r')).toThrow("bad number 'true' for r");
    expect(() => coerce(r, [1], 'r')).toThrow("bad number '1' for r");
  });
});

describe('coerce vec', () => {
  const pos = spec('box', 'pos');
  const size3 = spec('box', 'size');
  const size2 = spec('plane', 'size');

  it('parses vec3 and vec2', () => {
    expect(coerce(pos, '1,2,3', 'pos')).toEqual([1, 2, 3]);
    expect(coerce(pos, [1, -2, 0.5], 'pos')).toEqual([1, -2, 0.5]);
    expect(coerce(size2, '4,.5', 'size')).toEqual([4, 0.5]);
    expect(coerce(size2, [4, 8], 'size')).toEqual([4, 8]);
  });

  it('fills every component from a single number', () => {
    expect(coerce(size3, '2', 'size')).toEqual([2, 2, 2]);
    expect(coerce(size3, 2, 'size')).toEqual([2, 2, 2]);
    expect(coerce(size3, [2], 'size')).toEqual([2, 2, 2]);
    expect(coerce(size2, '3', 'size')).toEqual([3, 3]);
  });

  it('reports a wrong component count', () => {
    expect(() => coerce(pos, '1,2', 'pos')).toThrow('pos needs 3 numbers, got 2');
    expect(() => coerce(pos, [1, 2, 3, 4], 'pos')).toThrow('pos needs 3 numbers, got 4');
    expect(() => coerce(size2, '1,2,3', 'size')).toThrow('size needs 2 numbers, got 3');
    expect(() => coerce(pos, [], 'pos')).toThrow('pos needs 3 numbers, got 0');
  });

  it('reports a bad component', () => {
    expect(() => coerce(pos, '1,x,3', 'pos')).toThrow("bad number 'x' for pos");
    expect(() => coerce(pos, '1,,3', 'pos')).toThrow("bad number '' for pos");
    expect(() => coerce(pos, true, 'pos')).toThrow("bad number 'true' for pos");
  });

  it('applies the range to every component', () => {
    expect(() => coerce(size3, '1,0,1', 'size')).toThrow('size must be > 0');
    expect(() => coerce(size3, 0, 'size')).toThrow('size must be > 0');
    expect(() => coerce(size2, [1, -1], 'size')).toThrow('size must be > 0');
    expect(coerce(pos, '-5,0,5', 'pos')).toEqual([-5, 0, 5]);
  });

  it('does not alias the input array', () => {
    const input = [1, 2, 3];
    const out = coerce(pos, input, 'pos');
    expect(out).not.toBe(input);
  });
});

describe('coerce color', () => {
  const color = spec('box', 'color');

  it('normalizes hex to lowercase and the short form', () => {
    expect(coerce(color, '#FF0000', 'color')).toBe('#f00');
    expect(coerce(color, '#ABC', 'color')).toBe('#abc');
    expect(coerce(color, '#1A1D23', 'color')).toBe('#1a1d23');
    expect(coerce(color, '#aabbcc', 'color')).toBe('#abc');
    expect(coerce(color, '#aabbcd', 'color')).toBe('#aabbcd');
  });

  it('knows every named color', () => {
    const names = [
      'red', 'green', 'blue', 'white', 'black', 'gray', 'yellow', 'orange',
      'purple', 'cyan', 'magenta', 'brown', 'pink',
    ];
    expect(Object.keys(COLOR_NAMES).sort()).toEqual([...names].sort());
    for (const name of names) {
      expect(COLOR_NAMES[name]).toMatch(/^#[0-9a-f]{6}$/);
      expect(coerce(color, name, 'color')).toMatch(/^#[0-9a-f]{3}$/);
    }
    expect(coerce(color, 'red', 'color')).toBe('#f00');
    expect(coerce(color, 'White', 'color')).toBe('#fff');
    expect(coerce(color, 'black', 'bg')).toBe('#000');
  });

  it('rejects unknown colors with a suggestion', () => {
    expect(() => coerce(color, 'redd', 'color')).toThrow(
      "color 'redd' not recognized; did you mean 'red'?",
    );
    expect(() => coerce(color, 'grey', 'color')).toThrow("did you mean 'gray'?");
  });

  it('rejects malformed colors without a suggestion', () => {
    expect(() => coerce(color, '#12', 'color')).toThrow("color '#12' not recognized");
    expect(() => coerce(color, '#ggg', 'color')).toThrow("color '#ggg' not recognized");
    expect(() => coerce(color, 'turquoise', 'color')).toThrow("color 'turquoise' not recognized");
    expect(() => coerce(color, 5, 'color')).toThrow("color '5' not recognized");
    expect(() => coerce(color, 'constructor', 'color')).toThrow('not recognized');
    for (const bad of ['#12', 'turquoise']) {
      expect(() => coerce(color, bad, 'color')).not.toThrow('did you mean');
    }
  });
});

describe('coerce bool', () => {
  const visible = spec('box', 'visible');

  it('accepts 1 0 true false on off', () => {
    for (const t of ['1', 'true', 'on', 'ON', true, 1]) {
      expect(coerce(visible, t, 'visible')).toBe(true);
    }
    for (const f of ['0', 'false', 'off', 'False', false, 0]) {
      expect(coerce(visible, f, 'visible')).toBe(false);
    }
  });

  it('rejects everything else', () => {
    expect(() => coerce(visible, 'yes', 'visible')).toThrow("bad bool 'yes' for visible");
    expect(() => coerce(visible, 2, 'visible')).toThrow("bad bool '2' for visible");
    expect(() => coerce(visible, [1], 'visible')).toThrow("bad bool '1' for visible");
  });
});

describe('coerce enum', () => {
  const kind = spec('light', 'kind');

  it('accepts listed values', () => {
    expect(coerce(kind, 'sun', 'kind')).toBe('sun');
    expect(coerce(kind, 'point', 'kind')).toBe('point');
    expect(coerce(kind, 'Point', 'kind')).toBe('point');
  });

  it('rejects other values, with a suggestion when one is close', () => {
    expect(() => coerce(kind, 'sunn', 'kind')).toThrow(
      "kind 'sunn' not recognized; did you mean 'sun'?",
    );
    expect(() => coerce(kind, 'spot', 'kind')).toThrow("kind 'spot' not recognized; use sun|point");
    expect(() => coerce(kind, 3, 'kind')).toThrow("kind '3' not recognized; use sun|point");
  });
});

describe('coerce ref', () => {
  it('returns the id unchanged', () => {
    expect(coerce(spec('box', 'parent'), 'car', 'parent')).toBe('car');
    expect(coerce(spec('scene', 'cam'), 'Cam_1', 'cam')).toBe('Cam_1');
    expect(coerce(spec('box', 'parent'), 'none', 'parent')).toBe('none');
  });

  it('rejects values that are not ids', () => {
    expect(() => coerce(spec('box', 'parent'), 5, 'parent')).toThrow("bad id '5' for parent");
    expect(() => coerce(spec('box', 'parent'), '', 'parent')).toThrow("bad id '' for parent");
  });
});

describe('formatNum', () => {
  it('drops trailing and leading zeros', () => {
    expect(formatNum(0.5)).toBe('.5');
    expect(formatNum(-0.25)).toBe('-.25');
    expect(formatNum(2)).toBe('2');
    expect(formatNum(0)).toBe('0');
    expect(formatNum(10)).toBe('10');
    expect(formatNum(100.5)).toBe('100.5');
    expect(formatNum(-3)).toBe('-3');
    expect(formatNum(1000)).toBe('1000');
  });

  it('never prints -0', () => {
    expect(formatNum(-0)).toBe('0');
    expect(formatNum(-0.00001)).toBe('0');
    expect(formatNum(-1e-7)).toBe('0');
  });

  it('rounds to 4 decimals', () => {
    expect(formatNum(0.50000001)).toBe('.5');
    expect(formatNum(1e-7)).toBe('0');
    expect(formatNum(1 / 3)).toBe('.3333');
    expect(formatNum(2 / 3)).toBe('.6667');
    expect(formatNum(0.0001)).toBe('.0001');
    expect(formatNum(0.00005)).toBe('.0001');
    expect(formatNum(0.00004)).toBe('0');
    expect(formatNum(1.99999)).toBe('2');
    expect(formatNum(-1.23456)).toBe('-1.2346');
    expect(formatNum(0.1 + 0.2)).toBe('.3');
    expect(formatNum(123456.7891)).toBe('123456.7891');
  });
});

describe('formatValue', () => {
  it('collapses vectors with equal components', () => {
    expect(formatValue([2, 2, 2])).toBe('2');
    expect(formatValue([10, 10])).toBe('10');
    expect(formatValue([0, -0, 1e-7])).toBe('0');
    expect(formatValue([0.5, 0.50000001, 0.5])).toBe('.5');
  });

  it('joins other vectors with commas', () => {
    expect(formatValue([1, 2, 3])).toBe('1,2,3');
    expect(formatValue([-1, -2, -1])).toBe('-1,-2,-1');
    expect(formatValue([0.5, 0, -0.25])).toBe('.5,0,-.25');
    expect(formatValue([4, 0.5])).toBe('4,.5');
  });

  it('formats scalars, bools, colors and ids', () => {
    expect(formatValue(0.5)).toBe('.5');
    expect(formatValue(true)).toBe('1');
    expect(formatValue(false)).toBe('0');
    expect(formatValue('#ff0000')).toBe('#f00');
    expect(formatValue('#FFAA00')).toBe('#fa0');
    expect(formatValue('#1a1d23')).toBe('#1a1d23');
    expect(formatValue('#ccc')).toBe('#ccc');
    expect(formatValue('wheel2')).toBe('wheel2');
    expect(formatValue('point')).toBe('point');
  });
});

describe('formatDefault and isDefault', () => {
  it('prints none for refs', () => {
    expect(formatDefault(spec('box', 'parent'))).toBe('none');
    expect(formatDefault(spec('scene', 'cam'))).toBe('none');
  });

  it('prints defaults canonically', () => {
    expect(formatDefault(spec('box', 'rough'))).toBe('.5');
    expect(formatDefault(spec('box', 'visible'))).toBe('1');
    expect(formatDefault(spec('light', 'kind'))).toBe('sun');
    expect(formatDefault(spec('light', 'dir'))).toBe('-1,-2,-1');
  });

  it('compares by canonical form', () => {
    expect(isDefault(spec('box', 'color'), '#cccccc')).toBe(true);
    expect(isDefault(spec('box', 'color'), '#ccc')).toBe(true);
    expect(isDefault(spec('box', 'color'), '#ccd')).toBe(false);
    expect(isDefault(spec('box', 'size'), [1, 1, 1])).toBe(true);
    expect(isDefault(spec('box', 'size'), [1, 1, 1.00001])).toBe(true);
    expect(isDefault(spec('box', 'size'), [1, 2, 1])).toBe(false);
    expect(isDefault(spec('box', 'rough'), 0.5)).toBe(true);
    expect(isDefault(spec('box', 'rough'), 0.6)).toBe(false);
    expect(isDefault(spec('box', 'visible'), true)).toBe(true);
    expect(isDefault(spec('box', 'visible'), false)).toBe(false);
    expect(isDefault(spec('light', 'kind'), 'sun')).toBe(true);
    expect(isDefault(spec('light', 'kind'), 'point')).toBe(false);
  });

  it('never treats a set ref as default', () => {
    expect(isDefault(spec('box', 'parent'), 'car')).toBe(false);
  });

  it('agrees with coerce for every default', () => {
    for (const specs of Object.values(TYPES)) {
      for (const [key, s] of Object.entries(specs)) {
        if (s.def === undefined) continue;
        expect(isDefault(s, coerce(s, formatDefault(s), key))).toBe(true);
      }
    }
  });
});

describe('suggest', () => {
  const types = Object.keys(TYPES);

  it('finds the closest candidate', () => {
    expect(suggest('bx', types)).toBe('box');
    expect(suggest('colour', Object.keys(TYPES.box))).toBe('color');
    expect(suggest('wheel3', ['wheel1', 'wheel2', 'body'])).toBe('wheel1');
    expect(suggest('lst', ['ls', 'get', 'bounds', 'diff', 'rev', 'help'])).toBe('ls');
    expect(suggest('sphre', types)).toBe('sphere');
    expect(suggest('cilinder', types)).toBe('cylinder');
    expect(suggest('BOX', types)).toBe('box');
  });

  it('prefers the smaller distance', () => {
    expect(suggest('wheel2x', ['wheelyy', 'wheel2'])).toBe('wheel2');
  });

  it('returns undefined beyond distance 2', () => {
    expect(suggest('teapot', types)).toBeUndefined();
    expect(suggest('abcdef', ['abc'])).toBeUndefined();
    expect(suggest('x', [])).toBeUndefined();
  });

  it('requires the distance to be smaller than the word', () => {
    expect(suggest('x', ['y', 'r'])).toBeUndefined();
    expect(suggest('ab', ['cd'])).toBeUndefined();
    expect(suggest('', ['r', 'h'])).toBeUndefined();
    expect(suggest('rr', ['r'])).toBe('r');
  });

  it('accepts any iterable', () => {
    expect(suggest('cam', new Map([['cam1', 1]]).keys())).toBe('cam1');
    expect(suggest('cam', new Set(['cam2']))).toBe('cam2');
  });
});

describe('resolve', () => {
  it('fills defaults and leaves unset refs out', () => {
    const r = resolve({ id: 'a', type: 'box', props: {} });
    expect(r).toEqual({
      pos: [0, 0, 0],
      rot: [0, 0, 0],
      scale: [1, 1, 1],
      visible: true,
      prefab: false,
      color: '#ccc',
      metal: 0,
      rough: 0.5,
      size: [1, 1, 1],
    });
    expect('parent' in r).toBe(false);
  });

  it('lets props win over defaults', () => {
    const r = resolve({
      id: 'w',
      type: 'cylinder',
      props: { r: 2, parent: 'car', color: '#f00', pos: [1, 2, 3] },
    });
    expect(r.r).toBe(2);
    expect(r.h).toBe(1);
    expect(r.parent).toBe('car');
    expect(r.color).toBe('#f00');
    expect(r.pos).toEqual([1, 2, 3]);
  });

  it('covers light, camera and scene', () => {
    expect(resolve({ id: 'l', type: 'light', props: {} })).toEqual({
      kind: 'sun',
      pos: [0, 0, 0],
      dir: [-1, -2, -1],
      color: '#fff',
      intensity: 1,
      visible: true,
      shadow: true,
    });
    expect(resolve({ id: 'c', type: 'camera', props: { fov: 70 } })).toEqual({
      pos: [4, 3, 6],
      target: [0, 0, 0],
      fov: 70,
      minAspect: 0,
      near: 0.1,
      far: 1000,
    });
    expect(resolve({ id: 'scene', type: 'scene', props: { cam: 'c' } })).toEqual({
      bg: '#1a1d23',
      ambient: 0.25,
      cam: 'c',
    });
  });

  it('returns a fresh object each time', () => {
    const node = { id: 'g', type: 'group', props: {} } as const;
    expect(resolve(node)).not.toBe(resolve(node));
  });
});

describe('colorToLinear', () => {
  it('converts the primaries', () => {
    expect(colorToLinear('#f00')).toEqual([1, 0, 0]);
    expect(colorToLinear('#00ff00')).toEqual([0, 1, 0]);
    expect(colorToLinear('#fff')).toEqual([1, 1, 1]);
    expect(colorToLinear('#000')).toEqual([0, 0, 0]);
  });

  it('applies the sRGB transfer function', () => {
    const [r, g, b] = colorToLinear('#808080');
    expect(r).toBeCloseTo(0.21586, 4);
    expect(g).toBeCloseTo(r, 10);
    expect(b).toBeCloseTo(r, 10);
    expect(colorToLinear('#010101')[0]).toBeCloseTo(1 / 255 / 12.92, 8);
    expect(colorToLinear('#ccc')[0]).toBeCloseTo(0.6038, 4);
  });

  it('treats #rgb and #rrggbb alike, in any case', () => {
    expect(colorToLinear('#abc')).toEqual(colorToLinear('#aabbcc'));
    expect(colorToLinear('#ABC')).toEqual(colorToLinear('#aabbcc'));
    expect(colorToLinear('#1a1d23')[2]).toBeGreaterThan(colorToLinear('#1a1d23')[0]);
  });

  it('accepts names and falls back to black', () => {
    expect(colorToLinear('red')).toEqual([1, 0, 0]);
    expect(colorToLinear('nope')).toEqual([0, 0, 0]);
  });
});
