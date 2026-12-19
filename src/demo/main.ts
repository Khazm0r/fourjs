import { Scene, exec, Renderer } from '../index';

declare global {
  interface Window {
    /** Control surface for an agent driving the page. */
    four: {
      scene: Scene;
      /** Runs a command batch and returns the plain-text reply. */
      exec: (input: string) => string;
      /** Renders and returns a PNG data URL. Throws when WebGPU is not available. */
      snapshot: () => string;
    };
  }
}

const STARTER = `+floor plane size=14 color=#3a4048 rough=.9
+tower group pos=-1.6,0,0 rot=0,25,0
+tower/base box pos.y=.5 color=orange
+tower/mid box pos=0,1.25,0 size=.7,.5,.7 color=#e8d9b0
+tower/top sphere pos=0,1.85,0 r=.35 color=red
+pillar cylinder pos=1.4,1,-.6 r=.4 h=2 color=cyan rough=.3
+ball sphere pos=.3,.45,1.8 r=.45 color=#8fd18b metal=.6 rough=.25
+sun light dir=-1,-2,-.6 intensity=1.2
+cam camera pos=5,3.5,7 target=0,.8,0
=scene cam=cam`;

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`missing element #${id}`);
  return found as T;
}

const stage = el<HTMLDivElement>('stage');
const canvas = el<HTMLCanvasElement>('canvas');
/** The canvas shape, so `pick` and `view` answer for the image actually shown. */
const frame = (): { aspect: number } => ({ aspect: canvas.clientHeight > 0 ? canvas.clientWidth / canvas.clientHeight : 16 / 9 });
const statusLine = el<HTMLDivElement>('status');
const log = el<HTMLDivElement>('log');
const form = el<HTMLFormElement>('entry');
const input = el<HTMLTextAreaElement>('input');

const scene = new Scene();
let renderer: Renderer | undefined;

function appendLines(parent: HTMLElement, text: string, kind: 'in' | 'out'): void {
  for (const line of text.split('\n')) {
    const row = document.createElement('div');
    row.className = kind === 'out' && line.startsWith('err') ? 'line err' : `line ${kind}`;
    row.textContent = line;
    parent.append(row);
  }
}

/** Runs a batch, appends input and reply to the log, returns the reply. */
function run(source: string): string {
  let reply: string;
  try {
    reply = exec(scene, source, frame());
  } catch (e) {
    reply = `err ${e instanceof Error ? e.message : String(e)}`;
  }
  const block = document.createElement('div');
  block.className = 'entry-block';
  appendLines(block, source, 'in');
  if (reply !== '') appendLines(block, reply, 'out');
  log.append(block);
  log.scrollTop = log.scrollHeight;
  return reply;
}

function updateStatus(): void {
  // `scene` always exists and is not counted, matching `ls`.
  const count = Math.max(0, scene.nodes.size - (scene.nodes.has('scene') ? 1 : 0));
  statusLine.textContent = `r${scene.rev} · ${count} node${count === 1 ? '' : 's'}`;
}

function submit(): void {
  const source = input.value.trim();
  if (source === '') return;
  run(source);
  input.value = '';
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
  exec: (s: string) => exec(scene, s, frame()),
  snapshot: () => {
    if (!renderer) throw new Error('WebGPU not available');
    return renderer.snapshot();
  },
};

run(STARTER);
updateStatus();

Renderer.create(canvas, scene).then(
  (r) => {
    renderer = r;
    r.render();
  },
  (e: unknown) => {
    console.warn('four.js: renderer unavailable:', e);
    canvas.remove();
    const notice = document.createElement('div');
    notice.className = 'notice';
    const head = document.createElement('strong');
    head.textContent = 'WebGPU is not available in this browser';
    const body = document.createElement('span');
    body.textContent = 'The console still works: the scene can be edited and queried without a picture.';
    notice.append(head, body);
    stage.append(notice);
  },
);
