#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff2': 'font/woff2'
};

function parseArgs(argv) {
  let port = Number(process.env.PORT || 8080);
  let dry = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry') dry = true;
    else if (arg === '--port' && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Error: Invalid port. Use a number between 1 and 65535, e.g. --port 8080');
    process.exit(1);
  }
  return { port, dry };
}

function sendError(res, status, message) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(`${status} ${message}\n`);
}

function resolveRequestPath(rawUrl) {
  const url = new URL(rawUrl || '/', 'http://localhost');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return { error: 400, message: 'Bad Request' };
  }

  const normalized = pathname.replace(/\\/g, '/');
  const relative = normalized.replace(/^\/+/, '');
  let target = path.resolve(ROOT, relative || 'index.html');

  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) {
    return { error: 403, message: 'Forbidden' };
  }

  try {
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
      target = path.join(target, 'index.html');
    }
  } catch {
    return { error: 500, message: 'Internal Server Error' };
  }

  return { filePath: target, pathname: normalized };
}

function start() {
  const { port, dry } = parseArgs(process.argv.slice(2));
  const urlText = `http://localhost:${port}`;

  if (dry) {
    console.log(`[DRY] Would serve ${ROOT} at ${urlText}`);
    return;
  }

  const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      sendError(res, 405, 'Method Not Allowed');
      return;
    }

    const resolved = resolveRequestPath(req.url);
    if (resolved.error) {
      sendError(res, resolved.error, resolved.message);
      return;
    }

    const { filePath } = resolved;
    fs.stat(filePath, (statErr, stats) => {
      if (statErr || !stats.isFile()) {
        sendError(res, 404, 'Not Found');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';

      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stats.size,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
        'X-Content-Type-Options': 'nosniff'
      });

      if (method === 'HEAD') {
        res.end();
        return;
      }

      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) sendError(res, 500, 'Read Error');
        else res.destroy();
      });
      stream.pipe(res);
    });
  });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`Error: Port ${port} is already in use. Close the other app or run: node scripts/serve.mjs --port ${port + 1}`);
    } else if (err && err.code === 'EACCES') {
      console.error(`Error: Permission denied for port ${port}. Try: node scripts/serve.mjs --port 8080`);
    } else {
      console.error(`Error: Server failed to start (${err?.message || err}).`);
    }
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`Ember local server running at ${urlText}`);
    console.log(`Serving folder: ${ROOT}`);
    console.log('Press Ctrl+C to stop.');
  });
}

start();
