import { SOUNDFONT_ASSET, SOUNDFONT_SHA256 } from '../../../shared/arrangement/catalog.js';

let soundFontPromise;

export function loadSoundFontBytes() {
  if (!soundFontPromise) {
    soundFontPromise = fetch(`${import.meta.env?.BASE_URL ?? '/'}api/${SOUNDFONT_ASSET}`)
      .then(async (response) => {
        if (response.status === 401) throw new Error('请先登录 Ringo Demo 再加载音色库。');
        if (!response.ok) throw new Error('SoundFont 音色库不可用，请稍后重试。');
        const bytes = await response.arrayBuffer();
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        const hex = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
        if (hex !== SOUNDFONT_SHA256) throw new Error('SoundFont 音色库版本校验失败。');
        return bytes;
      }).catch((error) => {
        soundFontPromise = null;
        throw error;
      });
  }
  return soundFontPromise;
}
