// Talks to the real server over the MCP stdio protocol and over its viewer port.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { VERSION, Scene, exec, tokenCount } from '../src';
import { renderPng } from '../mcp/shot';

let base: string;
let dir: string | undefined;
let sceneFile: string;
let client: Client;
let transport: StdioClientTransport | undefined;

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

function text(result: unknown): string {
  const content = (result as { content: { type: string; text: string }[] }).content;
  return content.map((c) => c.text).join('\n');
}

async function call(commands: string): Promise<{ text: string; isError: boolean }> {
  const r = await client.callTool({ name: 'four', arguments: { commands } });
  return { text: text(r), isError: r.isError === true };
}

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  dir = mkdtempSync(join(tmpdir(), 'fourjs-mcp-'));
  sceneFile = join(dir, 'scene.four');
  const outfile = join(dir, 'mcp', 'server.cjs');
  await build({ entryPoints: ['mcp/server.ts'], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent' });
  client = new Client({ name: 'test', version: '0' });
  transport = new StdioClientTransport({ command: process.execPath, args: [outfile, '--port', String(port), '--file', sceneFile], stderr: 'ignore' });
  await client.connect(transport);
}, 30_000);

afterAll(async () => {
  // Closing the transport ends the server process, also when the handshake never finished.
  try {
    await transport?.close();
  } finally {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('MCP server', () => {
  it('offers a short guide and serves the full grammar on demand', async () => {
    expect(client.getServerVersion()).toEqual({ name: 'four.js', version: VERSION });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['four', 'shot']);
    expect(tools[0]?.description).toContain('+id type k=v');
    expect(tokenCount(tools[0]!.description!)).toBeLessThan(320);
    expect((await call('help short')).text).toContain('@x,y,z');
    expect((await call('help patterns')).text).toContain('heights');
    expect((await call('help all')).text).toBe(exec(new Scene(), 'help all'));
    for (const verb of ['prefab', 'grid', 'repeat', 'circle', 'path', 'scatter', 'check', 'distance', 'nearest']) {
      expect(tools[0]?.description).toContain(`\n${verb} `);
    }
  });

  it('runs batches and keeps the scene between calls', async () => {
    expect(await call('+car group; +car/body box size=2,.5,1 color=red')).toEqual({ text: 'ok r1', isError: false });
    expect((await call('bounds car')).text).toBe('car min=-1,-.25,-.5 max=1,.25,.5');
    const replay = new Scene();
    expect(exec(replay, (await call('pack')).text)).toBe('ok r1');
    expect(exec(replay, 'get')).toBe((await call('get')).text);
    expect((await call('rev')).text).toBe('r1');
  });

  it('marks failed batches as errors and changes nothing', async () => {
    const r = await call('=body colour=blue');
    expect(r.isError).toBe(true);
    expect(r.text).toBe("err L1 unknown prop 'colour' on box; did you mean 'color'?");
    expect((await call('rev')).text).toBe('r1');
  });

  it('returns a PNG of the requested width from `shot`', async () => {
    const r = await client.callTool({ name: 'shot', arguments: { width: 96 } });
    const item = (r.content as { type: string; data: string; mimeType: string }[])[0]!;
    expect(item.type).toBe('image');
    expect(item.mimeType).toBe('image/png');
    const png = Buffer.from(item.data, 'base64');
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([96, 54]);
  });

  it('saves the scene to --file after a change', () => {
    expect(readFileSync(sceneFile, 'utf8')).toBe('+car group\n+car/body box color=#f00 size=2,.5,1\n');
  });
});

describe('viewer port', () => {
  it('streams the scene and pushes changes', async () => {
    const res = await fetch(`${base}/events`);
    const reader = res.body!.getReader();
    const next = async (): Promise<string[]> => {
      const { value } = await reader.read();
      const line = new TextDecoder().decode(value).trim();
      const msg = JSON.parse(line.replace(/^data: /, '')) as { t: number; lines: string[] };
      expect(msg.t).toBeGreaterThanOrEqual(0);
      return msg.lines;
    };
    expect(await next()).toEqual(['+car group', '+car/body box color=#f00 size=2,.5,1']);
    await call('=body color=blue');
    expect(await next()).toEqual(['+car group', '+car/body box color=#00f size=2,.5,1']);
    await reader.cancel();
  });

  it('runs console input from the viewer on the same scene', async () => {
    const r = await fetch(`${base}/exec`, { method: 'POST', body: '+w sphere; ls' });
    expect(await r.text()).toBe('car:group body:box@car w:sphere\nok r3');
    expect((await call('rev')).text).toBe('r3');
  });

  it('refuses pages from other origins', async () => {
    const r = await fetch(`${base}/exec`, { method: 'POST', body: '-car', headers: { origin: 'https://example.com' } });
    expect(r.status).toBe(403);
    expect((await call('ls')).text).toContain('car:group');
  });
});

describe('saved 0.1 scenes', () => {
  it('restores a prefab and its animated instances from disk with the same queries and PNGs', async () => {
    const commands = [
      '-car,w', '+cam camera pos=0,2,9', '+stone box pos.x=-2 bottom=0',
      '+lift anim target=stone prop=pos.y from=.5 to=2.5 dur=2',
      'prefab stone', 'repeat stone 3 step=2', 'at 1 check floating stone_2',
    ].join('\n');
    expect(await call(commands)).toEqual({ text: 'floating stone_2 height=1\nok r4', isError: false });
    const saved = readFileSync(sceneFile, 'utf8');
    const world = new Scene();
    expect(exec(world, saved)).toBe('ok r1');
    expect(exec(world, 'get')).toBe((await call('get')).text);
    expect((await call('scatter stone 20 area=1 spacing=2')).isError).toBe(true);
    expect(readFileSync(sceneFile, 'utf8')).toBe(saved);
    const reopened = new Client({ name: 'restart', version: '0' });
    const server = new StdioClientTransport({
      command: process.execPath, args: [join(dir!, 'mcp', 'server.cjs'), '--port', '0', '--file', sceneFile], stderr: 'ignore',
    });
    try {
      await reopened.connect(server);
      const queries = 'get; at 1 nearest stone_1; at 1 distance stone_1 stone_3; at 1 check floating';
      expect(text(await reopened.callTool({ name: 'four', arguments: { commands: queries } }))).toBe(exec(world, queries));
      for (const time of [0, 1]) {
        const shot = await reopened.callTool({ name: 'shot', arguments: { width: 96, time } });
        const png = (shot.content as { data: string }[])[0]!.data;
        expect(png).toBe(renderPng(world.nodes, 96, 54, time).toString('base64'));
      }
    } finally {
      await server.close();
    }
  }, 15_000);
});

it('keeps world recipes separate from the live scene', async () => {
  const before = await call('rev');
  const source = '+land terrain steps=8\nscatter oak count=20';
  expect(await call('world ' + source)).toEqual({text:'ok',isError:false});
  expect((await call('world check world')).text).toContain('"objects":20');
  expect((await call('world save')).text).toBe(source);
  expect(await call('rev')).toEqual(before);
  expect((await call('world compact')).text).toBe('terrain steps=8\noak 20');
  expect((await call('world reset')).isError).toBe(false);
  expect((await call('world alpine 4km2 seed=42; forest mixed 100; village 10')).text).toBe('ok');
  expect((await call('world check world')).text).toContain('"houses":10');
  expect((await call('world tokens')).text).toMatch(/verified$/);
  expect((await call('world expand')).text).toContain('scatter pine count=75');
  expect((await call('world use missing')).isError).toBe(true);
  expect((await call('world reset')).isError).toBe(false);
  expect((await call('world help')).text).toContain('forest mixed');
  expect(await call('rev')).toEqual(before);
});
