import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { RequestError } from './jobs.js';

const TYPES = {
  '.bin': 'application/octet-stream', '.css': 'text/css; charset=utf-8', '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon', '.js': 'text/javascript; charset=utf-8',
  '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.json': 'application/json', '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8', '.wav': 'audio/wav', '.wasm': 'application/wasm',
  '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

export async function verifySoundfont(path, sha256, log = () => {}) {
  if (!path) return null;
  try {
    const file = await stat(path);
    if (!file.isFile()) throw new Error();
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    if (hash.digest('hex') !== sha256) throw new Error();
    log({ event: 'soundfont_ready', sha256, bytes: file.size });
    return { path, sha256, size: file.size };
  } catch {
    log({ event: 'soundfont_unavailable' });
    return null;
  }
}

export async function streamFile(request, response, path, { type, size, cache, etag }) {
  response.setHeader('cache-control', cache);
  if (etag) {
    response.setHeader('etag', etag);
    if (request.headers['if-none-match'] === etag) {
      response.writeHead(304);
      response.end();
      return;
    }
  }
  response.setHeader('content-type', type);
  response.setHeader('content-length', size);
  if (request.method === 'HEAD') {
    response.writeHead(200);
    response.end();
  } else {
    await pipeline(createReadStream(path), response);
  }
}

export async function serveStatic(request, response, pathname, distDirectory) {
  const base = '/arranger-demo';
  if (pathname === '/' || pathname === base) {
    response.writeHead(308, { location: `${base}/` });
    response.end();
    return true;
  }
  if (!pathname.startsWith(`${base}/`)) return false;
  let relative;
  try {
    relative = decodeURIComponent(pathname.slice(base.length + 1)) || 'index.html';
  } catch {
    return false;
  }
  const hasControl = [...relative].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
  if (hasControl || relative.includes('\\') || relative.split('/').some(part => part.startsWith('.'))) return false;
  const root = resolve(distDirectory);
  const path = resolve(root, relative);
  if (!path.startsWith(`${root}${sep}`)) return false;
  const type = TYPES[extname(path)];
  if (!type) return false;
  let file;
  try {
    file = await stat(path);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    return false;
  }
  if (!file.isFile()) return false;
  await streamFile(request, response, path, {
    size: file.size,
    type,
    cache: extname(path) === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  return true;
}

export async function serveSoundfont(request, response, soundfont) {
  if (!soundfont) throw new RequestError(503, 'SOUNDFONT_UNAVAILABLE', '音色库暂不可用，请稍后重试。');
  await streamFile(request, response, soundfont.path, {
    type: 'application/octet-stream',
    size: soundfont.size,
    cache: 'private, max-age=31536000, immutable',
    etag: `"${soundfont.sha256}"`,
  });
}
