import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConflictChunk } from '../../../src/protocol'
import { buildDisplayDocuments } from '../../../webview/editor/buildDisplayDocuments'
import * as monaco from '../../../webview/editor/monaco'
import { useResultDocument } from '../../../webview/editor/useResultDocument'

const BASE = 'top\nb1\nmid\nb2\nend\n'

function chunkAt(line: number, name: string): ConflictChunk {
    return {
        type: 'conflict',
        oursLines: [`ours${name}`],
        baseLines: [`b${name}`],
        theirsLines: [`theirs${name}`],
        baseStartLine: line,
        baseEndLine: line + 1,
    }
}

const takeOurs = {
    oursDecision: 'accept',
    theirsDecision: 'discard',
} as const

let editor: monaco.editor.IStandaloneCodeEditor

function setup(initial: ConflictChunk[]) {
    const documentsFor = (chunks: ConflictChunk[]) =>
        buildDisplayDocuments(BASE, BASE, BASE, chunks)
    editor = monaco.editor.create(document.createElement('div'), {
        value: documentsFor(initial).result,
    })
    vi.spyOn(editor, 'hasTextFocus').mockReturnValue(true)
    const handlers = {
        onManualEdit: vi.fn(),
        onEdited: vi.fn(),
        onUndo: vi.fn(),
    }
    const hook = renderHook(
        ({ chunks }) =>
            useResultDocument({
                editor,
                chunks,
                documents: documentsFor(chunks),
                ...handlers,
            }),
        { initialProps: { chunks: initial } }
    )
    const type = (line: number, column: number, text: string) =>
        act(() => {
            editor.pushUndoStop()
            editor.executeEdits('test', [
                { range: new monaco.Range(line, column, line, column), text },
            ])
        })
    return { ...hook, ...handlers, type }
}

beforeEach(() => {
    vi.useFakeTimers()
    globalThis.matchMedia ??= (() => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
    })) as never
})
afterEach(() => {
    editor.dispose()
    vi.useRealTimers()
})

describe('useResultDocument', () => {
    const c1 = chunkAt(1, '1')
    const c2 = chunkAt(3, '2')

    it('keeps typed text when another chunk is decided', () => {
        const { rerender, type, onEdited } = setup([c1, c2])
        type(3, 4, '\ntyped')
        expect(onEdited).toHaveBeenCalled()

        rerender({ chunks: [c1, { ...c2, ...takeOurs }] })
        expect(editor.getValue()).toBe('top\nb1\nmid\ntyped\nours2\nend\n')
        rerender({ chunks: [{ ...c1, ...takeOurs }, c2] })
        expect(editor.getValue()).toBe('top\nours1\nmid\ntyped\nb2\nend\n')
    })

    it('reports typing inside a chunk once, and ignores the echo', () => {
        const { rerender, type, onManualEdit } = setup([c1, c2])
        type(4, 3, '!')
        act(() => vi.runAllTimers())
        expect(onManualEdit.mock.calls).toEqual([[1, ['b2!']]])

        type(4, 4, '?')
        rerender({ chunks: [c1, { ...c2, manualLines: ['b2!'] }] })
        expect(editor.getValue()).toContain('b2!?')
    })

    it('takes back a manual resolution when the typing is undone', async () => {
        const { result, type, onUndo } = setup([c1, c2])
        expect(result.current.typedTextCan('undo')).toBe(false)
        type(4, 3, '!')
        act(() => vi.runAllTimers())
        expect(result.current.typedTextCan('undo')).toBe(true)

        await act(async () => editor.trigger('test', 'undo', null))
        expect(editor.getValue()).toBe(BASE)
        expect(onUndo).toHaveBeenCalledTimes(1)
        expect(result.current.typedTextCan('undo')).toBe(false)
        expect(result.current.typedTextCan('redo')).toBe(true)
    })

    it('leaves undo and redo to the host after a decision that keeps the text', async () => {
        const { result, rerender, type, onUndo } = setup([c1, c2])
        type(4, 3, '!')
        act(() => vi.runAllTimers())
        const typed = { ...c2, manualLines: ['b2!'] }
        rerender({ chunks: [c1, typed] })
        const discarded = { ...c1, theirsDecision: 'discard' } as const
        rerender({ chunks: [discarded, typed] })
        expect(result.current.typedTextCan('undo')).toBe(false)

        type(1, 4, '?')
        await act(async () => editor.trigger('test', 'undo', null))
        expect(onUndo).not.toHaveBeenCalled()
        expect(result.current.typedTextCan('redo')).toBe(true)
        rerender({ chunks: [c1, typed] })
        expect(result.current.typedTextCan('redo')).toBe(false)
    })

    it('saves open conflicts as markers and typed ones as text', () => {
        const { result, type } = setup([c1, c2])
        type(4, 3, '!')
        let saved: string | null = null
        act(() => {
            saved = result.current.contentToSave()
        })
        expect(saved).toBe(
            'top\n<<<<<<< Ours\nours1\n=======\ntheirs1\n>>>>>>> Theirs\nmid\nb2!\nend\n'
        )
    })

    it('restores lines into a chunk that was emptied', () => {
        const empty = { ...c2, oursLines: [], ...takeOurs }
        const { rerender } = setup([c1, c2])
        rerender({ chunks: [c1, empty] })
        expect(editor.getValue()).toBe('top\nb1\nmid\nend\n')
        rerender({ chunks: [c1, c2] })
        expect(editor.getValue()).toBe(BASE)
    })
})
