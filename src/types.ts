// Shared types. Every module imports its data shapes from here.

export type MeshType = 'box' | 'sphere' | 'cylinder' | 'plane' | 'cone' | 'wedge' | 'prism';
export type NodeType = MeshType | 'group' | 'light' | 'camera' | 'anim' | 'scene';

/** A stored, normalized property value. Vectors are number arrays, colors are '#rgb' or '#rrggbb'. */
export type Value = number | boolean | string | readonly number[];

/** An unvalidated input value, as typed by an agent or passed through the JSON API. */
export type Raw = string | number | boolean | readonly number[];

export type PropKind = 'num' | 'vec2' | 'vec3' | 'color' | 'bool' | 'enum' | 'ref' | 'path';

export interface PropSpec {
  kind: PropKind;
  /** Default value. `undefined` only for refs and paths, which default to "none". */
  def: Value | undefined;
  /** Inclusive bounds for 'num', applied per component for vectors. */
  min?: number;
  max?: number;
  /** When true, `min` itself is not allowed (for sizes and radii that must be > 0). */
  minExclusive?: boolean;
  /** When true, 0 is not allowed (a scale of 0 leaves nothing to draw or to invert). */
  nonzero?: boolean;
  /** Allowed values for 'enum'. */
  values?: readonly string[];
  /** For 'ref': the node type the target must have. Omitted means any type. */
  refType?: NodeType;
  /** A few words, shown by `help <type>`. */
  doc: string;
}

/**
 * A node stores only the properties that differ from their defaults,
 * so printing a node never spends tokens on defaults.
 */
export interface SceneNode {
  readonly id: string;
  readonly type: NodeType;
  readonly props: Readonly<Record<string, Value>>;
}

export type Nodes = ReadonlyMap<string, SceneNode>;

export type LayoutName = 'grid' | 'repeat' | 'circle' | 'path' | 'scatter';

/** Place a source mesh or group using the same options as the command language. */
export interface LayoutOp {
  op: LayoutName;
  id: string;
  props: Readonly<Record<string, Raw>>;
}

export type Op =
  /** Give `type`, or `like`: the id of a node whose type and props are copied before `props` apply. */
  | { op: 'add'; id: string; type?: string; like?: string; props?: Readonly<Record<string, Raw>> }
  | { op: 'set'; id: string; props: Readonly<Record<string, Raw>> }
  | { op: 'del'; id: string }
  | { op: 'prefab'; id: string; like?: string }
  | LayoutOp;

/** `index` is the position of the failing op in the batch passed to `Scene.apply`. */
export interface OpError {
  index: number;
  msg: string;
}

export type ApplyResult = { ok: true; rev: number } | { ok: false; errors: OpError[] };

export interface Bounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

/** Interleaved position + normal (6 floats per vertex), triangle list. */
export interface Geometry {
  vertices: Float32Array;
  indices: Uint16Array;
}
