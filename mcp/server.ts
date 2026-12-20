// four.js MCP server. One scene, two tools.
//
//   node dist/mcp/server.cjs [--port 4400] [--file scene.four]
//
// The agent talks to the scene through the tool `four`, which takes a batch of
// commands and returns the plain-text reply. `shot` returns a picture for the cases
// where text is not enough. Two tools keep the list an agent carries in every
// request small.
//
// A small HTTP server on 127.0.0.1 lets a person watch: it serves the viewer page
// and streams the scene to it. `--port 0` turns it off, and so does a port that is
// not a whole number up to 65535. `--file` loads a scene at start and saves it after
// every change; a file whose edits do not apply or that cannot be written is left
// alone and the scene is then not saved.
//
// stdout belongs to the MCP transport. Diagnostics go to stderr only.

import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { World } from '../src/world';
import { Scene } from '../src/scene';
import { dump, exec, reference } from '../src/lang';
import { version } from '../package.json';
import { renderPng } from './shot';

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
}

const portArg = flag('port') ?? '4400';
const port = Number(portArg);
/** Whether `--port` names a port at all; 0 is the valid way to ask for no viewer. */
const portOk = Number.isInteger(port) && port >= 0 && port <= 65535;
const file = flag('file');
const viewerDir = resolve(__dirname, '..');

const scene = new Scene();
let world = new World();
const WIDE = 16 / 9;
/** Frame shape used by `pick` and `view`: the connected viewer's canvas, else 16:9. */
let aspect = WIDE;

/** A line of exec's reply that reports a problem. Replies of queries never start like this, whatever the node ids. */
const ERR_LINE = /^err L\d+ .*$/m;

/** Why the scene is not saved to `--file`. While set, the file is never written. */
let fileProblem: string | undefined;
if (file !== undefined) {
  try {
    if (existsSync(file)) {
      const before = scene.rev;
      const reply = exec(scene, readFileSync(file, 'utf8'));
      // As in `run`: a reply with an err line after the edits were applied is a query line that failed, which a scene file does not need.
      const bad = scene.rev === before ? ERR_LINE.exec(reply) : null;
      if (bad) {
        fileProblem = `${file} did not load (${bad[0]})`;
        console.error(`four.js: ${file} did not load:\n${reply}`);
      }
    }
    if (fileProblem === undefined) {
      // Appending nothing fails for a path that cannot be written, and leaves a good file as it is.
      const fresh = !existsSync(file);
      writeFileSync(file, '', { flag: 'a' });
      if (fresh) rmSync(file);
    }
  } catch (e) {
    fileProblem = `cannot use ${file}: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (fileProblem !== undefined) console.error(`four.js: the scene is not saved: ${fileProblem}`);
}

/** Seconds since the server started: the clock animations run on. */
const started = Date.now();
const now = (): number => (Date.now() - started) / 1000;

/** What a viewer needs to mirror the scene and to run its clock in step with ours. */
const state = (lines = dump(scene.nodes)): string => JSON.stringify({ t: now(), rev: scene.rev, lines });

/** Open viewer connections, each with the frame shape it reported. */
const viewers = new Map<ServerResponse, number | undefined>();
scene.onChange(() => {
  const saving = file !== undefined && fileProblem === undefined;
  if (!saving && viewers.size === 0) return;
  const lines = dump(scene.nodes);
  if (saving) {
    try {
      writeFileSync(file, lines.join('\n') + '\n');
    } catch (e) {
      console.error(`four.js: cannot write ${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (viewers.size === 0) return;
  const msg = `data: ${state(lines)}\n\n`;
  for (const v of viewers.keys()) v.write(msg);
});

/** Runs a batch. `isError` says that it reported a problem and changed nothing. */
function run(commands: string, frame = aspect): { text: string; isError: boolean } {
  if (/^world\s/.test(commands)) {
    const source=commands.slice(6).trim();
    if(source==='reset'){world=new World();return {text:'ok',isError:false};}
    const text=world.exec(source);
    return {text,isError:text.startsWith('err')};
  }
  const before = scene.rev;
  try {
    const text = exec(scene, commands, { aspect: frame, time: now() });
    return { text, isError: scene.rev === before && ERR_LINE.test(text) };
  } catch (e) {
    return { text: `err ${e instanceof Error ? e.message : String(e)}`, isError: true };
  }
}

// ---- viewer -------------------------------------------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

/** All the viewer is made of: the page, and what the build puts directly under /assets/. */
const SERVED = /^\/(?:index\.html)?$|^\/assets\/[^/\\]+\.(?:js|css|map|svg|png|woff2)$/;

/** Only pages served from this machine may talk to the scene. */
function localOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    const host = new URL(origin).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');
  } catch {
    return false;
  }
}

/** The request names this server as this machine. A page reached under another name (DNS rebinding) sends that name. */
function localHost(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? '').toLowerCase();
  return ['localhost', '127.0.0.1', '[::1]'].some((name) => host === `${name}:${port}` || (port === 80 && host === name));
}

/** The frame shape a viewer reports, kept within what a canvas plausibly has. */
function frameShape(url: URL): number | undefined {
  const a = Number(url.searchParams.get('aspect'));
  return Number.isFinite(a) && a > 0 ? Math.min(4, Math.max(0.25, a)) : undefined;
}

const MAX_BODY = 1_000_000;

function handle(req: IncomingMessage, res: ServerResponse): void {
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (!localHost(req) || !localOrigin(req)) {
    res.writeHead(403).end();
    return;
  }
  const cors = req.headers.origin === undefined ? {} : { 'access-control-allow-origin': req.headers.origin };

  if (url.pathname === '/events') {
    // A page of another site can open this stream without an Origin (an <img>), so it must not set the frame.
    const blind = req.headers.origin === undefined && req.headers['sec-fetch-site'] === 'cross-site';
    const shape = blind ? undefined : frameShape(url);
    if (shape !== undefined) aspect = shape;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', ...cors });
    res.write(`data: ${state()}\n\n`);
    viewers.set(res, shape);
    req.on('close', () => {
      viewers.delete(res);
      // The shape last reported stays in force while anyone is watching: a viewer may have
      // resized since it connected, and which viewer sent a later report is not known.
      if (viewers.size === 0) aspect = WIDE;
    });
    return;
  }

  if (url.pathname === '/exec' && req.method === 'POST') {
    const shape = frameShape(url);
    if (shape !== undefined && viewers.size > 0) aspect = shape;
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      // What follows a refused body is read and dropped, so the reply still arrives.
      if (size > MAX_BODY) return;
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
      else res.writeHead(413, { 'content-type': 'text/plain', ...cors }).end('body over 1 MB');
    });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', ...cors });
      res.end(run(Buffer.concat(chunks).toString('utf8'), shape).text);
    });
    return;
  }

  if (url.pathname === '/frame' && req.method === 'POST') {
    // The viewer's canvas changed shape, for example with its window.
    const shape = frameShape(url);
    if (shape !== undefined && viewers.size > 0) aspect = shape;
    res.writeHead(shape === undefined ? 400 : 204, cors).end();
    return;
  }

  if (req.method !== 'GET') {
    res.writeHead(405).end();
    return;
  }
  if (url.pathname === '/' && !url.searchParams.has('live')) {
    res.writeHead(302, { location: '/?live=1' }).end();
    return;
  }
  const path = resolve(join(viewerDir, url.pathname === '/' ? 'index.html' : url.pathname));
  const inside = path === viewerDir || path.startsWith(viewerDir + sep);
  // The file system may ignore letter case, and `:` names an alternate stream of a file on NTFS.
  const hidden = url.pathname.includes(':') || path.toLowerCase().startsWith(join(viewerDir, 'mcp').toLowerCase());
  if (!SERVED.test(url.pathname) || !inside || hidden || !existsSync(path) || !statSync(path).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream' });
  res.end(readFileSync(path));
}

/** Whether the viewer is listening, known once the port is bound or has failed. */
const viewerUp = new Promise<boolean>((done) => {
  if (!portOk) console.error(`four.js: viewer not started: bad --port '${portArg}'`);
  if (!portOk || port === 0) return done(false);
  const http = createServer((req, res) => {
    // No request may take the MCP session down with it.
    try {
      handle(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  http.on('error', (e) => {
    console.error(`four.js: viewer not started: ${e.message}`);
    done(false);
  });
  try {
    http.listen(port, '127.0.0.1', () => {
      console.error(`four.js: viewer at http://127.0.0.1:${port}/`);
      done(true);
    });
  } catch (e) {
    // listen() throws at once for arguments it refuses, and the MCP session must start all the same.
    console.error(`four.js: viewer not started: ${e instanceof Error ? e.message : String(e)}`);
    done(false);
  }
});

// ---- MCP ----------------------------------------------------------------------

void viewerUp.then((watching) => {
  const description = [
    'Edit and inspect a live 3D scene with terse text commands. Send several lines in one call; a batch is atomic.',
    'Y up, metres, degrees. The full reference follows, so there is no need to send `help`.',
    watching ? `A person can watch at http://127.0.0.1:${port}/` : '',
    fileProblem === undefined ? '' : `Changes are NOT saved: ${fileProblem}`,
    'Separate in-memory Highlands mode: prefix a batch with world and a space. Example: world +land terrain size=2000,2000 height=100; scatter pine count=100000; check world. Use world save for the recipe or world reset to clear. Live scene, shot and disk persistence are separate.',
    reference(),
  ]
    .filter((s) => s !== '')
    .join('\n');

  const server = new McpServer({ name: 'four.js', version });

  server.registerTool(
    'four',
    { description, inputSchema: { commands: z.string().describe('One or more command lines') } },
    async ({ commands }) => {
      const { text, isError } = run(commands);
      return { content: [{ type: 'text', text: text === '' ? 'empty batch' : text }], isError };
    },
  );

  server.registerTool(
    'shot',
    {
      description:
        'Render the scene through its camera as a PNG. Costs image tokens: use `view` and `pick` in `four` when text is enough. Rendered on the CPU with the viewer\'s lighting and shadows.',
      inputSchema: {
        width: z.number().int().min(64).max(1024).optional().describe('Pixels, default 384'),
        time: z.number().min(0).optional().describe('Second of the animation, default 0'),
      },
    },
    async ({ width, time }) => {
      // A tall frame is bounded by its height, so neither side exceeds what `width` allows.
      const w = Math.round(Math.min(width ?? 384, 1024 * aspect));
      const h = Math.max(1, Math.round(w / aspect));
      return { content: [{ type: 'image', data: renderPng(scene.nodes, w, h, time).toString('base64'), mimeType: 'image/png' }] };
    },
  );

  server.connect(new StdioServerTransport()).catch((e: unknown) => {
    console.error(`four.js: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
});
