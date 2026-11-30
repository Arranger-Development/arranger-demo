import { resolve } from 'node:path';

function originOf(value) {
  if (!value) return null;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('RINGO_PUBLIC_ORIGIN must be an HTTP(S) origin.');
  }
  return url.origin;
}

export function serverConfig(env = process.env) {
  const production = Boolean(env.RENDER) || env.NODE_ENV === 'production';
  const port = Number(env.PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a valid TCP port.');
  }
  return {
    production,
    host: production ? '0.0.0.0' : '127.0.0.1',
    port,
    origin: originOf(env.RINGO_PUBLIC_ORIGIN || env.RENDER_EXTERNAL_URL),
    distDirectory: resolve('dist'),
    accessCode: env.RINGO_DEMO_ACCESS_CODE || '',
    soundfontPath: env.RINGO_SOUNDFONT_PATH ? resolve(env.RINGO_SOUNDFONT_PATH) : null,
    dataDirectory: env.RINGO_DATA_DIR ? resolve(env.RINGO_DATA_DIR) : null,
    weightsPath: env.RINGO_DECISION_WEIGHTS_PATH ? resolve(env.RINGO_DECISION_WEIGHTS_PATH) : null,
    provider: {
      key: env.DASHSCOPE_API_KEY || '',
      baseUrl: env.DASHSCOPE_BASE_URL || '',
      model: env.DASHSCOPE_MODEL || 'qwen3.8-flash',
    },
  };
}
