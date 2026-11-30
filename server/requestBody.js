import Busboy from 'busboy';
import { Transform } from 'node:stream';
import { RequestError } from './jobs.js';
import { extractExplicitBpm } from '../shared/arrangement/music.js';

export const IMAGE_MAX = 8 * 1024 * 1024;
const FORM_MAX = IMAGE_MAX + 32 * 1024;
const TEXT_MAX = 2000;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function checkImageSignature(bytes, mimeType) {
  return mimeType === 'image/png'
    ? bytes.length > PNG_HEADER.length && bytes.subarray(0, PNG_HEADER.length).equals(PNG_HEADER)
    : mimeType === 'image/jpeg' && bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function error(status, code, message) {
  return new RequestError(status, code, message);
}
function badForm() {
  return error(400, 'INVALID_FORM', '上传请求格式不正确。');
}
function tooLarge() {
  return error(413, 'UPLOAD_LIMIT', '图片大小不能超过 8 MiB。');
}

function declaredLength(request) {
  return Number(request.headers['content-length'] ?? 0);
}

export async function readJson(request, maxBytes = 8192) {
  if (request.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json') {
    request.resume();
    throw error(415, 'INVALID_CONTENT_TYPE', '请求必须使用 JSON。');
  }
  if (declaredLength(request) > maxBytes) {
    request.resume();
    throw error(413, 'REQUEST_LIMIT', '请求过大。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw error(413, 'REQUEST_LIMIT', '请求过大。');
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError();
    return data;
  } catch {
    throw error(400, 'INVALID_JSON', '请求 JSON 格式不正确。');
  }
}

export function readArrangementForm(request) {
  if (declaredLength(request) > FORM_MAX) {
    request.resume();
    throw tooLarge();
  }
  if (!request.headers['content-type']?.startsWith('multipart/form-data;')) {
    request.resume();
    throw error(415, 'INVALID_CONTENT_TYPE', '请使用表单上传文字或图片。');
  }
  let parser;
  try {
    parser = Busboy({
      headers: request.headers,
      limits: { fields: 3, fieldSize: TEXT_MAX * 4 + 1, files: 2, fileSize: IMAGE_MAX + 1, parts: 5 },
    });
  } catch {
    request.resume();
    throw badForm();
  }
  return new Promise((resolve, reject) => {
    const fields = new Map();
    let image = null;
    let imageSeen = false;
    let failure = null;
    let received = 0;
    const limiter = new Transform({
      transform(chunk, encoding, callback) {
        received += chunk.length;
        if (received > FORM_MAX) callback(tooLarge());
        else callback(null, chunk);
      },
    });

    function fail(reason) {
      failure ??= reason;
    }

    function interrupt(reason) {
      fail(reason instanceof RequestError ? reason : badForm());
      request.unpipe(limiter);
      limiter.unpipe(parser);
      parser.destroy();
      request.resume();
      reject(failure);
    }

    request.once('error', interrupt);
    request.once('aborted', interrupt);
    limiter.once('error', interrupt);
    parser.once('error', interrupt);
    for (const name of ['partsLimit', 'filesLimit', 'fieldsLimit']) parser.on(name, () => fail(badForm()));

    parser.on('field', (name, value, info) => {
      if (name !== 'text' && name !== 'requestId' || fields.has(name) || info.valueTruncated || info.nameTruncated) {
        fail(badForm());
      } else {
        fields.set(name, value);
      }
    });
    parser.on('file', (name, stream, info) => {
      if (name !== 'image' || imageSeen || !['image/png', 'image/jpeg'].includes(info.mimeType)) {
        fail(error(415, 'INVALID_IMAGE', '请选择一张 JPEG 或 PNG 图片。'));
        stream.on('error', interrupt);
        stream.resume();
        return;
      }
      imageSeen = true;
      const chunks = [];
      let length = 0;
      stream.once('limit', () => fail(tooLarge()));
      stream.on('data', chunk => {
        length += chunk.length;
        if (length <= IMAGE_MAX) chunks.push(chunk);
        else fail(tooLarge());
      });
      stream.once('error', interrupt);
      stream.once('end', () => {
        if (failure) return;
        const bytes = Buffer.concat(chunks);
        if (!checkImageSignature(bytes, info.mimeType)) fail(error(415, 'INVALID_IMAGE', '图片内容与 JPEG 或 PNG 格式不符。'));
        else image = { mimeType: info.mimeType, bytes };
      });
    });
    parser.once('close', () => {
      request.off('error', interrupt);
      request.off('aborted', interrupt);
      if (failure) { reject(failure); return; }
      const text = (fields.get('text') || '').trim();
      const requestId = fields.get('requestId');
      const explicitBpm = extractExplicitBpm(text);
      if (Array.from(text).length > TEXT_MAX) {
        reject(error(400, 'TEXT_LIMIT', '文字最多 2000 字。'));
      } else if (explicitBpm !== null && (explicitBpm < 40 || explicitBpm > 240)) {
        reject(error(400, 'BPM_RANGE', 'Jam 支持 40–240 BPM。'));
      } else if (!text && !image) {
        reject(error(400, 'EMPTY_INPUT', '请输入文字或上传一张图片。'));
      } else if (typeof requestId !== 'string' || !/^[\w-]{1,80}$/.test(requestId)) {
        reject(error(400, 'INVALID_REQUEST_ID', '生成请求缺少有效标识。'));
      } else {
        resolve({ text, image, requestId });
      }
    });
    request.pipe(limiter).pipe(parser);
  });
}
