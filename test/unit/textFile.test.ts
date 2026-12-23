import {
    mkdirSync,
    mkdtempSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
    assertSafeToWrite,
    decodeBlob,
    encodeText,
    workingTreeUsesCrlf,
} from '../../src/utils/textFile'

describe('decodeBlob / encodeText', () => {
    it.each(['a\nb\n', 'a\r\nb\r\n', '\uFEFFa\r\nb', ''])(
        'round-trips %j',
        (text) => {
            const bytes = Buffer.from(text, 'utf8')
            const decoded = decodeBlob(bytes)
            const edited = decoded.text.replaceAll('\r\n', '\n')
            expect(Buffer.from(encodeText(edited, decoded))).toEqual(bytes)
        }
    )

    it.each([
        ['binary', Buffer.from([1, 0, 2]), 'it is binary'],
        ['Latin-1', Buffer.from('caf\xe9', 'latin1'), 'it is not UTF-8 text'],
        ['old Mac', Buffer.from('a\rb'), /carriage returns/],
    ])('refuses %s content', (_name, bytes, message) => {
        expect(() => decodeBlob(bytes)).toThrow(message)
    })
})

describe('files on disk', () => {
    let tmp: string
    let repo: string
    beforeEach(() => {
        tmp = mkdtempSync(join(tmpdir(), 'merge-pro-'))
        repo = join(tmp, 'repo')
        mkdirSync(repo)
        writeFileSync(join(tmp, 'outside.txt'), 'keep me\r\n')
    })
    afterEach(() => {
        rmSync(tmp, { recursive: true, force: true })
    })

    it('reports the line endings, or undefined for a missing file', async () => {
        expect(await workingTreeUsesCrlf(join(tmp, 'outside.txt'))).toBe(true)
        expect(await workingTreeUsesCrlf(join(tmp, 'nope'))).toBeUndefined()
    })

    it('allows regular and missing files inside the repository', async () => {
        writeFileSync(join(repo, 'a'), '')
        await expect(assertSafeToWrite(join(repo, 'a'), repo)).resolves.toBe(
            undefined
        )
        await expect(assertSafeToWrite(join(repo, 'b'), repo)).resolves.toBe(
            undefined
        )
    })

    it('refuses to write through a symlinked file', async () => {
        symlinkSync(join(tmp, 'outside.txt'), join(repo, 'link'))
        await expect(
            assertSafeToWrite(join(repo, 'link'), repo)
        ).rejects.toThrow('not a regular file')
    })

    it('refuses to write through a symlinked folder', async () => {
        symlinkSync(tmp, join(repo, 'dir'))
        await expect(
            assertSafeToWrite(join(repo, 'dir', 'outside.txt'), repo)
        ).rejects.toThrow('outside the repository')
    })
})
