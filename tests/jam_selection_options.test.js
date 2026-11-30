import assert from 'node:assert/strict';
import test from 'node:test';
import { SOUNDFONT_TIMBRES } from '../shared/arrangement/catalog.js';
import { jamDrumVoiceLabel, jamTimbreGroups, jamTimbreOptions, matchingJamDrumVoices } from '../src/app/jamSelectionOptions.js';

test('Jam picker covers every eligible preset and keeps aliases in their own drum group', () => {
  for (const role of ['drums', 'chord', 'bass', 'melody']) {
    const options = jamTimbreOptions(role);
    const { featured, groups } = jamTimbreGroups(role, options);
    assert.ok(featured.length > 0);
    const soundfontOptions = groups.flatMap(group => group.options).filter(option => option.bank !== undefined);
    assert.deepEqual(new Set(soundfontOptions.map(option => option.id)), new Set(
      SOUNDFONT_TIMBRES.filter(entry => entry.roles.includes(role)).map(entry => entry.id),
    ));
    assert.equal(soundfontOptions.length, role === 'drums' ? 26 : 261);
    if (role === 'drums') {
      const aliases = groups.find(group => group.label.includes('Bank 120')).options;
      assert.equal(aliases.length, 13);
      assert.ok(aliases.every(option => option.bank === 120));
    }
  }
});

test('Jam picker finds a preset by ID or an exact Bank and Program pair', () => {
  const options = jamTimbreOptions('chord');
  const names = jamTimbreGroups('chord', options, 'bank:8 program 4').groups.flatMap(group => group.options);
  assert.equal(names.length, 1);
  assert.equal(names[0].detail, 'Bank 8 · Program 4');
  const [group] = jamTimbreGroups('chord', options, names[0].id.toUpperCase()).groups;
  assert.ok(group.options.some(option => option.id === names[0].id));
  assert.ok(jamTimbreGroups('chord', options, '钢琴').groups.length > 0);
  assert.deepEqual(jamTimbreGroups('chord', options, 'bank 120').groups, []);
});

test('static Jam excludes unavailable SoundFont presets while preserving the current choice', () => {
  const timbreId = 'gm-electric-piano';
  const options = jamTimbreOptions('chord', { timbreId, soundfontEnabled: false });
  assert.deepEqual(options.map(option => option.id), ['warm-electric-piano', 'deep-autumn-chord', timbreId]);
});

test('drum voice names and MIDI search distinguish the standard and special kits', () => {
  const sf = 'gm-standard-kit';
  assert.deepEqual([36, 38, 42].map(key => jamDrumVoiceLabel(sf, key)), ['底鼓', '军鼓', '闭踩镲']);
  assert.equal(jamDrumVoiceLabel('gs-kit-56', 42), '反向搓碟');
  assert.equal(jamDrumVoiceLabel('gs-120-56', 110), '鼓键 110');
  assert.equal(jamDrumVoiceLabel('gs-kit-48', 42), '定音鼓 F♯');
  const voices = [4, 40, 42, 46].map(midiKey => ({ midiKey, label: jamDrumVoiceLabel(sf, midiKey) }));
  assert.deepEqual(matchingJamDrumVoices(voices, 'MIDI:42').map(voice => voice.midiKey), [42]);
  assert.deepEqual(matchingJamDrumVoices(voices, '踩镲').map(voice => voice.midiKey), [42, 46]);
});
