// 本地词项检索。中文按双字片段匹配，技术词按完整词匹配。
const docsByItems = new WeakMap()
const MAX_QUERY_LENGTH = 1200
const QUERY_FILLER = /(?:请问|帮我|请帮|可以|能否|一下|的话|做什么|怎么样|怎么|什么|如何|是不是|吗$|吧$|了$)/gu
const ENGLISH_FILLER = new Set(['a', 'an', 'and', 'before', 'can', 'do', 'for', 'how', 'i', 'is', 'of', 'please', 'should', 'the', 'to', 'use', 'what', 'you'])
const GENERIC_INTENT = new Set(['执行', '检查', '继续', '开始', '看看', '问题', '处理'])

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().trim()
}

function terms(text) {
  const out = new Set()
  for (const token of text.match(/[\p{Script=Han}]+|[a-z0-9]+(?:[_.+#/-][a-z0-9]+)*/gu) ?? []) {
    if (/^\p{Script=Han}/u.test(token)) {
      const characters = [...token]
      for (let i = 1; i < characters.length; i += 1) out.add(characters[i - 1] + characters[i])
    } else if (token.length >= 2 && !ENGLISH_FILLER.has(token)) {
      out.add(token)
    }
  }
  return out
}

function index(items) {
  const cached = docsByItems.get(items)
  if (cached) return cached
  const frequency = new Map()
  const documents = items.map((item) => {
    const text = normalize(item.text)
    const tags = item.tags.map(normalize)
    const words = terms([text, ...tags].join(' '))
    for (const term of words) frequency.set(term, (frequency.get(term) ?? 0) + 1)
    return { item, text, tags, words }
  })
  const result = { documents, frequency }
  docsByItems.set(items, result)
  return result
}

export function rankMemories(items, query, { automatic = false, include = () => true } = {}) {
  const needle = normalize(query.slice(0, MAX_QUERY_LENGTH))
  const intent = needle.replace(QUERY_FILLER, ' ').trim()
  const queryTerms = [...terms(intent)]
  const { documents, frequency } = index(items)
  const weights = queryTerms.map((term) => 1 + Math.log((items.length + 1) / ((frequency.get(term) ?? 0) + 1)))
  const possible = weights.reduce((sum, weight) => sum + weight, 0)
  const matches = []
  for (const { item, text, tags, words } of documents) {
    if (!include(item)) continue
    if (!automatic && needle !== '' && item.id.toLowerCase() === needle) return [{ item, match: 'id' }]
    if (needle === '') {
      if (!automatic) matches.push({ item, match: 'recent', score: 0 })
      continue
    }
    if (!automatic || queryTerms.length > 0) {
      if (tags.includes(needle)) {
        matches.push({ item, match: 'exact-tag', score: 8 })
        continue
      }
      if (tags.some((tag) => tag.includes(needle))) {
        matches.push({ item, match: 'tag', score: 7 })
        continue
      }
      if (text.includes(needle)) {
        matches.push({ item, match: 'text', score: 6 })
        continue
      }
    }
    if (queryTerms.length === 1 && intent !== needle && intent === queryTerms[0] && !GENERIC_INTENT.has(intent)
      && (text.includes(intent) || tags.includes(intent))) {
      matches.push({ item, match: 'related', score: 2 })
      continue
    }
    let hits = 0
    let weight = 0
    for (const [i, term] of queryTerms.entries()) {
      if (!words.has(term)) continue
      hits += 1
      weight += weights[i]
    }
    if (hits >= 2 && weight / possible >= (automatic ? 0.45 : 0.35)) {
      matches.push({ item, match: 'related', score: 2 + weight / possible })
    }
  }
  return matches.sort((a, b) => b.score - a.score || b.item.created.localeCompare(a.item.created))
}

export function watchRecall(ctx, ready, snapshot, render) {
  if (typeof ctx.on !== 'function' || typeof ctx.systemPrompt.context !== 'function') return
  const sessions = new WeakMap()
  const offClaim = ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const session = agent?.session
    if (!session || typeof session !== 'object' || message?.source?.kind !== 'user') return
    const query = (message.content ?? []).filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text).join('\n').trim().slice(0, MAX_QUERY_LENGTH)
    const lastQuery = sessions.get(session)?.lastQuery ?? ''
    const continuation = /^(?:请)?(?:继续(?:上次的?(?:工作|任务)?|吧)?|接着(?:上次的?(?:工作|任务)?|做|吧)?|continue|carry on)[\s.!。！]*$/i.test(query)
    sessions.set(session, { turn, query: continuation ? lastQuery : query, lastQuery: continuation || !query ? lastQuery : query })
  })
  const offTurn = ctx.on('session/event', (session, event) => {
    const state = sessions.get(session)
    if (event.type === 'turn/end' && state?.turn === event.data.turn) state.query = ''
  })
  const offStep = ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (sessions.get(agent?.session)?.query) await ready()
    return next()
  })
  const offContext = ctx.systemPrompt.context({
    name: 'cyrene:memory-recall',
    order: 120,
    interpolate: false,
    text: ({ agent, session = agent?.session } = {}) => {
      const state = sessions.get(session)
      if (!state?.query) return ''
      const version = snapshot()
      const cwd = session.header?.cwd
      if (state.version !== version || state.cwd !== cwd) {
        state.text = render(state.query, cwd)
        state.version = version
        state.cwd = cwd
      }
      return state.text
    },
  })
  return () => {
    offClaim?.()
    offTurn?.()
    offStep?.()
    offContext?.()
  }
}
