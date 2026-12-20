import type { Nodes } from '../src/types';
import { animate } from '../src/anim';
import { renderImage } from '../src/trace';
import { encodePng } from './png';

/** CLI and MCP use the same clock, including the first keyframe at zero. */
export function renderPng(nodes: Nodes, width: number, height: number, time = 0): Buffer {
  if (!Number.isFinite(time) || time < 0) throw new RangeError('time must be a non-negative number of seconds');
  const image = renderImage(animate(nodes, time), width, height);
  return encodePng(width, height, image.data);
}
