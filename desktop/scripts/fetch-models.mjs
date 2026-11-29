#!/usr/bin/env node
// DEV/BUILD-TIME ONLY: downloads the handwriting OCR models into resources/models/ (gitignored).
// The app itself NEVER downloads anything; it only loads these files from disk.
//   node scripts/fetch-models.mjs [modelId ...]      (default: all)
// Files are pinned by SHA-256 below; a mismatch aborts. Model: Microsoft TrOCR-small-handwritten (MIT), ONNX export by Xenova.
// (trocr-base-handwritten quantized was evaluated on real pages: less accurate and ~3.5× slower than small fp32; not used.)
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const ROOT = path.resolve(import.meta.dirname, '..', 'resources', 'models');

/** id -> { repo, files: { localName: [remotePath, sha256 | null] } } */
export const MODELS = {
  'trocr-small-handwritten': {
    repo: 'Xenova/trocr-small-handwritten',
    files: {
      'encoder.onnx': ['onnx/encoder_model.onnx', 'f6a2c3ac23a426c85f8557f2763bf39cce7eeacf3004563762e023050ddc1fd9'],
      'decoder.onnx': ['onnx/decoder_model.onnx', '4cf40055fbca767b2fd34f1de4f86be41d8dac670028bb6f65a3d35ebe0b0e5f'],
      'tokenizer.json': ['tokenizer.json', '68bcb5468c854362a615f3d2ff6a5e4091a85f4c8198993ed9a30afe0b143737'],
      'config.json': ['config.json', 'ab388d889bdead2a554fc77ae4899caabdb279318e660b457afd29394e8ee43d'],
      'preprocessor_config.json': ['preprocessor_config.json', '70da3434c33eedb3b56caf4067851741dfeed02f67576dcc3c6407c2533bfaf0'],
    },
  },
};

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

async function fetchFile(url, dest) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  renameSync(tmp, dest);
}

if (process.env.MSYNC_SKIP_MODELS) {
  console.log('[models] MSYNC_SKIP_MODELS set: skipping model download (OCR will report the model as missing).');
  process.exit(0);
}
const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(MODELS);
for (const id of want) {
  const m = MODELS[id];
  if (!m) throw new Error(`Unknown model ${id}`);
  const dir = path.join(ROOT, id);
  mkdirSync(dir, { recursive: true });
  for (const [name, [remote, sha]] of Object.entries(m.files)) {
    const dest = path.join(dir, name);
    if (!existsSync(dest)) {
      const url = `https://huggingface.co/${m.repo}/resolve/main/${remote}`;
      console.log(`[models] ${id}/${name} <- ${url}`);
      await fetchFile(url, dest);
    }
    const got = sha256File(dest);
    if (sha && got !== sha) {
      rmSync(dest);
      throw new Error(`[models] SHA-256 mismatch for ${id}/${name}: got ${got}, expected ${sha}`);
    }
    console.log(`[models] ${id}/${name} ${(statSync(dest).size / 1e6).toFixed(1)} MB sha256=${got}${sha ? ' ✓' : ' (unpinned)'}`);
  }
}
