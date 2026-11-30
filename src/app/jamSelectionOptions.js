import { getTimbre, timbresForRole } from '../../shared/arrangement/catalog.js';
import { TIMBRE_OPTIONS } from './performanceSession.js';

const PITCHED_FAMILIES = [
  '钢琴与电钢琴', '音高打击乐', '风琴', '吉他', '贝斯', '弦乐', '合奏与人声', '铜管',
  '簧管', '吹管', '合成主音', '合成铺底', '合成效果', '民族乐器', '打击乐', '音效',
];

const FEATURED = {
  drums: ['deep-autumn-drums', 'gm-standard-kit', 'gs-kit-8', 'gs-kit-24'],
  chord: ['deep-autumn-chord', 'gm-piano', 'gm-electric-piano', 'gm-nylon-guitar'],
  bass: ['deep-autumn-bass', 'gm-upright-bass', 'gm-fretless-bass', 'gm-synth-bass'],
  melody: ['deep-autumn-melody', 'gm-vibraphone', 'gm-clarinet', 'gm-cello'],
};

const SAVED_LABELS = {
  'soft-electronic-kit': '柔和电子鼓',
  'warm-electric-piano': '温暖电钢琴',
  'round-electric-bass': '圆润电贝司',
  'airy-synth-lead': '空气感合成器',
};

const normalize = text => String(text ?? '').normalize('NFKC').toLowerCase().trim();
const hasTerms = (text, query) => query.trim().split(/\s+/).every(term => text.includes(term));

export function jamTimbreOptions(role, { timbreId, timbreLabel, soundfontEnabled = true } = {}) {
  const catalogIds = timbresForRole(role)
    .filter(entry => soundfontEnabled || entry.backend !== 'sf2')
    .map(entry => entry.id);
  const ids = new Set([...(TIMBRE_OPTIONS[role] ?? []), ...catalogIds, timbreId].filter(Boolean));
  return [...ids].map(id => {
    const entry = getTimbre(id);
    const soundfont = entry?.backend === 'sf2';
    const family = role === 'drums'
      ? entry?.aliasOf ? '兼容预置 · Bank 120' : '全部鼓组'
      : soundfont ? PITCHED_FAMILIES[Math.floor(entry.program / 8)] : '内置音色';
    return {
      id, label: entry?.label ?? timbreLabel?.(id) ?? SAVED_LABELS[id] ?? id, family,
      bank: entry?.bank, program: entry?.program,
      detail: soundfont ? `Bank ${entry.bank} · Program ${entry.program}` : '内置音色',
    };
  });
}

export function jamTimbreGroups(role, options, search = '') {
  const query = normalize(search);
  const bank = /\bbank\s*[:=]?\s*(\d+)\b/.exec(query);
  const program = /\bprogram\s*[:=]?\s*(\d+)\b/.exec(query);
  const terms = query.replace(bank?.[0] ?? '', '').replace(program?.[0] ?? '', '');
  const matching = options.filter(option => (!bank || option.bank === Number(bank[1]))
    && (!program || option.program === Number(program[1]))
    && hasTerms(normalize(`${option.label} ${option.detail} ${option.id} ${option.family}`), terms));
  const families = role === 'drums' ? ['全部鼓组', '兼容预置 · Bank 120'] : ['内置音色', ...PITCHED_FAMILIES];
  const groups = families.map(label => ({
    label,
    options: matching.filter(option => option.family === label)
      .sort((a, b) => (a.program ?? -1) - (b.program ?? -1) || (a.bank ?? -1) - (b.bank ?? -1)),
  })).filter(group => group.options.length);
  return {
    featured: query ? [] : (FEATURED[role] ?? []).flatMap(id => options.filter(option => option.id === id)),
    groups,
  };
}

// Names follow the percussion map for the pinned GeneralUser GS 2.0.3 bank.
const STANDARD_DRUM_VOICES = [
  '共振敲击', '拍击', '正向搓碟', '反向搓碟', '鼓棒', '电子咔嗒', '节拍器', '节拍器铃',
  '低音底鼓', '底鼓', '军鼓边击', '军鼓', '拍手', '第二军鼓', '低音通鼓 2', '闭踩镲',
  '低音通鼓 1', '脚踩镲', '中音通鼓 2', '开踩镲', '中音通鼓 1', '高音通鼓 2', '碎音镲 1', '高音通鼓 1',
  '叮叮镲 1', '中国镲', '镲铃', '铃鼓', '水镲', '牛铃', '碎音镲 2', '颤击器', '叮叮镲 2',
  '高音邦戈鼓', '低音邦戈鼓', '闷音高康加鼓', '开音高康加鼓', '低音康加鼓', '高音天巴雷鼓', '低音天巴雷鼓',
  '高音阿戈戈铃', '低音阿戈戈铃', '卡巴萨', '沙锤', '短高哨', '长低哨', '短刮瓜', '长刮瓜', '响棒',
  '高音木鱼', '低音木鱼', '闷音库伊卡鼓', '开音库伊卡鼓', '闷音三角铁', '开音三角铁',
  '沙铃', '串铃', '铃树', '响板', '闷音苏尔多鼓', '开音苏尔多鼓',
];

const SFX_DRUM_VOICES = [
  ...STANDARD_DRUM_VOICES.slice(0, 8), '吉他滑弦', '吉他向下擦弦', '吉他向上擦弦',
  '低音提琴拍弦', '长笛键声', '笑声', '尖叫', '拳击声', '心跳', '脚步 1', '脚步 2', '掌声',
  '门轴响', '摔门', '搓碟', '风铃', '汽车发动', '汽车刹停', '汽车驶过', '碰撞', '警报',
  '火车', '喷气飞机', '直升机', '飞船', '单声枪响', '连续枪响', '激光声', '爆炸声',
  '狗叫', '马蹄', '鸟鸣', '雨声', '雷声', '风声', '海浪', '溪流', '气泡',
];

const TIMPANI_PITCHES = ['F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B', 'C', 'C♯', 'D', 'D♯', 'E', '高音 F'];
const ORCHESTRA_VOICES = {
  27: '闭踩镲', 28: '脚踩镲', 29: '开踩镲', 30: '叮叮镲', 36: '音乐会大鼓',
  38: '音乐会小鼓 1', 39: '响板', 40: '音乐会小鼓 2', 57: '管弦镲 2', 59: '管弦镲 1', 88: '掌声',
};
const KIT_VOICE_OVERRIDES = {
  25: { 36: '909 底鼓', 38: '808 军鼓', 40: '909 军鼓', 56: '808 牛铃' },
  40: { 38: '鼓刷轻击', 39: '鼓刷拍击', 40: '鼓刷绕扫' },
  48: ORCHESTRA_VOICES,
  127: { 35: '底鼓 1', 37: '鼓边敲击', 44: '第一开踩镲', 63: '高音康加鼓', 73: '颌骨打击乐' },
};

export function jamDrumVoiceLabel(timbreId, midiKey) {
  const program = getTimbre(timbreId)?.program;
  const fallback = `鼓键 ${midiKey}`;
  if (program === 56) return SFX_DRUM_VOICES[midiKey - 39] ?? fallback;
  if (program === 127 && midiKey >= 76) return SFX_DRUM_VOICES[midiKey - 63] ?? fallback;
  if (program === 48 && TIMPANI_PITCHES[midiKey - 41]) return `定音鼓 ${TIMPANI_PITCHES[midiKey - 41]}`;
  return KIT_VOICE_OVERRIDES[program]?.[midiKey] ?? STANDARD_DRUM_VOICES[midiKey - 27] ?? fallback;
}

export function matchingJamDrumVoices(voices, search) {
  const query = normalize(search);
  const key = /^(?:midi\s*[:=]?\s*|鼓键\s*)?(\d+)$/.exec(query);
  return voices.filter(voice => key ? voice.midiKey === Number(key[1])
    : hasTerms(normalize(`${voice.label} MIDI ${voice.midiKey}`), query));
}
