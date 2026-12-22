import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import type { GitWorktree } from '@hapi/protocol/schemas'
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type WorktreeInfo = {
  basePath: string;
  worktreePath: string;
  branch: string;
  name: string;
  createdAt: number;
};

type WorktreeResult =
  | { ok: true; info: WorktreeInfo }
  | { ok: false; error: string };

export type RemoveWorktreeResult =
  | { ok: true }
  | { ok: false; error: string };

const MAX_ATTEMPTS = 5;

export async function runWorktreeGit(args: string[], cwd: string, timeout = 5_000): Promise<{ stdout: string; stderr: string }> {
  try {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    const result = await execFileAsync('git', args, { cwd, env, timeout });
    return {
      stdout: result.stdout ? result.stdout.toString() : '',
      stderr: result.stderr ? result.stderr.toString() : ''
    };
  } catch (error) {
    const execError = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
    if (execError.killed || execError.code === 'ETIMEDOUT') throw new Error('Git worktree command timed out');
    throw new Error(execError.stderr?.toString().trim() || execError.message || 'Git command failed');
  }
}

async function resolveRepoRoot(basePath: string): Promise<string> {
  const result = await runWorktreeGit(['rev-parse', '--show-toplevel'], basePath);
  const root = result.stdout.replace(/\r?\n$/, '');
  if (!root) {
    throw new Error('Unable to resolve Git repository root.');
  }
  return root;
}

function toSlug(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned;
}

function formatDatePrefix(date: Date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}${day}`;
}

function normalizeNameHint(nameHint?: string): string | null {
  if (!nameHint) {
    return null;
  }
  const trimmed = nameHint.trim();
  if (!trimmed) {
    return null;
  }
  const slug = toSlug(trimmed);
  return slug ? slug : null;
}

function makeDefaultBaseName(): string {
  const suffix = randomBytes(2).toString('hex');
  return `${formatDatePrefix()}-${suffix}`;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function branchExists(repoRoot: string, branch: string): Promise<boolean> {
  try {
    await runWorktreeGit(['show-ref', '--verify', `refs/heads/${branch}`], repoRoot);
    return true;
  } catch {
    return false;
  }
}

// NUL-delimited fields keep spaces, quotes and newlines in checkout paths intact.
function parseWorktrees(output: string, root: string): GitWorktree[] {
    return output.split('\0\0').filter(Boolean).map((record, index) => {
        const fields = record.split('\0')
        const path = fields[0]?.slice('worktree '.length)
        if (!fields[0]?.startsWith('worktree ') || !path || !isAbsolute(path)) {
            throw new Error('Invalid worktree path')
        }
        return {
            path,
            branch: fields.find(field => field.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? null,
            head: fields.find(field => field.startsWith('HEAD '))?.slice(5) ?? null,
            primary: index === 0,
            current: relative(path, root) === '',
            bare: fields.includes('bare'),
            locked: fields.some(field => field === 'locked' || field.startsWith('locked ')),
            prunable: fields.some(field => field === 'prunable' || field.startsWith('prunable ')),
            inUse: false,
            status: 'unavailable'
        }
    })
}

export async function readWorktrees(cwd: string): Promise<GitWorktree[]> {
    const [root, result] = await Promise.all([
        resolveRepoRoot(cwd),
        runWorktreeGit(['worktree', 'list', '--porcelain', '-z'], cwd)
    ])
    const trees = parseWorktrees(result.stdout, root)
    if (!trees.some(tree => tree.current)) throw new Error('Current checkout is missing from Git worktrees')
    return trees
}

export async function createWorktree(options: {
    basePath: string
    nameHint?: string
    /** The manager uses the exact branch name; quick spawn keeps its generated hapi-* name. */
    branch?: string
}): Promise<WorktreeResult> {
    try {
        const trees = await readWorktrees(options.basePath)
        // Start from the selected checkout's HEAD, but group all checkouts beside the primary.
        const primary = trees[0].path
        const checkout = trees.find(tree => tree.current)!.path
        if (options.branch) {
            await runWorktreeGit(['check-ref-format', '--branch', options.branch], checkout)
            if (await branchExists(checkout, options.branch)) {
                return { ok: false, error: `Branch already exists: ${options.branch}` }
            }
        }
        const parent = join(dirname(primary), `${basename(primary)}-worktrees`)
        await mkdir(parent, { recursive: true })
        const slug = options.branch?.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 64)
        const baseName = slug || normalizeNameHint(options.nameHint) || makeDefaultBaseName()
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            const name = attempt === 0 ? baseName : `${baseName}-${randomBytes(2).toString('hex')}`
            const branch = options.branch ?? `hapi-${name}`
            const worktreePath = join(parent, name)
            if (await pathExists(worktreePath)) continue
            if (!options.branch && await branchExists(checkout, branch)) continue

            await runWorktreeGit(['worktree', 'add', '-b', branch, worktreePath, 'HEAD'], checkout, 25_000)
            return {
                ok: true,
                info: { basePath: primary, worktreePath, branch, name, createdAt: Date.now() }
            }
        }
        return { ok: false, error: 'Failed to find an available worktree path.' }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, error: `Failed to create worktree: ${message}` }
    }
}

export async function removeWorktree(options: {
  repoRoot: string;
  worktreePath: string;
  force?: boolean;
}): Promise<RemoveWorktreeResult> {
  try {
    await runWorktreeGit(['worktree', 'remove', ...(options.force ? ['--force'] : []), '--', options.worktreePath], options.repoRoot, 15_000);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message };
  }
}
