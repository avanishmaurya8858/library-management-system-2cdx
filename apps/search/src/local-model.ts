import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const revision = '751bff37182d3f1213fa05d7196b954e230abad9';
const directory = resolve('.local/embeddings', revision);
export const modelVersion = 'all-MiniLM-L6-v2-q8-mean-v1-' + revision;

// Only the opt-in evaluation command may download artifacts. No catalog or query
// text enters these requests. Check the files before opening the local model.
const artifacts = {
  'config.json': '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7',
  'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
  'tokenizer.json': 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
  'onnx/model_quantized.onnx': 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
};

export async function prepareLocalModel(download = false) {
  for (const [file, expected] of Object.entries(artifacts)) {
    const path = join(directory, file);
    const valid = (data: Buffer) => createHash('sha256').update(data).digest('hex') === expected;
    const cached = await readFile(path).catch(() => undefined);
    if (cached && valid(cached)) continue;
    if (!download) throw new Error('Run npm run search:evaluate -- --local to prepare MiniLM');
    const response = await fetch('https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/' + revision + '/' + file,
      { signal: AbortSignal.timeout(90000) });
    if (!response.ok) throw new Error('Model download failed');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!valid(bytes)) throw new Error('Unexpected model artifact');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
}

async function load() {
  await prepareLocalModel();
  const { pipeline, env } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  return pipeline('feature-extraction', directory, {
    device: 'cpu', dtype: 'q8', local_files_only: true, session_options: { intraOpNumThreads: 2 },
  });
}

export class LocalMiniLM {
  readonly version = modelVersion;
  readonly dimensions = 384;
  private pipeline?: ReturnType<typeof load>;

  async embed(text: string) {
    this.pipeline ??= load().catch(error => {
      this.pipeline = undefined;
      throw error;
    });
    const model = await this.pipeline;
    const output = await model(text, { pooling: 'mean', normalize: true });
    return Array.from(output.data, Number);
  }

  async close() {
    const model = await this.pipeline?.catch(() => undefined);
    await model?.dispose();
  }
}
