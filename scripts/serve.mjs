// Tiny static file server: node scripts/serve.mjs <dir> <port>
// Listens on 127.0.0.1 unless HOST says otherwise.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';

const [dirArg = 'dist', portArg = '4173'] = process.argv.slice(2);
const root = path.resolve(dirArg);
const host = process.env.HOST || '127.0.0.1';
const port = Number(portArg);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.epub': 'application/epub+zip',
  '.pdf': 'application/pdf',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
};

function send(res, status, headers = {}, body = `${status}\n`) {
  res.writeHead(status, { 'Cache-Control': 'no-cache', 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { Allow: 'GET, HEAD' });

  const [rawPath] = req.url.split('?');
  let pathname;
  try {
    pathname = decodeURIComponent(rawPath);
  } catch {
    return send(res, 400);
  }
  if (!pathname.startsWith('/') || pathname.includes('\0') || pathname.includes('\\')) return send(res, 400);
  if (pathname.split('/').includes('..')) return send(res, 403);

  let file = path.join(root, pathname);
  try {
    let info = await stat(file);
    if (info.isDirectory()) {
      // Relative URLs in the page only work with the trailing slash.
      if (!pathname.endsWith('/')) {
        return send(res, 301, { Location: `${rawPath.replace(/^\/+/, '/')}/` });
      }
      file = path.join(file, 'index.html');
      info = await stat(file);
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch {
    send(res, 404);
  }
}).listen(port, host, () => console.log(`serving ${root} at http://${host}:${port}/`));
