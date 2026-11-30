import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { SOUNDFONT_SHA256 } from '../shared/arrangement/catalog.js';

const directory = '.ringo-render-assets';
const source = 'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/684543d5e5efaef08d02be50dcda8d552478fa60/';
const assets = [
  {
    file: 'GeneralUser-GS-LICENSE.txt',
    upstream: 'documentation/LICENSE.txt',
    sha256: '7b32efefdf95ce38a043799f0659853ddc00fbaa14d8c50f0aca16b9b8b405be',
  },
  {
    file: `generaluser-gs-${SOUNDFONT_SHA256.slice(0, 8)}.sf2`,
    upstream: 'GeneralUser-GS.sf2',
    sha256: SOUNDFONT_SHA256,
  },
];

await mkdir(directory, { recursive: true });
const temporaryDirectory = await mkdtemp(join(directory, '.download-'));
try {
  for (const { file, upstream, sha256 } of assets) {
    const response = await fetch(new URL(upstream, source), { signal: AbortSignal.timeout(120_000) });
    if (!response.ok || !response.body) {
      throw new Error(`Could not download ${upstream}: HTTP ${response.status}`);
    }
    const temporaryFile = join(temporaryDirectory, file);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporaryFile));
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(temporaryFile)) hash.update(chunk);
    if (hash.digest('hex') !== sha256) {
      throw new Error(`Downloaded ${upstream} failed SHA-256 verification`);
    }
  }
  for (const { file } of assets) {
    await rename(join(temporaryDirectory, file), join(directory, file));
    console.log(`Verified Render asset: ${file}`);
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}

await import('./build-demo.js');
