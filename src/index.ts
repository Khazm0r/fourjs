// Public entry point of four.js.

export { Scene } from './scene';
export { exec, diffNodes, dump } from './lang';
export { Renderer } from './render/renderer';
export { shapeScale, worldMatrix, isVisible, bounds, childrenOf } from './query';

export type {
  MeshType,
  NodeType,
  Value,
  Raw,
  PropKind,
  PropSpec,
  SceneNode,
  Nodes,
  Op,
  OpError,
  ApplyResult,
  Bounds,
  Geometry,
} from './types';
export { activeCamera, pick, view } from './look';
export type { Camera, Hit, Seen, View } from './look';
export type { ExecOptions } from './lang';
export { renderImage } from './trace';
export type { Image } from './trace';
export { animate, hasAnimations } from './anim';
export { reference } from './lang';
