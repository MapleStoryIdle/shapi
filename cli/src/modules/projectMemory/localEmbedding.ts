import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { MemoryEmbeddingResultSchema } from '@hapi/protocol/schemas'

// Optional operator-installed llama-cpp-python. The worker has no listening
// socket, shell, workspace path or inherited credentials. EOF stops it too.
const helper = `
import json, sys
from llama_cpp import Llama, LLAMA_POOLING_TYPE_CLS
model = Llama(model_path=sys.argv[1], n_ctx=512, n_batch=512, n_threads=2,
    n_threads_batch=2, n_gpu_layers=0, embedding=True,
    pooling_type=LLAMA_POOLING_TYPE_CLS, verbose=False)
for line in sys.stdin.buffer:
    texts = json.loads(line)
    print(json.dumps(model.embed(texts, normalize=True), allow_nan=False), flush=True)
`

type Worker = { child: ChildProcessWithoutNullStreams; key: string }
let worker: Worker | undefined
let busy = false
let idle: ReturnType<typeof setTimeout> | undefined

function stop(target: Worker) {
    if (target !== worker) return
    clearTimeout(idle)
    worker = undefined
    target.child.kill('SIGKILL')
}

export function closeLocalEmbedding() {
    if (worker) stop(worker)
}

function launch(python: string, path: string, key: string): Worker {
    const child = spawn(python, ['-I', '-u', '-c', helper, path], {
        env: { OMP_NUM_THREADS: '2', OPENBLAS_NUM_THREADS: '1', VECLIB_MAXIMUM_THREADS: '2' },
        windowsHide: true
    })
    const target = { child, key }
    worker = target
    child.stderr.resume()
    child.on('error', () => stop(target))
    child.stdin.on('error', () => stop(target))
    child.once('close', () => stop(target))
    return target
}

function ask(target: Worker, texts: string[]) {
    const { child } = target
    return new Promise<string>((resolve, reject) => {
        let line = ''
        const timer = setTimeout(fail, 1350)
        function cleanup() {
            clearTimeout(timer)
            child.stdout.off('data', read)
            child.off('close', fail)
        }
        function fail() {
            cleanup()
            stop(target)
            reject(Error('Local embedding unavailable'))
        }
        function read(chunk: Buffer) {
            line += chunk.toString('ascii')
            if (line.length > 1024 * 1024) return fail()
            if (!line.endsWith('\n')) return
            cleanup()
            resolve(line)
        }
        child.once('close', fail)
        child.stdout.on('data', read)
        child.stdin.write(JSON.stringify(texts) + '\n')
    })
}

export async function localEmbedding(texts: string[], env: NodeJS.ProcessEnv) {
    const python = env.SHAPI_MEMORY_LOCAL_PYTHON
    const path = env.SHAPI_MEMORY_LOCAL_GGUF
    if (busy || !python || !path || !isAbsolute(python) || !isAbsolute(path) || !path.endsWith('.gguf')) return null
    busy = true
    try {
        const file = await stat(path)
        if (!file.isFile()) return null
        const key = createHash('sha256').update(JSON.stringify(['cls-v1', python, path, file.size, file.mtimeMs])).digest('hex')
        if (worker && key !== worker.key) stop(worker)
        clearTimeout(idle)
        const target = worker ?? launch(python, path, key)
        const line = await ask(target, texts)
        const result = MemoryEmbeddingResultSchema.parse({ provider: 'gguf', model: key, vectors: JSON.parse(line) })
        if (result.vectors.length !== texts.length) throw Error('Invalid local embedding')
        const seconds = Math.min(300, Math.max(1, Number(env.SHAPI_MEMORY_IDLE_SECONDS) || 60))
        idle = setTimeout(() => stop(target), seconds * 1000)
        idle.unref()
        return result
    } catch {
        if (worker) stop(worker)
        return null
    } finally {
        busy = false
    }
}
