// OCR worker thread: owns the ONNX sessions so inference never blocks the main process (UI, IPC, sync).
import { installNodeNetGuard } from '../node-net-guard';
installNodeNetGuard();
import { parentPort, workerData } from 'node:worker_threads';
import { TrocrEngine, type ModelInfo } from './engine';

export interface WorkerData {
  model: ModelInfo;
  threads: number;
}
export type WorkerRequest = { type: 'recognize'; id: number; images: Float32Array[] } | { type: 'shutdown' };
export type WorkerResponse =
  | { type: 'result'; id: number; results: { text: string; confidence: number; ms: number }[] }
  | { type: 'error'; id: number; error: string };

const data = workerData as WorkerData;
let engine: Promise<TrocrEngine> | null = null;

parentPort!.on('message', async (m: WorkerRequest) => {
  if (m.type === 'shutdown') {
    // Release native sessions before the thread ends; killing a thread inside onnxruntime crashes the process.
    if (engine) await (await engine).release().catch(() => undefined);
    process.exit(0);
  }
  try {
    engine ??= TrocrEngine.load(data.model, data.threads);
    const e = await engine;
    const results = [];
    for (const img of m.images) {
      const t0 = Date.now();
      const r = await e.recognize(img);
      results.push({ text: r.text, confidence: r.confidence, ms: Date.now() - t0 });
    }
    parentPort!.postMessage({ type: 'result', id: m.id, results } satisfies WorkerResponse);
  } catch (err) {
    parentPort!.postMessage({ type: 'error', id: m.id, error: err instanceof Error ? err.message : String(err) } satisfies WorkerResponse);
  }
});
