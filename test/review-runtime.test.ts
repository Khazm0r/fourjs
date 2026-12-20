// The MCP server under hostile or broken input, and the live viewer page against a real server.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let PORT: number;
let LIVE_PORT: number;
let base: string;
let dir: string | undefined;
let outfile: string;
let client: Client;
/** Every server process started here, so that all of them are stopped at the end. */
const transports: StdioClientTransport[] = [];

/** A port nothing listens on, chosen by the operating system. */
function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.on('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });
}

interface Server {
  client: Client;
  stderr: () => string;
}

async function start(args: string[]): Promise<Server> {
  const transport = new StdioClientTransport({ command: process.execPath, args: [outfile, ...args], stderr: 'pipe' });
  transports.push(transport);
  let err = '';
  transport.stderr?.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
  const c = new Client({ name: 'test', version: '0' });
  await c.connect(transport);
  return { client: c, stderr: () => err };
}

async function call(commands: string, on: Client = client): Promise<{ text: string; isError: boolean }> {
  const r = await on.callTool({ name: 'four', arguments: { commands } });
  const content = r.content as { type: string; text: string }[];
  return { text: content.map((c) => c.text).join('\n'), isError: r.isError === true };
}

async function describeFour(on: Client): Promise<string> {
  return (await on.listTools()).tools[0]?.description ?? '';
}

async function shotSize(width: number, on: Client = client): Promise<[number, number]> {
  const r = await on.callTool({ name: 'shot', arguments: { width } });
  const png = Buffer.from((r.content as { data: string }[])[0]!.data, 'base64');
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

/** Sends raw request text and resolves to what came back by the time `until` matches or the socket closes. */
function raw(request: string, until: RegExp = /\r\n\r\n/): Promise<{ reply: string; close: () => void }> {
  return new Promise((done, fail) => {
    const socket = connect(PORT, '127.0.0.1');
    let reply = '';
    const finish = (): void => done({ reply, close: () => socket.destroy() });
    socket.on('connect', () => socket.write(request));
    socket.on('data', (chunk: Buffer) => {
      reply += chunk.toString('utf8');
      if (until.test(reply)) finish();
    });
    socket.on('close', finish);
    socket.on('error', fail);
  });
}

const get = (target: string, headers: string[] = [`Host: 127.0.0.1:${PORT}`], until?: RegExp): ReturnType<typeof raw> =>
  raw(`GET ${target} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`, until);

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  [PORT, LIVE_PORT] = [await freePort(), await freePort()];
  base = `http://127.0.0.1:${PORT}`;
  dir = mkdtempSync(join(tmpdir(), 'fourjs-runtime-'));
  outfile = join(dir, 'mcp', 'server.cjs');
  await build({ entryPoints: ['mcp/server.ts'], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent' });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>viewer</title>');
  mkdirSync(join(dir, 'assets', 'sub'), { recursive: true });
  for (const name of ['secret.txt', 'notes.js', 'assets/app.js', 'assets/app.css', 'assets/data.json', 'assets/sub/x.js']) {
    writeFileSync(join(dir, name), name);
  }
  client = (await start(['--port', String(PORT)])).client;
  await call('+a box\n+b box pos=3,0,0');
}, 30_000);

afterAll(async () => {
  // Closing a transport ends its process; one that fails to close does not keep the others running.
  await Promise.allSettled(transports.map((t) => t.close()));
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
}, 30_000);

describe('viewer port under bad requests', () => {
  it('answers 400 to a request target that is not a URL and keeps running', async () => {
    for (const target of ['//', '///', '//?live=1', 'http://[']) {
      const r = await get(target);
      expect(r.reply).toMatch(/^HTTP\/1\.1 400/);
      r.close();
    }
    expect((await call('rev')).text).toBe('r1');
  });

  it('refuses a Host that is not this machine and this port', async () => {
    for (const host of [`evil.example.com:${PORT}`, 'evil.example.com', `127.0.0.1:${PORT + 1}`, `localhost.evil.com:${PORT}`]) {
      const r = await get('/events', [`Host: ${host}`]);
      expect(r.reply).toMatch(/^HTTP\/1\.1 403/);
      r.close();
    }
    for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]) {
      const r = await get('/events', [`Host: ${host}`], /data: /);
      expect(r.reply).toMatch(/^HTTP\/1\.1 200/);
      expect(r.reply).toContain('data: ');
      r.close();
    }
  });

  it('rejects a request body above 1 MB with 413', async () => {
    const big = await fetch(`${base}/exec`, { method: 'POST', body: '+zz box\n' + '#'.repeat(1_500_000) });
    expect(big.status).toBe(413);
    await big.text();
    expect((await call('ls')).text).toBe('a:box b:box');
    const small = await fetch(`${base}/exec`, { method: 'POST', body: 'rev' });
    expect([small.status, await small.text()]).toEqual([200, 'r1']);
  });

  it('hides the mcp folder whatever the letter case, and any path with a colon', async () => {
    expect((await fetch(`${base}/?live=1`)).status).toBe(200);
    // Make sure the upper-case path exists also where the file system tells the cases apart.
    if (!existsSync(join(dir!, 'MCP', 'server.cjs'))) {
      mkdirSync(join(dir!, 'MCP'));
      writeFileSync(join(dir!, 'MCP', 'server.cjs'), 'x');
    }
    for (const path of ['/mcp/server.cjs', '/MCP/server.cjs', '/Mcp/SERVER.cjs', '/index.html::$DATA', '/index.html:x']) {
      expect([path, (await fetch(base + path)).status]).toEqual([path, 404]);
    }
  });

  it('serves the page and the build\'s assets, and nothing else next to them', async () => {
    for (const [path, type] of [['/index.html', 'text/html'], ['/assets/app.js', 'text/javascript'], ['/assets/app.css', 'text/css']] as const) {
      const r = await fetch(base + path);
      expect([path, r.status]).toEqual([path, 200]);
      expect(r.headers.get('content-type')).toContain(type);
    }
    for (const path of ['/secret.txt', '/notes.js', '/assets/data.json', '/assets/sub/x.js', '/assets/', '/assets', '/assets/..%2Fnotes.js']) {
      expect([path, (await fetch(base + path)).status]).toEqual([path, 404]);
    }
  });
});

describe('frame shape', () => {
  it('goes back to 16:9 when the viewer that set it disconnects', async () => {
    const viewer = await get('/events?aspect=3', undefined, /data: /);
    expect(await shotSize(96)).toEqual([96, 32]);
    viewer.close();
    await vi.waitFor(async () => expect(await shotSize(96)).toEqual([96, 54]));
  });

  it('is clamped to 0.25..4, and a tall frame is bounded by its height', async () => {
    const tall = await get('/events?aspect=0.1001', undefined, /data: /);
    expect(await shotSize(96)).toEqual([96, 384]);
    const [w, h] = await shotSize(1024);
    expect([w, h]).toEqual([256, 1024]);
    tall.close();
    const wide = await get('/events?aspect=50', undefined, /data: /);
    expect(await shotSize(96)).toEqual([96, 24]);
    wide.close();
    await vi.waitFor(async () => expect(await shotSize(96)).toEqual([96, 54]));
  }, 30_000);

  it('is not taken from a blind request of another site', async () => {
    const img = await get('/events?aspect=3', [`Host: 127.0.0.1:${PORT}`, 'Sec-Fetch-Site: cross-site'], /data: /);
    expect(await shotSize(96)).toEqual([96, 54]);
    img.close();
    // A viewer on another local origin says who it is, so its shape counts.
    const dev = await get('/events?aspect=2', [`Host: 127.0.0.1:${PORT}`, 'Sec-Fetch-Site: cross-site', 'Origin: http://localhost:5173'], /data: /);
    expect(await shotSize(96)).toEqual([96, 48]);
    dev.close();
    await vi.waitFor(async () => expect(await shotSize(96)).toEqual([96, 54]));
  });

  it('is not left changed by POST /exec when no viewer is connected', async () => {
    await pause(50);
    const r = await fetch(`${base}/exec?aspect=1`, { method: 'POST', body: 'view a' });
    expect(await r.text()).toMatch(/^a \d+% /);
    expect(await shotSize(96)).toEqual([96, 54]);
  });
});

describe('POST /frame', () => {
  const post = (query: string, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${base}/frame${query}`, { method: 'POST', headers });

  it('gives the connected viewer\'s new shape, clamped', async () => {
    const viewer = await get('/events?aspect=3', undefined, /data: /);
    expect(await shotSize(96)).toEqual([96, 32]);
    expect((await post('?aspect=1')).status).toBe(204);
    expect(await shotSize(96)).toEqual([96, 96]);
    expect((await post('?aspect=50')).status).toBe(204);
    expect(await shotSize(96)).toEqual([96, 24]);
    viewer.close();
    await vi.waitFor(async () => expect(await shotSize(96)).toEqual([96, 54]));
  });

  it('refuses another origin, another host and a shape that is not one', async () => {
    const viewer = await get('/events?aspect=2', undefined, /data: /);
    expect((await post('?aspect=1', { origin: 'https://example.com' })).status).toBe(403);
    const r = await raw(`POST /frame?aspect=1 HTTP/1.1\r\nHost: evil.example.com:${PORT}\r\nContent-Length: 0\r\n\r\n`);
    expect(r.reply).toMatch(/^HTTP\/1\.1 403/);
    r.close();
    for (const query of ['', '?aspect=wide', '?aspect=0', '?aspect=-2']) expect([query, (await post(query)).status]).toEqual([query, 400]);
    expect(await shotSize(96)).toEqual([96, 48]);
    viewer.close();
    await vi.waitFor(async () => expect(await shotSize(96)).toEqual([96, 54]));
  });

  it('changes nothing when no viewer is connected', async () => {
    await pause(50);
    expect((await post('?aspect=1')).status).toBe(204);
    expect(await shotSize(96)).toEqual([96, 54]);
  });
});

describe('isError', () => {
  it('is false for a query that answers about a node called err', async () => {
    expect(await call('+err box pos=0,5,0')).toEqual({ text: 'ok r2', isError: false });
    expect(await call('bounds err')).toEqual({ text: 'err min=-.5,4.5,-.5 max=.5,5.5,.5', isError: false });
    expect((await call('bounds nope')).isError).toBe(true);
    expect((await call('=a colour=red')).isError).toBe(true);
    // A batch that changed the scene is not an error, even when one of its queries failed.
    const mixed = await call('-err\nbounds nope');
    expect(mixed.text).toContain('err L2 ');
    expect(mixed.text).toContain('ok r3');
    expect(mixed.isError).toBe(false);
  });
});

describe('--file that cannot be used', () => {
  it('keeps a file that did not load, and says so', async () => {
    const file = join(dir!, 'broken.four');
    const content = '+floor plane size=14\n+car group\n+car/body bx size=2,.5,1\n+sun light\n';
    writeFileSync(file, content);
    const s = await start(['--port', '0', '--file', file]);
    const description = await describeFour(s.client);
    expect(description).toContain('NOT saved');
    expect(description).toContain("did not load (err L3 unknown type 'bx'");
    expect(s.stderr()).toContain('did not load');
    expect(await call('+a box', s.client)).toEqual({ text: 'ok r1', isError: false });
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  it('loads and saves a file whose edits apply, whatever its query lines answer', async () => {
    const file = join(dir!, 'query.four');
    writeFileSync(file, '+a box\nbounds nope\n');
    const s = await start(['--port', '0', '--file', file]);
    expect(await describeFour(s.client)).not.toContain('NOT saved');
    expect((await call('ls', s.client)).text).toBe('a:box');
    expect(await call('+b box', s.client)).toEqual({ text: 'ok r2', isError: false });
    expect(readFileSync(file, 'utf8')).toBe('+a box\n+b box\n');
  });

  it('keeps running when the file is a directory', async () => {
    const file = join(dir!, 'dir.four');
    mkdirSync(file);
    const s = await start(['--port', '0', '--file', file]);
    expect(await describeFour(s.client)).toMatch(/NOT saved: cannot use .*dir\.four/);
    expect(s.stderr()).toContain('not saved');
    expect(s.stderr()).not.toMatch(/^\s+at /m);
    expect((await call('+a box', s.client)).text).toBe('ok r1');
  });

  it('says so when the file cannot be written', async () => {
    const file = join(dir!, 'nope', 'x.four');
    const s = await start(['--port', '0', '--file', file]);
    expect(await describeFour(s.client)).toMatch(/NOT saved: cannot use .*x\.four/);
    expect(s.stderr()).toContain('not saved');
    expect((await call('+a box', s.client)).text).toBe('ok r1');
  });

  it('says nothing and leaves no file behind when the file is fine but not there yet', async () => {
    const file = join(dir!, 'new.four');
    const s = await start(['--port', '0', '--file', file]);
    expect(await describeFour(s.client)).not.toContain('NOT saved');
    expect(existsSync(file)).toBe(false);
    await call('+a box', s.client);
    expect(readFileSync(file, 'utf8')).toBe('+a box\n');
  });
});

describe('viewer that did not start', () => {
  it('is not advertised', async () => {
    expect(await describeFour(client)).toContain(`A person can watch at ${base}/`);
    const second = await start(['--port', String(PORT)]);
    expect(second.stderr()).toContain('viewer not started');
    expect(await describeFour(second.client)).not.toContain(`:${PORT}`);
    const off = await start(['--port', '0']);
    expect(await describeFour(off.client)).not.toContain('A person can watch');
  });

  it('is a --port that is not a whole number from 0 to 65535, and the server still runs', async () => {
    for (const bad of ['99999', '80.5', '-1', 'abc']) {
      const s = await start(['--port', bad]);
      await vi.waitFor(() => expect(s.stderr()).toContain(`viewer not started: bad --port '${bad}'`));
      expect(await describeFour(s.client)).not.toContain('A person can watch');
      expect((await call('+a box', s.client)).text).toBe('ok r1');
    }
  }, 30_000);
});

describe('live viewer page', () => {
  let server: Client;
  let canvas: { clientWidth: number };
  /** What the page listens to on its window. */
  const listeners = new Map<string, () => void>();
  let status: { textContent: string };
  let page: { scene: { nodes: Map<string, unknown> }; exec: (s: string) => string | Promise<string> };

  /** Enough of an EventSource for the page: it streams the server's messages to `onmessage`. */
  class Events {
    onmessage: ((e: { data: string }) => void) | undefined;
    constructor(url: string) {
      const pump = async (): Promise<void> => {
        const reader = (await fetch(url)).body!.getReader();
        let pending = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          pending += new TextDecoder().decode(value);
          const parts = pending.split('\n\n');
          pending = parts.pop() ?? '';
          for (const part of parts) this.onmessage?.({ data: part.replace(/^data: /, '') });
        }
      };
      // The stream ends with an error when the server is stopped after the tests.
      pump().catch(() => undefined);
    }
  }

  const element = (): Record<string, unknown> => ({
    textContent: '',
    value: '',
    className: '',
    clientWidth: 160,
    clientHeight: 90,
    scrollTop: 0,
    scrollHeight: 0,
    append: () => undefined,
    remove: () => undefined,
    focus: () => undefined,
    addEventListener: () => undefined,
  });

  const ids = (): string[] => [...page.scene.nodes.keys()];
  const serverIds = async (): Promise<string[]> => ['scene', ...(await call('ls', server)).text.split(' ').map((w) => w.split(':')[0]!)];

  beforeAll(async () => {
    const liveBase = `http://127.0.0.1:${LIVE_PORT}`;
    server = (await start(['--port', String(LIVE_PORT)])).client;
    const elements = new Map<string, Record<string, unknown>>();
    vi.stubGlobal('document', {
      getElementById: (id: string) => elements.get(id) ?? elements.set(id, element()).get(id),
      createElement: element,
    });
    vi.stubGlobal('location', { search: `?live=${liveBase}`, origin: 'http://localhost' });
    vi.stubGlobal('EventSource', Events);
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('addEventListener', (type: string, listener: () => void) => listeners.set(type, listener));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await import('../src/demo/main');
    status = elements.get('status') as { textContent: string };
    canvas = elements.get('canvas') as { clientWidth: number };
    page = (globalThis as unknown as { four: typeof page }).four;
  }, 30_000);

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps the server\'s node order, and with it the active camera, across an undo', async () => {
    await call('+c1 camera pos=10,0,0', server);
    await call('+c2 camera pos=0,0,10', server);
    await call('-c1', server);
    await vi.waitFor(() => expect(ids()).toEqual(['scene', 'c2']));
    expect((await call('undo', server)).text).toBe('ok r2');
    await vi.waitFor(() => expect(ids()).toEqual(['scene', 'c1', 'c2']));
    expect(await serverIds()).toEqual(['scene', 'c1', 'c2']);
  });

  it('shows the server\'s revision', async () => {
    await vi.waitFor(() => expect(status.textContent).toBe('r2 · 2 nodes'));
  });

  it('sends window.four.exec to the server and answers with a Promise', async () => {
    const reply = page.exec('+ball sphere');
    expect(reply).toBeInstanceOf(Promise);
    expect(await reply).toBe('ok r4');
    expect((await call('ls', server)).text).toBe('c1:camera c2:camera ball:sphere');
    await vi.waitFor(() => expect(ids()).toEqual(['scene', 'c1', 'c2', 'ball']));
    expect(status.textContent).toBe('r4 · 3 nodes');
  });

  it('drops scene props the server no longer has, and removes what the server removed', async () => {
    await call('=scene bg=red cam=c2', server);
    await vi.waitFor(() => expect(page.exec('get scene')).resolves.toBe('=scene bg=#f00 cam=c2'));
    await call('-c1,c2,ball\n=scene bg=#1a1d23', server);
    await vi.waitFor(() => expect(ids()).toEqual(['scene']));
    const local = page.scene.nodes.get('scene') as { props: Record<string, unknown> };
    expect(local.props).toEqual({});
  });

  it('reports the canvas shape again after the window is resized', async () => {
    expect(await shotSize(96, server)).toEqual([96, 54]);
    canvas.clientWidth = 270;
    const resize = listeners.get('resize');
    expect(resize).toBeTypeOf('function');
    // A burst of resize events gives one report, once the size has settled.
    const posts = vi.spyOn(globalThis, 'fetch');
    for (let i = 0; i < 5; i++) resize!();
    await vi.waitFor(async () => expect(await shotSize(96, server)).toEqual([96, 32]));
    expect(posts.mock.calls.filter(([url]) => String(url).includes('/frame?'))).toHaveLength(1);
  });

  it('mirrors whole prefabs, generated descendants, edits and undo on a live page', async () => {
    const replied = await page.exec('+oak group; +oak/log cylinder bottom=0; prefab oak; grid oak 10,10 step=3,3; check collisions');
    expect(replied).toMatch(/^clear\nok r\d+$/);
    const generated = await serverIds();
    expect(generated).toHaveLength(203);
    await vi.waitFor(() => expect(ids()).toEqual(generated));
    const props = (id: string) => (page.scene.nodes.get(id) as { props: Record<string, unknown> }).props;
    expect(props('oak')['prefab']).toBe(true);
    expect(props('oak_100')['prefab']).toBeUndefined();
    expect(props('oak_100')['pos']).toEqual([27, 0, 27]);
    expect(props('oak_100_log')['parent']).toBe('oak_100');
    await call('=oak_100_log color=blue', server);
    await vi.waitFor(() => expect(props('oak_100_log')['color']).toBe('#00f'));
    expect(props('log')['color']).toBeUndefined();
    await page.exec('undo 2');
    await vi.waitFor(() => expect(ids()).toEqual(['scene']));
  });
});
