import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import test from 'node:test'
import type { AddressInfo } from 'node:net'
import type { Envelope, SummaryLookup, SummaryState, VideoSummary } from '@atlas/shared'
import { createApp } from '../apps/api/src/app.ts'
import { boldRuns, summaryBlocks } from '../apps/web/src/summary-text.ts'
import { parseCount, readRange, withinViews } from '../apps/web/src/view-range.ts'

type Reply = {status?: number; body: unknown; delayMs?: number}
async function monica(reply: (body: Record<string, unknown>, req: IncomingMessage) => Reply) {
  const calls: Record<string, unknown>[] = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    calls.push({...body, path: req.url, auth: req.headers.authorization ?? null})
    const response = reply(body, req)
    if (response.delayMs) await new Promise(resolve => setTimeout(resolve, response.delayMs))
    res.writeHead(response.status ?? 200, {'content-type': 'application/json'}).end(JSON.stringify(response.body))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, calls, close: () => server.close()}
}
const generate = {method: 'POST' as const, headers: {'x-atlas-action': 'summarize'}}

test('summary is generated once through monica-api, then served from SQLite without another charge', async t => {
  const upstream = await monica(body => ({delayMs: 30,
    body: {video_id: body.video_id, summary: '## 摘要\n讲了 **重点**。\n', billing: {charged: 100}}}))
  const app = createApp({db: ':memory:', monica: upstream.url, monicaKey: 'secret'})
  t.after(async () => { await app.close(); upstream.close() })
  const url = '/api/videos/mGnWFfMBvm0/summary'

  assert.deepEqual((await app.inject(url)).json<SummaryState>(), {saved: null, pending: false})
  assert.equal((await app.inject({...generate, url, headers: {}})).statusCode, 403, 'POST without the marker header is refused')
  assert.equal(upstream.calls.length, 0)

  const [first, second] = await Promise.all([app.inject({...generate, url}), app.inject({...generate, url})])
  assert.equal(upstream.calls.length, 1, 'concurrent clicks share one paid request')
  assert.deepEqual(upstream.calls[0], {video_id: 'mGnWFfMBvm0', language: 'zh-CN', path: '/v1/youtube/summarize', auth: 'Bearer secret'})
  const made = first.json<Envelope<VideoSummary>>()
  assert.equal(first.statusCode, 200)
  assert.equal(made.cached, false)
  assert.deepEqual({...made.data, collectedAt: ''},
    {videoId: 'mGnWFfMBvm0', language: 'zh-CN', text: '## 摘要\n讲了 **重点**。', source: 'monica', collectedAt: '', charged: 100})
  assert.equal(second.json<Envelope<VideoSummary>>().data.text, made.data.text)

  const state = (await app.inject(url)).json<SummaryState>()
  assert.equal(state.pending, false)
  assert.equal(state.saved?.cached, true)
  assert.equal(state.saved?.data.text, made.data.text)
  assert.equal((await app.inject({...generate, url})).json<Envelope<VideoSummary>>().cached, true)
  assert.equal(upstream.calls.length, 1)
  assert.equal((await app.inject({...generate, url: '/api/videos/bad/summary'})).statusCode, 400)
})

test('summary reports a running generation, an absent service and upstream failures without caching them', async t => {
  let fail = true
  const upstream = await monica(() => fail
    ? {status: 502, body: {error: {message: 'monica summarize HTTP 504: gateway timeout'}}}
    : {delayMs: 80, body: {summary: '内容', billing: {charged: null}}})
  const app = createApp({db: ':memory:', monica: upstream.url})
  const closed = await monica(() => ({body: {}}))
  closed.close()
  const offline = createApp({db: ':memory:', monica: closed.url})
  t.after(async () => { await app.close(); await offline.close(); upstream.close() })
  const url = '/api/videos/UUg5oij7ptw/summary'

  const failed = await app.inject({...generate, url})
  assert.equal(failed.statusCode, 502)
  assert.equal(failed.json().error, 'SUMMARY_FAILED')
  assert.match(failed.json().message, /504/)
  assert.match(failed.json().reasons[0], /4 小时/)
  assert.equal(upstream.calls[0].auth, null, 'no key configured, no Authorization header')

  fail = false
  const running = app.inject({...generate, url})
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.deepEqual((await app.inject(url)).json<SummaryState>(), {saved: null, pending: true})
  const done = (await running).json<Envelope<VideoSummary>>()
  assert.equal(done.data.charged, null)
  assert.equal(upstream.calls.length, 2, 'the failure was not cached')

  const down = await offline.inject({...generate, url})
  assert.equal(down.statusCode, 503)
  assert.equal(down.json().error, 'SUMMARY_UNAVAILABLE')
  assert.match(down.json().reasons[0], /npm start/)
})

test('summary lookup returns stored summaries for a result list without calling Monica', async t => {
  const upstream = await monica(body => ({body: {summary: '摘要 ' + body.video_id, billing: {charged: 100}}}))
  const app = createApp({db: ':memory:', monica: upstream.url})
  t.after(async () => { await app.close(); upstream.close() })
  await app.inject({...generate, url: '/api/videos/mGnWFfMBvm0/summary'})
  assert.equal(upstream.calls.length, 1)

  const found = await app.inject('/api/summaries?ids=mGnWFfMBvm0,UUg5oij7ptw,mGnWFfMBvm0')
  assert.equal(found.statusCode, 200)
  const saved = found.json<SummaryLookup>()
  assert.deepEqual(Object.keys(saved), ['mGnWFfMBvm0'])
  assert.equal(saved.mGnWFfMBvm0.cached, true)
  assert.equal(saved.mGnWFfMBvm0.data.text, '摘要 mGnWFfMBvm0')
  assert.equal(upstream.calls.length, 1, 'lookup never generates')

  const many = Array.from({length: 101}, (_, i) => 'abcdefghi' + i.toString(36).padStart(2, '0')).join(',')
  for (const ids of ['', 'bad', many]) {
    assert.equal((await app.inject('/api/summaries?ids=' + ids)).statusCode, 400, 'ids=' + ids.slice(0, 20))
  }
  assert.equal((await app.inject('/api/summaries')).statusCode, 400)
})

test('summary text keeps the Markdown subset as plain text blocks', () => {
  assert.deepEqual(summaryBlocks('## 摘要\n\n这是 **要点**。\n- 一\n- 二\n1. 甲\n2) 乙\n普通 <b>不是标签</b>\n### 结尾 ##'), [
    {kind: 'heading', text: '摘要'},
    {kind: 'paragraph', text: '这是 **要点**。'},
    {kind: 'list', ordered: false, items: ['一', '二']},
    {kind: 'list', ordered: true, items: ['甲', '乙']},
    {kind: 'paragraph', text: '普通 <b>不是标签</b>'},
    {kind: 'heading', text: '结尾'},
  ])
  assert.deepEqual(boldRuns('a **b** c ** d'), [
    {bold: false, text: 'a '}, {bold: true, text: 'b'}, {bold: false, text: ' c ** d'},
  ])
})

test('summary view range reads typed counts and keeps both bounds inclusive', () => {
  assert.deepEqual(['', '50000', '100,000', '5万', '1.2w', '3k', '2M', '1亿', '10万次', ' 8 千 '].map(parseCount),
    [null, 50000, 100000, 50000, 12000, 3000, 2000000, 100000000, 100000, 8000])
  assert.deepEqual(['abc', '5万万', '-1', '1e5'].map(parseCount), [undefined, undefined, undefined, undefined])

  const range = readRange({min: '1万', max: '10万'})
  assert.deepEqual(range, {min: 10000, max: 100000, error: null})
  assert.deepEqual([9999, 10000, 100000, 100001, null].map(views => withinViews(views, range)), [false, true, true, false, false])
  assert.equal(withinViews(null, readRange({min: '', max: ''})), true, 'no bound keeps videos with unknown views')
  assert.equal(withinViews(5, readRange({min: '', max: '1万'})), true)
  assert.match(readRange({min: '10万', max: '1万'}).error!, /下限不能大于上限/)
  assert.match(readRange({min: 'x', max: ''}).error!, /下限无法识别/)
  assert.equal(withinViews(50000, readRange({min: 'x', max: ''})), false)
})
