import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative } from 'node:path'

const BOM = '\uFEFF'

/** The message completes the sentence "MergePro can't merge X because …". */
export class UnsupportedFileError extends Error {}

export interface DecodedBlob {
    text: string
    hasBom: boolean
    usesCrlf: boolean
}

export function decodeBlob(bytes: Uint8Array): DecodedBlob {
    if (bytes.includes(0)) throw new UnsupportedFileError('it is binary')
    let text: string
    try {
        text = new TextDecoder('utf-8', {
            fatal: true,
            ignoreBOM: true,
        }).decode(bytes)
    } catch {
        throw new UnsupportedFileError('it is not UTF-8 text')
    }
    if (/\r(?!\n)/.test(text)) {
        throw new UnsupportedFileError(
            'it uses carriage returns that are not line endings'
        )
    }
    const hasBom = text.startsWith(BOM)
    if (hasBom) text = text.slice(BOM.length)
    return { text, hasBom, usesCrlf: usesCrlf(text) }
}

function usesCrlf(text: string): boolean {
    const total = text.split('\n').length - 1
    return total > 0 && (text.split('\r\n').length - 1) * 2 > total
}

/** Restores the BOM and line endings that the editor normalizes away. */
export function encodeText(
    content: string,
    format: { hasBom: boolean; usesCrlf: boolean }
): Uint8Array {
    const normalized = content.replaceAll('\r\n', '\n')
    const text = format.usesCrlf
        ? normalized.replaceAll('\n', '\r\n')
        : normalized
    return Buffer.from((format.hasBom ? BOM : '') + text, 'utf8')
}

/**
 * Line endings of the working-tree file, which can differ from the index
 * (core.autocrlf). Undefined when the file is missing.
 */
export async function workingTreeUsesCrlf(
    fsPath: string
): Promise<boolean | undefined> {
    try {
        return usesCrlf(await readFile(fsPath, 'utf8'))
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw err
    }
}

/**
 * Writing through a link would change a file the user never opened, so only
 * regular files that really live inside the repository may be saved.
 */
export async function assertSafeToWrite(
    fsPath: string,
    repoRoot: string
): Promise<void> {
    const [root, parent] = await Promise.all([
        realpath(repoRoot),
        realpath(dirname(fsPath)),
    ])
    const rel = relative(root, parent)
    if (isAbsolute(rel) || /^\.\.([\\/]|$)/.test(rel)) {
        throw new Error('the file is outside the repository')
    }
    try {
        if (!(await lstat(fsPath)).isFile()) {
            throw new Error('the path is not a regular file')
        }
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
}
