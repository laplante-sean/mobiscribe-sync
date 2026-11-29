// TrOCR inference with ONNX Runtime **WebAssembly** (onnxruntime-web's Node build). Plain Node, no Electron:
// runs in the OCR worker thread and in model tests.
//
// Why WASM and not onnxruntime-node: on Windows the native onnxruntime.dll opened an outbound HTTPS connection
// when a session was created (seen at the OS level in Phase 7; probably certificate-chain/revocation checks via
// CertGetCertificateChain). WASM can't make system calls; everything it touches goes through JS we control.
// The model and the .wasm binary are read into memory by us. The runtime is never given a URL or path to fetch.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as OrtTypes from 'onnxruntime-web';
import { TokenDecoder } from './tokenizer';
import { MODEL_SIZE } from './segment';

const nodeRequire = createRequire(__filename);
type Ort = typeof OrtTypes;
let ortSingleton: Ort | null = null;

/** Load onnxruntime-web (Node build) once, configured to use only local, in-memory WASM. */
function loadOrt(threads: number): Ort {
  if (ortSingleton) return ortSingleton;
  const entry = nodeRequire.resolve('onnxruntime-web'); // …/onnxruntime-web/dist/ort.node.min.js
  const dist = path.dirname(entry);
  const ort = nodeRequire(entry) as Ort;
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.simd = true;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmBinary = readFileSync(path.join(dist, 'ort-wasm-simd-threaded.wasm'));
  // JS glue for the WASM module: the local file next to the entry, as a file:// URL (a bare C:\ path
  // isn't a valid import() specifier on Windows). Never a remote URL.
  ort.env.wasm.wasmPaths = { mjs: pathToFileURL(path.join(dist, 'ort-wasm-simd-threaded.mjs')).href };
  ortSingleton = ort;
  return ort;
}
export interface ModelInfo {
  id: string;
  dir: string;
}

interface DecoderCfg {
  start: number;
  eos: number;
  pad: number;
}

export class TrocrEngine {
  private constructor(
    private readonly ort: Ort,
    readonly id: string,
    private readonly encoder: OrtTypes.InferenceSession,
    private readonly decoder: OrtTypes.InferenceSession,
    private readonly tokens: TokenDecoder,
    private readonly cfg: DecoderCfg,
  ) {}

  static async load(model: ModelInfo, threads: number): Promise<TrocrEngine> {
    const ort = loadOrt(threads);
    const opts: OrtTypes.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    // Model bytes from disk → memory (the runtime never opens files or URLs itself).
    const encoder = await ort.InferenceSession.create(readFileSync(path.join(model.dir, 'encoder.onnx')), opts);
    const decoder = await ort.InferenceSession.create(readFileSync(path.join(model.dir, 'decoder.onnx')), opts);
    const tokens = new TokenDecoder(JSON.parse(readFileSync(path.join(model.dir, 'tokenizer.json'), 'utf8')));
    const conf = JSON.parse(readFileSync(path.join(model.dir, 'config.json'), 'utf8')) as {
      decoder?: { decoder_start_token_id?: number; eos_token_id?: number; pad_token_id?: number };
      decoder_start_token_id?: number;
    };
    const d = conf.decoder ?? {};
    return new TrocrEngine(ort, model.id, encoder, decoder, tokens, {
      start: conf.decoder_start_token_id ?? d.decoder_start_token_id ?? 2,
      eos: d.eos_token_id ?? 2,
      pad: d.pad_token_id ?? 1,
    });
  }

  /** pixels: 3×384×384 float32 in [-1,1]. Greedy decode. */
  async recognize(pixels: Float32Array, maxTokens = 80): Promise<{ text: string; tokens: number; confidence: number }> {
    const ort = this.ort;
    const enc = await this.encoder.run({ pixel_values: new ort.Tensor('float32', pixels, [1, 3, MODEL_SIZE, MODEL_SIZE]) });
    const hidden = enc.last_hidden_state!;
    const ids: number[] = [this.cfg.start];
    let logProb = 0;
    for (let step = 0; step < maxTokens; step++) {
      const out = await this.decoder.run({
        input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
        encoder_hidden_states: hidden,
      });
      const logits = out.logits!.data as Float32Array;
      const V = out.logits!.dims[2]!;
      const base = (ids.length - 1) * V;
      let best = 0;
      let bestV = -Infinity;
      for (let v = 0; v < V; v++) {
        const x = logits[base + v]!;
        if (x > bestV) {
          bestV = x;
          best = v;
        }
      }
      // log-softmax of the chosen token, for a rough confidence
      let sum = 0;
      for (let v = 0; v < V; v++) sum += Math.exp(logits[base + v]! - bestV);
      logProb += -Math.log(sum);
      if (best === this.cfg.eos) break;
      ids.push(best);
      // Guard against degenerate loops ("the the the the …").
      const n = ids.length;
      if (n > 12 && ids.slice(n - 4).join() === ids.slice(n - 8, n - 4).join() && ids.slice(n - 4).join() === ids.slice(n - 12, n - 8).join()) break;
    }
    const tokens = ids.length - 1;
    return { text: this.tokens.decode(ids.slice(1)), tokens, confidence: Math.exp(logProb / Math.max(1, tokens + 1)) };
  }

  async release(): Promise<void> {
    await Promise.all([this.encoder.release(), this.decoder.release()]);
  }
}
