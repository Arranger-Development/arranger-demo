import assert from 'node:assert/strict';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { drumKeysForTimbre, SOUNDFONT_SHA256, SOUNDFONT_TIMBRES } from '../shared/arrangement/catalog.js';
import { createSoundFontQueue, createSoundFontSynth, soundFontOutputBuffers } from '../src/audio/soundfont/synth.js';
import { SOUNDFONT_QUANTUM } from '../src/audio/soundfont/events.js';

const input = process.argv[2];
if (!input) throw new Error('Usage: node scripts/check-gs-soundfont.mjs /path/to/GeneralUser-GS.sf2');
const bytes = await readFile(input);
assert.equal(createHash('sha256').update(bytes).digest('hex'), SOUNDFONT_SHA256);
const bank = await createSoundFontSynth(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), 44100);
assert.equal(bank.patches.size, SOUNDFONT_TIMBRES.length);
const buffer = soundFontOutputBuffers();
const queue = createSoundFontQueue(bank);
let start = 0;
const failures = [];

for (const timbre of SOUNDFONT_TIMBRES) {
  const expected = bank.patches.get(timbre.bank * 128 + timbre.program);
  assert(expected, `Missing exact patch ${timbre.id} (${timbre.bank}/${timbre.program})`);

  const keys = timbre.kind === 'percussion' ? drumKeysForTimbre(timbre.id) : [60, 48, 72, 36, 84];
  let audible = false;
  for (const key of keys) {
    queue.stop(null, start);
    queue.note(0, {
      bank: timbre.bank, program: timbre.program, notes: [key], velocity: 100,
      frame: start, endFrame: start + 8192,
    });
    for (let quantum = 0; quantum < 24; quantum += 1) {
      buffer.forEach(output => output.forEach(channel => channel.fill(0)));
      queue.render(start, buffer);
      assert.equal(bank.synth.midiChannels[0].preset, expected);
      start += SOUNDFONT_QUANTUM;
      assert(buffer[0].every(channel => channel.every(Number.isFinite)), `Invalid PCM for ${timbre.id}`);
      if (buffer[0].some(channel => channel.some(sample => Math.abs(sample) > 1e-5))) {
        audible = true;
        break;
      }
    }
    if (audible) break;
  }
  if (!audible) failures.push(timbre.id);
}

assert.equal(failures.length, 0, `Silent patches: ${failures.join(', ')}`);
console.log(`${SOUNDFONT_TIMBRES.length}/${SOUNDFONT_TIMBRES.length} GeneralUser GS patches matched exact identities and produced PCM.`);
