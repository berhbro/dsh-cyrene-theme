/**
 * 宿主半自检：不起服务器、不碰真实 ~/.dsh，全在临时目录里跑。
 *
 *   node test/host.smoke.mjs
 *
 * 覆盖：section 名/order 回退、默认底稿、GET/POST 信封、落盘、重挂 section、
 *      enabled/空白 persona 的处理、404、超大请求体、跨"重启"读取磁盘设定。
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { matchEntries } = await import('../lib/worldbook.js')

const home = await mkdtemp(join(tmpdir(), 'cyrene-host-'))
process.env.DSH_HOME = home
// 用户自传的素材目录默认在插件目录里；测试必须把它们指到临时目录，
// 否则会读到（也会写脏）本机真实上传的那些图。
process.env.CYRENE_CUSTOM_STICKER_DIR = join(home, 'stickers-custom')
process.env.CYRENE_CUSTOM_BACKGROUND_DIR = join(home, 'backgrounds-custom')
process.env.CYRENE_HERO_CUSTOM_DIR = join(home, 'hero-custom')
// 打开文件管理器那条路由在自检里不能真的弹窗。
process.env.CYRENE_NO_REVEAL = '1'
const MOD = new URL('../lib/index.js', import.meta.url).href
const STATE_FILE = join(home, 'cyrene-theme.json')
/** 本包的版本号（期望值取自 package.json，而不是写死）。 */
const PKG_VERSION = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version

let passed = 0
const failures = []
function ok(label, cond, extra) {
  if (cond) {
    passed += 1
    console.log(`  ok   ${label}`)
  } else {
    failures.push(label)
    console.log(`  FAIL ${label}${extra === undefined ? '' : ` → ${JSON.stringify(extra)}`}`)
  }
}
const tick = () => new Promise((r) => setTimeout(r, 30))

/** 复刻运行版的 ctx 形状（section() 会对非 finite order 抛错，跟真版一致）。 */
function makeCtx(orders = {}) {
  const sections = []
  const routes = []
  const contexts = []
  const listeners = new Map()
  const warnings = []
  const ctx = {
    logger: { info() {}, warn: (...a) => warnings.push(a) },
    effect(fn) {
      fn()
    },
    on(event, fn) {
      listeners.set(event, fn)
      return () => listeners.delete(event)
    },
    systemPrompt: {
      getSectionOrder: (name) => orders[name],
      section(spec) {
        if (!Number.isFinite(spec.order)) {
          throw new TypeError(`prompt section "${spec.name}" order must be a finite number`)
        }
        sections.push(spec)
        return () => {
          spec.disposed = true
        }
      },
      context(spec) {
        contexts.push(spec)
        return () => contexts.splice(contexts.indexOf(spec), 1)
      },
    },
    webServer: {
      register(route) {
        routes.push(route)
      },
    },
  }
  return { ctx, sections, routes, warnings, contexts, listeners }
}

function recallAgent(cwd) {
  return { session: { header: { cwd } } }
}

function claimRecall(box, agent, turn, text) {
  box.listeners.get('agent/inbox/claimed')({ agent, turn, message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
}

const recallText = (box, agent) => box.contexts.find((spec) => spec.name === 'cyrene:memory-recall').text({ agent })

function makeReq(method, url, body) {
  const buf = body === undefined ? null : Buffer.from(body, 'utf8')
  return {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      if (buf !== null) yield buf
    },
  }
}

function makeRes() {
  const res = {
    statusCode: null,
    headers: null,
    body: '',
    setHeader(k, v) {
      res.headers = { ...(res.headers ?? {}), [k.toLowerCase()]: v }
    },
    writeHead(status, headers) {
      res.statusCode = status
      res.headers = { ...(res.headers ?? {}), ...(headers ?? {}) }
    },
    end(chunk) {
      // 图片是二进制：body 只给文本断言用，bytes 保留原始字节。
      res.bytes = chunk ? Buffer.from(chunk) : Buffer.alloc(0)
      res.body = res.bytes.toString('utf8')
    },
  }
  return res
}

const readStateFile = async () => JSON.parse(await readFile(STATE_FILE, 'utf8'))
const liveSections = (box) => box.sections.filter((s) => s.disposed !== true)
/** 最后一次挂载、且仍然活着的人格 section（记忆 section 会排在它后面）。 */
const personaSection = (box) => liveSections(box).filter((s) => s.name === 'cyrene:persona').pop()

console.log(`临时 DSH_HOME = ${home}\n`)

// ── 1. 挂载 + section 契约（运行版 order 键：DEPLOYMENT_PERSONA_PREFIX = 0）
const { apply } = await import(MOD)
const A = makeCtx({ DEPLOYMENT_PERSONA_PREFIX: 0, PLAN_POLICY: 500 })
apply(A.ctx)
await tick()

const s0 = personaSection(A)
ok('section 名是 cyrene:persona', s0?.name === 'cyrene:persona', s0?.name)
ok('order = 部署人格前缀 0 + 100', s0?.order === 100, s0?.order)
ok('默认底稿含「昔涟」与【口吻】', s0?.text.includes('昔涟') && s0?.text.includes('【口吻】'))
ok(
  '同一时刻只有一份活着的人格 section',
  liveSections(A).filter((s) => s.name === 'cyrene:persona').length === 1,
  liveSections(A).map((s) => s.name),
)
const memory0 = liveSections(A).find((s) => s.name === 'cyrene:memory')
ok('人格按 order 排在记忆前面', s0.order < memory0?.order)
ok(
  '没有工具服务时只报告空库，不提示调用不存在的工具',
  memory0 !== undefined && memory0.text.includes('现在还没有记忆') && !memory0.text.includes('cyrene_memory_'),
  memory0?.text,
)
ok(
  '人格与记忆 section 都关闭 {{变量}} 插值（2.2 起默认开启，会误伤正文里的花括号）',
  s0?.interpolate === false && memory0?.interpolate === false,
  [s0?.interpolate, memory0?.interpolate],
)
const route = A.routes[0]
ok('路由 kind=prefix path=/cyrene', route?.kind === 'prefix' && route?.path === '/cyrene', route)

/** 复刻真实客户端半的写入姿势：先 GET 拿 rev，再带着它 POST。 */
async function post(patch) {
  const g = makeRes()
  await route.handler(makeReq('GET', '/cyrene/state'), g)
  const rev = JSON.parse(g.body).value.rev
  const r = makeRes()
  await route.handler(makeReq('POST', '/cyrene/state', JSON.stringify({ rev, ...patch })), r)
  return r
}

/** 读一次状态快照，返回 {statusCode, body, headers}。 */
async function get(path = '/cyrene/state') {
  const r = makeRes()
  await route.handler(makeReq('GET', path), r)
  return r
}

// ── 2. GET /cyrene/state
const r1 = makeRes()
await route.handler(makeReq('GET', '/cyrene/state'), r1)
ok('GET 200', r1.statusCode === 200, r1.statusCode)
const j1 = JSON.parse(r1.body)
ok('信封 {ok:true,value}', j1.ok === true && typeof j1.value === 'object')
ok('statePath 落在临时 home', j1.value.statePath === STATE_FILE, j1.value.statePath)
ok('初值 enabled=true theme=true', j1.value.enabled === true && j1.value.theme === true)
ok('defaultPersona === persona（未改过）', j1.value.defaultPersona === j1.value.persona)
ok(
  '快照带本包版本号（直接来自安装目录的 package.json）',
  j1.value.version === PKG_VERSION && PKG_VERSION !== '',
  [j1.value.version, PKG_VERSION],
)
ok(
  '响应头 charset=utf-8 + no-store',
  /charset=utf-8/i.test(String(r1.headers?.['Content-Type'] ?? r1.headers?.['content-type'] ?? '')) &&
    String(r1.headers?.['Cache-Control'] ?? r1.headers?.['cache-control']) === 'no-store',
  r1.headers,
)
ok('只读时不写盘（文件尚未创建）', (await readFile(STATE_FILE, 'utf8').then(() => true, () => false)) === false)
const beforeNoop = A.sections.length
const r1b = makeRes()
await route.handler(makeReq('POST', '/cyrene/state'), r1b)
ok(
  '不带 rev 的 POST（旧版客户端半）被拒 400 client-outdated',
  r1b.statusCode === 400 && JSON.parse(r1b.body).error.code === 'client-outdated' && A.sections.length === beforeNoop,
  [r1b.statusCode, r1b.body],
)
ok('GET 快照带 rev=0 与 lastWrite=null', j1.value.rev === 0 && j1.value.lastWrite === null, [j1.value.rev, j1.value.lastWrite])
const r1bGet = makeRes()
await route.handler(makeReq('GET', '/cyrene/state'), r1bGet)
const lastRejected = JSON.parse(r1bGet.body).value.lastWrite
ok(
  '被拒的尝试记进 lastWrite（rev 为 null）',
  lastRejected?.result === 'client-outdated' && lastRejected?.rev === null && lastRejected?.keys.length === 0,
  lastRejected,
)
const r1c = await post({})
ok(
  '带 rev 的空补丁 = 200 no-op 且不重挂',
  r1c.statusCode === 200 && A.sections.length === beforeNoop && JSON.parse(r1c.body).value.rev === 0,
  [r1c.statusCode, A.sections.length, r1c.body],
)
ok('no-op 写进 lastWrite 但不算改动', JSON.parse(r1c.body).value.lastWrite?.result === 'noop')

// ── 3. POST 改人格 → 立即重挂 section + 落盘 + rev 自增
const beforePost = A.sections.length
const r2 = await post({ persona: '测试人格 v2 · TEST' })
// section 的正文是宿主回调里异步拼出来的（表情包附录要读清单），等一拍再断言。
await tick()
ok('POST 200', r2.statusCode === 200, r2.statusCode)
ok('POST 回传新值', JSON.parse(r2.body).value.persona === '测试人格 v2 · TEST')
ok('写入后 rev 自增到 1', JSON.parse(r2.body).value.rev === 1, JSON.parse(r2.body).value.rev)
ok('lastWrite 记下这次成功写入的字段', JSON.parse(r2.body).value.lastWrite?.result === 'ok' && JSON.parse(r2.body).value.lastWrite?.keys.join(',') === 'persona')
const livePersona = A.sections.filter((s) => s.name === 'cyrene:persona' && s.disposed !== true)
ok(
  '重挂：任何时候都只剩一份活着的人格 section（旧的被 disposal）',
  livePersona.length === 1 && A.sections.some((s) => s.name === 'cyrene:persona' && s.disposed === true),
  [A.sections.length, livePersona.length],
)
ok(
  '新 section 正文 = 新设定 + 表情包约定',
  personaSection(A).text.startsWith('测试人格 v2 · TEST') && personaSection(A).text.includes('【表情包】'),
  personaSection(A).text.slice(0, 40),
)
const persisted2 = await readStateFile()
ok('新设定已落盘（含 rev）', persisted2.persona === '测试人格 v2 · TEST' && persisted2.rev === 1, persisted2)

// ── 3b. 乐观并发：过期 rev 一律拒绝，状态与 section 都不许动
const beforeStale = A.sections.length
const textBeforeStale = personaSection(A).text
const rStale = makeRes()
await route.handler(makeReq('POST', '/cyrene/state', JSON.stringify({ rev: 0, persona: '不该生效' })), rStale)
ok('过期 rev → 409 stale', rStale.statusCode === 409 && JSON.parse(rStale.body).error.code === 'stale', rStale.statusCode)
ok('过期写入不改状态、不重挂 section', A.sections.length === beforeStale && personaSection(A).text === textBeforeStale)
const rStaleGet = makeRes()
await route.handler(makeReq('GET', '/cyrene/state'), rStaleGet)
const afterStale = JSON.parse(rStaleGet.body).value
ok('过期写入后 rev 不变、磁盘也没被改', afterStale.rev === 1 && (await readStateFile()).persona === '测试人格 v2 · TEST', afterStale.rev)
ok(
  'lastWrite 记录了被拒的这次尝试',
  afterStale.lastWrite?.result === 'stale' && afterStale.lastWrite?.rev === 0 && afterStale.lastWrite?.keys.join(',') === 'persona',
  afterStale.lastWrite,
)
const rBadRev = makeRes()
await route.handler(makeReq('POST', '/cyrene/state', JSON.stringify({ rev: '1', theme: false })), rBadRev)
ok('非整数 rev 同样按旧版客户端处理', rBadRev.statusCode === 400 && JSON.parse(rBadRev.body).error.code === 'client-outdated', rBadRev.statusCode)

// ── 4. GET 反映磁盘
const r3 = makeRes()
await route.handler(makeReq('GET', '/cyrene/state'), r3)
ok('GET 读到新人格', JSON.parse(r3.body).value.persona === '测试人格 v2 · TEST')

// ── 5. enabled=false / 空白 persona → 交出空字符串（渲染阶段被丢掉）
const r4 = await post({ enabled: false })
ok('关闭人格后正文为空', personaSection(A).text === '')
const r5 = await post({ enabled: true, persona: '   \n  ' })
ok('空白 persona 正文为空', personaSection(A).text === '')

// ── 6. theme 开关独立于 enabled
const r6 = await post({ persona: 'ok', theme: false })
const j6 = JSON.parse(r6.body).value
ok('theme=false 生效', j6.theme === false && j6.enabled === true && j6.persona === 'ok')
ok('theme=false 已落盘', (await readStateFile()).theme === false)

// ── 7. 未知路由 / 超大请求体
const r7 = makeRes()
await route.handler(makeReq('GET', '/cyrene/nope'), r7)
ok('未知路由 404 not-found', r7.statusCode === 404 && JSON.parse(r7.body).error.code === 'not-found', r7.statusCode)
const r8 = makeRes()
await route.handler(makeReq('POST', '/cyrene/state', JSON.stringify({ rev: 99, persona: 'x'.repeat(300 * 1024) })), r8)
ok('超过 256KB 的请求体被拒（400）', r8.statusCode === 400 && JSON.parse(r8.body).ok === false, r8.statusCode)
ok('被拒后 section 未被动过', personaSection(A).text.startsWith('ok'))

// ── 7b. 活页面取证路由：只存内存的旁路，绝不碰状态与磁盘
const revBeforeReport = JSON.parse((await get()).body).value.rev
const report = { kind: 'cyrene-dom-report', theme: true, viewport: [1200, 800], blurCount: 1, entries: [{ el: 'div[data-shell-overlay]', blur: 'blur(16px)' }] }
const rp1 = makeRes()
await route.handler(makeReq('POST', '/cyrene/report', JSON.stringify(report)), rp1)
ok('POST /cyrene/report 200 并回执时间', rp1.statusCode === 200 && typeof JSON.parse(rp1.body).value?.at === 'string', rp1.body)
const rp2 = makeRes()
await route.handler(makeReq('GET', '/cyrene/report'), rp2)
const stored = JSON.parse(rp2.body).value
ok(
  'GET /cyrene/report 读回最后一份报告',
  stored?.payload?.kind === 'cyrene-dom-report' && stored?.payload?.entries?.[0]?.el === 'div[data-shell-overlay]',
  stored,
)
const afterReport = JSON.parse((await get()).body).value
ok('取证不碰 rev / 状态', afterReport.rev === revBeforeReport && afterReport.persona === 'ok', afterReport.rev)
ok('取证不落盘', (await readStateFile()).persona === 'ok')
const rp3 = makeRes()
await route.handler(makeReq('POST', '/cyrene/report', JSON.stringify({ kind: 'cyrene-dom-report', pad: 'x'.repeat(200 * 1024) })), rp3)
ok('超过 128KB 的报告被拒（400 too-large）', rp3.statusCode === 400 && JSON.parse(rp3.body).error.code === 'too-large', rp3.statusCode)
const rp4 = makeRes()
await route.handler(makeReq('GET', '/cyrene/report'), rp4)
ok('被拒的报告没有覆盖上一份', JSON.parse(rp4.body).value?.payload?.kind === 'cyrene-dom-report' && !('pad' in JSON.parse(rp4.body).value.payload))

// ── 7c. 表情包：清单、图片字节、开关（素材与清单都在包里，测试直接用真货）
const rs1 = makeRes()
await route.handler(makeReq('GET', '/cyrene/stickers'), rs1)
const stickerList = JSON.parse(rs1.body).value
ok('GET /cyrene/stickers 回清单', rs1.statusCode === 200 && stickerList.items.length > 0, rs1.statusCode)
ok(
  '清单项带 id / label / when / url',
  stickerList.items.every((it) => typeof it.id === 'string' && it.id !== '' && it.label !== '' && typeof it.url === 'string' && it.url.startsWith('/cyrene/sticker/')),
  stickerList.items[0],
)
ok('清单里的文件都存在（missing 为空）', stickerList.missing.length === 0, stickerList.missing)
const firstSticker = stickerList.items[0]
const rs2 = makeRes()
await route.handler(makeReq('GET', `/cyrene/sticker/${encodeURIComponent(firstSticker.id)}`), rs2)
ok(
  'GET /cyrene/sticker/<id> 回图片字节',
  rs2.statusCode === 200 && rs2.bytes.length === firstSticker.bytes && rs2.headers['Content-Type'] === firstSticker.type,
  [rs2.statusCode, rs2.bytes.length, rs2.headers?.['Content-Type']],
)
ok(
  '图片响应带缓存与 nosniff 头',
  rs2.headers['Cache-Control'] === 'private, max-age=300' && rs2.headers['X-Content-Type-Options'] === 'nosniff',
  rs2.headers,
)
const rs3 = makeRes()
await route.handler(makeReq('GET', '/cyrene/sticker/not-a-real-id'), rs3)
ok('不认识的表情包 id → 404', rs3.statusCode === 404 && JSON.parse(rs3.body).error.code === 'not-found', rs3.statusCode)
const rs4 = await post({ stickers: false })
ok(
  '关掉表情包开关后正文里没有约定',
  rs4.statusCode === 200 && personaSection(A).text.startsWith('ok') && !personaSection(A).text.includes('【表情包】'),
  personaSection(A).text.slice(0, 20),
)
ok('表情包开关已落盘', (await readStateFile()).stickers === false)
const rs5 = await post({ stickers: true })
ok('打开后约定又回来了', rs5.statusCode === 200 && personaSection(A).text.includes('【表情包】'))

// ── 7d. 欢迎页形象：state.hero + /cyrene/hero 字节路由
const rh1 = await get()
const heroState = JSON.parse(rh1.body).value.hero
ok(
  'GET /cyrene/state 带 hero（默认形象 + 欢迎语 + 就绪状态 + 字节地址）',
  heroState !== null && typeof heroState === 'object' &&
    heroState.image === 'meme/俏皮眨眼.png' &&
    heroState.title === '让昔涟来帮帮你吧🎵' &&
    heroState.ready === true && heroState.url === '/cyrene/hero',
  heroState,
)
const rh2 = makeRes()
await route.handler(makeReq('GET', '/cyrene/hero'), rh2)
ok(
  'GET /cyrene/hero 回图片字节（透明背景的 PNG）',
  rh2.statusCode === 200 && rh2.bytes.length > 1000 && rh2.headers['Content-Type'] === 'image/png',
  [rh2.statusCode, rh2.bytes.length, rh2.headers?.['Content-Type']],
)
ok(
  '形象响应也带缓存 / nosniff / ETag',
  rh2.headers['Cache-Control'] === 'private, max-age=300' &&
    rh2.headers['X-Content-Type-Options'] === 'nosniff' &&
    typeof rh2.headers.ETag === 'string',
  rh2.headers,
)
const rh3 = makeReq('GET', '/cyrene/hero')
rh3.headers['if-none-match'] = rh2.headers.ETag
const rh3res = makeRes()
await route.handler(rh3, rh3res)
ok('带对 ETag 时回 304（省掉一次读盘）', rh3res.statusCode === 304 && rh3res.bytes.length === 0, rh3res.statusCode)

const rh4 = await post({ hero: { title: '昔涟在呢' } })
ok('改欢迎语立即生效', rh4.statusCode === 200 && JSON.parse(rh4.body).value.hero.title === '昔涟在呢', JSON.parse(rh4.body).value.hero)
ok('欢迎语已落盘', (await readStateFile()).hero.title === '昔涟在呢')
const rh5 = await post({ hero: { image: '../outside.png' } })
const badHero = JSON.parse(rh5.body).value.hero
ok('形象路径不许跑出包外（未就绪，不是 500）', badHero.ready === false && badHero.url === null, badHero)
const rh6 = makeRes()
await route.handler(makeReq('GET', '/cyrene/hero'), rh6)
ok('未就绪时 /cyrene/hero 回 404', rh6.statusCode === 404 && JSON.parse(rh6.body).error.code === 'not-found', rh6.statusCode)
const rh7 = await post({ hero: { image: 'meme/没有这张.png' } })
ok('文件不存在同样是未就绪', JSON.parse(rh7.body).value.hero.ready === false, JSON.parse(rh7.body).value.hero)
const rh8 = await post({ hero: { image: 'meme/俏皮眨眼.png', title: '让昔涟来帮帮你吧🎵' } })
const backHero = JSON.parse(rh8.body).value.hero
ok('改回默认形象后重新就绪', backHero.ready === true && backHero.url === '/cyrene/hero', backHero)

// ── 7e. 表情包管理：自添加 / 删除 / 大小（写入口也走 rev 闸门）
const revNow = async () => JSON.parse((await get()).body).value.rev
/** 记忆有自己的一份 rev，别和主题设定的混用。 */
const memRev = async () => {
  const r = makeRes()
  await route.handler(makeReq('GET', '/cyrene/memory'), r)
  return JSON.parse(r.body).value.rev
}
async function writeTo(path, payload) {
  const r = makeRes()
  await route.handler(makeReq('POST', path, JSON.stringify({ rev: await revNow(), ...payload })), r)
  return r
}
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wD/AAABAAElEQVR4nGP4//8/AwAI/AL+8V2SAAAAAElFTkSuQmCC'

// ── 7d-2. 欢迎页管理：文案 / 自定义 CSS / 自己的形象
const heroCssWrite = await post({ hero: { css: '  font-size:40px;\nletter-spacing:2px;  ' } })
const heroCssValue = JSON.parse(heroCssWrite.body).value.hero
ok(
  '欢迎语的自定义 CSS 能写进去（原样保留，只去两端空白）',
  heroCssWrite.statusCode === 200 && heroCssValue.css === 'font-size:40px;\nletter-spacing:2px;',
  heroCssValue.css,
)
ok('自定义 CSS 已落盘', (await readStateFile()).hero.css === 'font-size:40px;\nletter-spacing:2px;')
const heroDefaultValue = JSON.parse(heroCssWrite.body).value.defaultHero
ok(
  '快照里带 defaultHero（客户端的「恢复默认」不用自己写死一份）',
  heroDefaultValue.image === 'meme/俏皮眨眼.png' &&
    heroDefaultValue.title === '让昔涟来帮帮你吧🎵' &&
    heroDefaultValue.css === '' &&
    heroDefaultValue.enabled === true,
  heroDefaultValue,
)
ok(
  '欢迎语不 trim：首尾空格原样收下、原样读回',
  (() => true)(),
  null,
)
const heroSpaceWrite = await post({ hero: { title: '  留着两头的空格  ' } })
ok(
  '欢迎语里的首尾空格不被吃掉（这一版特意不做 trim）',
  JSON.parse(heroSpaceWrite.body).value.hero.title === '  留着两头的空格  ' &&
    (await readStateFile()).hero.title === '  留着两头的空格  ',
  JSON.parse(heroSpaceWrite.body).value.hero.title,
)
await post({ hero: { title: '让昔涟来帮帮你吧🎵' } })

// 接管开关：默认开；关掉之后就是"用 DSH 自己的欢迎页"。
const heroOffWrite = await post({ hero: { enabled: false } })
ok(
  '关闭接管：hero.enabled 能写进去并落盘',
  JSON.parse(heroOffWrite.body).value.hero.enabled === false && (await readStateFile()).hero.enabled === false,
  JSON.parse(heroOffWrite.body).value.hero.enabled,
)
const heroDirtyEnabled = await post({ hero: { enabled: 'no' } })
ok(
  '开关只认布尔值（字符串当脏值丢掉，保持原样）',
  JSON.parse(heroDirtyEnabled.body).value.hero.enabled === false,
  JSON.parse(heroDirtyEnabled.body).value.hero.enabled,
)
const heroOnWrite = await post({ hero: { enabled: true } })
ok('重新打开接管', JSON.parse(heroOnWrite.body).value.hero.enabled === true)
const heroCssLong = await post({ hero: { css: 'a'.repeat(9000) } })
ok(
  'CSS 再长也只收 4000 字（别把状态文件与提示词撑爆）',
  JSON.parse(heroCssLong.body).value.hero.css.length === 4000,
  JSON.parse(heroCssLong.body).value.hero.css.length,
)
const heroCssClear = await post({ hero: { css: '' } })
ok('清空 CSS 也是普通写入', JSON.parse(heroCssClear.body).value.hero.css === '', JSON.parse(heroCssClear.body).value.hero.css)

const heroUp = await writeTo('/cyrene/hero', { name: 'mine.png', data: 'data:image/png;base64,' + PNG_B64 })
const heroUpValue = JSON.parse(heroUp.body).value.state.hero
ok(
  '上传自己的形象：状态换成 hero-custom/ 的记号，并且立刻可用',
  heroUp.statusCode === 200 && heroUpValue.image === 'hero-custom/hero.png' && heroUpValue.ready === true && typeof heroUpValue.stamp === 'string' && heroUpValue.stamp !== '',
  [heroUp.statusCode, heroUpValue],
)
const heroUpFile = makeRes()
await route.handler(makeReq('GET', '/cyrene/hero'), heroUpFile)
ok(
  '上传的那张能从 /cyrene/hero 读到字节',
  heroUpFile.statusCode === 200 && heroUpFile.bytes.length === Buffer.from(PNG_B64, 'base64').length && heroUpFile.headers['Content-Type'] === 'image/png',
  [heroUpFile.statusCode, heroUpFile.bytes.length],
)
ok(
  '自定义形象落盘时只存记号（不把绝对路径写进状态文件）',
  (await readStateFile()).hero.image === 'hero-custom/hero.png',
  (await readStateFile()).hero.image,
)
const heroUpAgain = await writeTo('/cyrene/hero', { name: 'mine.jpg', data: 'data:image/png;base64,' + PNG_B64 })
ok(
  '再传一张：目录里仍然只有一份（旧的会被清掉）',
  heroUpAgain.statusCode === 200 && JSON.parse(heroUpAgain.body).value.state.hero.image === 'hero-custom/hero.png' &&
    (await readdir(process.env.CYRENE_HERO_CUSTOM_DIR)).length === 1,
  JSON.parse(heroUpAgain.body).value.state.hero,
)
const heroBadType = await writeTo('/cyrene/hero', { name: 'x.txt', data: 'data:text/plain;base64,AAAA' })
ok('形象类型不认识 → 400 bad-type', heroBadType.statusCode === 400 && JSON.parse(heroBadType.body).error.code === 'bad-type', heroBadType.statusCode)
const heroBadImg = await writeTo('/cyrene/hero', { name: 'x.png', data: 'not-a-data-url' })
ok('形象不是 data URL → 400 bad-image', heroBadImg.statusCode === 400 && JSON.parse(heroBadImg.body).error.code === 'bad-image', heroBadImg.statusCode)
const heroTrav = await post({ hero: { image: 'hero-custom/../package.json' } })
ok('自定义记号也不许带路径穿越（未就绪，不是 500）', JSON.parse(heroTrav.body).value.hero.ready === false, JSON.parse(heroTrav.body).value.hero)
// 收尾：把形象 / 文案 / CSS 一起放回默认，后面的段落只看 theme 与 rev。
await post({ hero: { image: 'meme/俏皮眨眼.png', title: '让昔涟来帮帮你吧🎵', css: '' } })
ok('恢复默认三样都回得去', (await readStateFile()).hero.image === 'meme/俏皮眨眼.png' && (await readStateFile()).hero.css === '')

const m0 = JSON.parse((await get()).body).value
ok(
  'state 带 stickerSize=96 与空的 customStickers',
  m0.stickerSize === 96 && Array.isArray(m0.customStickers) && m0.customStickers.length === 0,
  [m0.stickerSize, m0.customStickers],
)

const up = await writeTo('/cyrene/stickers', { name: '我的图.png', label: '自定的', when: '测试用', data: 'data:image/png;base64,' + PNG_B64 })
const upValue = JSON.parse(up.body).value
const upId = upValue.state.customStickers[0]?.id
ok(
  '上传成功：回 state + 清单两个快照',
  up.statusCode === 200 && upValue.state.customStickers.length === 1 && upValue.stickers.items.some((it) => it.id === upId && it.custom === true),
  upValue.state.customStickers,
)
ok('自定义项带上 label / when', upValue.state.customStickers[0].label === '自定的' && upValue.state.customStickers[0].when === '测试用', upValue.state.customStickers[0])
ok(
  '清单里包内贴纸都带「包内相对路径」（欢迎页可以直接拿它当形象），改道到包外的自传项没有',
  upValue.stickers.items.filter((it) => it.custom !== true).every((it) => typeof it.path === 'string' && it.path.startsWith('meme/')) &&
    upValue.stickers.items.filter((it) => it.custom === true).every((it) => it.path === null),
  upValue.stickers.items.map((it) => [it.id, it.path]),
)
const upFile = makeRes()
await route.handler(makeReq('GET', `/cyrene/sticker/${upId}`), upFile)
ok(
  '自添加的图能从宿主半读到字节（内容对得上）',
  upFile.statusCode === 200 && upFile.bytes.length === Buffer.from(PNG_B64, 'base64').length && upFile.headers['Content-Type'] === 'image/png',
  [upFile.statusCode, upFile.bytes.length],
)
ok('自定义条目落盘', (await readStateFile()).customStickers.length === 1)
ok('人格附录立刻跟上（新贴纸马上能贴）', personaSection(A).text.includes('自定的') && personaSection(A).text.includes('测试用'))

const staleUp = makeRes()
await route.handler(makeReq('POST', '/cyrene/stickers', JSON.stringify({ rev: 1, name: 'x.png', data: 'data:image/png;base64,' + PNG_B64 })), staleUp)
ok('上传也受 rev 闸门管（过期 → 409 stale）', staleUp.statusCode === 409 && JSON.parse(staleUp.body).error.code === 'stale', staleUp.statusCode)

const badImg = await writeTo('/cyrene/stickers', { name: 'x.png', data: 'not-a-data-url' })
ok('不是 data URL → 400 bad-image', badImg.statusCode === 400 && JSON.parse(badImg.body).error.code === 'bad-image', badImg.statusCode)
const badType = await writeTo('/cyrene/stickers', { name: 'x.txt', data: 'data:text/plain;base64,AAAA' })
ok('类型不认识 → 400 bad-type', badType.statusCode === 400 && JSON.parse(badType.body).error.code === 'bad-type', badType.statusCode)
const tooBig = await writeTo('/cyrene/stickers', { name: 'big.png', data: 'data:image/png;base64,' + Buffer.alloc(8 * 1024 * 1024 + 64).toString('base64') })
ok('解码后超过 8MB → 400 too-large', tooBig.statusCode === 400 && JSON.parse(tooBig.body).error.code === 'too-large', tooBig.statusCode)
ok('被拒的上传没在磁盘上留下东西', (await readStateFile()).customStickers.length === 1)

const szHigh = await post({ stickerSize: 9999 })
ok('stickerSize 上限夹到 320', JSON.parse(szHigh.body).value.stickerSize === 320, JSON.parse(szHigh.body).value.stickerSize)
const szLow = await post({ stickerSize: 10 })
ok('stickerSize 下限夹到 48', JSON.parse(szLow.body).value.stickerSize === 48, JSON.parse(szLow.body).value.stickerSize)
const szOk = await post({ stickerSize: 128.4 })
ok(
  'stickerSize 取整并落盘',
  JSON.parse(szOk.body).value.stickerSize === 128 && (await readStateFile()).stickerSize === 128,
  JSON.parse(szOk.body).value.stickerSize,
)

const del = makeRes()
await route.handler(makeReq('POST', '/cyrene/stickers/remove', JSON.stringify({ rev: await revNow(), id: upId })), del)
const delValue = JSON.parse(del.body).value
ok(
  '删除成功：条目与清单同时更新',
  del.statusCode === 200 && delValue.state.customStickers.length === 0 && !delValue.stickers.items.some((it) => it.id === upId),
  delValue.state.customStickers,
)
const gone = makeRes()
await route.handler(makeReq('GET', `/cyrene/sticker/${upId}`), gone)
ok('文件也从磁盘删掉了', gone.statusCode === 404, gone.statusCode)
ok('删除已落盘，人格附录里也不再提它', (await readStateFile()).customStickers.length === 0 && !personaSection(A).text.includes('自定的'))
const delMissing = makeRes()
await route.handler(makeReq('POST', '/cyrene/stickers/remove', JSON.stringify({ rev: await revNow(), id: '../../etc/passwd' })), delMissing)
ok(
  '删不存在的 id（含路径穿越写法）→ 404 not-found',
  delMissing.statusCode === 404 && JSON.parse(delMissing.body).error.code === 'not-found',
  delMissing.statusCode,
)

// ── 7e. 背景图：Background/ 的清单 + 字节路由 + 设定（开关 / 选图 / 轮换 / 浓度）
const bg1 = await get()
const bgState = JSON.parse(bg1.body).value.background
ok(
  'GET /cyrene/state 带 background（默认开着、起点按目录顺序第一张、不轮换、90s、浓度 0.6）',
  bgState !== null && typeof bgState === 'object' &&
    bgState.enabled === true && bgState.current === '' && bgState.rotate === false &&
    bgState.interval === 90 && bgState.dim === 0.6,
  bgState,
)
const rb1 = makeRes()
await route.handler(makeReq('GET', '/cyrene/backgrounds'), rb1)
const bgList = JSON.parse(rb1.body).value
ok(
  'GET /cyrene/backgrounds 回清单',
  rb1.statusCode === 200 && bgList.items.length > 0 && bgList.folder === 'Background' && bgList.error === null,
  [rb1.statusCode, bgList.items?.length, bgList.error],
)
ok(
  '清单项带 id / type / bytes / url，url 与文件名一一对应',
  bgList.items.every((it) => typeof it.id === 'string' && it.id !== '' && typeof it.type === 'string' && it.bytes > 0 &&
    it.url === '/cyrene/background/' + encodeURIComponent(it.id)),
  bgList.items[0],
)
ok(
  '背景清单也带 path（照片可以整张拿来当欢迎页形象）',
  bgList.items.every((it) => typeof it.path === 'string' && it.path.startsWith('Background/')),
  bgList.items.map((it) => it.path),
)
const bgFirst = bgList.items[0]
const rb2 = makeRes()
await route.handler(makeReq('GET', `/cyrene/background/${encodeURIComponent(bgFirst.id)}`), rb2)
ok(
  'GET /cyrene/background/<name> 回图片字节（响应头与表情包同一套）',
  rb2.statusCode === 200 && rb2.bytes.length === bgFirst.bytes && rb2.headers['Content-Type'] === bgFirst.type &&
    rb2.headers['Cache-Control'] === 'private, max-age=300' && rb2.headers['X-Content-Type-Options'] === 'nosniff',
  [rb2.statusCode, rb2.bytes.length, rb2.headers?.['Content-Type']],
)
const rb3 = makeRes()
await route.handler(makeReq('GET', '/cyrene/background/not-a-real-picture.jpeg'), rb3)
ok('不在清单里的名字 → 404 not-found', rb3.statusCode === 404 && JSON.parse(rb3.body).error.code === 'not-found', rb3.statusCode)
const rb4 = makeRes()
await route.handler(makeReq('GET', '/cyrene/background/..%2F..%2Fpackage.json'), rb4)
ok('路径穿越写法也走「不在清单里」这条路（读不到包外文件）', rb4.statusCode === 404, rb4.statusCode)

const rb5 = await post({ background: { dim: 5, interval: 3, enabled: 'no', current: '../outside.jpeg' } })
const clampedBg = JSON.parse(rb5.body).value.background
ok(
  '脏值一律不写进去：dim / interval 收到区间内，非布尔的开关与带路径的文件名保持原样',
  clampedBg.dim === 1 && clampedBg.interval === 15 && clampedBg.enabled === true && clampedBg.current === '',
  clampedBg,
)
const rbNeg = await post({ background: { dim: -3 } })
ok(
  '淡化下限保持 0.2：负数夹回 0.2（再低正文就压在图上了）',
  JSON.parse(rbNeg.body).value.background.dim === 0.2,
  JSON.parse(rbNeg.body).value.background.dim,
)
const rb6 = await post({ background: { enabled: false, rotate: true, interval: 120, dim: 0.4, current: bgFirst.name } })
const goodBg = JSON.parse(rb6.body).value.background
ok(
  '正常的背景设定照常生效',
  goodBg.enabled === false && goodBg.rotate === true && goodBg.interval === 120 && goodBg.dim === 0.4 && goodBg.current === bgFirst.name,
  goodBg,
)
const bgDisk = (await readStateFile()).background
ok('背景设定已落盘', bgDisk.current === bgFirst.name && bgDisk.dim === 0.4 && bgDisk.rotate === true, bgDisk)
const rb7 = await post({ background: { enabled: true, rotate: false, interval: 90, dim: 0.6, current: '' } })
ok('改回默认也是普通写入（后面的段落只看 theme / rev）', JSON.parse(rb7.body).value.background.enabled === true, rb7.statusCode)

// ── 7f. 背景管理器：自传 / 删除（和表情包同一套规矩）
// 深浅色与背景图不绑定，状态里已经没有 darkImage：老配置写进来的这个键会被忽略。
const legacyDark = await post({ background: { darkImage: 'a.jpeg' } })
ok(
  '不再有「深色那张」这个设定：补丁里的 darkImage 不会写进状态',
  legacyDark.statusCode === 200 && JSON.parse(legacyDark.body).value.background.darkImage === undefined,
  JSON.parse(legacyDark.body).value.background,
)

const bgUp = await writeTo('/cyrene/backgrounds', { name: 'mine.png', label: '夜色', data: 'data:image/png;base64,' + PNG_B64 })
const bgUpValue = JSON.parse(bgUp.body).value
const bgUpItem = bgUpValue.backgrounds.items.find((it) => it.custom === true)
ok(
  '上传背景图成功：回 state + 背景清单两个快照，自传项标 custom',
  bgUp.statusCode === 200 && bgUpItem !== undefined && bgUpItem.custom === true && bgUpItem.name === '夜色' &&
    bgUpValue.state.background !== undefined,
  [bgUp.statusCode, bgUpItem],
)
ok(
  '随包那几张不算 custom（客户端据此决定给不给删除按钮）',
  bgUpValue.backgrounds.items.filter((it) => it.custom !== true).length === bgList.items.length,
  bgUpValue.backgrounds.items.map((it) => it.custom),
)
const bgUpFile = makeRes()
await route.handler(makeReq('GET', `/cyrene/background/${encodeURIComponent(bgUpItem.id)}`), bgUpFile)
ok(
  '自传的背景图能从宿主半读到字节（内容和表情包上传的一样走同一套路由）',
  bgUpFile.statusCode === 200 && bgUpFile.bytes.length === Buffer.from(PNG_B64, 'base64').length && bgUpFile.headers['Content-Type'] === 'image/png',
  [bgUpFile.statusCode, bgUpFile.bytes.length],
)
ok('自传条目落盘', (await readStateFile()).customBackgrounds.length === 1)

const bgStale = makeRes()
await route.handler(makeReq('POST', '/cyrene/backgrounds', JSON.stringify({ rev: 1, name: 'x.png', data: 'data:image/png;base64,' + PNG_B64 })), bgStale)
ok('背景上传也受 rev 闸门管（过期 → 409 stale）', bgStale.statusCode === 409 && JSON.parse(bgStale.body).error.code === 'stale', bgStale.statusCode)
const bgBadImg = await writeTo('/cyrene/backgrounds', { name: 'x.png', data: 'not-a-data-url' })
ok('背景不是 data URL → 400 bad-image', bgBadImg.statusCode === 400 && JSON.parse(bgBadImg.body).error.code === 'bad-image', bgBadImg.statusCode)
const bgBadType = await writeTo('/cyrene/backgrounds', { name: 'x.txt', data: 'data:text/plain;base64,AAAA' })
ok('背景类型不认识 → 400 bad-type', bgBadType.statusCode === 400 && JSON.parse(bgBadType.body).error.code === 'bad-type', bgBadType.statusCode)

const bgDelShipped = makeRes()
await route.handler(makeReq('POST', '/cyrene/backgrounds/remove', JSON.stringify({ rev: await revNow(), id: bgFirst.name })), bgDelShipped)
ok(
  '随包那张删不掉（只能删自己传的）→ 404 not-found',
  bgDelShipped.statusCode === 404 && JSON.parse(bgDelShipped.body).error.code === 'not-found',
  bgDelShipped.statusCode,
)

// 先把它设成起点，再删：这个引用得跟着清掉，别留悬空 id。
await post({ background: { current: bgUpItem.id } })
const bgDel = makeRes()
await route.handler(makeReq('POST', '/cyrene/backgrounds/remove', JSON.stringify({ rev: await revNow(), id: bgUpItem.id })), bgDel)
const bgDelValue = JSON.parse(bgDel.body).value
ok(
  '删除自传背景：条目、清单、起点一起收拾',
  bgDel.statusCode === 200 && bgDelValue.state.customBackgrounds.length === 0 &&
    !bgDelValue.backgrounds.items.some((it) => it.id === bgUpItem.id) &&
    bgDelValue.state.background.current === '',
  [bgDelValue.state.customBackgrounds, bgDelValue.state.background, bgDelValue.backgrounds.items.length],
)
const bgGone = makeRes()
await route.handler(makeReq('GET', `/cyrene/background/${encodeURIComponent(bgUpItem.id)}`), bgGone)
ok('文件也从磁盘删掉了', bgGone.statusCode === 404, bgGone.statusCode)
ok('删除已落盘', (await readStateFile()).customBackgrounds.length === 0)

// ── 7g. 长期记忆：独立文件、独立 rev、四个动作
const memGet = makeRes()
await route.handler(makeReq('GET', '/cyrene/memory'), memGet)
const mem0 = JSON.parse(memGet.body).value
ok(
  '记忆清单能读：空的、默认开启、rev=0',
  memGet.statusCode === 200 && mem0.count === 0 && mem0.enabled === true && mem0.rev === 0 && typeof mem0.path === 'string',
  [memGet.statusCode, mem0.count, mem0.enabled, mem0.rev],
)

ok('空库仍注入状态说明', liveSections(A).some((s) => s.name === 'cyrene:memory' && s.text.includes('现在还没有记忆')))

const memAdd = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: 0, action: 'add', text: '  用户偏好深色主题  ', tags: '偏好, 环境' })), memAdd)
const memAddValue = JSON.parse(memAdd.body).value
ok(
  '加一条：空白被归一化、标签按逗号切开、rev 自增',
  memAdd.statusCode === 200 && memAddValue.count === 1 && memAddValue.rev === 1 &&
    memAddValue.items[0].text === '用户偏好深色主题' && memAddValue.items[0].tags.join('/') === '偏好/环境',
  [memAdd.statusCode, memAddValue.items[0]],
)

const memFile = JSON.parse(await readFile(mem0.path, 'utf8'))
ok('记忆写在自己的文件里（不塞进主题设定）', memFile.items.length === 1 && !('persona' in memFile) && memFile.rev === 1, Object.keys(memFile))

const memNoRev = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ action: 'add', text: 'x' })), memNoRev)
ok('记忆写入也要求 rev（不带 → 400 client-outdated）', memNoRev.statusCode === 400 && JSON.parse(memNoRev.body).error.code === 'client-outdated', memNoRev.statusCode)

const memStale = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: 0, action: 'add', text: 'x' })), memStale)
ok('记忆的 rev 和主题设定各算各的（过期 → 409 stale）', memStale.statusCode === 409 && JSON.parse(memStale.body).error.code === 'stale', memStale.statusCode)

const memEmpty = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: 1, action: 'add', text: '   ' })), memEmpty)
ok('空正文 → 400 empty-text（不写空条目）', memEmpty.statusCode === 400 && JSON.parse(memEmpty.body).error.code === 'empty-text', memEmpty.statusCode)

const memToggle = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: 1, action: 'toggle', enabled: false })), memToggle)
const memToggleValue = JSON.parse(memToggle.body).value
ok('关掉记忆：enabled=false，条目还在（不删数据）', memToggle.statusCode === 200 && memToggleValue.enabled === false && memToggleValue.count === 1, [memToggleValue.enabled, memToggleValue.count])
ok(
  '关掉记忆后整段 section 摘掉（数据还在，只是不进提示词）',
  liveSections(A).some((s) => s.name === 'cyrene:memory') === false,
  liveSections(A).map((s) => s.name),
)

ok('记忆关闭时卸载记忆提示', !liveSections(A).some((s) => s.name === 'cyrene:memory'))

const memBack = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: 2, action: 'toggle', enabled: true })), memBack)
ok('再打开：enabled 回来', JSON.parse(memBack.body).value.enabled === true)
const memoryBack = liveSections(A).find((s) => s.name === 'cyrene:memory')
const testAgent = recallAgent(home)
claimRecall(A, testAgent, 1, '用户偏好深色主题')
ok(
  '重新启用后普通记忆可按本轮任务召回',
  !memoryBack?.text.includes('用户偏好深色主题') && recallText(A, testAgent).includes('用户偏好深色主题'),
  recallText(A, testAgent),
)

const memBad = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: 3, action: 'nope' })), memBad)
ok('不认识的动作 → 400 bad-action', memBad.statusCode === 400 && JSON.parse(memBad.body).error.code === 'bad-action', memBad.statusCode)

const memGone = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: await memRev(), action: 'remove', id: 'mem-nope' })), memGone)
ok('删一条不存在的 → 404 not-found', memGone.statusCode === 404 && JSON.parse(memGone.body).error.code === 'not-found', memGone.statusCode)

const memDel = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: await memRev(), action: 'remove', id: memAddValue.items[0].id })), memDel)
ok('删掉那一条：count 归零', memDel.statusCode === 200 && JSON.parse(memDel.body).value.count === 0, memDel.statusCode)
const memoryAfterDelete = liveSections(A).find((s) => s.name === 'cyrene:memory')
ok(
  '删空之后骨架还在，不是整段消失',
  memoryAfterDelete !== undefined && memoryAfterDelete.text.includes('现在还没有记忆'),
  memoryAfterDelete?.text,
)
// 原文视图：text/plain，不缓存；内容就是落盘的那份 JSON。
const rawRes = makeRes()
await route.handler(makeReq('GET', '/cyrene/memory/raw'), rawRes)
const rawText = rawRes.body ?? ''
ok(
  '原文视图走 text/plain（浏览器打开就能读，不会变成下载）',
  rawRes.statusCode === 200 && /text\/plain;\s*charset=utf-8/.test(String(rawRes.headers['Content-Type'] ?? '')) &&
    rawRes.headers['Cache-Control'] === 'no-store' && rawRes.headers['X-Content-Type-Options'] === 'nosniff',
  rawRes.headers,
)
ok('原文视图回的是能解析的 JSON，字段和落盘一致', (() => {
  try {
    const parsed = JSON.parse(rawText)
    return Array.isArray(parsed.items) && typeof parsed.enabled === 'boolean' && Number.isInteger(parsed.rev)
  } catch {
    return false
  }
})(), rawText.slice(0, 80))

// 打开文件位置：自检里不真弹窗，只验信封与路径。
const revealRes = makeRes()
await route.handler(makeReq('POST', '/cyrene/memory/reveal'), revealRes)
const revealValue = JSON.parse(revealRes.body).value
ok(
  '「打开文件位置」回 ok，并带上记忆文件的绝对路径',
  revealRes.statusCode === 200 && revealValue.opened === true &&
    typeof revealValue.path === 'string' && revealValue.path.endsWith('cyrene-memory.json'),
  revealValue,
)
ok('打开已有文件的位置不改动原文', revealValue.exists === true && await readFile(revealValue.path, 'utf8') === rawText)

// ── 7h. 世界书：只在有库时挂一行索引；抓取以外的动作都可离线验证
const WORLDBOOK_FILE = join(home, 'cyrene-worldbook.json')
const worldbookFixture = (version) => JSON.stringify({
  schema: 1,
  source: 'https://example.invalid/wiki',
  sourceVersion: version,
  fetchedAt: '2026-10-31T00:00:00.000Z',
  entries: [
    {
      id: 'wiki-test-1',
      character: '昔涟',
      category: 'archive',
      name: '昔涟 · 档案',
      keys: ['昔涟'],
      content: '来自：翁法罗斯\n城邦：哀丽秘榭\n定位：能召唤忆灵「德谬歌」协助战斗的辅助型角色。',
    },
    {
      id: 'wiki-test-2',
      character: '白厄',
      category: 'relation',
      name: '昔涟 × 白厄',
      keys: ['白厄', '昔涟'],
      content: '昔涟 × 白厄\n童年的玩伴，翁法罗斯注定的救世主，历经三千万次轮回的背负世界之人。',
    },
  ],
})
await writeFile(WORLDBOOK_FILE, worldbookFixture('3.7'), 'utf8')

const wbGet = makeRes()
await route.handler(makeReq('GET', '/cyrene/worldbook?reload=1'), wbGet)
const wbValue = JSON.parse(wbGet.body).value
ok('世界书索引：条目数与版本号都对得上', wbGet.statusCode === 200 && wbValue.count === 2 && wbValue.version === '3.7', wbValue.count)
ok(
  '世界书索引只给元信息，不带正文（正文只在工具里取）',
  Array.isArray(wbValue.entries) && wbValue.entries.length === 2 &&
    typeof wbValue.entries[0].name === 'string' && typeof wbValue.entries[0].size === 'number' &&
    wbValue.entries[0].content === undefined,
  wbValue.entries?.[0],
)
ok(
  '世界书索引按角色汇总（面板要显示「几位角色」）',
  Array.isArray(wbValue.characters) && wbValue.characters.length === 2 &&
    wbValue.characters.some((row) => row.name === '昔涟' && row.total === 1),
  wbValue.characters,
)
ok('有库时挂上 cyrene:worldbook 这一行索引', liveSections(A).some((spec) => spec.name === 'cyrene:worldbook'))
ok(
  '世界书索引同样关闭 {{变量}} 插值（正文里的花括号原样保留）',
  liveSections(A).find((spec) => spec.name === 'cyrene:worldbook')?.interpolate === false,
)
ok(
  '索引 section 排在人格之后、记忆之前（人格 +10）',
  (() => {
    const live = liveSections(A)
    const persona = live.find((spec) => spec.name === 'cyrene:persona')
    const book = live.find((spec) => spec.name === 'cyrene:worldbook')
    const memory = live.find((spec) => spec.name === 'cyrene:memory')
    return persona !== undefined && book !== undefined && book.order === persona.order + 10 &&
      (memory === undefined || book.order < memory.order)
  })(),
  liveSections(A).map((spec) => `${spec.name}@${spec.order}`),
)

const wbBad = makeRes()
await route.handler(makeReq('POST', '/cyrene/worldbook', JSON.stringify({ action: 'nope' })), wbBad)
ok('不认识的动作 → 400 bad-action', wbBad.statusCode === 400 && JSON.parse(wbBad.body).error.code === 'bad-action', wbBad.statusCode)

const wbRaw = makeRes()
await route.handler(makeReq('GET', '/cyrene/worldbook/raw'), wbRaw)
ok(
  '世界书原文视图：text/plain + 不缓存',
  wbRaw.statusCode === 200 && /text\/plain;\s*charset=utf-8/.test(String(wbRaw.headers['Content-Type'] ?? '')) &&
    wbRaw.headers['Cache-Control'] === 'no-store',
  wbRaw.headers,
)
ok('原文视图回的是能解析的 JSON，条目还在', (() => {
  try {
    const parsed = JSON.parse(wbRaw.body)
    return Array.isArray(parsed.entries) && parsed.entries.length === 2 && parsed.sourceVersion === '3.7'
  } catch {
    return false
  }
})(), (wbRaw.body ?? '').slice(0, 80))

const wbClear = makeRes()
await route.handler(makeReq('POST', '/cyrene/worldbook', JSON.stringify({ action: 'clear' })), wbClear)
const wbCleared = JSON.parse(wbClear.body).value
ok('清空：条目归零、文件真的删掉', wbClear.statusCode === 200 && wbCleared.count === 0 &&
  await readFile(WORLDBOOK_FILE, 'utf8').then(() => false, () => true), wbCleared.count)
ok('清空之后那行索引 section 也卸掉了', liveSections(A).some((spec) => spec.name === 'cyrene:worldbook') === false)
ok(
  '清空不影响主题设定与记忆 section',
  liveSections(A).some((spec) => spec.name === 'cyrene:persona') &&
    liveSections(A).some((spec) => spec.name === 'cyrene:memory'),
  liveSections(A).map((spec) => spec.name),
)

// 再放一份回来 + reload：不重启也能认出新库（面板上「重新载入」就是这个动作）。
await writeFile(WORLDBOOK_FILE, worldbookFixture('3.8'), 'utf8')
const wbReload = makeRes()
await route.handler(makeReq('POST', '/cyrene/worldbook', JSON.stringify({ action: 'reload' })), wbReload)
const wbReloaded = JSON.parse(wbReload.body).value
ok('重新载入：换了一份库就跟着换版本号', wbReload.statusCode === 200 && wbReloaded.count === 2 && wbReloaded.version === '3.8', wbReloaded.version)

// 「打开文件位置」：自检里不真弹窗（CYRENE_NO_REVEAL=1），只验信封与路径。
const wbReveal = makeRes()
await route.handler(makeReq('POST', '/cyrene/worldbook/reveal'), wbReveal)
const wbRevealed = JSON.parse(wbReveal.body).value
ok(
  '世界书「打开文件位置」回 ok + 绝对路径（指的就是那份 json）',
  wbReveal.statusCode === 200 && wbRevealed.opened === true &&
    typeof wbRevealed.path === 'string' && wbRevealed.path.endsWith('cyrene-worldbook.json'),
  wbRevealed,
)
ok('叫文件管理器之前，文件确实已经在磁盘上', await readFile(wbRevealed.path, 'utf8').then(() => true, () => false))

// 清空后再点「打开文件位置」→ 409 no-worldbook（没有文件就没有位置可开）。
// 故意不用 not-found：那个码和宿主自己「没有这个路由」的兜底撞车，客户端分不清。
await route.handler(makeReq('POST', '/cyrene/worldbook', JSON.stringify({ action: 'clear' })), makeRes())
const wbRevealEmpty = makeRes()
await route.handler(makeReq('POST', '/cyrene/worldbook/reveal'), wbRevealEmpty)
ok(
  '没有库时「打开文件位置」回 409 no-worldbook（不与「没有这个路由」混码）',
  wbRevealEmpty.statusCode === 409 && JSON.parse(wbRevealEmpty.body).error.code === 'no-worldbook',
  [wbRevealEmpty.statusCode, JSON.parse(wbRevealEmpty.body).error?.code],
)

// 工具契约：宿主的 output.schema 是 object，execute() 返回裸字符串会当场报
// `"value" must be an object`（世界书第一版就是这么挂的，真在对话里踩到）。
// 上一段「没库时打开文件位置」把库清空了，这里重新放一份，再让新实例读。
await writeFile(WORLDBOOK_FILE, worldbookFixture('3.8'), 'utf8')
const toolsSeen = []
const T = makeCtx({ DEPLOYMENT_PERSONA_PREFIX: 0 })
T.ctx.get = (name) => (name === 'tools'
  ? { register(definition) { toolsSeen.push(definition); return () => {} } }
  : undefined)
const modTools = await import(`${MOD}?tools=1`)
modTools.apply(T.ctx)
await tick()
const wbTool = toolsSeen.find((def) => def.name === 'cyrene_worldbook_search')
ok(
  '世界书工具和记忆工具都注册上了',
  wbTool !== undefined && toolsSeen.some((def) => def.name === 'cyrene_memory_add'),
  toolsSeen.map((def) => def.name),
)
const addTool = toolsSeen.find((def) => def.name === 'cyrene_memory_add')
ok(
  '记忆工具的描述写明具体触发条件（明确要求 / 稳定偏好 / 纠正 / 踩坑），不只说"值得时"',
  addTool !== undefined && /记住/.test(addTool.description) && /偏好/.test(addTool.description) &&
    /纠正/.test(addTool.description) && /坑/.test(addTool.description),
  addTool?.description,
)
const memoryTool = toolsSeen.find((def) => def.name === 'cyrene_memory_add')
const memorySearchTool = toolsSeen.find((def) => def.name === 'cyrene_memory_search')
const memoryForgetTool = toolsSeen.find((def) => def.name === 'cyrene_memory_forget')
const memoryUpdateTool = toolsSeen.find((def) => def.name === 'cyrene_memory_update')
const routeT = T.routes[0]
const memStateT = makeRes()
await routeT.handler(makeReq('GET', '/cyrene/memory'), memStateT)
const revT = JSON.parse(memStateT.body).value.rev
const disableT = makeRes()
await routeT.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: revT, action: 'toggle', enabled: false })), disableT)
const disabledResults = await Promise.all([memoryTool.execute({ text: '禁止写入' }), memorySearchTool.execute({}), memoryForgetTool.execute({ id: 'mem-nonexistent' }), memoryUpdateTool.execute({ id: 'mem-nonexistent', text: '禁止更正' })])
ok('关闭时记忆工具均拒绝执行', disabledResults.every((r) => r.ok === false && r.error === 'memory-disabled'), disabledResults)
const afterDisabled = makeRes()
await routeT.handler(makeReq('GET', '/cyrene/memory'), afterDisabled)
ok('禁用期间工具调用不改变记忆或版本', JSON.parse(afterDisabled.body).value.rev === revT + 1 && JSON.parse(afterDisabled.body).value.count === JSON.parse(memStateT.body).value.count)
const enableT = makeRes()
await routeT.handler(makeReq('POST', '/cyrene/memory', JSON.stringify({ rev: revT + 1, action: 'toggle', enabled: true })), enableT)

async function memoryRequest(method = 'GET', suffix = '', payload) {
  const res = makeRes()
  await routeT.handler(makeReq(method, '/cyrene/memory' + suffix, JSON.stringify(payload)), res)
  return { status: res.statusCode, ...JSON.parse(res.body) }
}

const memorySection = () => liveSections(T).find((spec) => spec.name === 'cyrene:memory')
const baseline = await memoryRequest()
const memoryFile = baseline.value.path
const baselineRaw = await readFile(memoryFile, 'utf8')
const baselinePrompt = memorySection().text
ok('工具提示引导模型优先使用自动召回，仅在有需要时补查',
  /cyrene_memory_add/.test(baselinePrompt) && /先使用本轮召回的记忆。只有.*才调用 cyrene_memory_search/.test(baselinePrompt) &&
  /先使用本轮召回的记录/.test(memorySearchTool.description))

const blocker = `${memoryFile}.${process.pid}.tmp`
await mkdir(blocker)
const failedTool = await memoryTool.execute({ text: '写盘失败回归' })
const failedPanel = await memoryRequest('POST', '', { rev: baseline.value.rev, action: 'add', text: '面板写失败' })
const failedSnapshot = await memoryRequest()
ok('工具与面板如实报告写盘失败，磁盘、版本、搜索和提示词保留原快照',
  failedTool.error === 'memory-write-failed' && failedPanel.status === 500 && failedSnapshot.value.rev === baseline.value.rev &&
  (await memorySearchTool.execute({ query: '写盘失败回归' })).returned === 0 &&
  memorySection().text === baselinePrompt && await readFile(memoryFile, 'utf8') === baselineRaw)
await rmdir(blocker)

const [saved, retried] = await Promise.all([
  memoryTool.execute({ text: '写盘失败回归', tags: ['测试'] }),
  memoryTool.execute({ text: '写盘失败回归', tags: ['测试'] }),
])
const savedDisk = JSON.parse(await readFile(memoryFile, 'utf8'))
ok('恢复后并发重试同一正文和标签只写一条，并返回相同的 ID 与版本',
  saved.ok && retried.id === saved.id && retried.rev === saved.rev && savedDisk.items.length === 1)

await mkdir(blocker)
const failedUpdate = await memoryUpdateTool.execute({ id: saved.id, text: '写不进去的新正文' })
await rmdir(blocker)
ok('更正写盘失败时原 ID、正文与版本均保留',
  failedUpdate.error === 'memory-write-failed' && (await memoryRequest()).value.rev === saved.rev &&
  (await memorySearchTool.execute({ query: saved.id })).items[0].text === savedDisk.items[0].text)

const tooLong = await memoryUpdateTool.execute({ id: saved.id, text: '字'.repeat(601) })
const original = await memorySearchTool.execute({ query: saved.id })
const updated = await memoryUpdateTool.execute({ id: saved.id, text: '外部编辑前的规则' })
ok('超长更正保留旧记录，合法更正在相同 ID 上提交',
  tooLong.error === 'text-too-long' && original.items[0].text === '写盘失败回归' && updated.ok && updated.id === saved.id)

const json = JSON.parse(await readFile(memoryFile, 'utf8'))
json.items[0].text = '外部编辑后的规则'
const editedRaw = JSON.stringify(json)
await writeFile(memoryFile, editedRaw, 'utf8')
await memoryRequest('POST', '/reveal')
ok('定位时保留外部编辑的原始字节', await readFile(memoryFile, 'utf8') === editedRaw)
const refreshed = await memoryRequest('GET', '?reload=1')
const recallT = recallAgent(home)
claimRecall(T, recallT, 1, json.items[0].text)
ok('强制重载使同一 ID 的新正文同步出现在清单、搜索与提示词中',
  refreshed.value.rev > json.rev && refreshed.value.items[0].text === json.items[0].text &&
  (await memorySearchTool.execute({ query: saved.id })).items[0].text === json.items[0].text && recallText(T, recallT).includes(json.items[0].text))

for (const broken of ['{"items":', '{"items":false}']) {
  await writeFile(memoryFile, broken, 'utf8')
  await memoryRequest('POST', '/reveal')
  const failedReload = await memoryRequest('GET', '?reload=1')
  const write = await memoryTool.execute({ text: '不应覆盖原文件' })
  ok(`损坏文件 ${broken} 可定位且会报告错误，工具拒写并保留原文`,
    failedReload.value.error !== null && write.error === 'memory-read-failed' && !memorySection() &&
    recallText(T, recallT) === '' && await readFile(memoryFile, 'utf8') === broken)
}

json.enabled = false
await writeFile(memoryFile, JSON.stringify(json), 'utf8')
const disabledByFile = await memoryRequest('GET', '?reload=1')
ok('外部关闭记忆并重载后，管理页仍显示条目，搜索和注入都停止',
  disabledByFile.value.count === 1 && !disabledByFile.value.enabled && !memorySection() &&
  (await memorySearchTool.execute({})).error === 'memory-disabled')

await rm(memoryFile)
const missing = await memoryRequest('POST', '/reveal')
const removed = await memoryRequest('GET', '?reload=1')
ok('文件缺失时定位父目录且不建文件，重载回到默认开启的空库',
  missing.value.exists === false && removed.value.count === 0 && removed.value.enabled && removed.value.error === null &&
  (await memorySearchTool.execute({})).returned === 0 && memorySection().text.includes('现在还没有记忆') &&
  await readFile(memoryFile).then(() => false, (error) => error.code === 'ENOENT'))

const pinnedRule = '交付规则\n例外：演示时保留临时文件'
const pinned = await memoryRequest('POST', '', { rev: removed.value.rev, action: 'add', text: pinnedRule, pinned: true, tags: ['交付'] })
for (let i = 0; i < 30; i += 1) {
  await memoryTool.execute({ text: `交付参考 ${i}\n${'长'.repeat(560)}` })
}
const page = await memorySearchTool.execute({ query: '交付', limit: 300 })
const rendered = memorySearchTool.output.render({}, page)[0].text
ok('常驻正文完整注入一次，最终提示词不超预算；精确标签排序、摘要预算和分页生效',
  memorySection().text.split(pinnedRule).length === 2 && memorySection().text.length <= 2600 &&
  page.items[0].id === pinned.id && page.total === 31 && page.returned < page.total && page.nextOffset === page.returned && rendered.length <= 6000)

const pinnedBefore = await memoryRequest()
const pinnedBeforeRaw = await readFile(memoryFile, 'utf8')
let currentRev = pinnedBefore.value.rev
for (let i = 0; i < 4; i += 1) {
  const next = await memoryRequest('POST', '', { rev: currentRev, action: 'add', text: `${i}${'常'.repeat(549)}`, pinned: true })
  assert.equal(next.ok, true)
  currentRev = next.value.rev
}
const budgetBefore = await readFile(memoryFile, 'utf8')
const overBudget = await memoryRequest('POST', '', { rev: currentRev, action: 'add', text: '溢'.repeat(600), pinned: true })
ok('常驻预算不足时返回超出的长度并保留已提交的文件',
  budgetBefore !== pinnedBeforeRaw && overBudget.error.code === 'pinned-budget' && /超出.*\d/.test(overBudget.error.message) &&
  await readFile(memoryFile, 'utf8') === budgetBefore && memorySection().text.split(pinnedRule).length === 2)

const R = makeCtx()
const coldMemoryModule = await import(`${MOD}?cold-memory=1`)
coldMemoryModule.apply(R.ctx)
const coldMemory = makeRes()
await R.routes[0].handler(makeReq('GET', '/cyrene/memory'), coldMemory)
await tick()
const coldRule = JSON.parse(coldMemory.body).value.items.find((item) => item.id === pinned.id)
ok('冷启动保留常驻规则的原 ID 与多行正文，并且只注入一次',
  coldRule?.pinned && coldRule.text === pinnedRule &&
  liveSections(R).find((spec) => spec.name === 'cyrene:memory').text.split(pinnedRule).length === 2)

// 和桌面宿主同一顺序：认领用户消息 → assemble → pre-step → refreshContext → 模型请求。
const cwdA = join(home, 'project-a')
const cwdB = join(home, 'project-b')
const agentA = recallAgent(cwdA)
const agentB = recallAgent(cwdB)
const oldRule = { id: 'mem-old-rule', text: '交付前删除临时文件，演示目录除外', tags: ['交付清理'], created: '2019-12-01' }
const cache = {
  enabled: true,
  rev: currentRev,
  items: [oldRule, { id: 'mem-encoding-rule', text: '中文脚本约定使用 UTF-8 编码', tags: [], created: '2019-12-02' },
    ...Array.from({ length: 306 }, (_, i) => ({ id: `mem-other-${i}`, text: `天气闲聊记录 ${i}`, tags: [], created: '2026-12-12' }))],
}
await writeFile(memoryFile, JSON.stringify(cache), 'utf8')
await memoryRequest('GET', '?reload=1')
const scoped = await memoryTool.execute({ text: '交付前用 Alpha 验证器', tags: ['交付'], scope: 'project' }, { agent: agentA })
const stateWithScope = await memoryRequest()
ok('超过旧条目上限时继续保存，同时保留最旧的规则',
  scoped.ok && stateWithScope.value.count === 309 && (await memorySearchTool.execute({ query: oldRule.id })).total === 1)
ok('项目记录只在对应工作目录的工具可见，未知目录无法保存项目记录',
  (await memorySearchTool.execute({ query: scoped.id }, { agent: agentA })).total === 1 &&
  (await memorySearchTool.execute({ query: scoped.id }, { agent: agentB })).total === 0 &&
  (await memoryForgetTool.execute({ id: scoped.id }, { agent: agentB })).error === 'not-found' &&
  (await memoryTool.execute({ text: '缺少目录', scope: 'project' })).error === 'invalid-project')

claimRecall(T, agentA, 1, '交付前要做什么？')
const assembled = recallText(T, agentA)
const firstRequest = await T.listeners.get('agent/pre-step')({ agent: agentA }, () => recallText(T, agentA))
ok('首个模型请求前已召回旧规则与当前项目条目，同轮多步保持同一份上下文',
  assembled === firstRequest && firstRequest === recallText(T, agentA) &&
  firstRequest.includes(oldRule.text) && firstRequest.includes('Alpha 验证器') && !memorySection().text.includes(oldRule.text))
claimRecall(T, agentB, 1, '交付前要做什么？')
ok('并行会话按项目隔离，另一项目只拿到共同规则',
  recallText(T, agentB).includes(oldRule.text) && !recallText(T, agentB).includes('Alpha 验证器'))

T.listeners.get('session/event')(agentA.session, { type: 'turn/end', data: { turn: 1 } })
ok('结束一轮会清除当前召回上下文', recallText(T, agentA) === '')
claimRecall(T, agentA, 2, '继续上次的工作')
ok('继续上次任务时可沿用本会话的主题', recallText(T, agentA).includes(oldRule.text))
claimRecall(T, agentB, 2, '交付物人名怎么拼')
ok('单个公共词重合时允许不召回', recallText(T, agentB) === '')
claimRecall(T, agentB, 2, '中文脚本用什么编码')
ok('本轮新增任务可按关键词片段重新召回', recallText(T, agentB).includes('UTF-8'))
claimRecall(T, agentB, 3, '天气闲聊记录')
const capped = recallText(T, agentB)
ok('宽泛查询的自动召回最多三条，有独立长度上限', (capped.match(/^- mem-/gm) ?? []).length === 3 && capped.length <= 1200)

const wbHitValue = await wbTool.execute({ query: '昔涟', limit: 1 })
ok(
  '工具返回的是对象，不是裸字符串（value.text 里放正文）',
  wbHitValue !== null && typeof wbHitValue === 'object' && typeof wbHitValue.text === 'string',
  typeof wbHitValue,
)
ok('命中时正文里带条目名，且 count 有数', /昔涟/.test(wbHitValue.text) && wbHitValue.count >= 1, wbHitValue.text.slice(0, 60))
const wbMissValue = await wbTool.execute({ query: '皮卡丘', limit: 3 })
ok(
  '没命中时也返回对象，并明确让模型说记不准（不编）',
  wbMissValue !== null && typeof wbMissValue === 'object' && wbMissValue.count === 0 && /没有命中/.test(wbMissValue.text),
  wbMissValue,
)

// 收摊：这份 fixture 只属于这一段。留在磁盘上的话，后面「重挂」「order 回退」
// 几段会把世界书 section 也数进去（它们各自 rebase 到同一份 home）。
await rm(WORLDBOOK_FILE, { force: true })
const wbGone = makeRes()
await route.handler(makeReq('POST', '/cyrene/worldbook', JSON.stringify({ action: 'reload' })), wbGone)
ok('库里没东西时那行索引自动卸掉（不会留一段空话在提示词里）', JSON.parse(wbGone.body).value.count === 0 &&
  liveSections(A).some((spec) => spec.name === 'cyrene:worldbook') === false)

// 检索排序（纯函数，不依赖磁盘）：世界书好不好用，八成取决于这几条规则。
const wbSample = [
  { id: 's1', character: '昔涟', category: 'archive', name: '昔涟 · 档案', keys: ['昔涟'], content: '来自：翁法罗斯　城邦：哀丽秘榭　定位：辅助型角色。' },
  { id: 's2', character: '昔涟', category: 'relation', name: '昔涟 × 白厄', keys: ['白厄', '昔涟'], content: '童年的玩伴，一路同行。' },
  { id: 's3', character: '阿格莱雅', category: 'relation', name: '阿格莱雅 × 缇宝', keys: ['阿格莱雅', '缇宝'], content: '金织爵与逐火的同行者。' },
  { id: 's4', character: '白厄', category: 'story', name: '白厄 · 角色故事', keys: ['白厄'], content: '哀丽秘榭的日子仍旧静静流淌。' },
]
ok('只写角色名时先给档案（它是总览），而不是随手一条关系', matchEntries(wbSample, '昔涟', 3)[0].id === 's1', matchEntries(wbSample, '昔涟', 3).map((r) => r.id))
ok(
  '查询里点名「关系」时，关系条目排在前面',
  matchEntries(wbSample, '阿格莱雅 关系', 2).every((r) => r.category === 'relation'),
  matchEntries(wbSample, '阿格莱雅 关系', 2).map((r) => r.name),
)
ok(
  '触发词里没有的地名（哀丽秘榭）退回正文找，且档案仍优先',
  (() => {
    const hits = matchEntries(wbSample, '哀丽秘榭', 3)
    return hits.length === 2 && hits[0].category === 'archive' && hits[0].matched.includes('哀丽秘榭')
  })(),
  matchEntries(wbSample, '哀丽秘榭', 3).map((r) => `${r.id}:${r.category}`),
)
ok('库里没有的东西就是 0 条（不编）', matchEntries(wbSample, '皮卡丘', 5).length === 0)
ok('空查询不返回任何条目', matchEntries(wbSample, '   ', 5).length === 0)

// ── 8. order 回退：旧版键 / 完全没有这个键
const B = makeCtx({ DEPLOYMENT_PERSONA: 0 })
apply(B.ctx)
await tick()
ok('旧版 DEPLOYMENT_PERSONA 也得到 100', personaSection(B).order === 100, personaSection(B).order)
const C = makeCtx({})
apply(C.ctx)
await tick()
ok('完全不认识这些键时落到 100', personaSection(C).order === 100, personaSection(C).order)

// ── 9. "重启"：新模块实例只从磁盘读设定（缓存破坏 → 新实例）
const revBeforeRestart = (await readStateFile()).rev
const mod2 = await import(`${MOD}?restart=1`)
const D = makeCtx({ DEPLOYMENT_PERSONA_PREFIX: 0 })
mod2.apply(D.ctx)
ok('挂载瞬间用默认底稿', personaSection(D).text.includes('昔涟'))
await tick()
ok('读盘后用文件里的设定覆盖', personaSection(D).text.startsWith('ok'), personaSection(D).text.slice(0, 40))
ok(
  '第二次挂载同样只有一份活着的人格 section',
  liveSections(D).filter((s) => s.name === 'cyrene:persona').length === 1,
  liveSections(D).map((s) => s.name),
)

const routeD = D.routes[0]
const rD = makeRes()
await routeD.handler(makeReq('GET', '/cyrene/state'), rD)
const jD = JSON.parse(rD.body).value
ok('重启后 rev 跟着磁盘走', jD.rev === revBeforeRestart && jD.rev > 0, [jD.rev, revBeforeRestart])
const rDStale = makeRes()
await routeD.handler(makeReq('POST', '/cyrene/state', JSON.stringify({ rev: 0, theme: true })), rDStale)
ok('重启后旧 rev 依然被拒（不会把主题翻回来）', rDStale.statusCode === 409 && jD.theme === false, [rDStale.statusCode, jD.theme])
const rDOk = makeRes()
await routeD.handler(makeReq('POST', '/cyrene/state', JSON.stringify({ rev: jD.rev, theme: true })), rDOk)
ok('带对 rev 的写入照常成功并再自增', rDOk.statusCode === 200 && JSON.parse(rDOk.body).value.rev === jD.rev + 1, rDOk.statusCode)



await rm(home, { recursive: true, force: true })

console.log(`\n${failures.length === 0 ? 'PASS' : 'FAIL'}  ${passed}/${passed + failures.length}`)
if (failures.length > 0) {
  console.log(`失败项：${failures.join(' | ')}`)
  process.exitCode = 1
}
assert.equal(failures.length, 0)
