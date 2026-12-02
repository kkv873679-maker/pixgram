const fs = require('node:fs');
const path = require('node:path');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.apk': 'application/vnd.android.package-archive',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.destroy();
        reject(new HttpError(413, `Payload exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))} MB`));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  const buf = await readRawBody(req, maxBytes);
  if (buf.length === 0) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    if (parsed && typeof parsed === 'object') return parsed;
    throw new HttpError(400, 'JSON body must be an object');
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Invalid JSON request body');
  }
}

function parseHeaderParams(headerLine) {
  const params = {};
  const parts = headerLine.split(';');
  for (let i = 1; i < parts.length; i += 1) {
    const eqIdx = parts[i].indexOf('=');
    if (eqIdx === -1) continue;
    const key = parts[i].slice(0, eqIdx).trim().toLowerCase();
    let val = parts[i].slice(eqIdx + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1);
    }
    params[key] = val;
  }
  return params;
}

async function readMultipartForm(req, maxBytes) {
  const contentType = String(req.headers['content-type'] || '');
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!match) {
    throw new HttpError(400, 'Expected multipart/form-data with boundary');
  }

  const boundary = match[1] || match[2];
  const raw = await readRawBody(req, maxBytes);
  const boundaryBuf = Buffer.from(`--${boundary}`, 'latin1');
  const headerSep = Buffer.from('\r\n\r\n', 'latin1');

  const fields = {};
  const files = {};
  const fileLists = {};

  let pos = raw.indexOf(boundaryBuf);
  if (pos === -1) {
    throw new HttpError(400, 'Malformed multipart body');
  }

  while (pos !== -1) {
    pos += boundaryBuf.length;
    // Check end boundary '--'
    if (raw[pos] === 0x2d && raw[pos + 1] === 0x2d) break;
    // Skip CRLF after boundary
    if (raw[pos] === 0x0d && raw[pos + 1] === 0x0a) pos += 2;

    const nextBoundary = raw.indexOf(boundaryBuf, pos);
    if (nextBoundary === -1) break;

    const part = raw.subarray(pos, nextBoundary);
    const headerEnd = part.indexOf(headerSep);
    if (headerEnd === -1) {
      pos = nextBoundary;
      continue;
    }

    const headerText = part.subarray(0, headerEnd).toString('utf8');
    // Trim trailing CRLF before next boundary
    let bodyEnd = part.length;
    if (bodyEnd >= 2 && part[bodyEnd - 2] === 0x0d && part[bodyEnd - 1] === 0x0a) {
      bodyEnd -= 2;
    }
    const bodyBuf = part.subarray(headerEnd + 4, bodyEnd);

    const headerLines = headerText.split('\r\n');
    let disposition = '';
    let partContentType = 'application/octet-stream';
    for (const line of headerLines) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const name = line.slice(0, colonIdx).trim().toLowerCase();
      const val = line.slice(colonIdx + 1).trim();
      if (name === 'content-disposition') disposition = val;
      if (name === 'content-type') partContentType = val;
    }

    const params = parseHeaderParams(disposition);
    if (params.name) {
      if (params.filename !== undefined) {
        const fileObj = {
          filename: path.basename(params.filename),
          contentType: partContentType,
          data: Buffer.from(bodyBuf),
        };
        files[params.name] = fileObj;
        if (!fileLists[params.name]) fileLists[params.name] = [];
        fileLists[params.name].push(fileObj);
      } else {
        fields[params.name] = bodyBuf.toString('utf8');
      }
    }

    pos = nextBoundary;
  }

  return { fields, files, fileLists };
}

function resolveSafePath(baseDir, requestSubPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(requestSubPath);
  } catch {
    return null;
  }
  const cleanRel = decoded.replace(/^\/+/, '');
  const baseResolved = path.resolve(baseDir);
  const fullPath = path.resolve(baseResolved, cleanRel);
  if (fullPath !== baseResolved && !fullPath.startsWith(baseResolved + path.sep)) {
    return null;
  }
  return fullPath;
}

function serveFileWithRanges(req, res, filePath, { immutable = false, noStore = false } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const totalSize = stat.size;
  const cacheControl = noStore
    ? 'no-store, no-cache, must-revalidate'
    : ext === '.html' || path.basename(filePath) === 'sw.js'
    ? 'no-cache'
    : immutable
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=3600';

  const rangeHeader = req.headers.range;
  if (rangeHeader && rangeHeader.startsWith('bytes=')) {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
      res.end();
      return true;
    }

    let start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : totalSize - 1;

    if (!match[1] && match[2]) {
      const suffixLen = Number(match[2]);
      start = Math.max(0, totalSize - suffixLen);
      end = totalSize - 1;
    }

    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
      res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
      res.end();
      return true;
    }

    end = Math.min(end, totalSize - 1);
    const chunkSize = end - start + 1;

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return true;
  }

  res.writeHead(200, {
    'Accept-Ranges': 'bytes',
    'Content-Length': totalSize,
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
  });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    fs.createReadStream(filePath).pipe(res);
  }
  return true;
}

module.exports = {
  HttpError,
  sendJson,
  readJsonBody,
  readMultipartForm,
  resolveSafePath,
  serveFileWithRanges,
};
