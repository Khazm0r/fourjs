import { isInitial, Scene } from '../scene';
import { exec, diffNodes } from '../lang';
import { Renderer } from '../render/renderer';
import { version as VERSION } from '../../package.json';
import type { Nodes } from '../types';
import { recipes } from './examples';

declare global {
  interface Window {
    /** Control surface for an agent driving the page. */
    four: {
      scene: Scene;
      /** Runs a command batch and returns the plain-text reply; in live mode on the server, as a Promise. */
      exec: (input: string) => string | Promise<string>;
      /** Renders and returns a PNG data URL. Throws when the selected renderer is unavailable. */
      snapshot: () => string;
    };
  }
}

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`missing element #${id}`);
  return found as T;
}

const stage = el<HTMLDivElement>('stage');
let canvas = el<HTMLCanvasElement>('canvas');
/** Seconds on the scene clock. In live mode it follows the server's clock. */
let clockOffset = performance.now() / 1000;
const now = (): number => performance.now() / 1000 - clockOffset;
/** The canvas shape and the clock, so `pick` and `view` answer for the image actually shown. */
const frame = (): { aspect: number; time: number } => ({
  aspect: canvas.clientHeight > 0 ? canvas.clientWidth / canvas.clientHeight : 16 / 9,
  time: now(),
});
const statusLine = el<HTMLDivElement>('status');
const log = el<HTMLDivElement>('log');
const form = el<HTMLFormElement>('entry');
const input = el<HTMLTextAreaElement>('input');
const compact = el<HTMLButtonElement>('compact');
const entryHint = el<HTMLSpanElement>('entry-hint');

const sceneStart = performance.now();
const scene = new Scene();
el('version').textContent = VERSION;
const examples = el<HTMLElement>('examples');
const undo = el<HTMLButtonElement>('undo');
const buttons: HTMLButtonElement[] = [];
// The log keeps old examples. Only a pristine example may run its preset edits.
interface LoadedExample {
  id: string;
  edit?: HTMLButtonElement;
}
const loaded = new WeakMap<Nodes, LoadedExample>();
let activeEdit: HTMLButtonElement | undefined;

// Live mode: `?live=1` mirrors the scene of the MCP server that serves this page,
// `?live=http://127.0.0.1:4400` that of a server elsewhere. Console input then goes
// to the server, so a person and an agent edit the same scene.
const params = new URLSearchParams(location.search);
const liveParam = params.get('live');
const live = liveParam === null ? undefined : /^https?:/.test(liveParam) ? liveParam.replace(/\/$/, '') : '';

const hybrid = params.get('renderer') === 'hybrid';
if (hybrid) canvas.dataset.start = String(sceneStart);
const webgl = hybrid || params.get('renderer') === 'webgl2';
const backend = hybrid ? 'Hybrid rendering' : webgl ? 'WebGL2' : 'WebGPU';
let renderer: Pick<Renderer, 'render' | 'snapshot' | 'destroy'> | undefined;

function appendLines(parent: HTMLElement, text: string, kind: 'in' | 'out'): void {
  for (const line of text.split('\n')) {
    const row = document.createElement('div');
    row.className = kind === 'out' && line.startsWith('err') ? 'line err' : `line ${kind}`;
    row.textContent = line;
    parent.append(row);
  }
}

function show(source: string, reply: string): void {
  const block = document.createElement('div');
  block.className = 'entry-block';
  appendLines(block, source, 'in');
  if (reply !== '') appendLines(block, reply, 'out');
  log.append(block);
  log.scrollTop = log.scrollHeight;
}

/** Runs a batch locally, or on the server in live mode, and logs input and reply. */
function run(source: string): void {
  if (live === undefined) {
    let reply: string;
    try {
      reply = exec(scene, source, frame());
    } catch (e) {
      reply = `err ${e instanceof Error ? e.message : String(e)}`;
    }
    show(source, reply);
    return;
  }
  send(source).then((reply) => show(source, reply));
}

/** Runs a batch on the server in live mode and resolves to its reply. */
function send(source: string): Promise<string> {
  return fetch(`${live}/exec?aspect=${frame().aspect.toFixed(4)}`, { method: 'POST', body: source }).then(
    (r) => r.text(),
    () => 'err server not reachable',
  );
}

/**
 * Makes the local scene equal to the server's, given its `get` lines. Everything is removed
 * and added again in one batch, so the nodes also come in the server's order, which decides
 * the active camera and the sun that casts shadows. Lines that do not replay change nothing.
 */
function replaceScene(lines: string[]): string {
  const top = [...scene.nodes.values()].filter((n) => n.type !== 'scene' && n.props['parent'] === undefined).map((n) => n.id);
  const ours = scene.nodes.get('scene');
  const reset = ours ? diffNodes(new Map([['scene', ours]]), new Scene().nodes) : [];
  const batch = [...(top.length > 0 ? [`-${top.join(',')}`] : []), ...reset, ...lines];
  return batch.length > 0 ? exec(scene, batch.join('\n'), frame()) : '';
}

/** Replacing an example takes one undo step. Keep large recipes folded in the log. */
function loadExample(id: string, initialPlan?: string): void {
  const example = recipes[id]!;
  // Only the initial clock can use the prepared revision.
  // Its log, compact action and later switches all use the editable source.
  const reply = initialPlan && id === 'aurelia' && isInitial(scene)
    ? exec(scene, initialPlan, { cache: false })
    : replaceScene([example.source]);
  if (!reply.startsWith('ok ')) {
    show(example.title, reply);
    return;
  }
  const entry: LoadedExample = { id };
  loaded.set(scene.nodes, entry);
  if (id === 'starter') {
    updateStatus();
    show(example.source, reply);
    return;
  }
  const card = document.createElement('div');
  card.className = 'entry-block recipe';
  const title = document.createElement('h2');
  title.textContent = example.title;
  const note = document.createElement('p');
  note.textContent = example.note;
  const detail = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Source commands';
  detail.append(summary);
  appendLines(detail, example.source.trim(), 'in');
  const actions = document.createElement('div');
  actions.className = 'actions';
  if (example.source.startsWith('metric')) {
    const toggle = document.createElement('button');
    toggle.textContent = 'Show compact source';
    const packed = document.createElement('details');
    const caption = document.createElement('summary');
    packed.append(caption);
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      try {
        const { compactScene } = await import('../scene-compact');
        const result = compactScene(example.source);
        caption.textContent = `Verified source · ${result.before} → ${result.after} tokens (o200k_base)`;
        appendLines(packed, result.source, 'in');
        toggle.remove();
        detail.after(packed);
        packed.open = true;
        caption.scrollIntoView({ block: 'nearest' });
      } catch (e) {
        show('Compact', e instanceof Error ? e.message : String(e));
        toggle.disabled = false;
      }
    });
    actions.append(toggle);
  }
  for (const { label, command, edit } of example.actions) {
    const button = document.createElement('button');
    button.textContent = label;
    button.title = command;
    if (edit) entry.edit = button;
    button.addEventListener('click', () => run(command));
    actions.append(button);
  }
  card.append(title, note, detail, actions);
  appendLines(card, reply, 'out');
  log.append(card);
  updateStatus();
  // On small screens keep the example title and instructions in view.
  log.scrollTop = Math.min(log.scrollHeight - log.clientHeight, card.offsetTop - log.offsetTop);
}

/** The server's revision in live mode, once it has sent one. */
let serverRev: number | undefined;

function updateStatus(): void {
  // `scene` always exists and is not counted, matching `ls`.
  const count = Math.max(0, scene.nodes.size - (scene.nodes.has('scene') ? 1 : 0));
  statusLine.textContent = `r${serverRev ?? scene.rev} · ${count} node${count === 1 ? '' : 's'}`;
  undo.disabled = !scene.canUndo;
  const example = loaded.get(scene.nodes);
  if (example) {
    // When sharing the demo URL, reopen the last chosen example, including after undo.
    const url = new URL(location.href);
    if (example.id === 'starter') url.searchParams.delete('example');
    else url.searchParams.set('example', example.id);
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  }
  if (activeEdit) activeEdit.disabled = true;
  activeEdit = example?.edit;
  if (activeEdit) activeEdit.disabled = false;
  for (const button of buttons) button.setAttribute('aria-pressed', String(example?.id === button.dataset['example']));
}

let originalInput: string | undefined;
function resetCompact(): void {
  originalInput = undefined;
  compact.textContent = 'Compact';
  compact.disabled = !input.value.trim();
  entryHint.textContent = 'Ctrl+Enter to run';
}

async function shortenInput(): Promise<void> {
  if (originalInput !== undefined) {
    input.value = originalInput;
    resetCompact();
    input.focus();
    return;
  }
  const text = input.value;
  compact.disabled = true;
  try {
    const { compactScene } = await import('../scene-compact');
    if (text !== input.value) return;
    const result = compactScene(text, { scene, ...frame() });
    if (result.after < result.before) {
      originalInput = text;
      input.value = result.source;
      compact.textContent = 'Restore';
    }
    entryHint.textContent = `${result.before} → ${result.after} tokens`;
    input.focus();
  } catch (e) {
    show(text, e instanceof Error ? e.message : String(e));
  } finally {
    compact.disabled = !input.value.trim();
  }
}

function submit(): void {
  const source = input.value.trim();
  if (source === '') return;
  run(source);
  input.value = '';
  resetCompact();
  input.focus();
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  submit();
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    submit();
  }
});

scene.onChange(updateStatus);

window.four = {
  scene,
  exec: (s: string) => (live === undefined ? exec(scene, s, frame()) : send(s)),
  snapshot: () => {
    if (!renderer) throw new Error(`${backend} not available`);
    return renderer.snapshot();
  },
};

let closed = false;
window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  closed = true;
  renderer?.destroy();
  renderer = undefined;
  if (!webgl || hybrid) Renderer.releaseIdleResources();
});

function startExamples(initialPlan?: string) {
  buttons.push(...examples.querySelectorAll<HTMLButtonElement>('button[data-example]'));
  examples.hidden = false;
  compact.hidden = false;
  resetCompact();
  input.addEventListener('input', resetCompact);
  compact.addEventListener('click', shortenInput);
  undo.hidden = false;
  undo.addEventListener('click', () => run('undo'));
  for (const button of buttons) button.addEventListener('click', () => loadExample(button.dataset['example']!));
  const requested = params.get('example') ?? 'starter';
  if (isInitial(scene)) loadExample(Object.hasOwn(recipes, requested) ? requested : 'starter', initialPlan);
}

// A canvas already bound to WebGPU cannot acquire a WebGL2 context if
// startup fails after configuration. Keep the console on the replacement.
function replaceCanvas() {
  const replacement = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(replacement);
  canvas = replacement;
  return canvas;
}

// Fetch the worker kernel alongside the demo code, only for isolated
// hybrid pages. GPU setup is deferred until the initial motion is visible.
const cpu = hybrid && live === undefined && window.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined'
  ? import('../render/first-frame').then(m => m.createFrameStream, error => {
    console.warn('four.js: CPU renderer unavailable', error);
    return undefined;
  }) : undefined;

// The default WebGPU path still requests the device before parsing.
const opening = webgl ? import('./webgl').then(({ webglView, hybridView, aureliaPlan }) => {
  if (closed) return;
  if (live === undefined) startExamples(aureliaPlan);
  return hybrid && live === undefined
    ? hybridView(canvas, scene, now, unavailable, cpu, replaceCanvas)
    : webglView(canvas, scene, now, unavailable);
}) : Renderer.create(canvas, scene, now);

if (live === undefined) {
  if (!webgl) startExamples();
} else {
  const events = new EventSource(`${live}/events?aspect=${frame().aspect.toFixed(4)}`);
  // The stream reconnects with the address built at page load, so say the present shape each time it opens.
  events.onopen = () => {
    fetch(`${live}/frame?aspect=${frame().aspect.toFixed(4)}`, { method: 'POST' }).catch(() => undefined);
  };
  events.onmessage = (e) => {
    const msg = JSON.parse(String(e.data)) as { t: number; rev: number; lines: string[] };
    clockOffset = performance.now() / 1000 - msg.t;
    serverRev = msg.rev;
    replaceScene(msg.lines);
    updateStatus();
  };
  show('live', `mirroring ${live === '' ? location.origin : live}`);
  // The server answers `pick`, `view` and `shot` for the shape it was last told, so it is told again once a resize settles.
  let settle: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener('resize', () => {
    clearTimeout(settle);
    settle = setTimeout(() => {
      fetch(`${live}/frame?aspect=${frame().aspect.toFixed(4)}`, { method: 'POST' }).catch(() => undefined);
    }, 250);
  });
}
updateStatus();

function unavailable(e: unknown) {
  if (closed) return;
  renderer?.destroy();
  renderer = undefined;
  console.warn('four.js: renderer unavailable:', e);
  canvas.remove();
  const notice = document.createElement('div');
  notice.className = 'notice';
  const head = document.createElement('strong');
  head.textContent = `${backend} is not available in this browser`;
  const body = document.createElement('span');
  body.textContent = 'You can still use the console to edit and query the scene.';
  notice.append(head, body);
  stage.append(notice);
}

opening.then(r => {
  if (!r) return;
  if (closed) {
    r.destroy();
    if (!webgl || hybrid) Renderer.releaseIdleResources();
    return;
  }
  renderer = r;
  r.render();
}).catch(unavailable);
