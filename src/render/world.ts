import { buildings, waterways } from './landmarks';
import { lookAt, multiply, perspective, type Vec3 } from '../math';
import { species, type World, type Plant } from '../world';

const vertex = `#version 300 es
layout(location=0) in vec3 point;
layout(location=1) in vec3 paint;
layout(location=2) in vec4 placement;
layout(location=3) in vec4 tint;
uniform mat4 vp;
uniform float clockTime,waves;
uniform vec2 wind;
uniform highp int mode;
out vec3 pos,albedo;
void main(){
  pos=point;
  albedo=paint;
  if(mode==1){
    float c=cos(tint.a),s=sin(tint.a);
    pos.xz=mat2(c,s,-s,c)*point.xz;
    pos=pos*placement.w+placement.xyz;
    // Signed channels mark fixed wood (red) and wind-free geometry (green).
    albedo=abs(paint);
    if(paint.r>=0.) albedo=tint.r<0.?albedo*(-tint.r):tint.rgb;
    if(paint.g>=0.){
      pos.xz+=wind*point.y*.04*sin(clockTime*2.+placement.x+placement.z);
    }
  }
  if(mode==2) pos.y+=waves*.5*(sin(pos.x*.4+clockTime)+cos(pos.z*.33+clockTime*.8));
  gl_Position=vp*vec4(pos,1.);
  gl_Position.z=2.*gl_Position.z-gl_Position.w;
}`;
const fragment = `#version 300 es
precision highp float;
in vec3 pos,albedo;
uniform vec3 eye,haze,sun;
uniform sampler2D shadeMap;
uniform vec2 terrainSize;
uniform float fog,power,clockTime,clouds;
uniform highp int mode;
out vec4 result;
void main(){
  vec3 ray=normalize(pos-eye);
  float day=smoothstep(-.2,.3,sun.y);
  vec3 sky=mix(vec3(.09,.12,.23),haze,day);
  vec3 light=mix(vec3(1.,.51,.22),vec3(1.,.96,.84),smoothstep(.0,.6,sun.y));
  if(mode==3){
    vec3 col=mix(sky,mix(vec3(.025,.04,.12),vec3(.23,.58,.86),day),smoothstep(0.,.85,ray.y));
    vec2 p=ray.xz/max(.08,ray.y)*4.+clockTime*.023;
    float cloud=sin(p.x+sin(p.y))+sin(p.y*1.7)+.4*sin(3.*p.x+p.y);
    col=mix(col,vec3(1.),day*clouds*smoothstep(.35,2.,cloud)*smoothstep(.02,.3,ray.y));
    col+=light*power*day*(pow(max(dot(ray,sun),0.),64.)*.38+smoothstep(.9993,.9996,dot(ray,sun)));
    result=vec4(col,1.);return;
  }
  vec3 n=normalize(cross(dFdx(pos),dFdy(pos)));
  if(dot(n,ray)>0.) n=-n;
  vec3 col=albedo*(.23+.32*day+.62*light*power*day*max(0.,dot(n,sun)));
  if(mode==0) col*=1.-day*.42*texture(shadeMap,pos.xz/terrainSize+.5).r;
  if(mode==2 || mode==4) {
    float wave=sin(pos.x*.81+pos.z*.24+clockTime+sin(pos.z*.33))*sin(pos.z*.71+clockTime*.8+sin(pos.x*.35));
    float shimmer=pow(max(0.,wave),6.)*.18;
    col=mix(col,sky,.45*pow(1.-abs(dot(n,ray)),2.))+day*(shimmer+.025*wave);
  }
  result=vec4(mix(sky,col,exp(-fog*distance(pos,eye))),1.);
}`;

function rgb(c: number) { return [(c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255]; }
function model(kind: string, far: boolean) {
  const data: number[] = [];
  function ring(y: number, h: number, r: number, top: number, c: number, x = 0, z = 0) {
    const sides = far ? 3 : 7, col = rgb(c);
    if (c === 0x684433 || c === 0x654337) col[0] = -col[0]!;
    if (kind === 'rock' || kind === 'log' || col[0]! < 0) col[1] = -col[1]!;
    function v(i: number, upper: boolean) {
      const a = i * Math.PI * 2 / sides, radius = upper ? top : r;
      data.push(x + Math.cos(a) * radius, y + (upper ? h : 0), z + Math.sin(a) * radius, ...col);
    }
    for (let i = 0; i < sides; i++) {
      v(i, false); v(i + 1, false); v(i, true);
      if (top) { v(i, true); v(i + 1, false); v(i + 1, true); }
    }
  }
  function orb(y: number, r: number, h: number, c: number, x = 0, z = 0) {
    ring(y, h * .52, r * .48, r, c, x, z);
    ring(y + h * .52, h * .48, r, 0, c, x, z);
  }
  switch (kind) {
    case 'oak':
      ring(-.3, 2.7, .24, .14, 0x684433);
      orb(1.7, 1.65, 2.6, 0x589533);
      if (!far) orb(1.6, .9, 1.8, 0x76a639, 1, .4);
      break;
    case 'pine':
      ring(-.35, 2, .17, .1, 0x654337);
      ring(.8, far ? 4 : 2.4, 1.06, 0, 0x186448);
      if (!far) { ring(1.8, 2.1, .89, 0, 0x247755); ring(2.7, 2.1, .69, 0, 0x338363); }
      break;
    case 'bush': orb(-.08, .75, 1.1, 0x709a38); break;
    case 'rock': orb(-.26, .84, 1.22, 0x918b83); break;
    case 'flower': ring(0, .5, .035, .02, 0x538532); orb(.45, .16, .22, 0xffbc47); break;
    case 'grass': for (let i = -1; i <= 1; i++) ring(0, .4 + i * .08, .06, 0, 0x88af41, i * .09); break;
    case 'mushroom': ring(0, .28, .06, .05, 0xcab691); orb(.2, .21, .2, 0xf14c31); break;
    case 'log': for (let i = -3; i <= 3; i++) orb(-.05, .26, .45, 0x865637, i * .25); break;
  }
  return new Float32Array(data);
}

type Chunk = { x: number, z: number, plants: Plant[], groups?: Map<string, Float32Array> };
export function chunks(world: World) {
  const cells = new Map<string, Chunk>();
  for (const t of world.plants.values()) {
    const x = Math.floor(t.x / 64) * 64 + 32, z = Math.floor(t.z / 64) * 64 + 32, key = x + ',' + z;
    let cell = cells.get(key);
    if (!cell) cells.set(key, cell = { x, z, plants: [] });
    cell.plants.push(t);
  }
  return [...cells.values()];
}
function instances(chunk: Chunk) {
  const groups = new Map<string, number[]>();
  for (const t of chunk.plants) {
    let group = groups.get(t.kind);
    if (!group) groups.set(t.kind, group = []);
    const shade = .84 + .25 * Math.abs(Math.sin(t.yaw * 73 + t.x));
    group.push(t.x, t.y, t.z, t.scale, ...(t.color < 0 ? [-shade, 0, 0] : rgb(t.color)), t.yaw);
  }
  return new Map([...groups].map(([k, v]) => [k, new Float32Array(v)]));
}

export function worldRenderer(canvas: HTMLCanvasElement, world: World) {
  const gl = canvas.getContext('webgl2', { antialias: true });
  if (!gl || !world.terrain) throw Error('World viewer requires WebGL2 and terrain');
  const land = world.terrain;
  const program = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader)!);
    gl.attachShader(program, shader); gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program)!);
  gl.useProgram(program);
  const buffers: WebGLBuffer[] = [];
  function buffer(data: Float32Array) {
    const b = gl!.createBuffer()!;
    gl!.bindBuffer(gl!.ARRAY_BUFFER, b);
    gl!.bufferData(gl!.ARRAY_BUFFER, data, gl!.STATIC_DRAW);
    buffers.push(b);
    return { b, n: data.length / 6 };
  }
  function surface(water: boolean) {
    const n = land.steps, data = new Float32Array(n * n * 36);
    let at = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      for (const k of [0, 2, 1, 1, 2, 3]) {
        const u = i + (k & 1), v = j + (k >> 1), y = land.heights[v * (n + 1) + u]!;
        const h = Math.min(1, y / 80);
        data[at++] = (u / n - .5) * land.width;
        data[at++] = water ? world.water : y;
        data[at++] = (v / n - .5) * land.depth;
        if (land.alpine && !water) {
          const rock = Math.min(1, Math.max(0, (y - 85) / 40));
          const snow = Math.min(1, Math.max(0, (y - 166) / 40));
          data[at++] = .34 + .14 * h + .03 * rock + .46 * snow;
          data[at++] = .60 + .08 * h - .18 * rock + .49 * snow;
          data[at++] = .25 + .08 * h + .21 * rock + .46 * snow;
        } else {
          data[at++] = water ? .13 : .32 + h * .31;
          data[at++] = water ? .55 : .59 + h * .08;
          data[at++] = water ? .65 : .24 + h * .34;
        }
      }
    }
    return buffer(data);
  }
  const maxHeight = land.heights.reduce((a, b) => Math.max(a, b), 0) + 10;
  const ground = surface(false), sea = world.water > -1e6 ? surface(true) : null;
  const plan = world.landscape;
  const channels = plan && (plan.lake || plan.rivers.length) ? buffer(waterways(plan)) : null;
  const town = plan?.village ? buffer(buildings(plan.village)) : null;
  const meshes = new Map<string, ReturnType<typeof buffer>>();
  for (const kind of species) for (const far of [true, false]) meshes.set(kind + far, buffer(model(kind, far)));
  const cells = chunks(world), gpu = new Map<Float32Array, WebGLBuffer>();
  const loc = (s: string) => gl.getUniformLocation(program, s);
  const angle = (world.time - 6) * Math.PI / 12, dir = world.direction * Math.PI / 180;
  // Project soft canopy shadows once per build. Sample on the terrain only.
  const mask = document.createElement('canvas');
  mask.width = mask.height = 2048;
  const ctx = mask.getContext('2d')!;
  ctx.fillStyle = 'white';
  ctx.setTransform(2048 / land.width, 0, 0, 2048 / land.depth, 1024, 1024);
  const reach = Math.cos(angle) * 2.8;
  let pending = 0;
  ctx.beginPath();
  for (const t of world.plants.values()) {
    const r = t.scale * (t.kind === 'oak' ? 1.5 : t.kind === 'pine' ? 1 : .45);
    if (t.kind === 'flower' || t.kind === 'grass' || t.kind === 'mushroom') continue;
    if (++pending === 512) { ctx.fill(); ctx.beginPath(); pending = 0; }
    ctx.moveTo(t.x - reach * r * .4 + .8 * r * (1 + Math.abs(reach) * .65), t.z - reach * r * .3 + .6 * r * (1 + Math.abs(reach) * .65));
    ctx.ellipse(t.x - reach * r * .4, t.z - reach * r * .3, r * (1 + Math.abs(reach) * .65), r, .644, 0, Math.PI * 2);
  }
  ctx.fill();
  for (const h of plan?.village?.houses ?? []) {
    ctx.fillRect(h.x - h.width / 2 - reach, h.z - h.depth / 2 - reach * .75, h.width + 1, h.depth + 1);
  }
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.uniform2f(loc('terrainSize'), land.width, land.depth);
  gl.uniform3f(loc('sun'), Math.cos(angle) * .8, Math.sin(angle), Math.cos(angle) * .6);
  gl.uniform3fv(loc('haze'), rgb(world.haze));
  gl.uniform2f(loc('wind'), Math.cos(dir) * world.wind, Math.sin(dir) * world.wind);
  gl.uniform1f(loc('waves'), world.waves);
  gl.uniform1f(loc('power'), world.sun);
  gl.uniform1f(loc('fog'), world.fog);
  gl.uniform1f(loc('clouds'), world.clouds);
  const modeLoc = loc('mode');
  function draw(mesh: typeof ground, mode: number, group?: Float32Array) {
    gl!.uniform1i(modeLoc, mode);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, mesh.b);
    for (let i = 0; i < 2; i++) {
      gl!.enableVertexAttribArray(i);
      gl!.vertexAttribPointer(i, 3, gl!.FLOAT, false, 24, i * 12);
    }
    if (group) {
      if (!gpu.has(group)) gpu.set(group, buffer(group).b);
      gl!.bindBuffer(gl!.ARRAY_BUFFER, gpu.get(group)!);
      for (let i = 2; i < 4; i++) {
        gl!.enableVertexAttribArray(i);
        gl!.vertexAttribPointer(i, 4, gl!.FLOAT, false, 32, (i - 2) * 16);
        gl!.vertexAttribDivisor(i, 1);
      }
      gl!.drawArraysInstanced(gl!.TRIANGLES, 0, mesh.n, group.length / 8);
    } else {
      gl!.disableVertexAttribArray(2); gl!.disableVertexAttribArray(3);
      gl!.drawArrays(gl!.TRIANGLES, 0, mesh.n);
    }
  }
  const skyData: number[] = [];
  for (const [a, b, c] of [[0, 1, 2], [1, 2, 0], [2, 0, 1]] as const) for (const sign of [-1, 1]) {
    for (const i of [0, 1, 2, 1, 3, 2]) {
      const p = [0, 0, 0]; p[a] = sign; p[b] = i & 1 ? 1 : -1; p[c] = i & 2 ? 1 : -1;
      skyData.push(...p, 0, 0, 0);
    }
  }
  const sky = buffer(new Float32Array(skyData));
  return {
    dispose() { gl.deleteTexture(texture); for (const b of buffers) gl.deleteBuffer(b); gl.deleteProgram(program); },
    frame(eye: Vec3, target: Vec3, time: number) {
      const aspect = canvas.width / canvas.height;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform1f(loc('clockTime'), time);
      const projection = perspective(60, aspect, .1, 10000);
      const view = lookAt(eye, target);
      const rotation = view.slice(); rotation.fill(0, 12, 15);
      gl.uniformMatrix4fv(loc('vp'), false, multiply(projection, rotation));
      gl.uniform3f(loc('eye'), 0, 0, 0);
      gl.disable(gl.DEPTH_TEST);
      draw(sky, 3);
      gl.enable(gl.DEPTH_TEST);
      gl.uniform3fv(loc('eye'), eye);
      gl.uniformMatrix4fv(loc('vp'), false, multiply(projection, view));
      draw(ground, 0);
      if (sea) draw(sea, 2);
      if (channels) draw(channels, 4);
      if (town) draw(town, 5);
      let visible = 0;
      for (const cell of cells) {
        const x = cell.x - eye[0], z = cell.z - eye[2], dist = Math.hypot(x, z);
        const side = view[0]! * x + view[8]! * z;
        const forward = -view[2]! * x - view[10]! * z;
        const vertical = Math.max(Math.abs(eye[1]), Math.abs(eye[1] - maxHeight)) * Math.abs(view[6]!);
        if (dist > 850 || forward + vertical < -55 || Math.abs(side) > (forward + vertical + 55) * aspect * .578 + 55) continue;
        cell.groups ??= instances(cell);
        for (const [kind, group] of cell.groups) {
          if (dist > 230 && kind !== 'pine' && kind !== 'oak' && kind !== 'rock') continue;
          draw(meshes.get(kind + (dist > 150))!, 1, group);
          visible += group.length / 8;
        }
      }
      return visible;
    },
  };
}
