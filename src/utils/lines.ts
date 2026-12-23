export function splitLines(text: string): string[] {
    const lines = text.replaceAll('\r\n', '\n').split('\n')
    if (lines.at(-1) === '') lines.pop()
    return lines
}

export function linesEqual(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i])
}

/** `target.push(...lines)` overflows the call stack on very large arrays. */
export function appendLines(target: string[], lines: string[]): void {
    for (const line of lines) target.push(line)
}
