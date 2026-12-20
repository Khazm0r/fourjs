// Public entry point of four.js.

export { version as VERSION } from '../package.json';
export { Scene } from './scene';
export { exec, clearSceneCache, diffNodes, dump } from './lang';
export { Renderer } from './render/renderer';
export { WebGLRenderer } from './render/webgl';
export { createFrameStream, renderFirstFrame } from './render/first-frame';
export { packPlan } from './plan-encode';
export { shapeScale, shapeMatrix, unitHalf, solidIds, worldMatrix, isVisible, isPrefab, bounds, childrenOf } from './query';
export { cameraAxes, isMirrored } from './math';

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
  LayoutName,
  LayoutOp,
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
export { checkScene, distanceBetween, nearest } from './spatial';
export type { CheckKind, CheckOptions, Issue, Measurement } from './spatial';
export { World, Terrain, species, type Plant } from './world';
export { worldRenderer, chunks } from './render/world';
export { compileRecipe, presets, worldHelp, type Recipe } from './recipe';
export { tokenCount, type CompactResult } from './compact';
export { compactScene } from './scene-compact';
export { formatMetric } from './metric';
export { Landscape, type Village, type House, type Lake } from './landscape';
