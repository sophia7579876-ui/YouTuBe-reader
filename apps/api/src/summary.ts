import type { SummaryLookup, SummaryState, VideoSummary } from '@atlas/shared'
import type { Cache } from './cache.ts'
import { ApiError } from './service.ts'
import { safeBase } from './transport.ts'

export const DEFAULT_MONICA = 'http://127.0.0.1:8787'
/** One search returns at most 100 videos, so one lookup covers a whole result list. */
export const MAX_SUMMARY_LOOKUP = 100
const LANGUAGE = 'zh-CN'
// A summary is paid for once; the video it describes does not change, so keep it long.
const TTL = 90 * 24 * 3600_000
// monica-api waits up to 180 s per attempt and may retry once.
const TIMEOUT_MS = 400_000

type MonicaReply = {summary?: unknown; billing?: {charged?: unknown}; error?: {message?: unknown}}

/** Video summaries from the local monica-api service (tools/monica-api), cached in SQLite per video. */
export class Summarizer {
  readonly base: string
  constructor(base: string, private readonly cache: Cache, private readonly key = '', private readonly timeoutMs = TIMEOUT_MS) {
    this.base = safeBase(base)
  }
  private identity(id: string) { return ['summary-v1', 'monica', id, LANGUAGE] }
  state(id: string): SummaryState {
    return {saved: this.cache.peek<VideoSummary>(this.identity(id)), pending: this.cache.loading(this.identity(id))}
  }
  /** Stored summaries only, for a whole result list; never calls Monica. */
  lookup(ids: readonly string[]): SummaryLookup {
    return Object.fromEntries(ids.flatMap(id => {
      const saved = this.cache.peek<VideoSummary>(this.identity(id))
      return saved ? [[id, saved]] : []
    }))
  }
  /** Concurrent calls for one video share a single upstream request, so a double click is charged once. */
  create(id: string) { return this.cache.get(this.identity(id), TTL, () => this.request(id)) }

  private async request(id: string): Promise<VideoSummary> {
    let response: Response
    try {
      response = await fetch(new URL('/v1/youtube/summarize', this.base), {
        method: 'POST',
        headers: {'content-type': 'application/json', ...(this.key ? {authorization: 'Bearer ' + this.key} : {})},
        body: JSON.stringify({video_id: id, language: LANGUAGE}),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      if ((error as Error).name === 'TimeoutError') {
        throw new ApiError('SUMMARY_TIMEOUT', 'Monica 摘要等待超时，请稍后重试。', 504, ['超过 4 小时的视频常因 Monica 网关超时而失败。'])
      }
      throw new ApiError('SUMMARY_UNAVAILABLE', '无法连接 Monica 摘要服务（' + this.base + '）。', 503,
        ['请先在 tools/monica-api 目录运行 npm start，或用 MONICA_API_URL 指向已启动的服务。'])
    }
    const reply = await response.json().catch(() => null) as MonicaReply | null
    if (response.status === 401) throw new ApiError('SUMMARY_AUTH', 'Monica 摘要服务拒绝了密钥，请检查 MONICA_API_KEY。', 502)
    if (!response.ok || typeof reply?.summary !== 'string' || !reply.summary.trim()) {
      const detail = typeof reply?.error?.message === 'string' ? reply.error.message.slice(0, 200) : 'HTTP ' + response.status
      throw new ApiError('SUMMARY_FAILED', 'Monica 未能生成摘要：' + detail, 502,
        /504|timeout|gateway/i.test(detail) ? ['超过 4 小时的视频常因 Monica 网关超时而失败。'] : [])
    }
    const charged = reply.billing?.charged
    return {videoId: id, language: LANGUAGE, text: reply.summary.trim(), source: 'monica',
      collectedAt: new Date().toISOString(), charged: typeof charged === 'number' ? charged : null}
  }
}
