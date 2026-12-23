import * as monaco from 'monaco-editor'

export const EDITOR_THEME = 'merge-pro'

const THEME_COLORS = [
    'editor.background',
    'editor.foreground',
    'editor.selectionBackground',
    'editor.inactiveSelectionBackground',
    'editorCursor.foreground',
    'editorWhitespace.foreground',
    'scrollbarSlider.background',
    'scrollbarSlider.hoverBackground',
    'scrollbarSlider.activeBackground',
]

export function baseThemeFor(
    themeKind: string | undefined
): monaco.editor.BuiltinTheme {
    switch (themeKind) {
        case 'vscode-light':
            return 'vs'
        case 'vscode-high-contrast':
            return 'hc-black'
        case 'vscode-high-contrast-light':
            return 'hc-light'
        default:
            return 'vs-dark'
    }
}

/** Monaco themes only accept hex, but VS Code writes some colors as rgba(). */
export function toHexColor(css: string): string | undefined {
    const value = css.trim()
    if (/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return value
    const match =
        /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(
            value
        )
    if (!match) return undefined
    const [, r, g, b, alpha = '1'] = match
    return (
        '#' +
        [Number(r), Number(g), Number(b), Math.round(Number(alpha) * 255)]
            .map((n) => Math.min(255, n).toString(16).padStart(2, '0'))
            .join('')
    )
}

function applyEditorTheme(): void {
    const styles = getComputedStyle(document.documentElement)
    const colors: Record<string, string> = {}
    for (const id of THEME_COLORS) {
        const hex = toHexColor(
            styles.getPropertyValue(`--vscode-${id.replaceAll('.', '-')}`)
        )
        if (hex) colors[id] = hex
    }
    monaco.editor.defineTheme(EDITOR_THEME, {
        base: baseThemeFor(document.body.dataset.vscodeThemeKind),
        inherit: true,
        rules: [],
        colors,
    })
    monaco.editor.setTheme(EDITOR_THEME)
}

/** Applies the VS Code theme to Monaco now and whenever it changes. */
export function followEditorTheme(): void {
    applyEditorTheme()
    let scheduled = false
    const observer = new MutationObserver(() => {
        if (scheduled) return
        scheduled = true
        requestAnimationFrame(() => {
            scheduled = false
            applyEditorTheme()
        })
    })
    // VS Code swaps the variables on <html> and the theme kind on <body>.
    observer.observe(document.documentElement, { attributeFilter: ['style'] })
    observer.observe(document.body, {
        attributeFilter: ['class', 'data-vscode-theme-kind'],
    })
}
