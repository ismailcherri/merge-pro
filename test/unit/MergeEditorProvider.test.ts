import { beforeEach, describe, expect, it, vi } from 'vitest'

type Listener<T> = (v: T) => void | Promise<void>

interface MockPanel {
    active: boolean
    reveal: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
    webview: {
        html: string
        postMessage: ReturnType<typeof vi.fn>
        asWebviewUri: (u: unknown) => unknown
        cspSource: string
        onDidReceiveMessage: (cb: Listener<unknown>) => { dispose: () => void }
    }
    onDidDispose: (cb: () => void) => { dispose: () => void }
    onDidChangeViewState: (cb: () => void) => { dispose: () => void }
    fireDispose: () => void
    fireViewStateChange: () => void
    receiveMessage: (msg: unknown) => Promise<void>
}

// vi.mock is hoisted; vi.hoisted lets shared state coexist by being hoisted with it.
const mocks = vi.hoisted(() => {
    const createdPanels: MockPanel[] = []
    const showWarningMessage = vi.fn()
    const showErrorMessage = vi.fn()
    const showInformationMessage = vi.fn()
    const writeFile = vi.fn().mockResolvedValue(undefined)
    const executeCommand = vi.fn()

    function makePanel(): MockPanel {
        const disposeListeners: Array<() => void> = []
        const viewStateListeners: Array<() => void> = []
        let messageListener: Listener<unknown> | undefined

        const panel: MockPanel = {
            active: true,
            reveal: vi.fn(),
            dispose: vi.fn(),
            webview: {
                html: '',
                postMessage: vi.fn(),
                asWebviewUri: (u: unknown) => u,
                cspSource: 'vscode-webview:',
                onDidReceiveMessage: (cb: Listener<unknown>) => {
                    messageListener = cb
                    return { dispose: vi.fn() }
                },
            },
            onDidDispose: (cb: () => void) => {
                disposeListeners.push(cb)
                return { dispose: vi.fn() }
            },
            onDidChangeViewState: (cb: () => void) => {
                viewStateListeners.push(cb)
                return { dispose: vi.fn() }
            },
            fireDispose: () => {
                disposeListeners.forEach((l) => l())
            },
            fireViewStateChange: () => {
                viewStateListeners.forEach((l) => l())
            },
            receiveMessage: async (msg: unknown) => {
                if (messageListener) await messageListener(msg)
            },
        }
        return panel
    }

    const createWebviewPanel = vi.fn(() => {
        const p = makePanel()
        createdPanels.push(p)
        return p
    })

    return {
        createdPanels,
        showWarningMessage,
        showErrorMessage,
        showInformationMessage,
        writeFile,
        executeCommand,
        assertSafeToWrite: vi.fn().mockResolvedValue(undefined),
        workingTreeUsesCrlf: vi.fn().mockResolvedValue(false),
        createWebviewPanel,
    }
})

vi.mock('vscode', () => ({
    EventEmitter: class<T> {
        private cbs: Array<Listener<T>> = []
        event = (cb: Listener<T>) => {
            this.cbs.push(cb)
            return { dispose: () => {} }
        }
        fire = (v: T) => {
            this.cbs.forEach((cb) => cb(v))
        }
        dispose = vi.fn()
    },
    window: {
        createWebviewPanel: mocks.createWebviewPanel,
        showWarningMessage: mocks.showWarningMessage,
        showErrorMessage: mocks.showErrorMessage,
        showInformationMessage: mocks.showInformationMessage,
    },
    workspace: {
        fs: { writeFile: mocks.writeFile },
        asRelativePath: (uri: { fsPath: string }) => uri.fsPath,
    },
    Uri: {
        joinPath: (base: unknown) => base,
    },
    commands: { executeCommand: mocks.executeCommand },
    ViewColumn: { One: 1 },
}))

vi.mock('fs', () => ({
    readdirSync: () => [] as string[],
}))

vi.mock('../../src/utils/textFile', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    assertSafeToWrite: mocks.assertSafeToWrite,
    workingTreeUsesCrlf: mocks.workingTreeUsesCrlf,
}))

const {
    createdPanels,
    showWarningMessage,
    showErrorMessage,
    showInformationMessage,
    writeFile,
    executeCommand,
} = mocks

import * as vscode from 'vscode'
import type { ConflictChunk } from '../../src/protocol'
import { MergeEditorProvider } from '../../src/providers/MergeEditorProvider'
import type { FileConflictState } from '../../src/types'

function makeUri(path: string) {
    return {
        fsPath: path,
        toString: () => `file://${path}`,
    } as unknown as vscode.Uri
}

function makeGit() {
    return {
        stageFile: vi.fn().mockResolvedValue(undefined),
        removeFile: vi.fn().mockResolvedValue(undefined),
    }
}

const conflict: ConflictChunk = {
    type: 'conflict',
    oursLines: ['ours'],
    baseLines: ['base'],
    theirsLines: ['theirs'],
    baseStartLine: 0,
    baseEndLine: 1,
}
const resolved: ConflictChunk = { ...conflict, manualLines: ['done'] }

function makeFile(overrides: Partial<FileConflictState> = {}) {
    return {
        uri: makeUri('/repo/a.ts'),
        fileName: 'a.ts',
        source: {
            repoRoot: '/repo',
            sideNames: { ours: 'main', theirs: 'feature' },
            ours: { mode: '100644', oid: '1' },
        },
        texts: {
            ours: 'ours\n',
            base: 'base\n',
            theirs: 'theirs\n',
            hasBom: false,
            usesCrlf: false,
        },
        totalChunks: 1,
        resolvedChunks: 1,
        chunks: [resolved],
        ...overrides,
    } as FileConflictState
}

function makeSession(file: FileConflictState | undefined = makeFile()) {
    const listeners: Array<() => void> = []
    const session = {
        file,
        onDidSessionUpdate: (cb: () => void) => {
            listeners.push(cb)
            return { dispose: () => {} }
        },
        fireUpdate: () => listeners.forEach((l) => l()),
        getFile: vi.fn(() => session.file),
        nextFile: vi.fn<() => FileConflictState | undefined>(() => undefined),
        takeSide: vi.fn(),
        refreshAll: vi.fn().mockResolvedValue(undefined),
        setChunkDecision: vi.fn(),
        setChunkManual: vi.fn(),
        autoResolveNonConflicting: vi.fn(),
        magicResolve: vi.fn(),
        magicResolveChunk: vi.fn(),
        undo: vi.fn(),
        redo: vi.fn(),
        canUndo: vi.fn(() => false),
        canRedo: vi.fn(() => false),
    }
    return session
}

/** Opens /repo/a.ts and returns everything a test needs to drive it. */
async function open(file?: FileConflictState) {
    const git = makeGit()
    const session = makeSession(file)
    const provider = new MergeEditorProvider(
        makeUri('/ext'),
        git as never,
        session as never
    )
    await provider.openEditor(makeUri('/repo/a.ts'))
    const panel = createdPanels[0]
    const save = (content = 'result\n') =>
        panel.receiveMessage({ type: 'saveFile', content })
    return { git, session, provider, panel, save }
}

const written = () => Buffer.from(writeFile.mock.calls[0][1]).toString('utf8')

beforeEach(() => {
    createdPanels.length = 0
    showWarningMessage.mockReset()
    showErrorMessage.mockReset()
    showInformationMessage.mockReset()
    writeFile.mockReset().mockResolvedValue(undefined)
    executeCommand.mockReset()
})

describe('MergeEditorProvider — active-editor tracking', () => {
    it('fires onDidChangeActiveEditor with the URI when an editor is opened', () => {
        const git = makeGit()
        const session = makeSession()
        const provider = new MergeEditorProvider(
            makeUri('/ext'),
            git as never,
            session as never
        )

        const events: Array<string | undefined> = []
        provider.onDidChangeActiveEditor((u) => events.push(u))

        const uri = makeUri('/repo/a.ts')
        provider.openEditor(uri)

        expect(events).toEqual(['file:///repo/a.ts'])
    })

    it('fires undefined when the active panel is disposed', () => {
        const provider = new MergeEditorProvider(
            makeUri('/ext'),
            makeGit() as never,
            makeSession() as never
        )
        const events: Array<string | undefined> = []
        provider.onDidChangeActiveEditor((u) => events.push(u))

        const uri = makeUri('/repo/a.ts')
        provider.openEditor(uri)
        createdPanels[0].fireDispose()

        expect(events).toEqual(['file:///repo/a.ts', undefined])
    })

    it('clears active when the panel loses focus and re-sets it on regain', () => {
        const provider = new MergeEditorProvider(
            makeUri('/ext'),
            makeGit() as never,
            makeSession() as never
        )
        const events: Array<string | undefined> = []
        provider.onDidChangeActiveEditor((u) => events.push(u))

        provider.openEditor(makeUri('/repo/a.ts'))
        const panel = createdPanels[0]

        panel.active = false
        panel.fireViewStateChange()
        panel.active = true
        panel.fireViewStateChange()

        expect(events).toEqual([
            'file:///repo/a.ts',
            undefined,
            'file:///repo/a.ts',
        ])
    })
})

describe('MergeEditorProvider — unsaved-changes warning on close', () => {
    it('does not warn when the panel was never modified', async () => {
        const provider = new MergeEditorProvider(
            makeUri('/ext'),
            makeGit() as never,
            makeSession() as never
        )
        provider.openEditor(makeUri('/repo/a.ts'))
        createdPanels[0].fireDispose()
        await Promise.resolve()

        expect(showWarningMessage).not.toHaveBeenCalled()
    })

    it('warns when a dirty panel is closed', async () => {
        showWarningMessage.mockResolvedValue(undefined)
        const provider = new MergeEditorProvider(
            makeUri('/ext'),
            makeGit() as never,
            makeSession() as never
        )
        const uri = makeUri('/repo/a.ts')
        provider.openEditor(uri)
        const panel = createdPanels[0]

        await panel.receiveMessage({
            type: 'chunkDecision',
            chunkIndex: 0,
            side: 'ours',
            decision: 'accept',
        })
        panel.fireDispose()
        await Promise.resolve()

        expect(showWarningMessage).toHaveBeenCalledTimes(1)
        const [message] = showWarningMessage.mock.calls[0]
        expect(String(message)).toMatch(/unsaved changes/i)
    })

    it('does not warn if the dirty panel was saved before close', async () => {
        const git = makeGit()
        const provider = new MergeEditorProvider(
            makeUri('/ext'),
            git as never,
            makeSession() as never
        )
        const uri = makeUri('/repo/a.ts')
        provider.openEditor(uri)
        const panel = createdPanels[0]

        await panel.receiveMessage({
            type: 'chunkDecision',
            chunkIndex: 0,
            side: 'ours',
            decision: 'accept',
        })
        await panel.receiveMessage({
            type: 'saveFile',
            content: 'clean file\n',
        })
        showWarningMessage.mockClear()
        panel.fireDispose()
        await Promise.resolve()

        expect(showWarningMessage).not.toHaveBeenCalled()
    })
})

describe('MergeEditorProvider — taking a side', () => {
    it('passes the choice on to the session', async () => {
        const session = makeSession()
        const provider = new MergeEditorProvider(
            makeUri('/ext'),
            makeGit() as never,
            session as never
        )
        const uri = makeUri('/repo/a.ts')
        provider.openEditor(uri)
        await createdPanels[0].receiveMessage({
            type: 'takeSide',
            chunkIndex: 1,
            side: 'theirs',
        })
        expect(session.takeSide).toHaveBeenCalledWith(uri, 1, 'theirs')
    })
})

describe('MergeEditorProvider — saving', () => {
    it('writes, stages and closes once every conflict is resolved', async () => {
        const { git, panel, save } = await open()
        await save()

        expect(written()).toBe('result\n')
        expect(git.stageFile).toHaveBeenCalledTimes(1)
        expect(showInformationMessage).toHaveBeenCalled()
        expect(panel.dispose).toHaveBeenCalled()
    })

    it('asks before saving unresolved conflicts, and cancelling writes nothing', async () => {
        const { git, save } = await open(
            makeFile({ chunks: [conflict, conflict, resolved] })
        )
        await save()

        const [message, options] = showWarningMessage.mock.calls[0]
        expect(String(message)).toMatch(/2 unresolved conflicts/)
        expect(options).toMatchObject({ modal: true })
        expect(writeFile).not.toHaveBeenCalled()
        expect(git.stageFile).not.toHaveBeenCalled()
    })

    it('writes but does not stage on "Save Anyway"', async () => {
        showWarningMessage.mockResolvedValue('Save Anyway')
        const { git, save } = await open(makeFile({ chunks: [conflict] }))
        await save()

        expect(writeFile).toHaveBeenCalledTimes(1)
        expect(git.stageFile).not.toHaveBeenCalled()
    })

    it('stages text that merely looks like conflict markers', async () => {
        const { git, save } = await open()
        await save('<<<<<<< documented example\n')
        expect(showWarningMessage).not.toHaveBeenCalled()
        expect(git.stageFile).toHaveBeenCalledTimes(1)
    })

    it('asks before overwriting a file that is no longer in conflict', async () => {
        const { git, session, save } = await open()
        session.file = undefined
        await save()
        expect(writeFile).not.toHaveBeenCalled()

        showWarningMessage.mockResolvedValue('Overwrite')
        await save()
        expect(writeFile).toHaveBeenCalledTimes(1)
        expect(git.stageFile).not.toHaveBeenCalled()
    })

    it('restores CRLF line endings and the BOM', async () => {
        mocks.workingTreeUsesCrlf.mockResolvedValueOnce(true)
        const file = makeFile()
        const { save } = await open({
            ...file,
            texts: { ...file.texts, hasBom: true },
        })
        await save('a\nb\n')
        expect(written()).toBe('\uFEFFa\r\nb\r\n')
    })

    it('does not write when the target is unsafe', async () => {
        mocks.assertSafeToWrite.mockRejectedValueOnce(new Error('unsafe'))
        const { git, save } = await open()
        await save()
        expect(writeFile).not.toHaveBeenCalled()
        expect(git.stageFile).not.toHaveBeenCalled()
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringMatching(/unsafe/)
        )
    })

    it('surfaces a warning and stays open when staging fails', async () => {
        const { git, panel, save } = await open()
        git.stageFile.mockRejectedValueOnce(new Error('locked'))
        await save()

        expect(writeFile).toHaveBeenCalledTimes(1)
        expect(showWarningMessage).toHaveBeenCalledWith(
            expect.stringMatching(/failed to stage/i)
        )
        expect(panel.dispose).not.toHaveBeenCalled()
    })
})

describe('MergeEditorProvider — opening', () => {
    it('does not open a file that has no conflicts', async () => {
        const session = makeSession()
        session.file = undefined
        const provider = new MergeEditorProvider(
            makeUri('/ext'),
            makeGit() as never,
            session as never
        )
        await provider.openEditor(makeUri('/repo/clean.ts'))

        expect(session.refreshAll).toHaveBeenCalled()
        expect(createdPanels).toHaveLength(0)
        expect(showInformationMessage).toHaveBeenCalledWith(
            expect.stringMatching(/no merge conflicts/)
        )
    })

    it('explains why a file is unsupported and offers to open it', async () => {
        showWarningMessage.mockResolvedValue('Open File')
        await open(
            makeFile({
                problem: { kind: 'unsupported', message: 'it is binary' },
            })
        )
        expect(createdPanels).toHaveLength(0)
        expect(showWarningMessage.mock.calls[0][0]).toMatch(/it is binary/)
        expect(executeCommand).toHaveBeenCalledWith(
            'vscode.open',
            expect.anything()
        )
    })

    it.each([
        ['Keep File', 1, 0],
        ['Delete File', 0, 1],
        [undefined, 0, 0],
    ])(
        'modify/delete conflict, choosing %s',
        async (choice, staged, removed) => {
            showWarningMessage.mockResolvedValue(choice)
            const { git } = await open(
                makeFile({ problem: { kind: 'deleted', message: 'Why.' } })
            )
            expect(createdPanels).toHaveLength(0)
            expect(git.stageFile).toHaveBeenCalledTimes(staged)
            expect(git.removeFile).toHaveBeenCalledTimes(removed)
        }
    )
})

describe('MergeEditorProvider — keeping the webview in sync', () => {
    const types = (panel: MockPanel) =>
        panel.webview.postMessage.mock.calls.map(
            ([m]) => (m as { type: string }).type
        )

    it('posts changes made outside the editor, such as sidebar actions', async () => {
        const { session, panel } = await open()
        await panel.receiveMessage({ type: 'ready' })
        session.fireUpdate()
        expect(types(panel)).toEqual(['init'])

        session.file = { ...session.file!, chunks: [conflict] }
        session.fireUpdate()
        expect(types(panel)).toEqual(['init', 'chunkUpdate'])

        session.file = makeFile()
        session.fireUpdate()
        expect(types(panel)).toEqual(['init', 'chunkUpdate', 'init'])
    })

    it('names both sides and forwards the save command', async () => {
        const { provider, panel } = await open()
        await panel.receiveMessage({ type: 'ready' })
        expect(panel.webview.postMessage).toHaveBeenLastCalledWith(
            expect.objectContaining({ oursName: 'main', theirsName: 'feature' })
        )
        provider.save()
        expect(panel.webview.postMessage).toHaveBeenLastCalledWith({
            type: 'save',
        })
    })

    it('offers the next file after saving and opens it', async () => {
        const next = makeFile({ uri: makeUri('/repo/b.ts'), fileName: 'b.ts' })
        const { session, save } = await open()
        session.nextFile.mockReturnValue(next)
        showInformationMessage.mockResolvedValue('Next File')
        await save()
        await vi.waitFor(() => expect(createdPanels).toHaveLength(2))
        expect(showInformationMessage).toHaveBeenCalledWith(
            expect.stringMatching(/Resolved/),
            'Next File'
        )
    })

    it('says so when there is no next file, without marking edits', async () => {
        const { panel } = await open()
        await panel.receiveMessage({ type: 'nextFile' })
        expect(showInformationMessage).toHaveBeenCalledWith(
            expect.stringMatching(/No other conflicted files/)
        )
        panel.fireDispose()
        expect(showWarningMessage).not.toHaveBeenCalled()
    })

    it('navigate reaches the active editor only', async () => {
        const { provider, panel } = await open()
        provider.navigate(1)
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
            type: 'navigate',
            direction: 1,
        })
        panel.fireDispose()
        panel.webview.postMessage.mockClear()
        provider.navigate(1)
        expect(panel.webview.postMessage).not.toHaveBeenCalled()
    })

    it('turns the keybinding context on and off', async () => {
        const { panel } = await open()
        panel.fireDispose()
        const values = executeCommand.mock.calls
            .filter(([c]) => c === 'setContext')
            .map(([, , v]) => v)
        expect(values).toEqual([true, false])
    })

    it('warns about typed text when closed unsaved', async () => {
        const { panel } = await open()
        await panel.receiveMessage({ type: 'resultEdited' })
        panel.fireDispose()
        expect(showWarningMessage.mock.calls[0][0]).toMatch(
            /text you typed outside the conflicts is lost/
        )
    })
})
