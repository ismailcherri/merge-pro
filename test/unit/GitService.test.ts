import { execFileSync } from 'node:child_process'
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    repositories: [] as Array<{ rootUri: { fsPath: string } }>,
}))

vi.mock('vscode', () => {
    const subscribe = () => ({ dispose: () => {} })
    const api = {
        git: { path: 'git' },
        repositories: mocks.repositories,
        onDidOpenRepository: subscribe,
        onDidCloseRepository: subscribe,
    }
    return {
        EventEmitter: class {
            event = subscribe
            fire = () => {}
            dispose = () => {}
        },
        window: { showWarningMessage: vi.fn() },
        workspace: {
            asRelativePath: (uri: { fsPath: string }) => uri.fsPath,
        },
        Uri: {
            file: (p: string) => ({
                fsPath: p,
                path: p,
                scheme: 'file',
                toString: () => `file://${p}`,
            }),
        },
        extensions: {
            getExtension: () => ({
                isActive: true,
                exports: { getAPI: () => api },
            }),
            onDidChange: subscribe,
        },
    }
})

import * as vscode from 'vscode'
import { GitService } from '../../src/services/GitService'

let tmp: string

function git(cwd: string, ...args: string[]): string {
    try {
        return execFileSync(
            'git',
            ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
            { cwd, encoding: 'utf8', stdio: 'pipe' }
        )
    } catch (err) {
        return String((err as { stdout?: string }).stdout)
    }
}

function commit(dir: string, name: string, content: string): void {
    writeFileSync(join(dir, name), content)
    git(dir, 'add', '-A')
    git(dir, 'commit', '-m', 'c')
}

/** `main` says MAIN and `feature` says FEATURE; `feature` is checked out. */
function makeRepo(dir: string, name = 'a.ts'): string {
    mkdirSync(dir, { recursive: true })
    git(dir, 'init', '-b', 'main')
    commit(dir, name, 'base\n')
    git(dir, 'checkout', '-b', 'feature')
    commit(dir, name, 'FEATURE\n')
    git(dir, 'checkout', 'main')
    commit(dir, name, 'MAIN\n')
    git(dir, 'checkout', 'feature')
    return dir
}

async function makeService(...roots: string[]): Promise<GitService> {
    mocks.repositories.length = 0
    for (const fsPath of roots) {
        mocks.repositories.push({
            rootUri: { fsPath, toString: () => fsPath },
            state: {
                mergeChanges: [{}],
                onDidChange: () => ({ dispose: () => {} }),
            },
        } as never)
    }
    const service = new GitService()
    await Promise.resolve()
    return service
}

const status = (dir: string) => git(dir, 'status', '--short').trim()

beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'merge-pro-')))
})
afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
})

describe('GitService.listConflicts', () => {
    it('reads all three versions during a merge', async () => {
        const repo = makeRepo(join(tmp, 'repo'))
        git(repo, 'merge', 'main')
        const service = await makeService(repo)

        const [file] = await service.listConflicts()
        expect(file.uri.fsPath).toBe(join(repo, 'a.ts'))
        expect(file.sideNames).toEqual({ ours: 'feature', theirs: 'main' })
        expect(await service.readTexts(file)).toMatchObject({
            ours: 'FEATURE\n',
            base: 'base\n',
            theirs: 'MAIN\n',
        })
    })

    it('keeps the user on the "ours" side during a rebase', async () => {
        const repo = makeRepo(join(tmp, 'repo'))
        git(repo, 'rebase', 'main')
        const service = await makeService(repo)

        const [file] = await service.listConflicts()
        expect((await service.readTexts(file)).ours).toBe('FEATURE\n')
        expect(file.sideNames).toEqual({ ours: 'feature', theirs: 'main' })
    })

    it('names the commit for a cherry-pick', async () => {
        const repo = makeRepo(join(tmp, 'repo'))
        const sha = git(repo, 'rev-parse', 'main').slice(0, 7)
        git(repo, 'cherry-pick', 'main')
        const service = await makeService(repo)

        const [file] = await service.listConflicts()
        expect(file.sideNames).toEqual({ ours: 'feature', theirs: sha })
    })

    it('detects a rebase inside a linked worktree', async () => {
        const repo = makeRepo(join(tmp, 'repo'))
        git(repo, 'checkout', 'main')
        const worktree = join(tmp, 'worktree')
        git(repo, 'worktree', 'add', worktree, 'feature')
        git(worktree, 'rebase', 'main')
        const service = await makeService(worktree)

        const [file] = await service.listConflicts()
        expect((await service.readTexts(file)).ours).toBe('FEATURE\n')
    })

    it('lists conflicts from every open repository', async () => {
        const a = makeRepo(join(tmp, 'a'))
        const b = makeRepo(join(tmp, 'b'), 'odd name [id].ts')
        git(a, 'merge', 'main')
        git(b, 'merge', 'main')
        const service = await makeService(a, b)

        const files = await service.listConflicts()
        expect(files.map((f) => f.uri.fsPath)).toEqual([
            join(a, 'a.ts'),
            join(b, 'odd name [id].ts'),
        ])
    })

    it('rejects binary files', async () => {
        const repo = makeRepo(join(tmp, 'repo'))
        commit(repo, 'a.ts', 'bin\0ary')
        git(repo, 'merge', 'main')
        const service = await makeService(repo)

        const [file] = await service.listConflicts()
        await expect(service.readTexts(file)).rejects.toThrow('it is binary')
    })
})

describe('GitService.stageFile', () => {
    it('stages only the exact path, even when the name is a glob', async () => {
        const repo = makeRepo(join(tmp, 'repo'))
        writeFileSync(join(repo, '*.ts'), 'x')
        writeFileSync(join(repo, 'other.ts'), 'x')
        const service = await makeService(repo)

        await service.stageFile(vscode.Uri.file(join(repo, '*.ts')))
        expect(status(repo).split('\n').sort()).toEqual([
            '?? other.ts',
            'A  *.ts',
        ])
    })

    it('picks the right repository when one path is a prefix of another', async () => {
        const app = makeRepo(join(tmp, 'app'))
        const app2 = makeRepo(join(tmp, 'app-2'))
        writeFileSync(join(app2, 'new.ts'), 'x')
        const service = await makeService(app, app2)

        await service.stageFile(vscode.Uri.file(join(app2, 'new.ts')))
        expect(status(app2)).toBe('A  new.ts')
    })

    it('picks the innermost repository when they are nested', async () => {
        const outer = makeRepo(join(tmp, 'outer'))
        const inner = makeRepo(join(outer, 'inner'))
        writeFileSync(join(inner, 'new.ts'), 'x')
        const service = await makeService(outer, inner)

        await service.stageFile(vscode.Uri.file(join(inner, 'new.ts')))
        expect(status(inner)).toBe('A  new.ts')
    })

    it('normalizes a malformed URI whose fsPath leaks the file: scheme', async () => {
        const repo = makeRepo(join(tmp, 'repo'))
        writeFileSync(join(repo, 'new.ts'), 'x')
        const service = await makeService(repo)

        const leaked = `file:${join(repo, 'new.ts')}`
        await service.stageFile({
            fsPath: leaked,
            path: leaked,
            scheme: '',
        } as never)
        expect(status(repo)).toBe('A  new.ts')
    })

    it('is a no-op when there are no repositories', async () => {
        const service = await makeService()
        await expect(
            service.stageFile(vscode.Uri.file('/repo/a.ts'))
        ).resolves.toBeUndefined()
    })
})

describe('GitService.removeFile', () => {
    it('resolves a modify/delete conflict by deleting the file', async () => {
        const repo = makeRepo(join(tmp, 'repo'))
        git(repo, 'checkout', 'main')
        git(repo, 'rm', 'a.ts')
        git(repo, 'commit', '-m', 'rm')
        git(repo, 'checkout', 'feature')
        git(repo, 'merge', 'main')
        expect(status(repo)).toBe('UD a.ts')
        const service = await makeService(repo)

        await service.removeFile(vscode.Uri.file(join(repo, 'a.ts')))
        expect(status(repo)).toBe('D  a.ts')
        expect(existsSync(join(repo, 'a.ts'))).toBe(false)
    })
})
