import { describe, expect, it, vi } from 'vitest'

// Mock vscode before importing anything that uses it
vi.mock('vscode', () => ({
    EventEmitter: class {
        _cb: unknown
        event = (cb: unknown) => {
            this._cb = cb
        }
        fire = (v: unknown) => {
            if (this._cb) (this._cb as (v: unknown) => void)(v)
        }
        dispose = vi.fn()
    },
    workspace: {
        fs: { readFile: vi.fn().mockResolvedValue(new Uint8Array()) },
        asRelativePath: (uri: { fsPath: string }) => uri.fsPath,
        onDidChangeTextDocument: vi.fn(() => ({ dispose: vi.fn() })),
    },
    Uri: { file: (p: string) => ({ fsPath: p, toString: () => p }) },
}))

import { MergeSessionManager } from '../../src/services/MergeSessionManager'
import { UnsupportedFileError } from '../../src/utils/textFile'

type Entry = { mode: string; oid: string } | undefined

function makeGitService(changes: Array<{ fsPath: string }> = []) {
    const emitter = { fire: vi.fn(), event: vi.fn(), dispose: vi.fn() }
    const getFileContents = vi.fn().mockResolvedValue('')
    const entry = (oid: string): Entry => ({ mode: '100644', oid })
    const conflicts = changes.map((c) => ({
        uri: { fsPath: c.fsPath, toString: () => c.fsPath },
        fileName: c.fsPath,
        repoRoot: '/repo',
        base: entry('b1'),
        ours: entry('o1'),
        theirs: entry('t1'),
    }))
    return {
        onDidMergeStateChange: emitter.event,
        conflicts,
        listConflicts: vi.fn(async () => conflicts.map((c) => ({ ...c }))),
        /** Queue texts in ours, base, theirs order. */
        getFileContents,
        readTexts: vi.fn(async () => {
            const [ours, base, theirs] = await Promise.all([
                getFileContents(),
                getFileContents(),
                getFileContents(),
            ])
            return { ours, base, theirs, hasBom: false, usesCrlf: false }
        }),
        _emitter: emitter,
    }
}

describe('MergeSessionManager', () => {
    it('starts with an empty session', () => {
        const git = makeGitService()
        const mgr = new MergeSessionManager(git as never)
        expect(mgr.getSessionState().files).toHaveLength(0)
    })

    it('emits onDidSessionUpdate when refreshAll is called', async () => {
        const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
        const mgr = new MergeSessionManager(git as never)
        const spy = vi.fn()
        mgr.onDidSessionUpdate(spy)

        await mgr.refreshAll()

        expect(spy).toHaveBeenCalled()
    })

    it('tracks totalChunks per file after refresh', async () => {
        const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
        // getFileContents: stage 2 (ours), stage 1 (base), stage 3 (theirs)
        git.getFileContents
            .mockResolvedValueOnce('a\nb\nc') // ours (stage 2)
            .mockResolvedValueOnce('a\nb\nc') // base (stage 1)
            .mockResolvedValueOnce('a\nX\nc') // theirs (stage 3) — 1 non-conflicting chunk

        const mgr = new MergeSessionManager(git as never)
        await mgr.refreshAll()

        const state = mgr.getSessionState()
        expect(state.files).toHaveLength(1)
        expect(state.files[0].totalChunks).toBe(1)
        expect(state.files[0].resolvedChunks).toBe(0)
    })

    it('setChunkDecision marks a chunk as resolved once both sides decided', async () => {
        const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
        git.getFileContents
            .mockResolvedValueOnce('a\nb\nc')
            .mockResolvedValueOnce('a\nb\nc')
            .mockResolvedValueOnce('a\nX\nc')

        const mgr = new MergeSessionManager(git as never)
        await mgr.refreshAll()

        const uri = {
            fsPath: '/repo/foo.ts',
            toString: () => '/repo/foo.ts',
        } as never
        mgr.setChunkDecision(uri, 0, 'ours', 'accept')
        // One side decided is not yet resolved.
        expect(mgr.getSessionState().files[0].resolvedChunks).toBe(0)
        mgr.setChunkDecision(uri, 0, 'theirs', 'discard')
        expect(mgr.getSessionState().files[0].resolvedChunks).toBe(1)
    })

    it('nextFile follows the listed order and wraps around', async () => {
        const git = makeGitService([
            { fsPath: '/repo/c' },
            { fsPath: '/repo/a' },
            { fsPath: '/repo/b' },
        ])
        const mgr = new MergeSessionManager(git as never)
        await mgr.refreshAll()
        const next = (p: string) =>
            mgr.nextFile({ fsPath: p, toString: () => p } as never)?.fileName
        expect(['/repo/a', '/repo/b', '/repo/c'].map(next)).toEqual([
            '/repo/b',
            '/repo/c',
            '/repo/a',
        ])
        // Already resolved and gone from the list.
        expect(next('/repo/bb')).toBe('/repo/c')
    })

    it('runs once more when a refresh arrives during a refresh', async () => {
        const git = makeGitService()
        const mgr = new MergeSessionManager(git as never)
        await Promise.all([
            mgr.refreshAll(),
            mgr.refreshAll(),
            mgr.refreshAll(),
        ])
        expect(git.listConflicts).toHaveBeenCalledTimes(2)
    })

    it.each([
        [{ theirs: undefined }, 'deleted', /Theirs deleted/],
        [{ ours: undefined }, 'deleted', /Ours deleted/],
        [{ ours: undefined, theirs: undefined }, 'deleted', /Both sides/],
        [{ base: undefined, theirs: undefined }, 'deleted', /Only Ours/],
        [
            { ours: { mode: '120000', oid: 'x' } },
            'unsupported',
            /symbolic link/,
        ],
        [{ base: { mode: '160000', oid: 'x' } }, 'unsupported', /submodule/],
    ])(
        'lists %j as a problem instead of opening it as text',
        async (stages, kind, message) => {
            const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
            Object.assign(git.conflicts[0], stages)
            const mgr = new MergeSessionManager(git as never)
            await mgr.refreshAll()

            const [file] = mgr.getSessionState().files
            expect(file.problem?.kind).toBe(kind)
            expect(file.problem?.message).toMatch(message)
            expect(git.readTexts).not.toHaveBeenCalled()
        }
    )

    it('keeps a file that cannot be read in the list, with the reason', async () => {
        const git = makeGitService([{ fsPath: '/repo/foo.bin' }])
        git.readTexts.mockRejectedValueOnce(
            new UnsupportedFileError('it is binary')
        )
        const mgr = new MergeSessionManager(git as never)
        await mgr.refreshAll()
        expect(mgr.getSessionState().files[0].problem).toEqual({
            kind: 'unsupported',
            message: 'it is binary',
        })
    })

    describe('undo / redo', () => {
        const uri = {
            fsPath: '/repo/foo.ts',
            toString: () => '/repo/foo.ts',
        } as never

        async function setupConflict() {
            const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
            // Both sides change line 2 from base → 1 conflict chunk.
            git.getFileContents
                .mockResolvedValueOnce('a\nX\nc')
                .mockResolvedValueOnce('a\nb\nc')
                .mockResolvedValueOnce('a\nY\nc')
            const mgr = new MergeSessionManager(git as never)
            await mgr.refreshAll()
            return { mgr, git }
        }

        it('canUndo/canRedo are false on a freshly-loaded file', async () => {
            const { mgr } = await setupConflict()
            expect(mgr.canUndo(uri)).toBe(false)
            expect(mgr.canRedo(uri)).toBe(false)
        })

        it('undo reverts a setChunkDecision', async () => {
            const { mgr } = await setupConflict()
            mgr.setChunkDecision(uri, 0, 'ours', 'accept')
            expect(mgr.getChunks(uri)[0].oursDecision).toBe('accept')
            expect(mgr.canUndo(uri)).toBe(true)

            mgr.undo(uri)
            expect(mgr.getChunks(uri)[0].oursDecision).toBeUndefined()
            expect(mgr.canUndo(uri)).toBe(false)
            expect(mgr.canRedo(uri)).toBe(true)
        })

        it('redo re-applies an undone decision', async () => {
            const { mgr } = await setupConflict()
            mgr.setChunkDecision(uri, 0, 'theirs', 'accept')
            mgr.undo(uri)
            expect(mgr.getChunks(uri)[0].theirsDecision).toBeUndefined()

            mgr.redo(uri)
            expect(mgr.getChunks(uri)[0].theirsDecision).toBe('accept')
            expect(mgr.canRedo(uri)).toBe(false)
        })

        it('undo walks back through multiple decisions one step at a time', async () => {
            const { mgr } = await setupConflict()
            mgr.setChunkDecision(uri, 0, 'ours', 'accept')
            mgr.setChunkDecision(uri, 0, 'theirs', 'discard')
            expect(mgr.getSessionState().files[0].resolvedChunks).toBe(1)

            mgr.undo(uri)
            // Theirs decision reverted; ours still set.
            expect(mgr.getChunks(uri)[0].oursDecision).toBe('accept')
            expect(mgr.getChunks(uri)[0].theirsDecision).toBeUndefined()

            mgr.undo(uri)
            expect(mgr.getChunks(uri)[0].oursDecision).toBeUndefined()
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('a new mutation after undo drops the redo stack', async () => {
            const { mgr } = await setupConflict()
            mgr.setChunkDecision(uri, 0, 'ours', 'accept')
            mgr.undo(uri)
            expect(mgr.canRedo(uri)).toBe(true)

            mgr.setChunkDecision(uri, 0, 'theirs', 'accept')
            expect(mgr.canRedo(uri)).toBe(false)
        })

        it('undo is a no-op when the stack is empty', async () => {
            const { mgr } = await setupConflict()
            const before = mgr.getChunks(uri).map((c) => ({ ...c }))
            mgr.undo(uri)
            expect(mgr.getChunks(uri)).toEqual(before)
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('redo is a no-op when the stack is empty', async () => {
            const { mgr } = await setupConflict()
            mgr.setChunkDecision(uri, 0, 'ours', 'accept')
            const before = mgr.getChunks(uri).map((c) => ({ ...c }))
            mgr.redo(uri)
            expect(mgr.getChunks(uri)).toEqual(before)
        })

        it('autoResolveNonConflicting collapses into a single undo entry', async () => {
            const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
            // Two independent non-conflicting chunks (each side changes a
            // different region from base).
            git.getFileContents
                .mockResolvedValueOnce('A\nb\nc\nd\ne')
                .mockResolvedValueOnce('a\nb\nc\nd\ne')
                .mockResolvedValueOnce('a\nb\nc\nd\nE')
            const mgr = new MergeSessionManager(git as never)
            await mgr.refreshAll()

            expect(mgr.getChunks(uri)).toHaveLength(2)
            mgr.autoResolveNonConflicting(uri)
            expect(mgr.getSessionState().files[0].resolvedChunks).toBe(2)

            mgr.undo(uri)
            // Single undo step reverts the entire batch.
            expect(mgr.getSessionState().files[0].resolvedChunks).toBe(0)
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('takeSide settles both sides in one undo step', async () => {
            const { mgr } = await setupConflict()
            mgr.takeSide(uri, 0, 'theirs')
            expect(mgr.getChunks(uri)[0]).toMatchObject({
                oursDecision: 'discard',
                theirsDecision: 'accept',
            })
            expect(mgr.getSessionState().files[0].resolvedChunks).toBe(1)
            mgr.undo(uri)
            expect(mgr.getChunks(uri)[0].theirsDecision).toBeUndefined()
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('setChunkManual is undoable', async () => {
            const { mgr } = await setupConflict()
            mgr.setChunkManual(uri, 0, ['custom'])
            expect(mgr.getChunks(uri)[0].manualLines).toEqual(['custom'])

            mgr.undo(uri)
            expect(mgr.getChunks(uri)[0].manualLines).toBeUndefined()
        })

        it('drops decisions and history when the index entries change', async () => {
            const { mgr, git } = await setupConflict()
            mgr.setChunkDecision(uri, 0, 'ours', 'accept')
            git.getFileContents
                .mockResolvedValueOnce('a\nX2\nc')
                .mockResolvedValueOnce('a\nb\nc')
                .mockResolvedValueOnce('a\nY\nc')
            git.conflicts[0].ours = { mode: '100644', oid: 'o2' }
            await mgr.refreshAll()

            expect(mgr.canUndo(uri)).toBe(false)
            expect(mgr.getChunks(uri)[0]).toMatchObject({ oursLines: ['X2'] })
            expect(mgr.getChunks(uri)[0].oursDecision).toBeUndefined()
        })

        it('keeps decisions and history, and re-reads nothing, when Git state is unchanged', async () => {
            const { mgr, git } = await setupConflict()
            mgr.setChunkDecision(uri, 0, 'ours', 'accept')
            await mgr.refreshAll()

            expect(git.readTexts).toHaveBeenCalledTimes(1)
            expect(mgr.canUndo(uri)).toBe(true)
            expect(mgr.getChunks(uri)[0].oursDecision).toBe('accept')
        })

        it('undo history is per-file', async () => {
            const git = makeGitService([
                { fsPath: '/repo/a.ts' },
                { fsPath: '/repo/b.ts' },
            ])
            // file a: 1 conflict
            git.getFileContents
                .mockResolvedValueOnce('a\nX\nc')
                .mockResolvedValueOnce('a\nb\nc')
                .mockResolvedValueOnce('a\nY\nc')
                // file b: 1 conflict
                .mockResolvedValueOnce('p\nX\nr')
                .mockResolvedValueOnce('p\nq\nr')
                .mockResolvedValueOnce('p\nY\nr')
            const mgr = new MergeSessionManager(git as never)
            await mgr.refreshAll()

            const uriA = {
                fsPath: '/repo/a.ts',
                toString: () => '/repo/a.ts',
            } as never
            const uriB = {
                fsPath: '/repo/b.ts',
                toString: () => '/repo/b.ts',
            } as never

            mgr.setChunkDecision(uriA, 0, 'ours', 'accept')
            expect(mgr.canUndo(uriA)).toBe(true)
            expect(mgr.canUndo(uriB)).toBe(false)

            // Undoing on b does nothing to a.
            mgr.undo(uriB)
            expect(mgr.getChunks(uriA)[0].oursDecision).toBe('accept')
        })

        it('magicResolve sets manualLines on a conflict it can merge', async () => {
            // Inject a synthesized conflict chunk whose two sides are
            // line-disjoint vs base so magicMerge succeeds. This shape is
            // hard to coax out of the parser fixture-by-fixture, so we
            // bypass the parser and exercise the gate + execution path.
            const mgr = new MergeSessionManager(makeGitService() as never)
            const internal = mgr as unknown as {
                fileStates: Map<string, unknown>
            }
            internal.fileStates.set('/repo/foo.ts', {
                uri,
                fileName: 'foo.ts',
                totalChunks: 1,
                resolvedChunks: 0,
                chunks: [
                    {
                        type: 'conflict',
                        baseLines: ['b', 'c'],
                        oursLines: ['X', 'c'],
                        theirsLines: ['b', 'Y'],
                        baseStartLine: 0,
                        baseEndLine: 2,
                    },
                ],
            })

            mgr.magicResolve(uri)
            expect(mgr.getChunks(uri)[0].manualLines).toEqual(['X', 'Y'])
            expect(mgr.canUndo(uri)).toBe(true)
        })

        it('magicResolve skips non-conflicting chunks (those belong to Auto-Resolve)', async () => {
            const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
            // Only ours changed → non-conflicting chunk. Magic should NOT
            // touch it; that's Auto-Resolve's job.
            git.getFileContents
                .mockResolvedValueOnce('a\nX\nc')
                .mockResolvedValueOnce('a\nb\nc')
                .mockResolvedValueOnce('a\nb\nc')
            const mgr = new MergeSessionManager(git as never)
            await mgr.refreshAll()
            expect(mgr.getChunks(uri)[0].type).toBe('non-conflicting')

            mgr.magicResolve(uri)
            expect(mgr.getChunks(uri)[0].manualLines).toBeUndefined()
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('magicResolve is a no-op on a true conflict it cannot merge', async () => {
            const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
            // Both sides edit line 2 differently → unmergeable conflict.
            git.getFileContents
                .mockResolvedValueOnce('a\nX\nc')
                .mockResolvedValueOnce('a\nb\nc')
                .mockResolvedValueOnce('a\nY\nc')
            const mgr = new MergeSessionManager(git as never)
            await mgr.refreshAll()
            expect(mgr.getChunks(uri)[0].type).toBe('conflict')

            mgr.magicResolve(uri)
            expect(mgr.getChunks(uri)[0].manualLines).toBeUndefined()
            expect(mgr.getSessionState().files[0].resolvedChunks).toBe(0)
            // No state change → no undo entry pushed.
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('magicResolve creates a single undo entry covering all merges', async () => {
            // Two synthesized conflict chunks, both magic-mergeable.
            const mgr = new MergeSessionManager(makeGitService() as never)
            const internal = mgr as unknown as {
                fileStates: Map<string, unknown>
            }
            const mkConflict = (baseStart: number) => ({
                type: 'conflict' as const,
                baseLines: ['b', 'c'],
                oursLines: ['X', 'c'],
                theirsLines: ['b', 'Y'],
                baseStartLine: baseStart,
                baseEndLine: baseStart + 2,
            })
            internal.fileStates.set('/repo/foo.ts', {
                uri,
                fileName: 'foo.ts',
                totalChunks: 2,
                resolvedChunks: 0,
                chunks: [mkConflict(0), mkConflict(10)],
            })

            mgr.magicResolve(uri)
            expect(mgr.getSessionState().files[0].resolvedChunks).toBe(2)

            mgr.undo(uri)
            expect(mgr.getSessionState().files[0].resolvedChunks).toBe(0)
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('magicResolveChunk merges only the requested chunk', async () => {
            const mgr = new MergeSessionManager(makeGitService() as never)
            const internal = mgr as unknown as {
                fileStates: Map<string, unknown>
            }
            const mkConflict = (baseStart: number) => ({
                type: 'conflict' as const,
                baseLines: ['b', 'c'],
                oursLines: ['X', 'c'],
                theirsLines: ['b', 'Y'],
                baseStartLine: baseStart,
                baseEndLine: baseStart + 2,
            })
            internal.fileStates.set('/repo/foo.ts', {
                uri,
                fileName: 'foo.ts',
                totalChunks: 2,
                resolvedChunks: 0,
                chunks: [mkConflict(0), mkConflict(10)],
            })

            mgr.magicResolveChunk(uri, 0)
            expect(mgr.getChunks(uri)[0].manualLines).toEqual(['X', 'Y'])
            expect(mgr.getChunks(uri)[1].manualLines).toBeUndefined()
            expect(mgr.getSessionState().files[0].resolvedChunks).toBe(1)
            expect(mgr.canUndo(uri)).toBe(true)
        })

        it('magicResolveChunk ignores a chunk that does not exist', async () => {
            const { mgr } = await setupConflict()
            mgr.magicResolveChunk(uri, 99)
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('magicResolveChunk is a no-op on an unmergeable chunk', async () => {
            const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
            // Both sides change line 2 differently → real conflict.
            git.getFileContents
                .mockResolvedValueOnce('a\nX\nc')
                .mockResolvedValueOnce('a\nb\nc')
                .mockResolvedValueOnce('a\nY\nc')
            const mgr = new MergeSessionManager(git as never)
            await mgr.refreshAll()
            expect(mgr.getChunks(uri)[0].type).toBe('conflict')

            mgr.magicResolveChunk(uri, 0)
            expect(mgr.getChunks(uri)[0].manualLines).toBeUndefined()
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('magicResolveChunk is a no-op on non-conflicting chunks (Auto-Resolve territory)', async () => {
            const git = makeGitService([{ fsPath: '/repo/foo.ts' }])
            git.getFileContents
                .mockResolvedValueOnce('a\nX\nc')
                .mockResolvedValueOnce('a\nb\nc')
                .mockResolvedValueOnce('a\nb\nc')
            const mgr = new MergeSessionManager(git as never)
            await mgr.refreshAll()
            expect(mgr.getChunks(uri)[0].type).toBe('non-conflicting')

            mgr.magicResolveChunk(uri, 0)
            expect(mgr.getChunks(uri)[0].manualLines).toBeUndefined()
            expect(mgr.canUndo(uri)).toBe(false)
        })

        it('magicResolve leaves already-resolved chunks untouched', async () => {
            const mgr = new MergeSessionManager(makeGitService() as never)
            const internal = mgr as unknown as {
                fileStates: Map<string, unknown>
            }
            internal.fileStates.set('/repo/foo.ts', {
                uri,
                fileName: 'foo.ts',
                totalChunks: 1,
                resolvedChunks: 1,
                chunks: [
                    {
                        type: 'conflict',
                        baseLines: ['b', 'c'],
                        oursLines: ['X', 'c'],
                        theirsLines: ['b', 'Y'],
                        baseStartLine: 0,
                        baseEndLine: 2,
                        manualLines: ['custom-resolution'],
                    },
                ],
            })

            mgr.magicResolve(uri)
            // The pre-resolved chunk keeps the user's manual content.
            expect(mgr.getChunks(uri)[0].manualLines).toEqual([
                'custom-resolution',
            ])
        })

        it('caps the undo stack length', async () => {
            const { mgr } = await setupConflict()
            // 60 mutations on a 50-entry cap. Oldest entries should be dropped.
            for (let i = 0; i < 60; i++) {
                mgr.setChunkDecision(
                    uri,
                    0,
                    'ours',
                    i % 2 === 0 ? 'accept' : 'discard'
                )
            }
            // Drain exactly 50 undos.
            for (let i = 0; i < 50; i++) {
                expect(mgr.canUndo(uri)).toBe(true)
                mgr.undo(uri)
            }
            expect(mgr.canUndo(uri)).toBe(false)
            // The 10 oldest snapshots were dropped, so the earliest reachable
            // state still has a decision set rather than the original
            // undecided state.
            expect(mgr.getChunks(uri)[0].oursDecision).toBeDefined()
        })
    })
})
