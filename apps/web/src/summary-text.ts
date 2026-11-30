export type SummaryBlock =
  | {kind: 'heading'; text: string}
  | {kind: 'paragraph'; text: string}
  | {kind: 'list'; ordered: boolean; items: string[]}

/**
 * Reads the small Markdown subset Monica summaries use (headings, bullet and numbered lists, paragraphs).
 * The result is rendered as React text, so summary content never becomes HTML.
 */
export function summaryBlocks(text: string): SummaryBlock[] {
  const blocks: SummaryBlock[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    const item = /^(?:([-*•+])|\d+[.)、])\s+(.+)$/.exec(line)
    const last = blocks.at(-1)
    if (heading) blocks.push({kind: 'heading', text: heading[1].replace(/\s*#+$/, '')})
    else if (item) {
      const ordered = !item[1]
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(item[2])
      else blocks.push({kind: 'list', ordered, items: [item[2]]})
    } else blocks.push({kind: 'paragraph', text: line})
  }
  return blocks
}

/** Splits `**bold**` runs so the caller can wrap them; every other character stays literal text. */
export function boldRuns(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/).filter(Boolean)
    .map(part => /^\*\*[^*]+\*\*$/.test(part) ? {bold: true, text: part.slice(2, -2)} : {bold: false, text: part})
}
