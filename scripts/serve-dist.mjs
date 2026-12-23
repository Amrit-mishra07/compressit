import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PORT = 4173;
const DEFAULT_HOST = '127.0.0.1';

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.wasm', 'application/wasm'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
]);

function parseArgs(argv) {
  let port = Number(process.env.PORT || DEFAULT_PORT);
  let host = process.env.HOST || DEFAULT_HOST;
  let distDir = path.join(REPO_ROOT, 'dist');
  let headersFile = path.join(REPO_ROOT, 'public', '_headers');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && i + 1 < argv.length) {
      port = Number(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
    } else if (arg === '--host' && i + 1 < argv.length) {
      host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    } else if (arg === '--dir' && i + 1 < argv.length) {
      distDir = path.resolve(argv[++i]);
    } else if (arg === '--headers' && i + 1 < argv.length) {
      headersFile = path.resolve(argv[++i]);
    }
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${port}`);
  }
  return { port, host, distDir, headersFile };
}

function loadHeaderRules(headersFile) {
  const raw = fs.readFileSync(headersFile, 'utf8');
  const rules = [];
  let current = null;

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) {
      continue;
    }
    if (!/^\s/.test(line)) {
      current = { pattern: line.trim(), headers: {} };
      rules.push(current);
      continue;
    }
    if (!current) continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (name && value) {
      current.headers[name] = value;
    }
  }

  const globalRule = rules.find((rule) => rule.pattern === '/*');
  if (!globalRule || Object.keys(globalRule.headers).length === 0) {
    throw new Error(`No global /* headers parsed from ${headersFile}`);
  }
  return rules;
}

function matchesHeaderPattern(pattern, pathname) {
  if (pattern === '/*') return true;
  if (pattern.endsWith('*')) {
    return pathname.startsWith(pattern.slice(0, -1));
  }
  return pathname === pattern;
}

function getHeadersForPath(headerRules, pathname) {
  const merged = {};
  for (const rule of headerRules) {
    if (matchesHeaderPattern(rule.pattern, pathname)) {
      Object.assign(merged, rule.headers);
    }
  }
  return merged;
}

function hasHeaderCaseInsensitive(headers, name) {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

function hasTraversalSegment(pathname) {
  if (pathname.includes('\0') || pathname.includes('\\')) {
    return true;
  }
  return pathname.split('/').some((segment) => segment === '..');
}

function resolveStaticPath(distRoot, decodedPathname) {
  const relative = decodedPathname.replace(/^\/+/, '');
  const candidate = path.resolve(distRoot, relative);
  if (candidate !== distRoot && !candidate.startsWith(distRoot + path.sep)) {
    return null;
  }
  return candidate;
}

function isInsideRoot(realRoot, targetPath) {
  try {
    const realTarget = fs.realpathSync(targetPath);
    return realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
  } catch {
    return false;
  }
}

function sendText(res, statusCode, body, headers, method) {
  res.writeHead(statusCode, {
    ...headers,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
  });
  res.end(method === 'HEAD' ? undefined : body);
}

function sendFile(res, filePath, headers, method, requestPathname) {
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES.get(ext) || 'application/octet-stream';
  const defaultCacheControl =
    ext === '.html' ||
    requestPathname === '/sw.js' ||
    requestPathname === '/manifest.webmanifest'
      ? 'no-cache'
      : 'public, max-age=3600';

  const responseHeaders = {
    ...headers,
    'Content-Type': contentType,
    'Content-Length': String(stat.size),
  };
  if (!hasHeaderCaseInsensitive(responseHeaders, 'Cache-Control')) {
    responseHeaders['Cache-Control'] = defaultCacheControl;
  }

  res.writeHead(200, responseHeaders);
  if (method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('Internal server error');
  });
  stream.pipe(res);
}

function main() {
  const { port, host, distDir, headersFile } = parseArgs(process.argv.slice(2));
  const headerRules = loadHeaderRules(headersFile);
  const distRoot = path.resolve(distDir);
  const realDistRoot = fs.existsSync(distRoot) ? fs.realpathSync(distRoot) : distRoot;
  const indexHtmlPath = path.join(distRoot, 'index.html');

  const server = http.createServer((req, res) => {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';
    const queryIdx = rawUrl.indexOf('?');
    const rawPathname = queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx);
    const pathHeaders = getHeadersForPath(headerRules, rawPathname);

    if (rawPathname === '/share-target' || rawPathname === '/share-target/') {
      if (method === 'GET' || method === 'HEAD') {
        sendText(res, 404, 'Not Found\n', pathHeaders, method);
      } else {
        sendText(res, 405, 'Method Not Allowed\n', pathHeaders, method);
      }
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      sendText(res, 405, 'Method Not Allowed\n', pathHeaders, method);
      return;
    }

    if (hasTraversalSegment(rawPathname)) {
      sendText(res, 403, 'Forbidden\n', pathHeaders, method);
      return;
    }

    let decodedPathname;
    try {
      decodedPathname = decodeURIComponent(rawPathname);
    } catch {
      sendText(res, 400, 'Bad Request\n', pathHeaders, method);
      return;
    }

    if (hasTraversalSegment(decodedPathname)) {
      sendText(res, 403, 'Forbidden\n', pathHeaders, method);
      return;
    }

    const decodedHeaders = getHeadersForPath(headerRules, decodedPathname);

    if (decodedPathname === '/share-target' || decodedPathname === '/share-target/') {
      sendText(res, 404, 'Not Found\n', decodedHeaders, method);
      return;
    }

    const candidate = resolveStaticPath(distRoot, decodedPathname);
    if (!candidate) {
      sendText(res, 403, 'Forbidden\n', decodedHeaders, method);
      return;
    }

    let fileStat = null;
    try {
      fileStat = fs.statSync(candidate);
    } catch {
      fileStat = null;
    }

    if (fileStat && fileStat.isFile()) {
      if (!isInsideRoot(realDistRoot, candidate)) {
        sendText(res, 403, 'Forbidden\n', decodedHeaders, method);
        return;
      }
      sendFile(res, candidate, decodedHeaders, method, decodedPathname);
      return;
    }

    // Serve directory index.html if present.
    if (fileStat && fileStat.isDirectory()) {
      const dirIndex = path.join(candidate, 'index.html');
      if (fs.existsSync(dirIndex) && fs.statSync(dirIndex).isFile() && isInsideRoot(realDistRoot, dirIndex)) {
        sendFile(res, dirIndex, decodedHeaders, method, decodedPathname);
        return;
      }
    }

    // SPA fallback for extensionless client routes (e.g. /image, /pdf).
    if (!path.extname(decodedPathname) && fs.existsSync(indexHtmlPath) && isInsideRoot(realDistRoot, indexHtmlPath)) {
      sendFile(res, indexHtmlPath, decodedHeaders, method, decodedPathname);
      return;
    }

    sendText(res, 404, 'Not Found\n', decodedHeaders, method);
  });

  server.listen(port, host, () => {
    const addr = server.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : port;
    process.stdout.write(`Serving ${distRoot} at http://${host}:${boundPort}\n`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
