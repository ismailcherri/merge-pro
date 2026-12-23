import * as monaco from './monaco'

// Monaco only ships JSON highlighting as part of its JSON language service.
const jsonTokens: monaco.languages.IMonarchLanguage = {
    tokenizer: {
        root: [[/\[/, '@brackets', '@array'], { include: '@value' }],
        value: [
            [/"(?:[^"\\]|\\.)*"?/, 'string.value'],
            [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
            [/\b(?:true|false|null)\b/, 'keyword'],
            [/\{/, '@brackets', '@object'],
            [/[\]}]/, '@brackets'],
            [/,/, 'delimiter'],
            { include: '@comments' },
        ],
        object: [
            [/"(?:[^"\\]|\\.)*"?/, 'string.key'],
            [/:/, 'delimiter', '@property'],
            [/\}/, '@brackets', '@pop'],
            [/,/, 'delimiter'],
            { include: '@comments' },
        ],
        property: [
            [/,/, 'delimiter', '@pop'],
            [/(?=\})/, '', '@pop'],
            [/\[/, '@brackets', '@array'],
            { include: '@value' },
        ],
        array: [
            [/\]/, '@brackets', '@pop'],
            [/\[/, '@brackets', '@array'],
            { include: '@value' },
        ],
        comments: [
            [/\/\/.*$/, 'comment'],
            [/\/\*/, 'comment', '@comment'],
        ],
        comment: [
            [/[^*]+/, 'comment'],
            [/\*\//, 'comment', '@pop'],
            [/\*/, 'comment'],
        ],
    },
}

export function registerLanguages(): void {
    monaco.languages.register({
        id: 'json',
        extensions: [
            '.json',
            '.jsonc',
            '.json5',
            '.map',
            '.webmanifest',
            '.code-workspace',
        ],
        filenames: ['.babelrc', '.eslintrc', '.prettierrc', 'composer.lock'],
    })
    monaco.languages.setMonarchTokensProvider('json', jsonTokens)
    monaco.languages.register({ id: 'html', extensions: ['.vue', '.svelte'] })
    monaco.languages.register({
        id: 'ini',
        extensions: ['.toml', '.cfg', '.conf', '.env'],
        filenames: ['.editorconfig', '.npmrc', '.gitmodules', 'cargo.lock'],
    })
    monaco.languages.register({
        id: 'shell',
        extensions: ['.zsh', '.ksh'],
        filenames: ['.bashrc', '.zshrc', '.profile'],
    })
}

export function detectLanguage(fileName: string): string {
    const name = fileName.split(/[\\/]/).pop()!.toLowerCase()
    let best = { id: 'plaintext', length: 0 }
    for (const {
        id,
        filenames,
        extensions,
    } of monaco.languages.getLanguages()) {
        if (filenames?.some((f) => f.toLowerCase() === name)) return id
        for (const extension of extensions ?? []) {
            if (
                extension.length > best.length &&
                name.endsWith(extension.toLowerCase())
            ) {
                best = { id, length: extension.length }
            }
        }
    }
    return best.id
}
