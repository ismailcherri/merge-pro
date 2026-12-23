import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { defineTheme, setTheme } = vi.hoisted(() => ({
    defineTheme: vi.fn(),
    setTheme: vi.fn(),
}))
vi.mock('../../../webview/editor/monaco', () => ({
    editor: { defineTheme, setTheme },
}))

import {
    followEditorTheme,
    toHexColor,
} from '../../../webview/editor/editorTheme'

describe('toHexColor', () => {
    it.each([
        ['#ffffff', '#ffffff'],
        [' #ABC ', '#ABC'],
        ['rgb(1, 2, 255)', '#0102ffff'],
        ['rgba(255, 0, 0, 0.5)', '#ff000080'],
        ['', undefined],
        ['color-mix(in srgb, red, blue)', undefined],
    ])('%j → %j', (css, hex) => {
        expect(toHexColor(css)).toBe(hex)
    })
})

describe('followEditorTheme', () => {
    const root = document.documentElement
    beforeEach(() => {
        defineTheme.mockClear()
        setTheme.mockClear()
    })
    afterEach(() => {
        root.removeAttribute('style')
        delete document.body.dataset.vscodeThemeKind
    })

    it('applies the current theme and follows later changes', async () => {
        document.body.dataset.vscodeThemeKind = 'vscode-dark'
        root.style.setProperty('--vscode-editor-background', '#101010')
        followEditorTheme()
        expect(defineTheme).toHaveBeenLastCalledWith(
            'merge-pro',
            expect.objectContaining({
                base: 'vs-dark',
                colors: { 'editor.background': '#101010' },
            })
        )

        document.body.dataset.vscodeThemeKind = 'vscode-light'
        root.style.setProperty('--vscode-editor-background', '#fefefe')
        await vi.waitFor(() => expect(defineTheme).toHaveBeenCalledTimes(2))
        expect(defineTheme).toHaveBeenLastCalledWith(
            'merge-pro',
            expect.objectContaining({
                base: 'vs',
                colors: { 'editor.background': '#fefefe' },
            })
        )
        expect(setTheme).toHaveBeenLastCalledWith('merge-pro')
    })
})
