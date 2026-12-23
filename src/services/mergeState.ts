import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

type RunGit = (args: string[]) => Promise<Buffer>

export interface SideNames {
    ours?: string
    theirs?: string
}

const SHA = /^[0-9a-f]{40,64}$/

/** In worktrees and submodules `.git` is a file pointing at the real dir. */
function resolveGitDir(repoRoot: string): string {
    const dotGit = join(repoRoot, '.git')
    try {
        if (statSync(dotGit).isDirectory()) return dotGit
        const target = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))
        return target ? resolve(repoRoot, target[1].trimEnd()) : dotGit
    } catch {
        return dotGit
    }
}

function rebaseDir(gitDir: string): string | undefined {
    return ['rebase-merge', 'rebase-apply']
        .map((name) => join(gitDir, name))
        .find((dir) => existsSync(dir))
}

export function isRebasing(repoRoot: string): boolean {
    return rebaseDir(resolveGitDir(repoRoot)) !== undefined
}

/** Names the branch or commit behind each side, where Git knows it. */
export async function readSideNames(
    repoRoot: string,
    git: RunGit
): Promise<SideNames> {
    const gitDir = resolveGitDir(repoRoot)
    const rebase = rebaseDir(gitDir)
    if (rebase) {
        return {
            ours: readState(rebase, 'head-name')?.replace(/^refs\/heads\//, ''),
            theirs: await nameCommit(readState(rebase, 'onto'), git),
        }
    }
    const [ours, theirs] = await Promise.all([
        nameHead(git),
        nameIncoming(gitDir, git),
    ])
    return { ours, theirs }
}

function readState(dir: string, file: string): string | undefined {
    try {
        return readFileSync(join(dir, file), 'utf8').trim()
    } catch {
        return undefined
    }
}

async function nameHead(git: RunGit): Promise<string | undefined> {
    const branch = await output(git, ['branch', '--show-current'])
    return branch ?? output(git, ['rev-parse', '--short', 'HEAD'])
}

async function nameIncoming(
    gitDir: string,
    git: RunGit
): Promise<string | undefined> {
    const picked = readState(gitDir, 'CHERRY_PICK_HEAD')
    if (picked) return picked.slice(0, 7)
    const reverted = readState(gitDir, 'REVERT_HEAD')
    if (reverted) return `revert of ${reverted.slice(0, 7)}`
    return nameCommit(readState(gitDir, 'MERGE_HEAD'), git)
}

/** Undefined for octopus merges, where the state file lists several commits. */
async function nameCommit(
    sha: string | undefined,
    git: RunGit
): Promise<string | undefined> {
    if (!sha || !SHA.test(sha)) return undefined
    const branches = await output(git, [
        'for-each-ref',
        `--points-at=${sha}`,
        '--format=%(refname:short)',
        'refs/heads',
        'refs/remotes',
    ])
    return branches?.split('\n')[0] ?? sha.slice(0, 7)
}

async function output(
    git: RunGit,
    args: string[]
): Promise<string | undefined> {
    try {
        return (await git(args)).toString('utf8').trim() || undefined
    } catch {
        return undefined
    }
}
