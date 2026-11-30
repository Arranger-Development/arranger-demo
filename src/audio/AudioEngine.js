import { createPerformanceEffects } from './performanceEffects.js';
import SampleBufferCache from './SampleBufferCache.js';
import { getSoundFontTimbre, midiKeyForNote } from './soundfont/events.js';
import { drumKeysForTimbre, LEGACY_DRUM_KEYS, permitsDrumKey } from '../../shared/arrangement/catalog.js';
import { createRealtimeSoundFont } from './soundfont/realtime.js';
import { createMasterOutput } from './masterOutput.js';
import { createTrackMixOutput, disposeTrackMixOutput } from './trackMixBalance.js';
import {
  DEFAULT_BPM,
  DRUMS_INSTRUMENT_IDS,
  STEPS_PER_BAR,
  TOTAL_BARS,
} from '../domain/musicConstants.js';
import { getTrackTypeFromInstanceId } from '../domain/trackInstances.js';
import { getTrackOutputVolume } from '../domain/trackVolume.js';
import {
  getPitchedSampleBank,
  normalizePitchedSampleBankId,
  getPerformanceSampleBank,
} from '../data/performanceTimbres.js';
import { AUDIO_STATUSES } from './audioStatus.js';
import { createMatrixPlaybackAdapter } from './matrixPlaybackAdapter.js';
import { eventDuration, noteDurationSteps, usesNaturalSampleTail } from '../domain/notePerformances.js';
import { melodyReleaseSeconds, playMelodySample } from './melodyRelease.js';

const DRUMS_SAMPLE_FILES = Object.freeze({
  kick: 'samples/Drums/Kick_v0.22.wav',
  snare: 'samples/Drums/Snare_v0.22.wav',
  hihat: 'samples/Drums/Hihat_v0.22.wav',
});
const SAMPLE_ASSET_VERSION = 'sample-refresh-20260608';
const CHORD_SAMPLE_DURATION = '2s';
const MAX_LIVE_INPUT_LATENCY_SECONDS = 0.25;
const LAUNCHPAD_LIVE_INPUT_BIAS_SECONDS = 0.012;
const DRUM_FADE_IN_SECONDS = 0.0005;
const DRUM_FADE_OUT_SECONDS = 0.004;
const DRUM_VOLUME_RAMP_SECONDS = 0.002;
const JAM_TIMBRE_PREVIEW_TRACK = 'jam-timbre-preview';
const JAM_TIMBRE_PREVIEW_GAIN_DB = -4;
const JAM_TIMBRE_PREVIEW_INTERVAL = 0.17;
const JAM_TIMBRE_PREVIEW_PITCH = Object.freeze({ bass: 36, chord: 60, melody: 72 });

function createRootOctaveSampleFiles({ directory, prefix, roots, octaves, sampleVersion = 'v0.22' }) {
  return Object.freeze(Object.fromEntries(
    octaves.flatMap((octave) => roots.map((root) => {
      const note = `${root}${octave}`;
      return [note, `samples/${directory}/${prefix}_${note}_${sampleVersion}.wav`];
    })),
  ));
}

const NATURAL_SAMPLE_ROOTS = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F', 'G']);

const CHORD_SAMPLE_FILES = createRootOctaveSampleFiles({
  directory: 'Chords',
  prefix: 'Chord',
  roots: NATURAL_SAMPLE_ROOTS,
  octaves: [2, 3, 4],
  sampleVersion: 'v0.3',
});

const BASS_SAMPLE_FILES = Object.freeze({
  A0: 'samples/Bass/Bass_A0_v0.22.wav',
  B0: 'samples/Bass/Bass_B0_v0.22.wav',
  C1: 'samples/Bass/Bass_C1_v0.22.wav',
  D1: 'samples/Bass/Bass_D1_v0.22.wav',
  E1: 'samples/Bass/Bass_E1_v0.22.wav',
  F0: 'samples/Bass/Bass_F0_v0.22.wav',
  G0: 'samples/Bass/Bass_G0_v0.22.wav',
});

const DRUM_FALLBACK_NOTES = Object.freeze({
  kick: 'C1',
  snare: 'D1',
  hihat: 'F#1',
});

function trimTrailingSlash(value) {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

function appendSampleAssetVersion(url) {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}v=${SAMPLE_ASSET_VERSION}`;
}

function createSampleUrl(normalizedBaseUrl, file) {
  return appendSampleAssetVersion(`${normalizedBaseUrl}/${file}`);
}

function createDrumsSampleUrls(baseUrl = '/') {
  const normalizedBaseUrl = baseUrl === '/' ? '' : trimTrailingSlash(baseUrl);

  return Object.fromEntries(
    DRUMS_INSTRUMENT_IDS.map((instrument) => [
      instrument,
      createSampleUrl(normalizedBaseUrl, DRUMS_SAMPLE_FILES[instrument]),
    ]),
  );
}

function createMelodySampleUrls(baseUrl = '/', timbreId = 'piano') {
  const normalizedBaseUrl = baseUrl === '/' ? '' : trimTrailingSlash(baseUrl);
  const sampleFiles = getPitchedSampleBank(timbreId).sampleFiles;

  return Object.fromEntries(
    Object.entries(sampleFiles).map(([note, file]) => [
      note,
      createSampleUrl(normalizedBaseUrl, file),
    ]),
  );
}

function createBassSampleUrls(baseUrl = '/') {
  const normalizedBaseUrl = baseUrl === '/' ? '' : trimTrailingSlash(baseUrl);

  return Object.fromEntries(
    Object.entries(BASS_SAMPLE_FILES).map(([note, file]) => [
      note,
      createSampleUrl(normalizedBaseUrl, file),
    ]),
  );
}

function createChordSampleUrls(baseUrl = '/') {
  const normalizedBaseUrl = baseUrl === '/' ? '' : trimTrailingSlash(baseUrl);

  return Object.fromEntries(
    Object.entries(CHORD_SAMPLE_FILES).map(([note, file]) => [
      note,
      createSampleUrl(normalizedBaseUrl, file),
    ]),
  );
}

function closestKey(keys, target) {
  return keys.reduce((closest, key) => (
    closest == null || Math.abs(key - target) < Math.abs(closest - target) ? key : closest
  ), null);
}

function jamSoundFontPreviewEvents(timbre, role, midiKey) {
  if (role !== 'drums') {
    const target = JAM_TIMBRE_PREVIEW_PITCH[role];
    const available = timbre.keyRanges.map(([min, max]) => Math.min(max, Math.max(min, target)));
    const note = closestKey(available, target);
    return note == null ? [] : [{ note, duration: 0.42 }];
  }
  if (midiKey != null) {
    return permitsDrumKey(timbre.id, midiKey) ? [{ midiKey, duration: 0.23 }] : [];
  }
  const common = Object.values(LEGACY_DRUM_KEYS);
  const keys = common.every(key => permitsDrumKey(timbre.id, key)) ? common : drumKeysForTimbre(timbre.id).slice(0, 3);
  return keys.map(key => ({ midiKey: key, duration: 0.23 }));
}

function getDefaultBaseUrl() {
  return import.meta.env?.BASE_URL ?? '/';
}

function formatToneTransportPosition(bar, step) {
  const beat = Math.floor(step / 4);
  const sixteenth = step % 4;

  return `${bar}:${beat}:${sixteenth}`;
}

function callToDestination(player) {
  if (typeof player?.toDestination !== 'function') return player;

  const result = player.toDestination();
  return result && typeof result === 'object' ? result : player;
}

function readVolumeSource(volumeSource) {
  if (!volumeSource) return {};
  return typeof volumeSource === 'function' ? volumeSource() : volumeSource;
}

function getVolumeForTrack(volumeSource, trackId) {
  const mix = readVolumeSource(volumeSource);
  const volumes = mix?.volumes ?? mix;
  return getTrackOutputVolume(volumes?.[trackId], mix?.mutedTracks?.[trackId]);
}

function applyVolume(node, volume) {
  if (!node) return;

  if (node.volume && typeof node.volume === 'object' && 'value' in node.volume) {
    node.volume.value = volume;
    return;
  }

  node.set?.({ volume });
}

function applyDrumHitVolume(player, volume, time) {
  // Transport callbacks run ahead of the audible beat. Do not change a playing
  // tail's gain immediately when scheduling the next (possibly softer) hit.
  if (typeof player.volume?.linearRampTo === 'function') {
    player.volume.linearRampTo(volume, DRUM_VOLUME_RAMP_SECONDS, time);
  } else {
    applyVolume(player, volume);
  }
}

function disposeAudioNode(node, time) {
  node?.releaseAll?.(time);
  node?.dispose?.();
}

function getMelodyVolume(trackVolume, timbreId) {
  if (trackVolume === -Infinity) return -Infinity;
  return trackVolume + getPitchedSampleBank(timbreId).gainDb;
}

function getVelocityAdjustedVolume(trackVolume, velocity = 1) {
  if (trackVolume === -Infinity) return -Infinity;
  const normalizedVelocity = Math.min(1, Math.max(0.2, Number(velocity) || 1));
  return trackVolume + (20 * Math.log10(normalizedVelocity));
}

function normalizeAudibleTrackIds(trackIds) {
  if (!Array.isArray(trackIds)) return null;
  return new Set(trackIds.filter((trackId) => typeof trackId === 'string' && trackId.length > 0));
}

function normalizeMaxPlaybackSteps(maxPlaybackSteps) {
  return Number.isInteger(maxPlaybackSteps) && maxPlaybackSteps > 0
    ? maxPlaybackSteps
    : null;
}

export default class AudioEngine {
  constructor(options = {}) {
    this.tone = options.tone ?? null;
    this.loadTone = options.loadTone ?? null;
    this.toneLoadPromise = null;
    this.sampleBufferCache = new SampleBufferCache();
    this.audioStartPromise = null;
    this.baseUrl = options.baseUrl ?? getDefaultBaseUrl();
    this.matrixSource = options.matrixSource ?? null;
    this.volumeSource = options.volumeSource ?? null;
    this.melodyTimbreSource = options.melodyTimbreSource ?? null;
    this.onPositionChange = options.onPositionChange ?? null;
    this.onScheduledPositionChange = options.onScheduledPositionChange ?? null;
    this.onPlaybackComplete = options.onPlaybackComplete ?? null;
    this.playerFactory = options.playerFactory ?? null;
    this.samplerFactory = options.samplerFactory ?? null;
    this.melodyInputSamplerFactory = options.melodyInputSamplerFactory ?? null;
    this.melodyOneShotSamplerFactory = options.melodyOneShotSamplerFactory ?? null;
    this.chordSamplerFactory = options.chordSamplerFactory ?? null;
    this.fallbackSynthFactory = options.fallbackSynthFactory ?? null;
    this.chordSynthFactory = options.chordSynthFactory ?? null;
    this.now = options.now ?? (() => this.tone?.now?.() ?? 0);
    this.immediate = options.immediate ?? (() => (
      this.tone?.immediate?.()
      ?? this.tone?.getContext?.()?.immediate?.()
      ?? this.tone?.getContext?.()?.currentTime
      ?? this.now()
    ));
    this.performanceNow = options.performanceNow ?? (() => (
      globalThis.performance?.now?.() ?? 0
    ));
    this.scheduleTimeout = options.scheduleTimeout ?? ((callback, delay) => (
      globalThis.setTimeout(callback, delay)
    ));
    this.cancelTimeout = options.cancelTimeout ?? ((timerId) => globalThis.clearTimeout(timerId));
    this.status = AUDIO_STATUSES.IDLE;
    this.drumPlayers = new Map();
    this.drumTrackBanks = new Map();
    this.fallbackSynth = null;
    this.chordSampler = null;
    this.chordSynth = null;
    this.melodySampler = null;
    this.melodyInputSampler = null;
    this.melodyOneShotSampler = null;
    this.melodySamplerTimbreId = null;
    this.melodyInputSamplerTimbreId = null;
    this.melodyOneShotSamplerTimbreId = null;
    this.melodyPreviewBanks = new Map();
    // The editor/performance preview belongs to the core Melody track. Other
    // tracks need their own samplers: sampler volume and active voices are mutable.
    this.melodyTrackBanks = new Map([['melody', this.melodyPreviewBanks]]);
    this.melodyTrackRequestIds = new Map();
    this.melodyPreviewRequestId = 0;
    this.melodyPreviewSession = null;
    this.jamTimbrePreview = null;
    this.melodyInputRequestId = 0;
    this.bassSampler = null;
    this.instanceAudioNodes = new Map();
    this.matrixAdapter = null;
    this.playbackTotalBars = TOTAL_BARS;
    this.playbackSource = null;
    this.playbackCycleChanges = [];
    this.playbackStartedAt = null;
    this.transportEventId = null;
    this.transportFlatStep = 0;
    this.transportAbsoluteStep = 0;
    this.audibleTrackIds = null;
    this.maxPlaybackSteps = null;
    this.playedSteps = 0;
    this.currentBar = 0;
    this.currentStep = 0;
    this.positionNotificationGeneration = 0;
    this.transportRunning = false;
    this.playRequestId = 0;
    this.drumsPatternPreviewRequestId = 0;
    this.drumsPatternPreviewSession = null;
    this.chordClipPreviewRequestId = 0;
    this.chordClipPreviewSession = null;
  }

  async preparePerformanceEffects() {
    if (!this.performanceEffectsPromise) {
      this.performanceEffectsPromise = createPerformanceEffects(this).then((effects) => {
        this.performanceEffects = effects;
        for (const [track, values] of Object.entries(this.performanceEffectValues ?? {})) effects.set(track, values);
        return effects;
      }).catch((error) => { this.performanceEffectsPromise = null; throw error; });
    }
    return this.performanceEffectsPromise;
  }

  setPerformanceEffect(track, values, time) {
    this.performanceEffectValues ??= {};
    this.performanceEffectValues[track] = { ...this.performanceEffectValues[track], ...values };
    this.performanceEffects?.set(track, values, time);
  }

  setJamArpeggiator(value) { this.jamArpeggiator = value; }

  async createJamArpeggioVoice(timbreId) {
    await this.preparePerformanceEffects();
    if (getSoundFontTimbre(timbreId)) {
      await this.prepareSoundFont(timbreId);
      return {
        trigger: (note, time, duration) => this.triggerSoundFont({ timbreId, trackId: 'melody', note, duration }, time),
        dispose: () => this.soundFont?.stop(this.immediate(), 'melody'),
      };
    }
    const sampler = this.createMelodyInputSampler(timbreId);
    if (!sampler) throw new Error('Arpeggio sampler unavailable');
    sampler.disconnect();
    try {
      await this.sampleBufferCache.waitFor(this.tone, [sampler]);
      this.performanceEffects.connect(sampler, 'melody');
      return {
        trigger: (note, time, duration) => sampler.triggerAttackRelease(note, duration, time),
        dispose: () => sampler.dispose(),
      };
    } catch (error) { sampler.dispose(); throw error; }
  }

  schedulePerformanceEffect(track, values, time) {
    this.performanceEffects?.set(track, values, time);
  }

  cancelPerformanceEffect(track, parameter, time = this.immediate()) {
    this.performanceEffects?.cancel(track, parameter, time);
  }

  schedulePerformanceNotification(time, callback) {
    const draw = this.tone?.getDraw?.() ?? this.tone?.Draw;
    if (draw?.schedule) draw.schedule(callback, time); else callback();
  }

  resetPerformanceEffects() {
    for (const values of Object.values(this.performanceEffectValues ?? {})) values.held = false;
    this.performanceEffects?.reset();
  }

  silencePerformanceEffects(time = this.immediate()) {
    this.performanceEffects?.silence(time);
  }

  get transport() {
    return this.tone?.Transport;
  }

  getToneContext() {
    return this.tone?.getContext?.() ?? this.tone?.context ?? null;
  }

  getMasterOutput() {
    const context = this.getToneContext()?.rawContext;
    if (!context?.createGain || !context?.createDynamicsCompressor) return null;
    this.masterOutput ??= createMasterOutput(context);
    return this.masterOutput;
  }

  getTrackMixOutput(trackId) {
    const master=this.getMasterOutput();
    if (!master || !getTrackTypeFromInstanceId(trackId)) return master;
    this.trackMixOutputs ??= new Map();
    if (!this.trackMixOutputs.has(trackId)) this.trackMixOutputs.set(trackId,createTrackMixOutput(this.getToneContext().rawContext,trackId,master));
    return this.trackMixOutputs.get(trackId);
  }

  connectToOutput(node, trackId) {
    const output = trackId ? this.getTrackMixOutput(trackId) : this.getMasterOutput();
    if (!output || typeof node?.connect !== 'function') return callToDestination(node);
    node.disconnect?.();
    node.connect(output);
    return node;
  }

  getLiveInputLatencySeconds() {
    const context = this.getToneContext();
    const rawContext = context?.rawContext ?? context;
    const latency = Number.isFinite(rawContext?.outputLatency)
      ? rawContext.outputLatency
      : rawContext?.baseLatency;

    if (!Number.isFinite(latency) || latency <= 0) return 0;
    return Math.min(latency, MAX_LIVE_INPUT_LATENCY_SECONDS);
  }

  // Fractional steps at the actual audio clock, without scheduler lookahead or
  // input quantization. Reading this never seeks or changes the transport.
  getAbsolutePlaybackStep() {
    if (!this.transportRunning || this.playbackStartedAt === null || this.immediate() < this.playbackStartedAt) return null;
    const transport = this.getStartedTransport();
    return transport?.getTicksAtTime ? transport.getTicksAtTime(this.immediate()) / (transport.PPQ / 4) : null;
  }

  getPlaybackPosition() {
    return this.getPlaybackProgress()?.position ?? null;
  }

  getPlaybackProgress() {
    if (!this.transportRunning) return null;
    const transport = this.getStartedTransport();
    const time = this.immediate();
    if (this.playbackStartedAt === null || time < this.playbackStartedAt) return null;
    if (typeof transport?.getTicksAtTime !== 'function'
      || !Number.isFinite(transport.PPQ) || transport.PPQ <= 0
      || !Number.isFinite(time)) return null;
    const steps = transport.getTicksAtTime(time) / (transport.PPQ / 4);
    if (!Number.isFinite(steps)) return null;
    // A scheduler may already have queued a new cycle length in its lookahead.
    // Use the length that is audible now, not the latest scheduled length.
    const audibleIndex = this.playbackCycleChanges.findLastIndex((change) => change.time <= time);
    const totalBars = this.playbackCycleChanges[audibleIndex]?.totalBars ?? this.playbackTotalBars;
    if (audibleIndex > 0) this.playbackCycleChanges.splice(0, audibleIndex);
    const totalSteps = totalBars * STEPS_PER_BAR;
    return { position: Math.max(0, steps) % totalSteps, totalSteps };
  }

  getLiveInputPosition(inputTimestampMs, options = {}) {
    const transport = this.getStartedTransport();
    if (
      !this.transportRunning
      || typeof transport?.getTicksAtTime !== 'function'
      || !Number.isFinite(transport.PPQ)
      || transport.PPQ <= 0
    ) {
      return null;
    }

    const currentAudioTime = this.immediate();
    if (!Number.isFinite(currentAudioTime)) return null;

    const currentPerformanceTime = this.performanceNow();
    const eventProcessingDelaySeconds = (
      Number.isFinite(inputTimestampMs)
      && Number.isFinite(currentPerformanceTime)
      && currentPerformanceTime >= inputTimestampMs
    )
      ? Math.min(
        (currentPerformanceTime - inputTimestampMs) / 1000,
        MAX_LIVE_INPUT_LATENCY_SECONDS,
      )
      : 0;
    const compensatedTime = Math.max(
      0,
      currentAudioTime
        - eventProcessingDelaySeconds
        - this.getLiveInputLatencySeconds()
        + (options.source === 'launchpad' ? LAUNCHPAD_LIVE_INPUT_BIAS_SECONDS : 0),
    );
    const ticks = transport.getTicksAtTime(compensatedTime);
    const ticksPerStep = transport.PPQ / 4;
    if (!Number.isFinite(ticks) || !Number.isFinite(ticksPerStep) || ticksPerStep <= 0) {
      return null;
    }

    const flatStep = Math.round(ticks / ticksPerStep);
    const totalSteps = this.playbackTotalBars * STEPS_PER_BAR;
    if (flatStep < 0 || flatStep >= totalSteps) return null;

    return {
      bar: Math.floor(flatStep / STEPS_PER_BAR),
      step: flatStep % STEPS_PER_BAR,
    };
  }

  async ensureTone() {
    if (this.tone) return this.tone;
    if (!this.loadTone) return null;

    if (!this.toneLoadPromise) {
      this.toneLoadPromise = this.loadTone()
        .then((tone) => {
          this.tone = tone?.default ?? tone;
          return this.tone;
        })
        .catch((error) => {
          this.toneLoadPromise = null;
          throw error;
        });
    }

    return this.toneLoadPromise;
  }

  getSampleUrls() {
    return createDrumsSampleUrls(this.baseUrl);
  }

  getMelodySampleUrls(timbreId = this.getMelodyTimbreId()) {
    return createMelodySampleUrls(this.baseUrl, timbreId);
  }

  getBassSampleUrls() {
    return createBassSampleUrls(this.baseUrl);
  }

  getChordSampleUrls() {
    return createChordSampleUrls(this.baseUrl);
  }

  getTrackVolume(trackId) {
    return getVolumeForTrack(this.volumeSource, trackId);
  }

  getMelodyTimbreId(timbreId) {
    if (timbreId) return normalizePitchedSampleBankId(timbreId);
    const sourceValue = typeof this.melodyTimbreSource === 'function'
      ? this.melodyTimbreSource()
      : this.melodyTimbreSource;
    return normalizePitchedSampleBankId(sourceValue);
  }

  getMelodyTrackVolume(trackId, timbreId) {
    return getMelodyVolume(this.getTrackVolume(trackId), this.getMelodyTimbreId(timbreId));
  }

  refreshTrackVolume(trackId) {
    const trackType = getTrackTypeFromInstanceId(trackId);
    if (!trackType) return null;
    const volume = this.getTrackVolume(trackId);
    this.soundFont?.refreshTrack(trackId, this.immediate());
    const nodes = this.getInstanceAudioNodes(trackId, trackType, { create: false });
    if (trackType === 'drums') {
      this.drumTrackBanks.get(trackId)?.forEach((bank, id) => bank.players.forEach((player) => (
        applyVolume(player, volume + getPerformanceSampleBank('drums', id).gainDb)
      )));
      nodes?.drumPlayers?.forEach((player) => applyVolume(player, volume));
      applyVolume(nodes?.fallbackSynth, volume);
    }
    if (trackType === 'chord') {
      applyVolume(nodes?.chordSampler, volume);
      applyVolume(nodes?.chordSynth, volume);
    }
    if (trackType === 'bass') applyVolume(nodes?.bassSampler, volume);
    if (trackType === 'melody') {
      const timbreId = this.getMelodyTimbreId(nodes?.melodyTimbreId);
      const melodyVolume = getMelodyVolume(volume, timbreId);
      applyVolume(nodes?.melodySampler, melodyVolume);
      applyVolume(nodes?.melodyInputSampler, melodyVolume);
      applyVolume(nodes?.melodyOneShotSampler, melodyVolume);

      if (trackId === 'melody') {
        this.melodyPreviewBanks.forEach((bank, bankTimbreId) => {
          applyVolume(bank.sampler, getMelodyVolume(volume, bank.timbreId ?? bankTimbreId));
        });
      }
      const preview = this.melodyPreviewSession;
      if (preview?.trackId === trackId) {
        applyVolume(preview.sampler, getMelodyVolume(volume, preview.timbreId));
      }
      if (volume === -Infinity) this.stopMelodyVoices(this.now(), trackId);
    }
    // Fixed-pitch chord clips use the same banks, on their own track channel.
    this.melodyTrackBanks.get(trackId)?.forEach((bank, bankTimbreId) => {
      const bankVolume = getMelodyVolume(volume, bank.timbreId ?? bankTimbreId);
      applyVolume(bank.sampler, bankVolume);
      if (bank.humOutput) bank.humOutput.gain.value = 10 ** (bankVolume / 20);
    });
    if (volume === -Infinity) this.releaseMelodyBanks(this.now(), trackId);
    return volume;
  }

  getInstanceAudioNodes(trackId, trackType = getTrackTypeFromInstanceId(trackId), options = {}) {
    const { create = true } = options;
    if (!trackType) return null;
    if (trackId === trackType) {
      return {
        bassSampler: this.bassSampler,
        chordSampler: this.chordSampler,
        chordSynth: this.chordSynth,
        drumPlayers: this.drumPlayers,
        fallbackSynth: this.fallbackSynth,
        melodyInputSampler: this.melodyInputSampler,
        melodyOneShotSampler: this.melodyOneShotSampler,
        melodySampler: this.melodySampler,
        melodyTimbreId: this.getMelodyTimbreId(),
      };
    }

    let nodes = this.instanceAudioNodes.get(trackId);
    if (!nodes && create) {
      nodes = {
        bassSampler: null,
        chordSampler: null,
        chordSynth: null,
        drumPlayers: new Map(),
        fallbackSynth: null,
        melodyInputSampler: null,
        melodyOneShotSampler: null,
        melodySampler: null,
        melodyTimbreId: null,
      };
      this.instanceAudioNodes.set(trackId, nodes);
    }
    return nodes ?? null;
  }

  ensureInstanceAudioNodes(trackId, trackType = getTrackTypeFromInstanceId(trackId)) {
    const nodes = this.getInstanceAudioNodes(trackId, trackType);
    if (!nodes || trackId === trackType) return nodes;

    if (trackType === 'drums') {
      nodes.fallbackSynth = nodes.fallbackSynth ?? this.createFallbackSynth(trackId);
      const sampleUrls = this.getSampleUrls();
      for (const instrument of DRUMS_INSTRUMENT_IDS) {
        if (nodes.drumPlayers.has(instrument)) continue;
        const player = this.connectToOutput(this.createPlayer(sampleUrls[instrument], instrument),trackId);
        nodes.drumPlayers.set(instrument, player);
      }
    }
    if (trackType === 'chord') {
      nodes.chordSampler = nodes.chordSampler ?? this.createChordSampler(trackId);
      nodes.chordSynth = nodes.chordSynth ?? this.createChordSynth(trackId);
    }
    if (trackType === 'bass') {
      nodes.bassSampler = nodes.bassSampler ?? this.createBassSampler(trackId);
    }
    if (trackType === 'melody') {
      const timbreId = this.getMelodyTimbreId();
      if (nodes.melodyTimbreId !== timbreId) {
        const time = this.now();
        disposeAudioNode(nodes.melodySampler, time);
        disposeAudioNode(nodes.melodyInputSampler, time);
        disposeAudioNode(nodes.melodyOneShotSampler, time);
        nodes.melodySampler = this.createMelodySampler(timbreId,trackId);
        nodes.melodyInputSampler = this.createMelodyInputSampler(timbreId,trackId);
        nodes.melodyOneShotSampler = this.createMelodyOneShotSampler(timbreId,trackId);
        nodes.melodyTimbreId = timbreId;
      }
    }
    return nodes;
  }

  createPlayer(url, instrument) {
    if (!this.playerFactory && !this.tone?.Player) {
      throw new Error('Tone Player is unavailable');
    }

    const player = this.playerFactory
      ? this.playerFactory(url, instrument)
      : this.sampleBufferCache.createPlayer(this.tone, url);
    // Tone.Player restarts the current source on another hit. A short overlap
    // avoids cutting a nonzero kick waveform straight to zero on dense rolls.
    if (player) {
      player.fadeIn = DRUM_FADE_IN_SECONDS;
      player.fadeOut = DRUM_FADE_OUT_SECONDS;
    }
    return player;
  }

  createFallbackSynth(trackId='drums') {
    if (this.fallbackSynthFactory) return this.connectToOutput(this.fallbackSynthFactory(),trackId);
    if (!this.tone?.MembraneSynth) return null;

    return this.connectToOutput(new this.tone.MembraneSynth(),trackId);
  }

  createChordSynth(trackId='chord') {
    if (this.chordSynthFactory) return this.connectToOutput(this.chordSynthFactory(),trackId);
    if (!this.tone?.PolySynth) return null;

    const synth = this.tone?.Synth
      ? new this.tone.PolySynth(this.tone.Synth)
      : new this.tone.PolySynth();

    return this.connectToOutput(synth,trackId);
  }

  createMelodySampler(timbreId = this.getMelodyTimbreId(), trackId='melody') {
    const urls = this.getMelodySampleUrls(timbreId);
    if (this.samplerFactory) return this.connectToOutput(this.samplerFactory(urls),trackId);
    if (!this.tone?.Sampler) return null;

    return this.connectToOutput(this.sampleBufferCache.createSampler(this.tone, urls),trackId);
  }

  createMelodyInputSampler(timbreId = this.getMelodyTimbreId(), trackId='melody') {
    const urls = this.getMelodySampleUrls(timbreId);
    const factory = this.melodyInputSamplerFactory ?? this.samplerFactory;
    if (factory) return this.connectToOutput(factory(urls),trackId);
    if (!this.tone?.Sampler) return null;

    return this.connectToOutput(this.sampleBufferCache.createSampler(this.tone, urls),trackId);
  }

  createMelodyOneShotSampler(timbreId = this.getMelodyTimbreId(), trackId='melody') {
    const urls = this.getMelodySampleUrls(timbreId);
    const factory = this.melodyOneShotSamplerFactory ?? this.samplerFactory;
    if (factory) return this.connectToOutput(factory(urls),trackId);
    if (!this.tone?.Sampler) return null;

    return this.connectToOutput(this.sampleBufferCache.createSampler(this.tone, urls),trackId);
  }

  createMelodyPreviewSampler(timbreId = this.getMelodyTimbreId(),trackId='melody') {
    return this.createMelodyInputSampler(timbreId,trackId);
  }

  ensureGlobalMelodySampler(kind, timbreId = this.getMelodyTimbreId()) {
    const normalizedTimbreId = this.getMelodyTimbreId(timbreId);
    const fieldByKind = {
      input: ['melodyInputSampler', 'melodyInputSamplerTimbreId', 'createMelodyInputSampler'],
      oneShot: ['melodyOneShotSampler', 'melodyOneShotSamplerTimbreId', 'createMelodyOneShotSampler'],
      playback: ['melodySampler', 'melodySamplerTimbreId', 'createMelodySampler'],
    };
    const fields = fieldByKind[kind];
    if (!fields) return null;
    const [samplerField, timbreField, createMethod] = fields;
    if (this[samplerField] && this[timbreField] === normalizedTimbreId) {
      return this[samplerField];
    }

    disposeAudioNode(this[samplerField], this.now());
    this[samplerField] = this[createMethod](normalizedTimbreId);
    this[timbreField] = this[samplerField] ? normalizedTimbreId : null;
    return this[samplerField];
  }

  getMelodyBankKey(timbreId, playbackMode) {
    const id = this.getMelodyTimbreId(timbreId);
    // Gated note-off releases every voice at that pitch in a Tone sampler.
    // Keep natural tails in their own sampler so mixed clips cannot cut them off.
    return playbackMode === 'natural' ? `${id}:natural` : id;
  }

  getMelodyBank(timbreId, trackId = 'melody', playbackMode) {
    return this.melodyTrackBanks.get(trackId)?.get(this.getMelodyBankKey(timbreId, playbackMode));
  }

  async prepareSoundFont(timbreId) {
    if (!getSoundFontTimbre(timbreId)) return false;
    if (!this.soundFontPromise) {
      this.soundFontPromise = this.startAudio().then(() => {
        const toneContext = this.getToneContext();
        const outputs = new WeakSet();
        return createRealtimeSoundFont(toneContext?.rawContext, {
          createWorkletNode: toneContext?.createAudioWorkletNode?.bind(toneContext),
          connectTrack: (output, trackId, time) => {
            if (this.performanceEffects && ['drums', 'chord', 'bass', 'melody'].includes(trackId)) {
              output.gain.value = 1;
              this.performanceEffects.connect(output, trackId);
            } else {
              if (!outputs.has(output)) {
                output.connect(this.getTrackMixOutput(trackId));
                outputs.add(output);
              }
              const volume = trackId === JAM_TIMBRE_PREVIEW_TRACK ? JAM_TIMBRE_PREVIEW_GAIN_DB : this.getTrackVolume(trackId);
              output.gain.setValueAtTime(volume === -Infinity ? 0 : 10 ** (volume / 20), time);
            }
          },
          onError: () => { this.soundFont = null; this.soundFontPromise = null; },
        });
      }).then((soundFont) => {
        this.soundFont = soundFont;
        return true;
      }).catch((error) => {
        this.soundFontPromise = null;
        throw error;
      });
    }
    return this.soundFontPromise;
  }

  triggerSoundFont(event, time, bpm = this.getStartedTransport()?.bpm?.value ?? DEFAULT_BPM) {
    return this.soundFont?.trigger(event, time, bpm) ?? false;
  }

  async auditionSoundFont(timbreId, trackId, options = {}) {
    const playId = this.playRequestId;
    const trackRequestId = this.melodyTrackRequestIds.get(trackId) ?? 0;
    const ready = await this.prepareSoundFont(timbreId);
    if (!ready || this.playRequestId !== playId
      || trackRequestId !== (this.melodyTrackRequestIds.get(trackId) ?? 0)) return false;
    const timbre = getSoundFontTimbre(timbreId);
    const selection = timbre.kind === 'percussion'
      ? { midiKey: options.instrument == null ? timbre.drumMidiRanges?.[0]?.[0] : undefined }
      : { note: trackId === 'bass' ? 'C2' : 'C4' };
    return this.triggerSoundFont({ ...selection, ...options, timbreId, trackId }, this.immediate(), options.bpm);
  }

  stopJamTimbrePreview() {
    const preview = this.jamTimbrePreview;
    this.jamTimbrePreview = null;
    preview?.stop?.(this.immediate());
  }

  async previewJamTimbre(timbreId, role, { midiKey } = {}) {
    this.stopJamTimbrePreview();
    const preview = {};
    this.jamTimbrePreview = preview;
    try {
      const status = await this.startAudio();
      if (this.jamTimbrePreview !== preview) return false;
      if (status === AUDIO_STATUSES.ERROR) throw new Error('无法启动音频。');

      const timbre = getSoundFontTimbre(timbreId);
      if (!timbre) return await this.previewJamWavTimbre(preview, timbreId, role, midiKey);
      if (!timbre.roles.includes(role)) throw new Error('该音色无法用于这个轨道。');
      const events = jamSoundFontPreviewEvents(timbre, role, midiKey);
      if (!events.length) throw new Error('该音色没有可试听的音符。');

      const ready = await this.prepareSoundFont(timbreId);
      if (this.jamTimbrePreview !== preview) return false;
      if (!ready) throw new Error('无法载入试听音色。');
      preview.stop = time => this.soundFont?.stop(time, JAM_TIMBRE_PREVIEW_TRACK);
      const startTime = this.immediate();
      events.forEach((event, index) => {
        const played = this.triggerSoundFont({ ...event, timbreId, trackId: JAM_TIMBRE_PREVIEW_TRACK },
          startTime + index * JAM_TIMBRE_PREVIEW_INTERVAL);
        if (!played) throw new Error('无法播放试听音色。');
      });
      return true;
    } catch (error) {
      if (this.jamTimbrePreview !== preview) return false;
      this.stopJamTimbrePreview();
      throw error;
    }
  }

  async previewJamWavTimbre(preview, timbreId, role, midiKey) {
    const bank = getPerformanceSampleBank(role, timbreId);
    const fallbackUrls = {
      drums: () => this.getSampleUrls(),
      chord: () => this.getChordSampleUrls(),
      bass: () => this.getBassSampleUrls(),
      melody: () => this.getMelodySampleUrls(),
    };
    const base = this.baseUrl === '/' ? '' : trimTrailingSlash(this.baseUrl);
    const urls = bank ? Object.fromEntries(Object.entries(bank.sampleFiles)
      .map(([note, file]) => [note, createSampleUrl(base, file)])) : fallbackUrls[role]?.();
    if (!urls) throw new Error('该音色缺少试听音源。');

    let files;
    if (role === 'drums') {
      files = Object.entries(LEGACY_DRUM_KEYS)
        .filter(([, key]) => midiKey == null || midiKey === key)
        .map(([instrument]) => urls[instrument]);
    } else {
      const roots = Object.entries(urls).map(([note, file]) => ({ key: midiKeyForNote(note), file }));
      const key = closestKey(roots.map(root => root.key), JAM_TIMBRE_PREVIEW_PITCH[role]);
      files = [roots.find(root => root.key === key)?.file];
    }
    if (!files.length || files.some(file => !file)) throw new Error('该音色没有可试听的音符。');

    const context = this.getToneContext()?.rawContext;
    const output = this.getMasterOutput();
    if (!context?.createBufferSource || !output || !this.tone?.ToneAudioBuffer?.load) {
      throw new Error('此浏览器无法播放试听音色。');
    }
    let buffers;
    try {
      buffers = await Promise.all(files.map(file => this.sampleBufferCache.load(this.tone, file).promise));
    } catch (error) {
      throw new Error('试听音色加载失败，请重试。', { cause: error });
    }
    if (this.jamTimbrePreview !== preview) return false;

    const sources = [];
    preview.stop = time => sources.forEach(stop => stop(time));
    const level = 10 ** ((JAM_TIMBRE_PREVIEW_GAIN_DB + (bank?.gainDb ?? 0)) / 20);
    const startTime = this.immediate();
    buffers.forEach((buffer, index) => {
      const stop = playMelodySample(context, output, buffer, 1, level,
        startTime + index * JAM_TIMBRE_PREVIEW_INTERVAL, role === 'drums' ? 0.23 : 0.42, 0.045, () => {});
      sources.push(stop);
    });
    return true;
  }

  async prepareMelodyTimbre(timbreId, trackId, playbackMode) {
    if (getSoundFontTimbre(timbreId)) return this.prepareSoundFont(timbreId);
    // The editor changes the global timbre, so prepare every existing Melody
    // channel before it commits that change. Playback can prepare one channel.
    if (trackId === undefined) {
      const ready = await Promise.all([...this.melodyTrackBanks.keys()].filter((id) => getTrackTypeFromInstanceId(id) === 'melody').map((id) => (
        this.prepareMelodyTimbre(timbreId, id, playbackMode)
      )));
      return ready.every(Boolean);
    }
    const normalizedTimbreId = this.getMelodyTimbreId(timbreId);
    const bankKey = this.getMelodyBankKey(normalizedTimbreId, playbackMode);
    const requestId = this.melodyTrackRequestIds.get(trackId) ?? 0;
    const audioStatus = await this.startAudio();
    if (audioStatus === AUDIO_STATUSES.ERROR) return false;
    if (requestId !== (this.melodyTrackRequestIds.get(trackId) ?? 0)) return false;

    const banks = this.melodyTrackBanks.get(trackId) ?? new Map();
    this.melodyTrackBanks.set(trackId, banks);

    const cached = banks.get(bankKey);
    if (cached?.ready) return true;
    if (cached?.promise) return cached.promise;

    let sampler = null;
    try {
      sampler = this.createMelodyPreviewSampler(normalizedTimbreId,trackId);
      if (!sampler) return false;
    } catch {
      return false;
    }

    const entry = {
      timbreId: normalizedTimbreId,
      promise: null,
      ready: false,
      sampler,
    };
    entry.promise = this.sampleBufferCache.waitFor(this.tone, [sampler])
      .then(() => {
        if (banks.get(bankKey) !== entry) return false;
        entry.ready = true;
        entry.promise = null;
        return true;
      })
      .catch(() => {
        if (banks.get(bankKey) !== entry) return false;
        disposeAudioNode(entry.sampler, this.now());
        banks.delete(bankKey);
        return false;
      });
    banks.set(bankKey, entry);
    return entry.promise;
  }

  activateMelodyTimbre(timbreId) {
    const normalizedTimbreId = this.getMelodyTimbreId(timbreId);
    for (const trackId of new Set(['melody', ...this.instanceAudioNodes.keys(), ...this.melodyTrackBanks.keys()])) {
      if (getTrackTypeFromInstanceId(trackId) === 'melody') this.stopMelodyVoices(this.now(), trackId);
    }
    this.ensureGlobalMelodySampler('playback', normalizedTimbreId);
    this.ensureGlobalMelodySampler('input', normalizedTimbreId);
    this.ensureGlobalMelodySampler('oneShot', normalizedTimbreId);

    this.instanceAudioNodes.forEach((nodes,trackId) => {
      if (!nodes.melodyTimbreId) return;
      disposeAudioNode(nodes.melodySampler, this.now());
      disposeAudioNode(nodes.melodyInputSampler, this.now());
      disposeAudioNode(nodes.melodyOneShotSampler, this.now());
      nodes.melodySampler = this.createMelodySampler(normalizedTimbreId,trackId);
      nodes.melodyInputSampler = this.createMelodyInputSampler(normalizedTimbreId,trackId);
      nodes.melodyOneShotSampler = this.createMelodyOneShotSampler(normalizedTimbreId,trackId);
      nodes.melodyTimbreId = normalizedTimbreId;
    });
    return true;
  }

  createChordSampler(trackId='chord') {
    const urls = this.getChordSampleUrls();
    if (this.chordSamplerFactory) return this.connectToOutput(this.chordSamplerFactory(urls),trackId);
    if (!this.tone?.Sampler) return null;

    return this.connectToOutput(this.sampleBufferCache.createSampler(this.tone, urls),trackId);
  }

  createBassSampler(trackId='bass') {
    const urls = this.getBassSampleUrls();
    if (this.samplerFactory) return this.connectToOutput(this.samplerFactory(urls),trackId);
    if (!this.tone?.Sampler) return null;

    return this.connectToOutput(this.sampleBufferCache.createSampler(this.tone, urls),trackId);
  }

  async startAudio() {
    if (
      this.status === AUDIO_STATUSES.READY
      || this.status === AUDIO_STATUSES.SAMPLE_FALLBACK
    ) {
      // Browsers can suspend an initialized context while the app is in the
      // background. Resume it from this user action before scheduling notes.
      const context = this.getToneContext();
      const state = context?.state ?? context?.rawContext?.state;
      if (state === 'suspended' || state === 'interrupted') {
        try {
          await this.tone?.start?.();
        } catch {
          return AUDIO_STATUSES.ERROR;
        }
      }
      return this.status;
    }

    if (this.audioStartPromise) return this.audioStartPromise;
    this.audioStartPromise = this.initializeAudio();
    try {
      return await this.audioStartPromise;
    } finally {
      this.audioStartPromise = null;
    }
  }

  async initializeAudio() {
    this.status = AUDIO_STATUSES.STARTING;

    try {
      await this.ensureTone();
      await this.tone?.start?.();
      this.fallbackSynth = this.fallbackSynth ?? this.createFallbackSynth();
      this.chordSampler = this.chordSampler ?? this.createChordSampler();
      this.chordSynth = this.chordSynth ?? this.createChordSynth();
      this.ensureGlobalMelodySampler('playback');
      this.loadDrumsPlayers();
      this.status = AUDIO_STATUSES.READY;
    } catch {
      this.drumPlayers.clear();
      this.fallbackSynth = this.createFallbackSynth();
      this.chordSampler = this.chordSampler ?? this.createChordSampler();
      this.chordSynth = this.chordSynth ?? this.createChordSynth();
      this.ensureGlobalMelodySampler('playback');
      this.status = this.fallbackSynth
        ? AUDIO_STATUSES.SAMPLE_FALLBACK
        : AUDIO_STATUSES.ERROR;
    }

    return this.status;
  }

  async prepareMatrixPlaybackSamples() {
    try {
      this.bassSampler = this.bassSampler ?? this.createBassSampler();
      this.ensureGlobalMelodySampler('oneShot');
      await this.sampleBufferCache.waitFor(this.tone, [
        ...this.drumPlayers.values(), this.chordSampler, this.bassSampler,
        this.melodySampler, this.melodyOneShotSampler,
      ]);
      return true;
    } catch {
      return false;
    }
  }

  loadDrumsPlayers() {
    const sampleUrls = this.getSampleUrls();

    for (const instrument of DRUMS_INSTRUMENT_IDS) {
      if (this.drumPlayers.has(instrument)) continue;

      const player = this.connectToOutput(this.createPlayer(sampleUrls[instrument], instrument),'drums');
      this.drumPlayers.set(instrument, player);
    }
  }

  async prepareDrumTimbre(timbreId, trackId = 'drums') {
    if (getSoundFontTimbre(timbreId)) return this.prepareSoundFont(timbreId);
    const definition = getPerformanceSampleBank('drums', timbreId);
    if (!definition) return false;
    await this.startAudio();
    const banks = this.drumTrackBanks.get(trackId) ?? new Map();
    this.drumTrackBanks.set(trackId, banks);
    const cached = banks.get(timbreId);
    if (cached?.ready) return true;
    if (cached?.promise) return cached.promise;
    const entry = { players: new Map(), ready: false, promise: null };
    banks.set(timbreId, entry);
    try {
      const base = this.baseUrl === '/' ? '' : trimTrailingSlash(this.baseUrl);
      for (const [instrument, file] of Object.entries(definition.sampleFiles)) {
        const player = this.connectToOutput(this.createPlayer(createSampleUrl(base, file), instrument),trackId);
        if (!player) throw new Error('Missing drum player');
        entry.players.set(instrument, player);
      }
      entry.promise = this.sampleBufferCache.waitFor(this.tone, [...entry.players.values()]).then(() => {
        if (this.drumTrackBanks.get(trackId) !== banks || banks.get(timbreId) !== entry) return false;
        entry.ready = true;
        entry.promise = null;
        this.performanceEffects?.route();
        return true;
      }).catch(() => {
        entry.players.forEach((player) => disposeAudioNode(player, this.now()));
        if (banks.get(timbreId) === entry) banks.delete(timbreId);
        return false;
      });
      return entry.promise;
    } catch {
      entry.players.forEach((player) => disposeAudioNode(player, this.now()));
      banks.delete(timbreId);
      return false;
    }
  }

  triggerDrumsInstrument(
    instrument,
    time = this.now(),
    volume = this.getTrackVolume('drums'),
    trackId = 'drums',
    timbreId,
  ) {
    if (getSoundFontTimbre(timbreId)) return this.triggerSoundFont({ instrument, timbreId, trackId }, time);
    if (!DRUMS_INSTRUMENT_IDS.includes(instrument)) return false;

    const nodes = trackId === 'drums'
      ? { drumPlayers: this.drumPlayers, fallbackSynth: this.fallbackSynth }
      : this.ensureInstanceAudioNodes(trackId, 'drums');
    const bank = getPerformanceSampleBank('drums', timbreId);
    const player = bank ? this.drumTrackBanks.get(trackId)?.get(bank.id)?.players.get(instrument)
      : nodes?.drumPlayers?.get(instrument);
    if (bank && !player) return false;
    if (player?.start) {
      try {
        applyDrumHitVolume(player, volume + (bank?.gainDb ?? 0), time);
        player.start(time);
        return true;
      } catch {
        // Tone.Player can exist before its buffer is ready; keep first-click preview audible.
      }
    }

    if (nodes?.fallbackSynth?.triggerAttackRelease) {
      try {
        applyVolume(nodes.fallbackSynth, volume);
        nodes.fallbackSynth.triggerAttackRelease(DRUM_FALLBACK_NOTES[instrument], '16n', time);
        return true;
      } catch {
        return false;
      }
    }

    return false;
  }

  async triggerDrumsStep(instruments, time, options = {}) {
    const requestId = this.playRequestId;
    await this.startAudio();
    if (requestId !== this.playRequestId) return [];

    const trackId = options.trackId ?? 'drums';
    const triggerTime = time ?? (options.immediate ? this.immediate() : this.now());
    const instrumentList = Array.isArray(instruments) ? instruments : [instruments];
    if (getSoundFontTimbre(options.timbreId)) {
      await this.prepareSoundFont(options.timbreId);
      if (requestId !== this.playRequestId) return [];
      return instrumentList.filter((instrument) => this.triggerSoundFont({
        instrument, trackId, timbreId: options.timbreId, velocity: options.velocity,
      }, Math.max(triggerTime, this.immediate()), options.bpm));
    }
    const volume = this.getTrackVolume(trackId);
    return instrumentList
      .filter((instrument) => (
        this.triggerDrumsInstrument(instrument, triggerTime, volume, trackId)
      ));
  }

  stopDrumsPatternPreview() {
    this.drumsPatternPreviewRequestId += 1;
    const session = this.drumsPatternPreviewSession;
    if (!session) return false;

    session.timerIds.forEach((timerId) => this.cancelTimeout(timerId));
    this.drumsPatternPreviewSession = null;
    session.resolve('stopped');
    return true;
  }

  async previewDrumsPattern(events, options = {}) {
    const {
      bpm = DEFAULT_BPM,
      totalSteps = STEPS_PER_BAR,
      trackId = 'drums',
    } = options;
    const normalizedTotalSteps = Number.isInteger(totalSteps) && totalSteps > 0
      ? totalSteps
      : STEPS_PER_BAR;
    const normalizedHits = Array.isArray(events)
      ? events.flatMap((event) => {
        const instruments = Array.isArray(event?.instruments)
          ? [...new Set(event.instruments)].filter((instrument) => (
            DRUMS_INSTRUMENT_IDS.includes(instrument)
          ))
          : [];
        if (
          !Number.isInteger(event?.step)
          || event.step < 0
          || event.step >= normalizedTotalSteps
          || !instruments.length
        ) return [];
        return instruments.map((instrument) => ({
          instrument,
          step: event.step,
          timingOffset: Math.min(0.45, Math.max(
            -0.25,
            Number(event?.timingOffsets?.[instrument]) || 0,
          )),
          velocity: Math.min(1, Math.max(
            0.2,
            Number(event?.velocities?.[instrument]) || 1,
          )),
        }));
      }).sort((left, right) => (
        (left.step + left.timingOffset) - (right.step + right.timingOffset)
      ))
      : [];

    this.stopDrumsPatternPreview();
    if (!normalizedHits.length) return 'empty';

    const requestId = ++this.drumsPatternPreviewRequestId;
    await this.startAudio();
    if (requestId !== this.drumsPatternPreviewRequestId) return 'stopped';

    const normalizedBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : DEFAULT_BPM;
    const millisecondsPerSixteenth = (60 / normalizedBpm / 4) * 1000;
    return new Promise((resolve) => {
      const session = {
        requestId,
        resolve,
        timerIds: new Set(),
      };
      this.drumsPatternPreviewSession = session;

      const finish = (result) => {
        if (this.drumsPatternPreviewSession !== session) return;
        session.timerIds.forEach((timerId) => this.cancelTimeout(timerId));
        this.drumsPatternPreviewSession = null;
        resolve(result);
      };

      normalizedHits.forEach((hit) => {
        const timerId = this.scheduleTimeout(() => {
          session.timerIds.delete(timerId);
          if (this.drumsPatternPreviewSession !== session) return;
          const volume = getVelocityAdjustedVolume(this.getTrackVolume(trackId), hit.velocity);
          this.triggerDrumsInstrument(hit.instrument, this.now(), volume, trackId);
        }, (hit.step + hit.timingOffset) * millisecondsPerSixteenth);
        session.timerIds.add(timerId);
      });

      const completionTimerId = this.scheduleTimeout(() => {
        session.timerIds.delete(completionTimerId);
        finish('completed');
      }, normalizedTotalSteps * millisecondsPerSixteenth);
      session.timerIds.add(completionTimerId);
    });
  }

  triggerChordNotes(
    notes,
    duration = '4n',
    time = this.now(),
    volume = this.getTrackVolume('chord'),
    trackId = 'chord',
    honorDuration = false,
  ) {
    if (!Array.isArray(notes) || !notes.length) return false;

    const nodes = trackId === 'chord'
      ? { chordSampler: this.chordSampler, chordSynth: this.chordSynth }
      : this.ensureInstanceAudioNodes(trackId, 'chord');
    if (nodes?.chordSampler?.triggerAttackRelease) {
      try {
        applyVolume(nodes.chordSampler, volume);
        nodes.chordSampler.triggerAttackRelease(notes, honorDuration ? duration : CHORD_SAMPLE_DURATION, time);
        return true;
      } catch {
        // Fall through to synth so a missing or not-yet-loaded chord sample stays audible.
      }
    }

    if (!nodes?.chordSynth?.triggerAttackRelease) return false;
    try {
      applyVolume(nodes.chordSynth, volume);
      nodes.chordSynth.triggerAttackRelease(notes, duration, time);
      return true;
    } catch {
      return false;
    }
  }

  async triggerChord(notes, duration = '4n', time = this.now()) {
    const requestId = this.playRequestId;
    await this.startAudio();
    if (requestId !== this.playRequestId) return false;
    return this.triggerChordNotes(notes, duration, time);
  }

  triggerMelodySampler(
    note,
    duration = '16n',
    time = this.now(),
    volume = this.getMelodyTrackVolume('melody'),
  ) {
    void duration;
    return this.triggerMelodyOneShot(note, time, volume);
  }

  triggerMelodyOneShot(
    note,
    time = this.now(),
    volume = this.getMelodyTrackVolume('melody'),
    trackId = 'melody',
  ) {
    const nodes = trackId === 'melody'
      ? null
      : this.ensureInstanceAudioNodes(trackId, 'melody');
    if (trackId === 'melody') {
      this.ensureGlobalMelodySampler('oneShot');
    }
    const sampler = trackId === 'melody'
      ? this.melodyOneShotSampler
      : nodes?.melodyOneShotSampler;
    if (!sampler?.triggerAttack) return false;

    try {
      applyVolume(sampler, volume);
      sampler.triggerAttack(note, time);
      return true;
    } catch {
      return false;
    }
  }

  async triggerMelodyNote(note, duration = '16n', time) {
    const requestId = this.playRequestId;
    await this.startAudio();
    if (requestId !== this.playRequestId) return false;
    void duration;
    return this.triggerMelodyOneShot(note, time ?? this.now());
  }

  triggerMelodyInputSampler(
    note,
    duration = '16n',
    time = this.now(),
    volume = this.getMelodyTrackVolume('melody'),
  ) {
    void duration;
    return this.triggerMelodyInputOneShotSampler(note, time, volume);
  }

  triggerMelodyInputOneShotSampler(
    note,
    time = this.now(),
    volume = this.getMelodyTrackVolume('melody'),
  ) {
    this.ensureGlobalMelodySampler('input');
    if (!this.melodyInputSampler?.triggerAttack) return false;

    try {
      applyVolume(this.melodyInputSampler, volume);
      this.melodyInputSampler.triggerAttack(note, time);
      return true;
    } catch {
      return false;
    }
  }

  async triggerMelodyInputNote(note, duration = '16n', time) {
    const requestId = this.melodyInputRequestId;
    await this.startAudio();
    if (requestId !== this.melodyInputRequestId) return false;
    void duration;
    return this.triggerMelodyInputSampler(note, duration, time ?? this.now());
  }

  async triggerMelodyInputOneShot(note, time, options = {}) {
    const requestId = this.melodyInputRequestId;
    const trackId = options.trackId ?? 'melody';
    const trackRequestId = this.melodyTrackRequestIds.get(trackId) ?? 0;
    await this.startAudio();
    if (requestId !== this.melodyInputRequestId
      || trackRequestId !== (this.melodyTrackRequestIds.get(trackId) ?? 0)) return false;
    if (options.timbreId) {
      const ready = await this.prepareMelodyTimbre(options.timbreId, trackId, options.playbackMode);
      if (!ready || requestId !== this.melodyInputRequestId
        || trackRequestId !== (this.melodyTrackRequestIds.get(trackId) ?? 0)) return false;
      return this.triggerMelodyBankEvent({ ...options, note, trackId }, time ?? this.now(), options.bpm);
    }
    if (trackId === 'melody') {
      return this.triggerMelodyInputOneShotSampler(note, time ?? this.now());
    }
    const nodes = this.ensureInstanceAudioNodes(trackId, 'melody');
    const sampler = nodes?.melodyInputSampler;
    if (!sampler?.triggerAttack) return false;
    try {
      applyVolume(sampler, this.getMelodyTrackVolume(trackId));
      sampler.triggerAttack(note, time ?? this.now());
      return true;
    } catch {
      return false;
    }
  }

  releaseMelodyInputNote() {
    return false;
  }

  triggerHumSample(event, trackId, bank, time, bpm, volume) {
    const context = this.getToneContext()?.rawContext;
    if (!context?.createBufferSource || !this.tone?.Frequency) return false;
    bank.humSamples ??= Object.entries(this.getMelodySampleUrls(event.timbreId)).flatMap(([note, url]) => {
      const buffer = this.sampleBufferCache.getBuffer(url);
      return buffer ? [{ midi: this.tone.Frequency(note).toMidi(), buffer }] : [];
    }).sort((a, b) => b.midi - a.midi);
    if (!bank.humSamples.length) return false;

    const midi = this.tone.Frequency(event.note).toMidi();
    // Match Tone.Sampler's closest-root selection, including higher roots on ties.
    const sample = bank.humSamples.reduce((closest, candidate) =>
      Math.abs(candidate.midi - midi) < Math.abs(closest.midi - midi) ? candidate : closest);
    if (!bank.humOutput) {
      bank.humOutput = this.connectToOutput(context.createGain(), trackId);
      this.performanceEffects?.connect(bank.humOutput, trackId);
      bank.humVoices = new Set();
    }
    const stepSeconds = 60 / bpm / 4;
    const duration = noteDurationSteps(event) * stepSeconds;
    const release = melodyReleaseSeconds(duration, (event.nextAttackSteps ?? Infinity) * stepSeconds);
    const rate = 2 ** ((midi - sample.midi) / 12);
    bank.humOutput.gain.value = 10 ** (volume / 20);
    const level = event.velocity ?? 1;
    const stop = playMelodySample(context, bank.humOutput, sample.buffer, rate, level, time, duration, release,
      () => bank.humVoices.delete(stop));
    bank.humVoices.add(stop);
    return true;
  }

  triggerMelodyBankEvent(event, time, bpm = DEFAULT_BPM) {
    if (getSoundFontTimbre(event.timbreId)) return this.triggerSoundFont(event, time, bpm);
    const trackId = event.trackId ?? 'melody';
    const bank = this.getMelodyBank(event.timbreId, trackId, event.playbackMode);
    if (!bank?.ready) return false;
    const volume = this.getMelodyTrackVolume(trackId, event.timbreId);
    if (event.humMelodyTail && this.triggerHumSample(event, trackId, bank, time, bpm, volume)) return true;
    const natural = usesNaturalSampleTail({ ...event, trackId });
    const method = natural ? 'triggerAttack' : 'triggerAttackRelease';
    if (typeof bank.sampler?.[method] !== 'function') return false;
    applyVolume(bank.sampler, volume);
    if (natural) {
      bank.sampler.triggerAttack(event.note, time, event.velocity ?? 1);
    } else {
      const duration = eventDuration(event, bpm);
      if (typeof duration === 'number' && duration <= 0) return false;
      bank.sampler.triggerAttackRelease(event.note, duration, time, event.velocity ?? 1);
    }
    return true;
  }

  releaseAllMelodyInputNotes(time = this.now()) {
    this.melodyInputRequestId += 1;
    this.melodyInputSampler?.releaseAll?.(time);
  }

  releaseMelodyBanks(time = this.now(), trackId = null) {
    this.melodyTrackBanks.forEach((banks, id) => {
      if (!trackId || id === trackId) banks.forEach(bank => {
        bank.sampler?.releaseAll?.(time);
        bank.humVoices?.forEach(stop => stop(time));
      });
    });
  }

  stopMelodyVoices(time = this.now(), trackId = null) {
    this.releaseMelodyBanks(time, trackId);
    if (!trackId || trackId === 'melody') {
      this.melodySampler?.releaseAll?.(time);
      this.releaseAllMelodyInputNotes(time);
      this.melodyOneShotSampler?.releaseAll?.(time);
    }
    if (trackId && trackId !== 'melody') {
      const nodes = this.getInstanceAudioNodes(trackId, 'melody', { create: false });
      nodes?.melodySampler?.releaseAll?.(time);
      nodes?.melodyInputSampler?.releaseAll?.(time);
      nodes?.melodyOneShotSampler?.releaseAll?.(time);
      return;
    }
    if (trackId) return;
    this.instanceAudioNodes.forEach((nodes) => {
      nodes.melodySampler?.releaseAll?.(time);
      nodes.melodyInputSampler?.releaseAll?.(time);
      nodes.melodyOneShotSampler?.releaseAll?.(time);
    });
  }

  disposeTrack(trackId, time = this.now()) {
    const trackType = getTrackTypeFromInstanceId(trackId);
    if (!trackType) return false;
    const drumBanks = this.drumTrackBanks.get(trackId);
    this.drumTrackBanks.delete(trackId);
    drumBanks?.forEach((bank) => bank.players.forEach((player) => disposeAudioNode(player, time)));
    // Core Drums/Chord are engine-wide cached instruments created at startup.
    // Keep them ready for undo; duplicate-track nodes below can be recreated.
    if (trackId === 'drums') {
      this.stopDrumsPatternPreview();
      this.drumPlayers.forEach((player) => player.stop?.(time));
      this.fallbackSynth?.triggerRelease?.(time);
      return true;
    }
    if (trackId === 'chord') {
      this.melodyTrackRequestIds.set(trackId, (this.melodyTrackRequestIds.get(trackId) ?? 0) + 1);
      this.releaseMelodyBanks(time, trackId);
      this.stopChordClipSequencePreview();
      this.chordSampler?.releaseAll?.(time);
      this.chordSynth?.releaseAll?.(time);
      return true;
    }
    this.melodyTrackRequestIds.set(trackId, (this.melodyTrackRequestIds.get(trackId) ?? 0) + 1);
    if (this.melodyPreviewSession?.trackId === trackId) this.stopMelodyPreview(time);
    const banks = this.melodyTrackBanks.get(trackId);
    banks?.forEach(bank => {
      bank.humVoices?.forEach(stop => stop(time));
      bank.humOutput?.disconnect();
      disposeAudioNode(bank.sampler, time);
    });
    banks?.clear();
    if (trackId !== 'melody') this.melodyTrackBanks.delete(trackId);

    const nodes = this.getInstanceAudioNodes(trackId, trackType, { create: false });
    const fields = {
      bass: ['bassSampler'],
      chord: ['chordSampler', 'chordSynth'],
      drums: ['fallbackSynth'],
      melody: ['melodyInputSampler', 'melodyOneShotSampler', 'melodySampler'],
    }[trackType] ?? [];
    for (const field of fields) {
      disposeAudioNode(nodes?.[field], time);
      if (trackId === trackType && nodes?.[field]) this[field] = null;
    }
    if (trackType === 'drums') {
      nodes?.drumPlayers?.forEach((player) => {
        player.stop?.(time);
        player.dispose?.();
      });
      nodes?.drumPlayers?.clear();
    }
    this.instanceAudioNodes.delete(trackId);
    this.soundFont?.removeTrack(trackId, this.immediate());
    if (trackId !== trackType) {
      disposeTrackMixOutput(this.trackMixOutputs?.get(trackId));
      this.trackMixOutputs?.delete(trackId);
    }
    return true;
  }

  stopMelodyPreview(time = this.now()) {
    this.melodyPreviewRequestId += 1;
    const session = this.melodyPreviewSession;
    if (session) {
      session.timerIds.forEach((timerId) => this.cancelTimeout(timerId));
      session.sampler?.releaseAll?.(time);
      this.melodyPreviewSession = null;
    }
    return Boolean(session);
  }

  triggerBassSampler(note, duration = '16n', time = this.now(), volume = this.getTrackVolume('bass')) {
    this.bassSampler = this.bassSampler ?? this.createBassSampler();
    if (!this.bassSampler?.triggerAttackRelease) return false;

    try {
      applyVolume(this.bassSampler, volume);
      this.bassSampler.triggerAttackRelease(note, duration, time);
      return true;
    } catch {
      return false;
    }
  }

  async triggerBassNote(note, duration = '16n', time, options = {}) {
    const requestId = this.playRequestId;
    await this.startAudio();
    if (requestId !== this.playRequestId) return false;
    const trackId = options.trackId ?? 'bass';
    if (options.timbreId) {
      const ready = await this.prepareMelodyTimbre(options.timbreId, trackId, options.playbackMode);
      if (!ready || requestId !== this.playRequestId) return false;
      return this.triggerMelodyBankEvent({ ...options, trackId, note, duration }, time ?? this.now(), options.bpm);
    }
    if (trackId === 'bass') return this.triggerBassSampler(note, duration, time ?? this.now());
    const nodes = this.ensureInstanceAudioNodes(trackId, 'bass');
    if (!nodes?.bassSampler?.triggerAttackRelease) return false;
    try {
      const volume = this.getTrackVolume(trackId);
      applyVolume(nodes.bassSampler, volume);
      nodes.bassSampler.triggerAttackRelease(note, duration, time ?? this.now());
      return true;
    } catch {
      return false;
    }
  }

  async previewMelodySequence(notes, options = {}) {
    const {
      intervalSeconds = 0.24,
      trackId = 'melody',
      timbreId = this.getMelodyTimbreId(),
    } = options;
    const normalizedNotes = Array.isArray(notes)
      ? notes.filter((note) => typeof note === 'string' && note.length > 0)
      : [];
    if (!normalizedNotes.length) return false;

    this.stopMelodyPreview();
    const requestId = this.melodyPreviewRequestId;
    if (getSoundFontTimbre(timbreId)) {
      await this.prepareSoundFont(timbreId);
      if (requestId !== this.melodyPreviewRequestId) return false;
      const session = {
        trackId, timbreId, timerIds: new Set(),
        sampler: { releaseAll: (time) => this.soundFont?.stop(time, trackId) },
      };
      this.melodyPreviewSession = session;
      const now = this.now();
      normalizedNotes.forEach((note, index) => this.triggerSoundFont({
        note, trackId, timbreId, duration: intervalSeconds,
      }, now + index * intervalSeconds));
      return true;
    }
    const normalizedTimbreId = this.getMelodyTimbreId(timbreId);
    const prepared = await this.prepareMelodyTimbre(normalizedTimbreId, trackId);
    if (!prepared || requestId !== this.melodyPreviewRequestId) return false;

    const sampler = this.getMelodyBank(normalizedTimbreId, trackId)?.sampler;
    if (!sampler?.triggerAttack) return false;
    const session = {
      requestId,
      sampler,
      trackId,
      timbreId: normalizedTimbreId,
      timerIds: new Set(),
    };
    this.melodyPreviewSession = session;
    normalizedNotes.forEach((note, index) => {
      const timerId = this.scheduleTimeout(() => {
        session.timerIds.delete(timerId);
        if (this.melodyPreviewSession !== session) return;
        applyVolume(sampler, this.getMelodyTrackVolume(trackId, normalizedTimbreId));
        sampler.triggerAttack(note, this.now());
      }, index * intervalSeconds * 1000);
      session.timerIds.add(timerId);
    });
    return true;
  }

  async previewChordSequence(noteGroups, options = {}) {
    const {
      duration = '8n',
      intervalSeconds = 0.55,
    } = options;

    const requestId = this.playRequestId;
    await this.startAudio();
    if (requestId !== this.playRequestId) return [];

    const startTime = this.now();
    const volume = this.getTrackVolume('chord');
    return noteGroups.map((notes, index) => this.triggerChordNotes(
      notes,
      duration,
      startTime + index * intervalSeconds,
      volume,
    ));
  }

  async previewChordPattern(events, options = {}) {
    const {
      bpm = DEFAULT_BPM,
    } = options;

    const requestId = this.playRequestId;
    await this.startAudio();
    if (requestId !== this.playRequestId) return [];

    const secondsPerSixteenth = 60 / bpm / 4;
    const startTime = this.now();
    const volume = this.getTrackVolume('chord');
    return events.map((event) => this.triggerChordNotes(
      event.notes,
      event.duration ?? '16n',
      startTime + event.step * secondsPerSixteenth,
      volume,
    ));
  }

  releaseChordPreviewVoices(time = this.now()) {
    this.chordSampler?.releaseAll?.(time);
    this.chordSynth?.releaseAll?.(time);
    this.instanceAudioNodes.forEach((nodes) => {
      nodes.chordSampler?.releaseAll?.(time);
      nodes.chordSynth?.releaseAll?.(time);
    });
  }

  stopChordClipSequencePreview() {
    this.chordClipPreviewRequestId += 1;
    const session = this.chordClipPreviewSession;
    if (!session) return false;

    session.timerIds.forEach((timerId) => this.cancelTimeout(timerId));
    this.chordClipPreviewSession = null;
    this.releaseChordPreviewVoices();
    session.resolve('stopped');
    return true;
  }

  async previewChordClipSequence(events, options = {}) {
    const {
      bpm = DEFAULT_BPM,
      totalSteps = STEPS_PER_BAR * 4,
      trackId = 'chord',
    } = options;
    const normalizedEvents = Array.isArray(events)
      ? events.filter((event) => (
        Number.isFinite(event?.step)
        && event.step >= 0
        && event.step < totalSteps
        && Array.isArray(event.notes)
        && event.notes.length
      ))
      : [];

    this.stopChordClipSequencePreview();
    if (!normalizedEvents.length || !Number.isFinite(totalSteps) || totalSteps <= 0) {
      return 'empty';
    }

    const requestId = ++this.chordClipPreviewRequestId;
    await this.startAudio();
    if (requestId !== this.chordClipPreviewRequestId) return 'stopped';

    const normalizedBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : DEFAULT_BPM;
    const millisecondsPerSixteenth = (60 / normalizedBpm / 4) * 1000;
    return new Promise((resolve) => {
      const session = {
        requestId,
        resolve,
        timerIds: new Set(),
      };
      this.chordClipPreviewSession = session;

      const finish = (result) => {
        if (this.chordClipPreviewSession !== session) return;
        session.timerIds.forEach((timerId) => this.cancelTimeout(timerId));
        this.chordClipPreviewSession = null;
        this.releaseChordPreviewVoices();
        resolve(result);
      };

      normalizedEvents.forEach((event) => {
        const timerId = this.scheduleTimeout(() => {
          session.timerIds.delete(timerId);
          if (this.chordClipPreviewSession !== session) return;
          this.triggerChordNotes(
            event.notes,
            event.duration ?? '16n',
            this.now(),
            getVelocityAdjustedVolume(this.getTrackVolume(trackId), event.velocity),
            trackId,
          );
        }, Math.max(0, event.step + (event.timingOffset ?? 0)) * millisecondsPerSixteenth);
        session.timerIds.add(timerId);
      });

      const completionTimerId = this.scheduleTimeout(() => {
        session.timerIds.delete(completionTimerId);
        finish('completed');
      }, totalSteps * millisecondsPerSixteenth);
      session.timerIds.add(completionTimerId);
    });
  }

  async previewBassPattern(events, options = {}) {
    const {
      bpm = DEFAULT_BPM,
      trackId = 'bass',
    } = options;

    const requestId = this.playRequestId;
    await this.startAudio();
    if (requestId !== this.playRequestId) return [];

    const secondsPerSixteenth = 60 / bpm / 4;
    const startTime = this.now();
    const volume = this.getTrackVolume(trackId);
    if (trackId === 'bass') {
      return events.map((event) => this.triggerBassSampler(
        event.note,
        event.duration ?? '16n',
        startTime + event.step * secondsPerSixteenth,
        volume,
      ));
    }
    const nodes = this.ensureInstanceAudioNodes(trackId, 'bass');
    return events.map((event) => {
      applyVolume(nodes?.bassSampler, volume);
      nodes?.bassSampler?.triggerAttackRelease?.(
        event.note,
        event.duration ?? '16n',
        startTime + event.step * secondsPerSixteenth,
      );
      return Boolean(nodes?.bassSampler);
    });
  }

  triggerChordEvent(event, time = this.now()) {
    const trackId = event.trackId ?? 'chord';
    if (getSoundFontTimbre(event.timbreId)) return this.triggerSoundFont({ ...event, trackId }, time);
    if (event.timbreId) {
      const bank = this.getMelodyBank(event.timbreId, trackId, event.playbackMode);
      if (!bank?.ready) {
        void this.prepareMelodyTimbre(event.timbreId, trackId, event.playbackMode);
        return false;
      }
      return event.notes.map((note) => this.triggerMelodyBankEvent(
        { ...event, trackId, note }, time, this.getStartedTransport()?.bpm?.value ?? DEFAULT_BPM,
      )).every(Boolean);
    }
    return this.triggerChordNotes(
      event.notes,
      eventDuration(event, this.getStartedTransport()?.bpm?.value ?? DEFAULT_BPM),
      time,
      getVelocityAdjustedVolume(this.getTrackVolume(trackId), event.velocity),
      trackId,
      event.gateDuration,
    );
  }

  setMatrixSource(matrixSource) {
    this.matrixSource = matrixSource;
    this.matrixAdapter = null;
  }

  setVolumeSource(volumeSource) {
    this.volumeSource = volumeSource;
  }

  setMelodyTimbreSource(melodyTimbreSource) {
    this.melodyTimbreSource = melodyTimbreSource;
  }

  setPlaybackCompleteHandler(handler) {
    this.onPlaybackComplete = typeof handler === 'function' ? handler : null;
  }

  hasTransportEvent() {
    return this.transportEventId !== null && this.transportEventId !== undefined;
  }

  hasStartedAudio() {
    return (
      this.status === AUDIO_STATUSES.READY
      || this.status === AUDIO_STATUSES.SAMPLE_FALLBACK
    );
  }

  getStartedTransport() {
    return this.hasStartedAudio() ? this.transport : null;
  }

  clearMatrixPlaybackSchedule({ invalidatePositions = true } = {}) {
    if (invalidatePositions) this.positionNotificationGeneration += 1;
    const transport = this.getStartedTransport();
    if (!this.hasTransportEvent() || !transport?.clear) return false;

    transport.clear(this.transportEventId);
    this.transportEventId = null;
    return true;
  }

  completeBoundedPlayback(position, time, notificationGeneration) {
    const onPlaybackComplete = this.onPlaybackComplete;
    const completion = {
      bar: position.bar,
      playedSteps: this.playedSteps,
      step: position.step,
    };
    const transport = this.getStartedTransport();
    transport?.stop?.(time);
    this.stopMelodyVoices(time);
    this.clearMatrixPlaybackSchedule({ invalidatePositions: false });

    const completeAtAudibleTime = () => {
      if (notificationGeneration !== this.positionNotificationGeneration) return;
      this.transportRunning = false;
      onPlaybackComplete?.(completion);
    };
    const draw = this.tone?.getDraw?.() ?? this.tone?.Draw;
    if (typeof draw?.schedule === 'function') {
      draw.schedule(completeAtAudibleTime, time);
    } else {
      completeAtAudibleTime();
    }
  }

  getMatrixAdapter(matrixSource = this.matrixSource) {
    if (!matrixSource) return null;
    if (!this.matrixAdapter) {
      this.matrixAdapter = createMatrixPlaybackAdapter(matrixSource, { totalBars: this.playbackTotalBars });
    }

    return this.matrixAdapter;
  }

  scheduleMatrixPlayback(matrixSource = this.matrixSource) {
    let adapter = this.getMatrixAdapter(matrixSource);
    let snapshot = null;
    const transport = this.getStartedTransport();
    if (!adapter || !transport?.scheduleRepeat) return null;

    this.clearMatrixPlaybackSchedule();
    const notificationGeneration = ++this.positionNotificationGeneration;

    this.transportEventId = transport.scheduleRepeat((time) => {
      if (notificationGeneration !== this.positionNotificationGeneration) return;
      if (this.playbackStartedAt === null) {
        this.playbackStartedAt = time;
        this.performanceEffects?.resume?.(time);
      }
      const nextSnapshot = this.playbackSource?.(this.transportAbsoluteStep, time);
      if (nextSnapshot?.done) {
        void this.stop(time);
        this.stopAllVoices(time);
        const draw = this.tone?.getDraw?.() ?? this.tone?.Draw;
        if (draw?.schedule) draw.schedule(nextSnapshot.onAudible, time);
        else nextSnapshot.onAudible?.();
        return;
      }
      if (nextSnapshot?.releaseVoices) this.stopAllVoices(time);
      nextSnapshot?.releaseTrackIds?.forEach(trackId => {
        if (nextSnapshot.preserveEffectTrackIds?.includes(trackId)) this.stopTrackVoices(trackId,time,{preserveEffects:true});
        else this.stopTrackVoices(trackId,time);
      });
      if (nextSnapshot && (nextSnapshot.matrix !== snapshot?.matrix || nextSnapshot.totalBars !== snapshot?.totalBars
        || nextSnapshot.trackStepOffsets !== snapshot?.trackStepOffsets || nextSnapshot.phraseBars !== snapshot?.phraseBars)) {
        const totalBars = Number.isInteger(nextSnapshot.totalBars) && nextSnapshot.totalBars > 0
          ? nextSnapshot.totalBars : this.playbackTotalBars;
        if (totalBars !== this.playbackTotalBars) {
          this.playbackCycleChanges.push({ time, totalBars });
          this.playbackTotalBars = totalBars;
        }
        adapter = createMatrixPlaybackAdapter(nextSnapshot.phraseBars || nextSnapshot.trackStepOffsets
          ? { matrix: nextSnapshot.matrix, phraseBars: nextSnapshot.phraseBars, trackStepOffsets: nextSnapshot.trackStepOffsets }
          : nextSnapshot.matrix, { totalBars });
        this.matrixAdapter = adapter;
        snapshot = nextSnapshot;
      }
      const position = adapter.getPositionForFlatStep(this.transportAbsoluteStep - (nextSnapshot?.stepOffset ?? 0));
      this.currentBar = position.bar;
      this.currentStep = position.step;
      this.onScheduledPositionChange?.(position.bar, position.step);

      const notifyAudiblePosition = () => {
        if (notificationGeneration !== this.positionNotificationGeneration) return;
        this.onPositionChange?.(position.bar, position.step);
        nextSnapshot?.onAudible?.();
      };
      const draw = this.tone?.getDraw?.() ?? this.tone?.Draw;
      if (typeof draw?.schedule === 'function') {
        draw.schedule(notifyAudiblePosition, time);
      } else {
        notifyAudiblePosition();
      }

      this.performanceEffects?.clock?.(this.transportAbsoluteStep, time, transport.bpm?.value ?? DEFAULT_BPM);
      this.jamArpeggiator?.schedule(this.transportAbsoluteStep, time, transport.bpm?.value ?? DEFAULT_BPM);
      for (const event of adapter.getEventsForFlatStep(this.transportAbsoluteStep - (nextSnapshot?.stepOffset ?? 0))) {
        if (this.audibleTrackIds && !this.audibleTrackIds.has(event.trackId)) continue;
        if (getSoundFontTimbre(event.timbreId)) {
          const bpm = transport.bpm?.value ?? DEFAULT_BPM;
          this.triggerSoundFont(event, time + (event.timingOffset ?? 0) * 60 / bpm / 4, bpm);
          continue;
        }
        if (event.type === 'drums') {
          const trackId = event.trackId ?? 'drums';
          const secondsPerSixteenth = 60 / (transport.bpm?.value ?? DEFAULT_BPM) / 4;
          this.triggerDrumsInstrument(
            event.instrument,
            time + ((event.timingOffset ?? 0) * secondsPerSixteenth),
            getVelocityAdjustedVolume(this.getTrackVolume(trackId), event.velocity),
            trackId,
            event.timbreId,
          );
        }
        if (event.type === 'bass') {
          const trackId = event.trackId ?? 'bass';
          const bpm = transport.bpm?.value ?? DEFAULT_BPM;
          const at = time + (event.timingOffset ?? 0) * 60 / bpm / 4;
          const duration = eventDuration(event, bpm);
          const volume = getVelocityAdjustedVolume(this.getTrackVolume(trackId), event.velocity);
          if (event.timbreId) { this.triggerMelodyBankEvent(event, at, bpm); continue; }
          if (trackId === 'bass') {
            this.triggerBassSampler(
              event.note,
              duration,
              at,
              volume,
            );
          } else {
            const nodes = this.ensureInstanceAudioNodes(trackId, 'bass');
            applyVolume(nodes?.bassSampler, volume);
            nodes?.bassSampler?.triggerAttackRelease?.(event.note, duration, at);
          }
        }
        if (event.type === 'chord') {
          const secondsPerSixteenth = 60 / (transport.bpm?.value ?? DEFAULT_BPM) / 4;
          this.triggerChordEvent(
            event,
            time + ((event.timingOffset ?? 0) * secondsPerSixteenth),
          );
        }
        if (event.type === 'melody') {
          const bpm = transport.bpm?.value ?? DEFAULT_BPM;
          const at = time + (event.timingOffset ?? 0) * 60 / bpm / 4;
          if (event.timbreId) {
            const trackId = event.trackId ?? 'melody';
            const bank = this.getMelodyBank(event.timbreId, trackId, event.playbackMode);
            if (bank?.ready) {
              this.triggerMelodyBankEvent(event, at, bpm);
            } else {
              // A clip may be pasted or its timbre changed while transport runs.
              void this.prepareMelodyTimbre(event.timbreId, trackId, event.playbackMode);
            }
            continue;
          }
          const melodyVolume = this.getMelodyTrackVolume(event.trackId ?? 'melody');
          this.triggerMelodyOneShot(
            event.note,
            at,
            getVelocityAdjustedVolume(melodyVolume, event.velocity),
            event.trackId ?? 'melody',
          );
        }
      }

      this.transportAbsoluteStep += 1;
      this.transportFlatStep = this.transportAbsoluteStep % adapter.totalSteps;
      this.playedSteps += 1;
      if (this.maxPlaybackSteps !== null && this.playedSteps >= this.maxPlaybackSteps) {
        this.completeBoundedPlayback(position, time, notificationGeneration);
      }
    }, '16n');

    return this.transportEventId;
  }

  syncTransport({ bpm = DEFAULT_BPM, bar = this.currentBar, step = this.currentStep } = {}) {
    const transport = this.getStartedTransport();
    if (transport?.bpm) {
      transport.bpm.value = bpm;
    }

    return this.seekToStep(bar, step);
  }

  setTempo(bpm = DEFAULT_BPM) {
    const normalizedBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : DEFAULT_BPM;
    const transport = this.getStartedTransport();
    if (!transport?.bpm) return false;

    transport.bpm.value = normalizedBpm;
    return true;
  }

  seekToStep(bar, step) {
    this.currentBar = bar;
    this.currentStep = step;
    this.transportFlatStep = (bar * STEPS_PER_BAR + step) % (this.playbackTotalBars * STEPS_PER_BAR);
    this.transportAbsoluteStep = bar * STEPS_PER_BAR + step;

    const transport = this.getStartedTransport();
    if (transport) {
      transport.position = formatToneTransportPosition(bar, step);
    }
  }

  async play(options = {}) {
    this.stopDrumsPatternPreview();
    this.stopChordClipSequencePreview();
    const requestId = ++this.playRequestId;
    await this.startAudio();
    if (requestId !== this.playRequestId) return false;
    if (Object.hasOwn(options, 'volumeSource')) {
      this.setVolumeSource(options.volumeSource);
    }
    if (Object.hasOwn(options, 'melodyTimbreSource')) {
      this.setMelodyTimbreSource(options.melodyTimbreSource);
    }
    if (Object.hasOwn(options, 'onPositionChange')) {
      this.onPositionChange = typeof options.onPositionChange === 'function'
        ? options.onPositionChange
        : null;
    }
    if (Object.hasOwn(options, 'onScheduledPositionChange')) {
      this.onScheduledPositionChange = typeof options.onScheduledPositionChange === 'function'
        ? options.onScheduledPositionChange
        : null;
    }
    if (Object.hasOwn(options, 'onPlaybackComplete')) {
      this.onPlaybackComplete = typeof options.onPlaybackComplete === 'function'
        ? options.onPlaybackComplete
        : null;
    }
    const baseSamplesReady = this.prepareMatrixPlaybackSamples();
    const matrixSource = options.matrixSource ?? this.matrixSource;
    const source = typeof matrixSource === 'function' ? matrixSource() : matrixSource;
    const matrix = source?.matrix ?? source;
    const drumTimbres = new Map((options.additionalDrumTimbres ?? []).map(({ trackId, timbreId }) => [`${trackId}:${timbreId}`, [trackId, timbreId]]));
    const trackTimbres = new Map();
    let soundFontTimbreId;
    const addTimbre = (trackId, timbreId, playbackMode) => trackTimbres.set(
      `${trackId}:${this.getMelodyBankKey(timbreId, playbackMode)}`, [trackId, timbreId, playbackMode],
    );
    for (const timbreId of options.melodyTimbreIds ?? []) addTimbre('melody', timbreId, options.melodyPlaybackMode);
    for (const { trackId, timbreId, playbackMode } of options.additionalTimbres ?? []) {
      addTimbre(trackId, timbreId, playbackMode);
    }
    for (const [trackId, bars] of Object.entries(matrix ?? {})) {
      if (!Array.isArray(bars)) continue;
      for (const cell of bars.flat()) {
        const timbreId = cell?.requestedTimbreId ?? cell?.timbreId;
        if (getSoundFontTimbre(timbreId)) {
          soundFontTimbreId = timbreId;
          continue;
        }
        const bank = getPerformanceSampleBank(getTrackTypeFromInstanceId(trackId), timbreId);
        if (bank?.track === 'drums') drumTimbres.set(`${trackId}:${bank.id}`, [trackId, bank.id]);
        if (bank && bank.track !== 'drums') addTimbre(trackId, bank.id, cell.playbackMode ?? 'natural');
        if (!bank && ['melody', 'note', 'notes'].includes(cell?.type) && cell.timbreId) {
          addTimbre(trackId, cell.timbreId, cell.playbackMode);
        }
      }
    }
    const [, drumsReady, timbresReady] = await Promise.all([
      baseSamplesReady,
      Promise.all([...drumTimbres.values()].map(([trackId, id]) => this.prepareDrumTimbre(id, trackId))),
      Promise.all([...trackTimbres.values()].map(([trackId, id, mode]) => this.prepareMelodyTimbre(id, trackId, mode))),
      soundFontTimbreId ? this.prepareSoundFont(soundFontTimbreId) : null,
    ]);
    if (drumsReady.some((ready) => !ready)) throw new Error('鼓组音色加载失败，请重试');
    if (timbresReady.some((ready) => !ready)) throw new Error('音色加载失败，请重试');
    if (requestId !== this.playRequestId) return false;
    this.playbackTotalBars = Number.isInteger(options.totalBars) && options.totalBars > 0
      ? options.totalBars : TOTAL_BARS;
    this.playbackSource = typeof options.playbackSource === 'function' ? options.playbackSource : null;
    this.playbackCycleChanges = [{ time: -Infinity, totalBars: this.playbackTotalBars }];
    this.playbackStartedAt = null;
    this.matrixAdapter = null;
    this.audibleTrackIds = normalizeAudibleTrackIds(options.audibleTrackIds);
    this.maxPlaybackSteps = normalizeMaxPlaybackSteps(options.maxPlaybackSteps);
    this.playedSteps = 0;
    this.syncTransport(options);

    if (options.matrixSource || this.matrixSource) {
      this.scheduleMatrixPlayback(options.matrixSource ?? this.matrixSource);
    }

    this.performanceEffects?.route();
    this.getStartedTransport()?.start?.();
    this.transportRunning = true;
    return true;
  }

  releaseDrumBanks(time = this.now()) {
    this.drumTrackBanks.forEach((banks) => banks.forEach((bank) => bank.players.forEach((player) => player.stop?.(time))));
  }

  async pause() {
    this.soundFont?.stop(this.immediate());
    this.playRequestId += 1;
    this.transportRunning = false;
    this.getStartedTransport()?.pause?.();
    this.releaseMelodyBanks(this.now());
    this.releaseDrumBanks();
  }

  async stop(time = this.now()) {
    this.soundFont?.stop(time);
    this.playRequestId += 1;
    this.transportRunning = false;
    this.stopDrumsPatternPreview();
    this.stopChordClipSequencePreview();
    this.stopMelodyPreview(time);
    this.releaseDrumBanks(time);
    const transport = this.getStartedTransport();
    transport?.stop?.(time);
    this.stopMelodyVoices(time);
    if (transport) {
      transport.position = formatToneTransportPosition(this.currentBar, this.currentStep);
    }
    this.clearMatrixPlaybackSchedule();
  }

  stopAllVoices(time = this.now()) {
    this.soundFont?.stop(time);
    this.jamArpeggiator?.stop();
    this.stopMelodyVoices(time);
    this.bassSampler?.releaseAll?.(time);
    this.chordSampler?.releaseAll?.(time);
    this.chordSynth?.releaseAll?.(time);
    this.fallbackSynth?.triggerRelease?.(time);
    this.drumPlayers.forEach((player) => player.stop?.(time));
    this.releaseDrumBanks(time);
    this.instanceAudioNodes.forEach((nodes) => {
      nodes.bassSampler?.releaseAll?.(time);
      nodes.chordSampler?.releaseAll?.(time);
      nodes.chordSynth?.releaseAll?.(time);
      nodes.drumPlayers?.forEach((player) => player.stop?.(time));
    });
  }

  // Keep cached instruments ready, and leave every other track's tails alone.
  stopTrackVoices(trackId, time = this.now(), { preserveEffects = false } = {}) {
    const type = getTrackTypeFromInstanceId(trackId);
    if (!type) return;
    this.soundFont?.stop(time, trackId);
    if (!preserveEffects) this.performanceEffects?.releaseTrack?.(trackId, time);
    this.melodyTrackRequestIds.set(trackId, (this.melodyTrackRequestIds.get(trackId) ?? 0) + 1);
    if (type !== 'melody') this.releaseMelodyBanks(time, trackId);
    const nodes = this.getInstanceAudioNodes(trackId, type, { create: false });
    if (type === 'melody') this.stopMelodyVoices(time, trackId);
    if (type === 'bass') nodes?.bassSampler?.releaseAll?.(time);
    if (type === 'chord') {
      nodes?.chordSampler?.releaseAll?.(time);
      nodes?.chordSynth?.releaseAll?.(time);
    }
    if (type === 'drums') {
      nodes?.fallbackSynth?.triggerRelease?.(time);
      nodes?.drumPlayers?.forEach(player => player.stop?.(time));
      this.drumTrackBanks.get(trackId)?.forEach(bank => bank.players.forEach(player => player.stop?.(time)));
    }
  }
}

export {
  createBassSampleUrls,
  createChordSampleUrls,
  createDrumsSampleUrls,
  createMelodySampleUrls,
  formatToneTransportPosition,
};
