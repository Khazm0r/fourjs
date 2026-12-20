import assert from 'node:assert/strict';
import * as T from 'three';
import { Scene, animate, isVisible } from '../src';
import { precise } from '../src/query';
import { MESH_TYPES, resolve } from '../src/schema';

type Mesh = { kind: string; color: number; values: number[] };

export function snapshot(scene: Scene, t: number): Mesh[] {
  const nodes = animate(scene.nodes, t);
  const meshes: Mesh[] = [];
  for (const [id, n] of nodes) {
    if (!MESH_TYPES.some(type => type === n.type) || !isVisible(nodes, id)) continue;
    const p = resolve(n);
    const size = n.type === 'box' ? p['size'] as number[] :
      n.type === 'sphere' ? [Number(p['r'])] : [Number(p['r']), Number(p['h'])];
    meshes.push({
      kind: n.type, color: new T.Color(String(p['color'])).getHex(),
      values: [...size, Number(p['rough']), Number(p['metal']), ...precise.worldMatrix(nodes, id)],
    });
  }
  return meshes;
}

export function fromThree(scene: T.Scene): Mesh[] {
  scene.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  scene.traverseVisible(obj => {
    if (!(obj instanceof T.Mesh)) return;
    const g = obj.geometry;
    const p = g.parameters;
    const size = g.type === 'BoxGeometry' ? [p.width, p.height, p.depth] :
      g.type === 'SphereGeometry' ? [p.radius] : [p.radiusTop, p.height];
    if (g.type === 'CylinderGeometry') assert.equal(p.radiusTop, p.radiusBottom);
    meshes.push({
      kind: g.type.replace('Geometry', '').toLowerCase(), color: obj.material.color.getHex(),
      values: [...size, obj.material.roughness, obj.material.metalness, ...obj.matrixWorld.elements],
    });
  });
  return meshes;
}

export function check(expected: Mesh[], actual: Mesh[], label: string) {
  assert.equal(actual.length, expected.length, label);
  let maxError = 0;
  for (const mesh of expected) {
    // four.js records coordinates to four decimal places.
    const index = actual.findIndex(m => m.kind === mesh.kind && mesh.color === m.color && m.values.length === mesh.values.length &&
      mesh.values.every((v, i) => Math.abs(v - m.values[i]!) <= .000051));
    assert.ok(index >= 0, label + ': unmatched ' + JSON.stringify(mesh));
    for (const [j, value] of mesh.values.entries()) maxError = Math.max(maxError, Math.abs(value - actual[index]!.values[j]!));
    actual.splice(index, 1);
  }
  return maxError;
}
