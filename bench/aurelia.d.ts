import type * as T from 'three';

export function createClock(three: typeof T, aspect?: number): {
  scene: T.Scene;
  camera: T.PerspectiveCamera;
  update(t: number): void;
};
