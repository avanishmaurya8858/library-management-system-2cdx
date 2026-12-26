import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const revision = '311454e83bc784267fd7eef5940ee854144abbec';
export const directory = resolve('.local/answers', revision);
const artifacts = {
  'config.json': 'a405fa336368f00e595e3a3f8f445e0318996f6d277008df11a577425a58e28d',
  'tokenizer_config.json': '8463612fde6595bf924e405f08192e1c58887e71332db2b9b287052dd3e180e1',
  'tokenizer.json': 'd7af4599a1914d04aaf44839418757f40ccca4c78033edeba369484978378335',
  'generation_config.json': '6a6163360ca1826ba86f43d38af8d46d960b14a43090b619a5604e0b0bbf896c',
  'onnx/encoder_model_quantized.onnx': '968ce399b8dcdfd4c36833db51e9f78f327f7272ee9e2777fc2b3c8693208e90',
  'onnx/decoder_model_merged_quantized.onnx': '73e2e942503221d7844715a8d824f68d8a2e878483f1c923849c177f0c441df1',
};

export async function prepareAnswers(download = false) {
  for (const [file, hash] of Object.entries(artifacts)) {
    const path = join(directory, file);
    const valid = (data: Buffer) => createHash('sha256').update(data).digest('hex') === hash;
    const cached = await readFile(path).catch(() => undefined);
    if (cached && valid(cached)) continue;
    if (!download) throw new Error('Run npm run ask:prepare first');
    const response = await fetch('https://huggingface.co/Xenova/flan-t5-small/resolve/' + revision + '/' + file,
      { signal: AbortSignal.timeout(300000) });
    if (!response.ok) throw new Error('Could not download model');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!valid(bytes)) throw new Error('Invalid model artifact');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
}

if (require.main === module) void prepareAnswers(true).then(() => {
  console.log('FLAN-T5-small verified for local inference.');
}).catch(() => {
  console.error('Answer model setup failed. Check connectivity and retry npm run ask:prepare.');
  process.exitCode = 1;
});
