import { describe, expect, it, vi } from 'vitest';
import { Scene, exec } from '../src';
import { INSTANCE_FLOATS } from '../src/render/instances';
import { JOINT_FLOATS } from '../src/render/motion';
import { GLOBALS_FLOATS, SHADOW_SIZE } from '../src/render/renderer';
import { WebGLRenderer } from '../src/render/webgl';

// Model VAO-local stream offsets, uploads and object lifetimes. GLSL and
// the resulting pixels are checked separately in a real browser.
function canvasRecorder() {
  const live = new Set<object>();
  const create = (): object | null => {
    const handle = {};
    live.add(handle);
    return handle;
  };
  function free(handle: object) {
    if (!live.delete(handle)) throw new Error('duplicate or unknown WebGL deletion');
  }
  const draws: string[] = [];
  const bases = new Map<object, number>();
  let vao: object, clockwise = false, depth = false;
  const idle = () => {};
  const gl = {
    drawingBufferWidth: 480, drawingBufferHeight: 270,
    UNIFORM_BUFFER: 1, ARRAY_BUFFER: 2, ELEMENT_ARRAY_BUFFER: 3, CW: 4, CCW: 5, DEPTH_COMPONENT32F: 6,
    TEXTURE_2D: 7, RGBA: 8, UNSIGNED_BYTE: 9,
    isContextLost: vi.fn(() => false),
    createProgram: create, deleteProgram: free, linkProgram: vi.fn(), useProgram: idle,
    createShader: vi.fn(create), shaderSource: idle, compileShader: idle, attachShader: idle, deleteShader: free,
    getProgramParameter: vi.fn(() => true), getProgramInfoLog: () => 'link error', getAttachedShaders: () => [],
    getUniformBlockIndex: () => 0, uniformBlockBinding: idle, getUniformLocation: idle, uniform1i: idle,
    createBuffer: vi.fn(create), deleteBuffer: free, bindBuffer: idle, bindBufferBase: idle,
    bufferData: vi.fn(), bufferSubData: vi.fn(),
    createFramebuffer: create, deleteFramebuffer: free, framebufferTexture2D: idle,
    bindFramebuffer: (_target: number, fb: object | null) => { depth = !!fb; },
    createTexture: create, bindTexture: idle, deleteTexture: free, texStorage2D: vi.fn(),
    texParameteri: idle, activeTexture: idle, drawBuffers: idle, readBuffer: idle,
    createVertexArray: create, deleteVertexArray: free, bindVertexArray: (v: object) => { vao = v; },
    enableVertexAttribArray: idle, vertexAttribDivisor: vi.fn(),
    vertexAttribPointer: (attr: number, _size: number, _type: number, _norm: boolean, stride: number, offset: number) => {
      if (attr === 2) bases.set(vao, offset / stride);
    },
    frontFace: (mode: number) => { clockwise = mode === gl.CW; },
    drawElementsInstanced: (_mode: number, _n: number, _type: number, _start: number, count: number) =>
      draws.push(`${depth ? 'depth' : clockwise ? 'cw' : 'ccw'} ${bases.get(vao)}+${count}`),
    flush: vi.fn(), enable: idle, disable: idle, clear: idle, clearColor: idle, polygonOffset: idle,
    viewport: vi.fn(), readPixels: vi.fn(),
  };
  const getContext = vi.fn(() => gl);
  const canvas = Object.assign(new EventTarget(), { getContext, width: 480, height: 270 }) as unknown as HTMLCanvasElement;
  return { canvas, getContext, gl, live, draws };
}

function open(source: string) {
  const scene = new Scene();
  expect(exec(scene, source)).toBe('ok r1');
  return scene;
}

describe('manual WebGL2 renderer', () => {
  it('links before packing, draws both passes with a resident palette, and waits only on demand', async () => {
    const { canvas, gl, getContext, draws, live } = canvasRecorder();
    const scene = open('+g group; +g/b box x2 *12; +spin anim g ry 0 360 4');
    let time = 0;
    const renderer = WebGLRenderer.create(canvas, scene, () => time);
    expect(getContext).toHaveBeenCalledWith('webgl2', { alpha: false, antialias: true, depth: true });
    expect(gl.linkProgram).toHaveBeenCalledTimes(2);
    expect(gl.flush).toHaveBeenCalledOnce();
    expect(gl.getProgramParameter).not.toHaveBeenCalled();
    renderer.render();
    expect(gl.texStorage2D).toHaveBeenCalledWith(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, SHADOW_SIZE, SHADOW_SIZE);
    expect(gl.vertexAttribDivisor).toHaveBeenCalledTimes(10);
    expect(draws.splice(0)).toEqual(['depth 0+12', 'ccw 0+12']);
    const frame = gl.bufferSubData.mock.calls.at(-1)!;
    expect(frame[4]).toBe(GLOBALS_FLOATS + JOINT_FLOATS);
    const initial = frame[2].slice(GLOBALS_FLOATS, frame[4]);
    gl.bufferData.mockClear();
    gl.bufferSubData.mockClear();
    time = 1;
    renderer.render();
    expect(draws).toEqual(['depth 0+12', 'ccw 0+12']);
    expect(gl.bufferData).not.toHaveBeenCalled();
    expect(gl.bufferSubData).toHaveBeenCalledOnce();
    expect(frame[2].slice(GLOBALS_FLOATS, frame[4])).not.toEqual(initial);
    expect(gl.readPixels).not.toHaveBeenCalled();
    await renderer.done();
    expect(gl.readPixels).toHaveBeenCalledWith(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, expect.any(Uint8Array));
    renderer.destroy();
    expect(live.size).toBe(0);
  });

  it('rebinds offsets for winding changes and uploads only the moving span, including after undo', () => {
    const { canvas, gl, draws } = canvasRecorder();
    const scene = open('+sun light shadow=0; +a box; +b box; +c box; +s sphere; +flip anim b sx -1 -2 1 once delay=1');
    let time = 0;
    const renderer = WebGLRenderer.create(canvas, scene, () => time);
    const draw = () => { renderer.render(); return draws.splice(0); };
    expect(draw()).toEqual(['ccw 0+3', 'ccw 3+1']);
    time = 2;
    gl.bufferSubData.mockClear();
    expect(draw()).toEqual(['ccw 0+1', 'cw 1+1', 'ccw 2+1', 'ccw 3+1']);
    expect(gl.bufferSubData.mock.calls[0]).toEqual([
      gl.ARRAY_BUFFER, 4 * INSTANCE_FLOATS, expect.any(Float32Array), INSTANCE_FLOATS, INSTANCE_FLOATS,
    ]);
    expect(exec(scene, '-b')).toBe('ok r2');
    expect(draw()).toEqual(['ccw 0+2', 'ccw 2+1']);
    expect(exec(scene, 'undo')).toBe('ok r1');
    expect(draw()).toEqual(['ccw 0+1', 'cw 1+1', 'ccw 2+1', 'ccw 3+1']);
    time = 0;
    expect(draw()).toEqual(['ccw 0+3', 'ccw 3+1']);
    renderer.destroy();
  });

  it('keeps shadows across camera motion and canvas resize, then refreshes for a moving sun', () => {
    const { canvas, gl, draws } = canvasRecorder();
    const scene = open('+orb sphere; +sun light; +eye camera; +move anim eye x 0 4 2');
    let time = 0;
    const renderer = WebGLRenderer.create(canvas, scene, () => time);
    renderer.render();
    time = 1;
    canvas.width = 0;
    renderer.render();
    canvas.width = gl.drawingBufferWidth = 640;
    renderer.render();
    expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 640, 270);
    expect(draws.splice(0)).toEqual(['depth 0+1', 'ccw 0+1', 'ccw 0+1']);
    expect(exec(scene, '+turn anim sun dir.x 0 1 4')).toBe('ok r2');
    renderer.render();
    time = 2;
    renderer.render();
    expect(draws).toEqual(['depth 0+1', 'ccw 0+1', 'depth 0+1', 'ccw 0+1']);
    renderer.destroy();
  });

  it('releases all allocations on context loss and allows a new renderer after recovery', async () => {
    const { canvas, gl, live, draws } = canvasRecorder();
    const scene = open('+box box; +p plane');
    const renderer = WebGLRenderer.create(canvas, scene);
    renderer.render();
    expect(() => WebGLRenderer.create(canvas, scene)).toThrow('already');
    gl.isContextLost.mockReturnValue(true);
    draws.length = 0;
    renderer.render();
    expect(draws).toEqual([]);
    const loss = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(loss);
    expect(loss.defaultPrevented).toBe(true);
    expect(live.size).toBe(0);
    renderer.destroy();
    await expect(renderer.done()).rejects.toThrow('unavailable');
    expect(() => WebGLRenderer.create(canvas, scene)).toThrow('not available');
    gl.isContextLost.mockReturnValue(false);
    const fresh = WebGLRenderer.create(canvas, scene);
    fresh.render();
    fresh.destroy();
    expect(live.size).toBe(0);
  });

  it('unwinds failed shader, buffer and program creation without taking over the canvas', () => {
    const { canvas, gl, live } = canvasRecorder();
    const scene = open('+box box');
    gl.createShader.mockReturnValueOnce(null);
    expect(() => WebGLRenderer.create(canvas, scene)).toThrow('shader allocation');
    expect(live.size).toBe(0);
    const partial = WebGLRenderer.create(canvas, scene);
    gl.createBuffer.mockReturnValueOnce(null);
    expect(() => partial.render()).toThrow('resource allocation');
    expect(live.size).toBe(0);
    const failure = WebGLRenderer.create(canvas, scene);
    gl.getProgramParameter.mockReturnValueOnce(false);
    expect(() => failure.render()).toThrow('link error');
    expect(live.size).toBe(0);
    const recovered = WebGLRenderer.create(canvas, scene);
    recovered.render();
    recovered.destroy();
    recovered.destroy();
    expect(live.size).toBe(0);
  });
});
