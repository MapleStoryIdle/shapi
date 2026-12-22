// One opt-in local CPU worker. No URLs, shell, inherited credentials, model
// downloads, remote code loaders or prompt logs. Run only trusted ONNX files.
import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { createInterface } from 'node:readline'
import { memoryRules } from '@hapi/protocol/schemas'
import { z } from 'zod'

import type { ReplayModels } from './memoryReplay'
export type { ReplayModels } from './memoryReplay'

const worker = `
import json, sys
from pathlib import Path
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

def load(folder: str) -> tuple:
    path = Path(folder)
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1
    session = ort.InferenceSession(str(path/'model.onnx'), opts, providers=['CPUExecutionProvider'])
    tok = Tokenizer.from_file(str(path/'tokenizer.json'))
    tok.enable_truncation(max_length=512)
    tok.enable_padding(pad_id=tok.token_to_id('[PAD]') or tok.token_to_id('<pad>') or 0)
    return session, tok

encoder = load(sys.argv[1]) if sys.argv[1] else None
reranker = load(sys.argv[2])
for line in sys.stdin.buffer:
    query, texts = json.loads(line)
    session, tok = encoder if query is None else reranker
    rows = tok.encode_batch(texts if query is None else [(query, t) for t in texts])
    fields = {'input_ids':'ids', 'attention_mask':'attention_mask', 'token_type_ids':'type_ids'}
    inputs = {i.name: np.array([getattr(r, fields[i.name]) for r in rows], dtype=np.int64) for i in session.get_inputs()}
    result = session.run([session.get_outputs()[0].name], inputs)[0]
    if not np.isfinite(result).all() or len(result) != len(texts):
        raise ValueError()
    if query is None:
        if result.ndim == 3:
            result = result[:,0,:]
        result = result / np.linalg.norm(result, axis=1, keepdims=True)
    else:
        result = 1 / (1 + np.exp(-np.clip(result.astype(np.float64).reshape(len(rows)), -60, 60)))
    print(json.dumps(result.tolist(), allow_nan=False), flush=True)
`
const vectors = z.array(z.array(z.number().finite()).min(8).max(2048)).min(1).max(12)
export const rerankScores = z.array(z.number().finite().min(0).max(1)).min(1).max(memoryRules.rerankDepth)

export function localModels(python: string, encoder: string | ReplayModels['embed'], reranker: string) {
    if (!isAbsolute(python) || !isAbsolute(reranker) || (typeof encoder === 'string' && !isAbsolute(encoder))) throw Error('Absolute model paths required')
    const child = spawn(python, ['-I', '-u', '-c', worker, typeof encoder === 'string' ? encoder : '', reranker], {
        env: { OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '2', TOKENIZERS_PARALLELISM: 'false' },
        stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
    })
    const lines = createInterface({ input: child.stdout })
    const it = lines[Symbol.asyncIterator]()
    function close() {
        lines.close()
        child.kill()
    }
    child.once('error', close)
    child.stdin.once('error', close)
    let busy = false
    async function request(query: string | null, texts: string[], timeout: number): Promise<unknown> {
        if (busy) throw Error('Model still busy')
        busy = true
        const timer = setTimeout(close, timeout)
        try {
            child.stdin.write(JSON.stringify([query, texts]) + '\n')
            const line = await it.next()
            if (line.done || line.value.length > 1024 * 1024) throw Error('Invalid result')
            return JSON.parse(line.value)
        } finally { clearTimeout(timer); busy = false }
    }
    const models: ReplayModels = {
        async embed(texts) {
            return vectors.parse(typeof encoder === 'string' ? await request(null, texts, 10000) : await encoder(texts))
        },
        async rerank(query, documents) { return rerankScores.parse(await request(query, documents, 10000)) }
    }
    return { ...models, close, async warmup() {
        rerankScores.parse(await request('warmup', ['warmup'], 60000))
        await models.embed(['warmup'])
    } }
}
