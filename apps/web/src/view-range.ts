/** A view-count range typed by the user for choosing which videos get summaries. Empty bounds are open. */
export type ViewRangeInput = {min: string; max: string}
export type ViewRange = {min: number | null; max: number | null; error: string | null}

const units: Record<string, number> = {'': 1, k: 1e3, '千': 1e3, w: 1e4, '万': 1e4, m: 1e6, '百万': 1e6, '亿': 1e8}

/** Reads counts the way people type them: 50000, 5万, 1.2w, 3k, 2M, 1亿, 100,000. Empty means no bound. */
export function parseCount(text: string): number | null | undefined {
  const value = text.trim().toLowerCase().replace(/[,，\s]|次|播放/g, '')
  if (!value) return null
  const match = /^(\d+(?:\.\d+)?)(k|千|w|万|m|百万|亿)?$/.exec(value)
  return match ? Math.round(Number(match[1]) * units[match[2] ?? '']) : undefined
}

export function readRange(input: ViewRangeInput): ViewRange {
  const min = parseCount(input.min)
  const max = parseCount(input.max)
  if (min === undefined) return {min: null, max: null, error: '下限无法识别，可以写 50000、5万、1.2w、3k 这类格式。'}
  if (max === undefined) return {min: null, max: null, error: '上限无法识别，可以写 50000、5万、1.2w、3k 这类格式。'}
  if (min !== null && max !== null && min > max) return {min, max, error: '下限不能大于上限。'}
  return {min, max, error: null}
}

export const bounded = (range: ViewRange) => range.min !== null || range.max !== null

/** Both bounds are inclusive. With any bound set, a video whose view count is unknown does not match. */
export function withinViews(views: number | null, range: ViewRange) {
  if (range.error) return false
  if (!bounded(range)) return true
  return views !== null && (range.min === null || views >= range.min) && (range.max === null || views <= range.max)
}

export const rangePresets: {label: string; min: string; max: string}[] = [
  {label: '不限', min: '', max: ''},
  {label: '1万以下', min: '', max: '1万'},
  {label: '1万–10万', min: '1万', max: '10万'},
  {label: '10万–100万', min: '10万', max: '100万'},
  {label: '100万以上', min: '100万', max: ''},
]
