import { beforeAll, describe, expect, it } from 'vitest'
import {
    detectLanguage,
    registerLanguages,
} from '../../../webview/editor/languages'
import * as monaco from '../../../webview/editor/monaco'

beforeAll(registerLanguages)

describe('detectLanguage', () => {
    it.each([
        ['src/app.tsx', 'typescript'],
        ['index.mjs', 'javascript'],
        ['package.json', 'json'],
        ['tsconfig.jsonc', 'json'],
        ['main.go', 'go'],
        ['lib.rs', 'rust'],
        ['Main.JAVA', 'java'],
        ['deploy.yml', 'yaml'],
        ['Dockerfile', 'dockerfile'],
        ['docker/Dockerfile', 'dockerfile'],
        ['Cargo.toml', 'ini'],
        ['App.vue', 'html'],
        ['.zshrc', 'shell'],
        ['a\\b\\query.sql', 'sql'],
        ['LICENSE', 'plaintext'],
        ['notes.unknown', 'plaintext'],
    ])('maps %s to %s', (fileName, language) => {
        expect(detectLanguage(fileName)).toBe(language)
    })
})

describe('JSON highlighting', () => {
    const tokensOf = (text: string) =>
        monaco.editor
            .tokenize(text, 'json')
            .map((line) => line.map((t) => t.type.replace(/\.json$/, '')))

    it('tells keys, values and comments apart', () => {
        const [line] = tokensOf('{"a": "b", "c": 1, "d": true} // note')
        expect(line).toEqual(
            expect.arrayContaining([
                'string.key',
                'string.value',
                'number',
                'keyword',
                'comment',
            ])
        )
    })

    it('knows keys from values in nested objects and arrays', () => {
        const text = '{"a": ["b", {"c": "d"}, "e"], "f": {"g": "h"}, "i": 1}'
        const [line] = monaco.editor.tokenize(text, 'json')
        const strings = line
            .filter((t) => t.type.startsWith('string'))
            .map((t) => `${text[t.offset + 1]} ${t.type.split('.')[1]}`)
        expect(strings).toEqual([
            'a key',
            'b value',
            'c key',
            'd value',
            'e value',
            'f key',
            'g key',
            'h value',
            'i key',
        ])
    })

    it('carries block comments over lines', () => {
        const lines = tokensOf('/* one\n"two"\n*/ 3')
        expect(lines[1]).toEqual(['comment'])
        expect(lines[2]).toContain('number')
    })
})
