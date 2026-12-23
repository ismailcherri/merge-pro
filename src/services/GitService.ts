import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import * as vscode from 'vscode'
import type { ConflictFile, ConflictTexts, IndexEntry } from '../types'
import { decodeBlob, UnsupportedFileError } from '../utils/textFile'

const execFileAsync = promisify(execFile)

const MAX_LIST_BYTES = 64 * 1024 * 1024
const MAX_FILE_BYTES = 20 * 1024 * 1024

// Type stubs for the vscode.git extension API (not exported publicly)
interface GitExtensionAPI {
    getAPI(version: 1): GitAPI
}
interface GitAPI {
    git?: { path: string }
    repositories: Repository[]
    onDidOpenRepository: vscode.Event<Repository>
    onDidCloseRepository: vscode.Event<Repository>
}
interface Repository {
    rootUri: vscode.Uri
    state: RepositoryState
}
interface RepositoryState {
    mergeChanges: unknown[]
    onDidChange: vscode.Event<void>
}

export class GitService implements vscode.Disposable {
    private readonly _onDidMergeStateChange = new vscode.EventEmitter<void>()
    readonly onDidMergeStateChange = this._onDidMergeStateChange.event

    private gitAPI: GitAPI | undefined
    private readonly repoDisposables = new Map<string, vscode.Disposable>()
    private initing = false
    private readonly disposables: vscode.Disposable[] = []

    constructor() {
        this.disposables.push(
            this._onDidMergeStateChange,
            // Re-try if git extension activates later
            vscode.extensions.onDidChange(() => {
                if (!this.gitAPI) this.init()
            })
        )
        this.init()
    }

    private init(): void {
        if (this.initing) return
        this.initing = true

        const ext =
            vscode.extensions.getExtension<GitExtensionAPI>('vscode.git')
        if (!ext) {
            vscode.window.showWarningMessage(
                'MergePro: Git extension not found.'
            )
            this.initing = false
            return
        }
        const activate: Promise<GitExtensionAPI> = ext.isActive
            ? Promise.resolve(ext.exports)
            : Promise.resolve(ext.activate())

        activate
            .then((exports) => {
                this.gitAPI = exports.getAPI(1)
                this.initing = false
                this.watchRepositories()
            })
            .catch((err) => {
                this.initing = false
                vscode.window.showWarningMessage(
                    `MergePro: Failed to activate Git extension. ${err}`
                )
            })
    }

    private watchRepositories(): void {
        if (!this.gitAPI) return

        for (const repo of this.gitAPI.repositories) {
            this.watchRepo(repo)
        }

        this.disposables.push(
            this.gitAPI.onDidOpenRepository((repo) => this.watchRepo(repo)),
            this.gitAPI.onDidCloseRepository((repo) => {
                const key = repo.rootUri.toString()
                this.repoDisposables.get(key)?.dispose()
                this.repoDisposables.delete(key)
                this._onDidMergeStateChange.fire()
            })
        )
    }

    private watchRepo(repo: Repository): void {
        const key = repo.rootUri.toString()
        this.repoDisposables.get(key)?.dispose()
        this.repoDisposables.set(
            key,
            repo.state.onDidChange(() => this._onDidMergeStateChange.fire())
        )
        // Fire immediately to populate initial state
        this._onDidMergeStateChange.fire()
    }

    /** Lists the unmerged paths of every open repository. */
    async listConflicts(): Promise<ConflictFile[]> {
        const repos = (this.gitAPI?.repositories ?? []).filter(
            (r) => r.state.mergeChanges.length > 0
        )
        const lists = await Promise.all(repos.map((r) => this.listRepo(r)))
        return lists.flat()
    }

    private async listRepo(repo: Repository): Promise<ConflictFile[]> {
        const repoRoot = repo.rootUri.fsPath
        const out = await this.run(
            repoRoot,
            ['ls-files', '--unmerged', '-z'],
            MAX_LIST_BYTES
        )
        const rebasing = isRebasing(repoRoot)
        const files = new Map<string, ConflictFile>()
        for (const record of out.toString('utf8').split('\0')) {
            const parsed = /^(\d+) ([0-9a-f]+) ([123])\t([^]+)$/.exec(record)
            if (!parsed) continue
            const [, mode, oid, stage, path] = parsed
            let file = files.get(path)
            if (!file) {
                const uri = vscode.Uri.file(join(repoRoot, path))
                file = {
                    uri,
                    fileName: vscode.workspace.asRelativePath(uri),
                    repoRoot,
                }
                files.set(path, file)
            }
            file[sideForStage(stage, rebasing)] = { mode, oid }
        }
        return [...files.values()]
    }

    /** Reads the three versions of a conflicted text file from the index. */
    async readTexts(file: ConflictFile): Promise<ConflictTexts> {
        const [ours, base, theirs] = await Promise.all([
            this.readBlob(file.repoRoot, file.ours),
            this.readBlob(file.repoRoot, file.base),
            this.readBlob(file.repoRoot, file.theirs),
        ])
        return {
            ours: ours.text,
            base: base.text,
            theirs: theirs.text,
            hasBom: ours.hasBom,
            usesCrlf: ours.usesCrlf,
        }
    }

    private async readBlob(repoRoot: string, entry: IndexEntry | undefined) {
        if (!entry) return decodeBlob(Buffer.alloc(0))
        try {
            return decodeBlob(
                await this.run(
                    repoRoot,
                    ['cat-file', 'blob', entry.oid],
                    MAX_FILE_BYTES
                )
            )
        } catch (err) {
            if (
                (err as NodeJS.ErrnoException).code ===
                'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            ) {
                throw new UnsupportedFileError('it is larger than 20 MB')
            }
            throw err
        }
    }

    /**
     * Stage `uri` with `git add`, which clears the file's conflicted index
     * entry so it leaves the Source Control panel's "Merge Changes" section.
     */
    async stageFile(uri: vscode.Uri): Promise<void> {
        await this.runOnFile(uri, ['add'])
    }

    /** Resolves a modify/delete conflict by deleting the file. */
    async removeFile(uri: vscode.Uri): Promise<void> {
        await this.runOnFile(uri, ['rm', '--quiet'])
    }

    private async runOnFile(uri: vscode.Uri, command: string[]): Promise<void> {
        const repo = this.repoFor(uri) ?? this.gitAPI?.repositories[0]
        if (!repo) return
        const fsPath = toAbsoluteFsPath(uri)
        if (!fsPath) {
            throw new Error(
                `Could not resolve filesystem path from URI (scheme=${uri.scheme || '<none>'}, path=${uri.path}, fsPath=${uri.fsPath})`
            )
        }
        // Without --literal-pathspecs, a name such as `*.ts` or `[id].ts` is a
        // glob and would also match other files.
        await this.run(repo.rootUri.fsPath, [
            '--literal-pathspecs',
            ...command,
            '--',
            fsPath,
        ])
    }

    private async run(
        cwd: string,
        args: string[],
        maxBuffer = 1024 * 1024
    ): Promise<Buffer> {
        // Prefer the absolute path the Git extension resolved: on Windows a
        // bare `git` is looked up in cwd (the repository) before PATH.
        const { stdout } = await execFileAsync(
            this.gitAPI?.git?.path ?? 'git',
            args,
            { cwd, encoding: 'buffer', maxBuffer }
        )
        return stdout
    }

    private repoFor(uri: vscode.Uri): Repository | undefined {
        return this.gitAPI?.repositories
            .filter((r) => isInside(r.rootUri.fsPath, uri.fsPath))
            .sort((a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length)
            .at(0)
    }

    dispose(): void {
        this.repoDisposables.forEach((d) => {
            d.dispose()
        })
        this.repoDisposables.clear()
        this.disposables.forEach((d) => {
            d.dispose()
        })
    }
}

/**
 * During a rebase git swaps stages 2 and 3: HEAD is the upstream commit and
 * the user's own commits are being replayed onto it. Swap them back so "ours"
 * is the user's work, as in IntelliJ.
 */
function sideForStage(
    stage: string,
    rebasing: boolean
): 'base' | 'ours' | 'theirs' {
    if (stage === '1') return 'base'
    return (stage === '2') === rebasing ? 'theirs' : 'ours'
}

function isRebasing(repoRoot: string): boolean {
    const gitDir = resolveGitDir(repoRoot)
    return (
        existsSync(join(gitDir, 'rebase-merge')) ||
        existsSync(join(gitDir, 'rebase-apply'))
    )
}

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

function isInside(root: string, path: string): boolean {
    const rel = relative(root, path)
    return !isAbsolute(rel) && rel !== '..' && !/^\.\.[\\/]/.test(rel)
}

function toAbsoluteFsPath(uri: vscode.Uri): string | undefined {
    for (const c of [uri.fsPath, uri.path]) {
        if (!c) continue
        // Some Uri shapes keep a literal "file:" prefix in fsPath.
        const stripped = c.replace(/^file:(\/\/)?/, '')
        if (isAbsolute(stripped)) return stripped
    }
    return undefined
}
