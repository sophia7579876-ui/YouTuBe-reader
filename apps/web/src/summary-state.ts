import { useEffect, useRef, useState } from 'react'
import type { Envelope, SummaryLookup, VideoSummary } from '@atlas/shared'
import { createSummary, RequestError, request } from './lib.ts'
import type { ViewRangeInput } from './view-range.ts'

// Errors that would repeat for every remaining video, so the batch stops at the first one.
const FATAL = new Set(['SUMMARY_UNAVAILABLE', 'SUMMARY_AUTH'])

/** Summaries for a search result list: stored ones load for free, missing ones are generated on request, one at a time. */
export function useListSummaries(ids: readonly string[]) {
  const [items, setItems] = useState<Record<string, Envelope<VideoSummary>>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [fatal, setFatal] = useState('')
  // Kept here rather than in the page so the range survives a visit to a detail page.
  const [range, setRange] = useState<ViewRangeInput>({min: '', max: ''})
  const [progress, setProgress] = useState<{done: number; total: number; failed: number; current: string | null}>()
  const batch = useRef<AbortController | null>(null)
  const key = ids.join(',')

  useEffect(() => {
    if (!key) return
    const abort = new AbortController()
    request<SummaryLookup>('/summaries?ids=' + key, abort.signal)
      .then(saved => setItems(previous => ({...previous, ...saved})))
      // Stored summaries are a convenience; generation still works and reports its own errors.
      .catch(() => {})
    return () => abort.abort()
  }, [key])
  useEffect(() => () => batch.current?.abort(), [])

  async function generate(targets: readonly string[]) {
    const todo = targets.filter(id => !items[id])
    if (!todo.length) return
    batch.current?.abort()
    const controller = new AbortController()
    batch.current = controller
    let failed = 0
    setFatal('')
    for (const [i, id] of todo.entries()) {
      setProgress({done: i, total: todo.length, failed, current: id})
      try {
        const made = await createSummary(id, controller.signal)
        setItems(previous => ({...previous, [id]: made}))
        setErrors(({[id]: _, ...rest}) => rest)
      } catch (cause) {
        if (controller.signal.aborted) return
        if (cause instanceof RequestError && cause.code && FATAL.has(cause.code)) {
          setFatal(cause.message)
          setProgress(undefined)
          return
        }
        failed++
        setErrors(previous => ({...previous, [id]: (cause as Error).message}))
      }
    }
    setProgress({done: todo.length, total: todo.length, failed, current: null})
  }
  function stop() {
    batch.current?.abort()
    setProgress(undefined)
  }
  const running = !!progress && progress.done < progress.total
  return {items, errors, fatal, progress, running, generate, stop, range, setRange,
    missing: (list: readonly string[]) => list.filter(id => !items[id])}
}
export type ListSummaries = ReturnType<typeof useListSummaries>
