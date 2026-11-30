import { workspaceFromSessionPack } from '../src/app/arrangementSession.js';
import { jamCombinationSnapshot } from '../src/app/jamTemplateProjects.js';
import { renderProjectToWav, RINGO_RENDER_VERSION } from '../src/export/audioFile.js';
import { CATALOG_VERSION, ROLES, SOUNDFONT_SHA256 } from '../shared/arrangement/catalog.js';
import { FEATURE_VERSION } from '../shared/arrangement/music.js';
import { createJamPack } from '../standalone/photo-review/jam-pack.js';

const apiRoot = `${import.meta.env.BASE_URL}api`;
const form = document.getElementById('freeze');
const status = document.getElementById('status');

function restorePhoto(photo) {
  if (!photo) return undefined;
  const limit = 8 * 1024 * 1024;
  if (!['image/jpeg', 'image/png'].includes(photo.type) || typeof photo.base64 !== 'string'
    || photo.base64.length > Math.ceil(limit / 3) * 4) throw new Error('草稿中的照片无效。');
  return new Blob([Uint8Array.from(atob(photo.base64), character => character.charCodeAt(0))], { type: photo.type });
}

async function login(accessCode) {
  if (!accessCode) return;
  const response = await fetch(`${apiRoot}/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessCode }),
  });
  if (!response.ok) throw new Error('本机 Demo 登录失败。请检查 API 与口令。');
}

async function renderCandidate(candidate) {
  const workspace = workspaceFromSessionPack(candidate.sessionPack);
  const snapshot = workspace && jamCombinationSnapshot(workspace);
  if (!snapshot) throw new Error('候选无法转换为 Jam 四轨。');
  const { blob } = await renderProjectToWav({
    matrix: snapshot.matrix, trackOrder: ROLES, totalBars: snapshot.totalBars, bpm: workspace.bpm, volumes: workspace.volumes,
    mutedTracks: workspace.mutedTracks,
  }, { strictSamples: true });
  // The product mixer writes canonical PCM16 WAV with a 44-byte header.
  const pcm = new Uint8Array(await blob.slice(44).arrayBuffer());
  if (!pcm.some(sample => sample !== 0)) throw new Error('候选没有渲染出可听的音频，请检查谱面和音色。');
  return { candidate, audio: blob };
}

async function readCases(file) {
  if (file.size > 512 * 1024 * 1024) throw new Error('请把草稿分成较小的批次。');
  const drafts = JSON.parse(await file.text());
  if (drafts.format !== 'ringo-review-drafts-v1'
    || drafts.catalogVersion !== CATALOG_VERSION || drafts.featureVersion !== FEATURE_VERSION
    || !Array.isArray(drafts.cases) || drafts.cases.length < 1 || drafts.cases.length > 100) {
    throw new Error('请选择同版本开发机生成的听评草稿。');
  }
  return drafts.cases;
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  const key = document.getElementById('access-code');
  button.disabled = true;
  status.textContent = '正在读取草稿…';
  try {
    await login(key.value);
    key.value = '';
    const cases = [];
    for (const entry of await readCases(document.getElementById('drafts').files[0])) {
      const photo = restorePhoto(entry.photo);
      const candidates = [];
      if (!Array.isArray(entry.candidates) || entry.candidates.length !== 4) {
        throw new Error(`候选组 ${entry.id} 需要四个有效候选。`);
      }
      for (const candidate of entry.candidates) {
        status.textContent = `正在渲染 ${entry.id} · ${candidates.length + 1}/4…`;
        candidates.push(await renderCandidate(candidate));
      }
      cases.push({ id: entry.id, familyId: entry.familyId, title: entry.title, text: entry.text, photo, candidates });
    }
    const { blob } = await createJamPack({
      cases, catalogVersion: CATALOG_VERSION, featureVersion: FEATURE_VERSION,
      soundfontSha256: SOUNDFONT_SHA256, renderVersion: RINGO_RENDER_VERSION,
    });
    download(blob, `ringo-jam-${new Date().toISOString().slice(0, 10)}.zip`);
    status.textContent = `已冻结 ${cases.length} 组候选。请在评分 App 导入下载的 ZIP。`;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    key.value = '';
    button.disabled = false;
  }
});
