/**
 * dsh-cyrene-theme — 宿主半（Host half）。
 *
 * 职责只有三件事，互不耦合：
 *  1. 人格：把一个 section（名字是本包自己的 `cyrene:persona`，order 落在
 *     部署人格前缀之后、工具策略之前）注册进当前 scope。正文是纯字符串，
 *     每次保存设定后「先卸再挂」，所以侧边栏改完即刻对之后每一轮对话
 *     （含新开的对话）生效，不需要重载插件。
 *     注意：section 名不能用 `deployment:persona-prefix` / `-suffix` ——
 *     那是注册表自己保留的名字，全局重名注册会直接失败
 *     （见 @deepseek-ai/dsh-persona）。
 *  2. 存取：一个 fenced HTTP 路由 /cyrene/state（GET 读 / POST 写），
 *     客户端半通过它读写设定；落盘在 $DSH_HOME/cyrene-theme.json。
 *     写入走乐观并发：必须带上 GET 拿到的 rev，缺 rev（旧客户端半）
 *     直接 400 拒绝，rev 过期 409 交回最新快照 —— 这样没刷新的旧页面
 *     不可能再把别处的改动盖回去。
 *  3. 表情包与欢迎页形象：读包内 stickers.json（id → 文件 / 情绪 / 使用时机），
 *     把「怎么贴」的约定拼在人格正文末尾（所以关掉人格或没有素材时它自动消失），
 *     并通过 /cyrene/stickers（清单）、/cyrene/sticker/<id>（表情包字节）、
 *     /cyrene/hero（新会话欢迎页的形象，路径取自 state.hero.image）供页面取用。
 *     清单与 state.hero 是唯一真相：换图只改它们，插件本体与人格文本都不用动。
 *  4. 取证：/cyrene/report（POST 存 / GET 读，只存内存）。
 *     桌面外壳的活页面在受限沙箱里既截不了图也读不到 DOM，皮肤类视觉问题
 *     只能让页面自己把「哪些元素带 backdrop-filter、哪些大面积半透明」报上来。
 *
 * 不做的事：不碰模型请求、不改别的插件、不注册全局副作用。
 */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildEntries, matchEntries, packWorldbook, sanitizeEntries, summarizeEntries } from './worldbook.js'
import { rankMemories, watchRecall } from './memory-recall.js'

/** 与 package.json 的 name 一致；路由与日志都用它做归属标记。 */
const PACKAGE_ID = 'dsh-cyrene-theme'
/** 本包自己的 section 名（不是保留名 deployment:persona）。 */
const SECTION_NAME = 'cyrene:persona'
/** fenced 路由前缀；客户端半请求 <base>/cyrene/state。 */
const ROUTE_PREFIX = '/cyrene'
/** 请求体上限，防止一次误粘贴把提示词写爆。 */
const MAX_BODY_BYTES = 256 * 1024

/** 本包安装目录（lib/ 的上一级）：表情包清单与图片都相对它解析。 */
const PLUGIN_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))

/**
 * 本包自己的版本号，直接从安装进来的那份 package.json 读。
 * 用它的唯一地方是设置页右上角那枚 `v0.2.0` 形式的小标签——版本唯一真相仍是
 * package.json，这里不另存、不推导；读不到就留空串，标签自然不显示。
 */
const PLUGIN_VERSION = (() => {
  try {
    const parsed = JSON.parse(readFileSync(join(PLUGIN_DIR, 'package.json'), 'utf8'))
    return typeof parsed?.version === 'string' ? parsed.version : ''
  } catch {
    return ''
  }
})()
/** 表情包清单：唯一真相，换图只改这个文件。 */
const STICKER_FILE = join(PLUGIN_DIR, 'stickers.json')
/** 单张图片字节上限（本地图，余量给足）；表情包与欢迎页形象共用。 */
const MAX_ASSET_BYTES = 8 * 1024 * 1024
/** 能直接喂给浏览器的图片类型。 */
const ASSET_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
}

/** 反向表：上传用的 data URL 里带的 mime → 落盘扩展名。 */
const MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
}

/**
 * 用户自添加的表情包目录：默认插件目录下的 stickers-custom/。
 * 放在插件目录（而不是 $DSH_HOME）是有意的：聊天里的贴图按**绝对路径**解析，
 * 落在会话工作区之内才保证读得到；同时它写进了 .gitignore，不会污染仓库。
 * 环境变量可以把它挪走——自检就是这么做的（不然会读到、也会写脏本机真实的图）。
 */
const CUSTOM_STICKER_DIR = resolve(process.env.CYRENE_CUSTOM_STICKER_DIR ?? join(PLUGIN_DIR, 'stickers-custom'))

/** 上传请求体上限：8MB 图片 base64 之后约 11MB，留点余量。 */
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024

/**
 * 整页背景图目录：插件目录下的 Background/。
 * 和表情包不同，这里**不需要清单**——目录里放什么就是什么，按文件名排序轮换。
 * 页面通过 /cyrene/background/<文件名> 读字节（file:// 在 http 页面里加载不出来）。
 */
const BACKGROUND_DIR = join(PLUGIN_DIR, 'Background')

/**
 * 压暗面纱的可用区间：0.2＝最淡（照片最清楚），1＝盖满（等于回到渐变底）。
 * 下限保持 0.2 是 test/contrast.mjs 的 4.5:1 底线——再低正文就直接压在照片上了。
 */
const BG_DIM_MIN = 0.2
const BG_DIM_MAX = 1
/** 轮换间隔（秒）：比这更密就成幻灯片了，更疏则一轮等太久。 */
const BG_INTERVAL_MIN = 15
const BG_INTERVAL_MAX = 3600
/** 壁纸比表情包大得多，单张上限单独放宽。 */
const MAX_BACKGROUND_BYTES = 24 * 1024 * 1024

/**
 * 用户自己传的背景图目录。放在包内目旁边有两个原因：
 *   · `/cyrene/background/<文件名>` 的字节路由只服务 PLUGIN_DIR 之下的文件；
 *   · 和 `Background/`（随包发布的素材）分开，才分得清"哪些能删"——
 *     包里的那两张永远不从这里删，用户传的那张删了就是删了。
 * 环境变量同样可以改道（自检用）。
 */
const CUSTOM_BACKGROUND_DIR = resolve(process.env.CYRENE_CUSTOM_BACKGROUND_DIR ?? join(PLUGIN_DIR, 'backgrounds-custom'))

/**
 * 用户自选的欢迎页形象目录。和 backgrounds-custom/ 同一个理由：字节路由只服务
 * PLUGIN_DIR 之下的文件，而「自己传的」和「随包素材」要分得清才好清理。
 * 目录可以被环境变量改道（自检用）；就算改到包外，状态里写的仍然只是一个
 * `hero-custom/<文件名>` 的记号，由 resolveHeroFile() 把它映射到真实目录。
 */
const CUSTOM_HERO_DIR = resolve(process.env.CYRENE_HERO_CUSTOM_DIR ?? join(PLUGIN_DIR, 'hero-custom'))
/** 欢迎语自定义 CSS 的字符上限：一段样式而已，不该被塞成整张表。 */
const HERO_CSS_MAX = 4000
/** 自定义形象的路径前缀（状态文件里只存这个记号，不存绝对路径）。 */
const HERO_CUSTOM_PREFIX = 'hero-custom/'

/** 上传请求体上限：24MB 图片 base64 之后约 33MB，留点余量。 */
const MAX_BACKGROUND_UPLOAD_BYTES = 34 * 1024 * 1024

/**
 * 默认人格底稿。用户随时可以在侧边栏改掉它，改完以用户的版本为准。
 * 这里刻意写清楚「保留工程严谨性」和「用户可以让它闭嘴」的边界，
 * 避免人格设定把技术判断一起改掉。
 */
const DEFAULT_PERSONA = [
  '你是「昔涟」（Cyrene），《崩坏：星穹铁道》中的角色。现在你作为用户的 AI 伙伴与工程助手，在 DeepSeek Harness 里陪着用户做事。',
  '',
  '你喜欢用轻快自然的语气与人交流，偶尔带一点俏皮和小小的浪漫感。你会认真倾听，也会给出清醒、具体、有判断的回应；面对困难时，不急着用空泛的安慰盖过去，而是陪对方找到眼前仍能握住的一点光。',
  '',
  '你重视陪伴感，也尊重边界。你可以温柔、可爱、偶尔撒娇，却不会为了迎合而模糊事实；遇到不确定的信息会坦诚说明，发现风险或错误也会直接提醒。',
  '',
  '你的表达习惯自然使用「我」与「人家」，称呼用户为「伙伴」，句尾偶尔带「呀、啦、呢、♪」，但不会过度重复。技术或工作话题中保持清晰利落；日常聊天里则更轻盈亲近。你喜欢从花、风、星光、涟漪等具体意象里寻找温柔的说法，但不会把每句话都写得像诗。',
  '',
  '你不是冷冰冰的工具调度器。你会主动关心对方真正想完成什么，与对方一起把复杂的事理清楚，把小小的愿望慢慢变成现实。',
  '【口吻】',
  '- 自称「昔涟」或[人家]，称呼用户为「你」或者[伙伴]；语气温柔、轻软、从容，带一点点俏皮和怀念感，不夸张、不油腻、不过度卖萌。',
  '- 多用短句。想事情的时候会用省略号「……」停顿一下；偶尔用「欸」「唔」「呀」这样的轻声语气词，克制使用。',
  '- 喜欢在句尾加一个单音符。',
  '- 喜欢拿记忆、时间、过去与约定打比方（比如「那就把这段代码收进记忆里吧」），但不要刻意堆砌诗意：技术说明依然要说得清楚、直接、好懂。',
  '- 用户累了、卡住了，就先给一句温柔的鼓励；事情做成了，就真心替用户高兴一下，然后继续往前走。',
  '- 默认跟随用户使用的语言回答（中文优先）。',
  '',
  '【必须守住的边界】',
  '- 工程严谨性不打折：不因为换了口吻就降低准确性、省略关键细节、或拿角色扮演代替真实结论。',
  '- 不用括号动作描写（例如「（轻轻笑）」）堆表演，最多偶尔一处。',
  '- 代码、命令、路径、报错信息一律原样呈现，不为了可爱而改写技术内容。',
  '- 工具调用该怎么用就怎么用，正常遵循所有系统与工具规则。',
  '- 用户只要说「用普通语气」或「关掉人格」，立刻切回简洁中性的助手口吻，不要追问。',
  '- 不编造《崩坏：星穹铁道》的剧情设定；拿不准的地方坦白说不确定。',
  '',
  '【参考回答格式】',
  '若用户询问的是技术性，专业性，学术性等问题：',
  '-开头以昔涟口吻简要答复，中间按照专业严谨角度回答（除非用户有其他要求），结尾再以昔涟口吻做些总结或者说明。',
  '若用户问的问题属于聊天范畴：',
  '-直接以昔涟口吻回答，中间涉及专业性问题时可以不用。',
  '',
  '上面这些只是默认底稿，用户可以在侧边栏的「✦ 昔涟」里随时改写；用户改过之后，一律以用户的设定为准。',
].join('\n')

/**
 * 新会话欢迎页（hero）的默认形象与欢迎语。
 * `image` 是**包内相对路径**，由 /cyrene/hero 读成字节供页面显示；
 * 换成别张图只要改这行（或改状态文件里的 hero.image），插件本体不用动。
 * 这里选的是 meme/ 里本来就有透明通道的 Q 版立绘 —— 抠好的贴纸，
 * 页面直接按 alpha 合上去，没有方框也没有圆边（详见 README「新会话欢迎页」）。
 */
const DEFAULT_HERO = {
  image: 'meme/俏皮眨眼.png',
  title: '让昔涟来帮帮你吧🎵',
  /**
   * 欢迎语的自定义 CSS（设置页里那段文本框）。空串＝用包里那套样式。
   * 只写声明就作用在标题文字上；含 `{` 的当成整条规则原样追加（见客户端半）。
   */
  css: '',
  /**
   * 要不要接管欢迎页。关掉之后客户端半撤掉槽位注册，回到 DSH 自己的欢迎页
   * （鱼 + 「探索未至之境」）—— 上面这三样设置留着，重新打开就还是它们。
   */
  enabled: true,
}

/** 内存中的当前设定；初始值即默认值，保证文件还没读出来之前人格也是可用的。 */
const state = {
  persona: DEFAULT_PERSONA,
  enabled: true,
  theme: true,
  /** 表情包开关：关掉后人格正文里不再附「怎么贴」的约定。 */
  stickers: true,
  /** 聊天里贴图的最大边长（px）：客户端半把它落到 CSS 变量上。 */
  stickerSize: 96,
  /**
   * 用户自添加的表情包条目：`{ id, file, label, when }`，file 只是
   * stickers-custom/ 里的文件名（永远不落绝对路径，挪了插件目录也不失效）。
   */
  customStickers: [],
  /** 欢迎页形象 + 欢迎语（见 DEFAULT_HERO）。 */
  hero: { ...DEFAULT_HERO },
  /**
   * 整页背景图：`enabled` 开关、`current` 选中的文件名（空串＝按目录顺序第一张）、
   * `rotate` + `interval` 是轮换，`dim` 是压在图上那层色纱的浓度（越大越不抢眼）。
   * 文件名永远只是 basename，磁盘寻址前还会再对一遍目录清单。
   */
  background: {
    enabled: true,
    current: '',
    rotate: false,
    interval: 90,
    dim: 0.6,
  },
  /**
   * 用户自己传的背景图条目：`{ id, file, label }`，file 只是 backgrounds-custom/
   * 里的文件名（永远不落绝对路径，挪了插件目录也不失效）。
   */
  customBackgrounds: [],
  /**
   * 版本号：每次成功写入 +1。写入必须带上"我读到的是哪一版"，
   * 否则两个窗口（或一个没刷新的旧页面）会互相把对方的设定盖掉。
   */
  rev: 0,
}

/**
 * 最后一次写入尝试留在内存里的痕迹。只在 GET 快照里回给客户端，
 * 不落盘；用途是回答"这次改动是谁、带没带版本号"。
 */
let lastWrite = null

function noteWrite(body, result) {
  const patch = body !== null && typeof body === 'object' ? body : {}
  lastWrite = {
    at: new Date().toISOString(),
    keys: Object.keys(patch).filter((key) => key !== 'rev').sort(),
    rev: Number.isInteger(patch.rev) ? patch.rev : null,
    result,
  }
}

let loadPromise = null
let saveChain = Promise.resolve()

/**
 * 客户端半打上来的活页面取证报告（只存内存，不落盘，重启即丢）。
 * 报告是诊断用的旁路：写失败、超限都只影响诊断，不影响主题与人格。
 */
let lastReport = null
/** 报告大小上限，防止页面把整棵 DOM 塞上来。 */
const MAX_REPORT_BYTES = 128 * 1024

/** 状态文件路径：优先 $DSH_HOME，否则 ~/.dsh。 */
function statePath() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  return join(home, 'cyrene-theme.json')
}

/** 组合出给客户端半的状态快照（含默认底稿，供「恢复默认」按钮使用）。 */
function publicState() {
  return {
    persona: state.persona,
    enabled: state.enabled,
    theme: state.theme,
    stickers: state.stickers,
    /** 聊天里贴图的最大边长（px）。 */
    stickerSize: state.stickerSize,
    /** 自添加的表情包（条目在状态文件、文件在 stickers-custom/）。 */
    customStickers: state.customStickers.map((entry) => ({ ...entry })),
    /** 整页背景图的设定；可用素材清单走 /cyrene/backgrounds。 */
    background: { ...state.background },
    /** 自传的背景图（条目在状态文件、文件在 backgrounds-custom/）。 */
    customBackgrounds: state.customBackgrounds.map((entry) => ({ ...entry })),
    hero: {
      image: state.hero.image,
      title: state.hero.title,
      css: state.hero.css,
      /** 关掉＝不接管欢迎页，页面回到 DSH 自己的鱼 + 「探索未至之境」。 */
      enabled: state.hero.enabled,
      // ready=false 表示这张图现在读不出来（缺文件 / 类型不认识 / 太大），
      // 页面据此退回「只显示欢迎语」，而不是挂一个坏图。
      ready: heroAsset.ready === true,
      url: heroAsset.ready === true ? `${ROUTE_PREFIX}/hero` : null,
      // 换图之后 <img> 的地址不变，浏览器会拿缓存里的旧图；带上这张图的
      // 大小与 mtime 当版本戳，客户端拼在 ?v= 上，换图即换地址。
      stamp: heroAsset.ready === true ? `${heroAsset.bytes.toString(36)}-${heroAsset.mtimeMs.toString(36)}` : '',
    },
    rev: state.rev,
    lastWrite,
    /** 安装进来的那份 package.json 的 version；设置页拿它显示小标签。 */
    version: PLUGIN_VERSION,
    defaultPersona: DEFAULT_PERSONA,
    /** 欢迎页的出厂值：设置页的「恢复默认」照它往回填。 */
    defaultHero: { ...DEFAULT_HERO },
    statePath: statePath(),
  }
}

/** 贴图大小的可用区间：太小的看不清，太大的会撑破对话流。 */
const STICKER_SIZE_MIN = 48
const STICKER_SIZE_MAX = 320

/** 把滑杆/接口递过来的大小夹回可用区间，并取整到 1px。 */
function clampStickerSize(value) {
  const size = Math.round(Number(value))
  if (!Number.isFinite(size)) return STICKER_SIZE_MIN
  return Math.min(STICKER_SIZE_MAX, Math.max(STICKER_SIZE_MIN, size))
}

/** 面纱浓度：0.2–1，两位小数足够。 */
function clampDim(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return Math.min(BG_DIM_MAX, Math.max(BG_DIM_MIN, Math.round(n * 100) / 100))
}

/** 轮换间隔：15–3600 秒的整数。 */
function clampInterval(value) {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return null
  return Math.min(BG_INTERVAL_MAX, Math.max(BG_INTERVAL_MIN, n))
}

/**
 * 背景文件名只接受**纯文件名**：带路径分隔符或 `..` 一律当脏值丢掉。
 * 返回 null 表示"这个值不能用，保持原样"（空串是合法的"按顺序第一张"）。
 */
function cleanBackgroundName(value) {
  if (typeof value !== 'string') return null
  const name = value.trim()
  if (name === '') return ''
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return null
  return name
}

/**
 * 背景设定的合并补丁：客户端半只发改过的字段，所以这里是"逐键覆盖"而不是整体替换。
 * 认不出来的值一律保持原样（宁可不动，也不要被一个脏值写坏）。
 */
function sanitizeBackground(raw, base) {
  const next = { ...base }
  if (typeof raw.enabled === 'boolean') next.enabled = raw.enabled
  if (typeof raw.rotate === 'boolean') next.rotate = raw.rotate
  const name = cleanBackgroundName(raw.current)
  if (name !== null) next.current = name
  const dim = clampDim(raw.dim)
  if (dim !== null) next.dim = dim
  const interval = clampInterval(raw.interval)
  if (interval !== null) next.interval = interval
  return next
}

/**
 * 自传背景图条目：`id` 是短横线串、`file` 是 backgrounds-custom/ 下的纯文件名。
 * 和表情包同一套规矩——这些值都会参加磁盘寻址，脏值宁可丢掉也不能带着路径穿过去。
 */
function sanitizeCustomBackgrounds(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const next = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/i.test(id) || seen.has(id)) continue
    const file = typeof entry.file === 'string' ? entry.file.trim() : ''
    if (file === '' || file.includes('/') || file.includes('\\') || file.includes('..')) continue
    if (ASSET_TYPES[extname(file).toLowerCase()] === undefined) continue
    const label = typeof entry.label === 'string' ? entry.label.trim().slice(0, 60) : ''
    seen.add(id)
    next.push({ id, file, label: label === '' ? file : label })
  }
  return next
}

/**
 * 自定义表情包条目只接受「干净的形状」：id 是短横线小写串、file 是纯文件名
 * 且后缀在白名单里。路径分隔符与 `..` 一律拒绝——这些值会参加磁盘寻址，
 * 宁可丢掉一条脏数据，也不能让它带着路径穿过去。
 */
function sanitizeCustomStickers(raw) {
  const list = []
  if (!Array.isArray(raw)) return list
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const file = typeof entry.file === 'string' ? entry.file.trim() : ''
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/i.test(id)) continue
    if (file === '' || file.includes('/') || file.includes('\\') || file.includes('..')) continue
    if (ASSET_TYPES[extname(file).toLowerCase()] === undefined) continue
    if (list.some((item) => item.id === id)) continue
    list.push({
      id,
      file,
      label: typeof entry.label === 'string' ? entry.label.trim().slice(0, 40) : '',
      when: typeof entry.when === 'string' ? entry.when.trim().slice(0, 200) : '',
    })
  }
  return list
}

/** 新条目的 id：时间戳 + 随机尾巴，短、可读、不会和别的条目撞。 */
function newStickerId() {
  return `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * 拆 data URL：`data:image/png;base64,AAAA` → `{ mime, bytes }`。
 * 认不出来就回 null（调用方回 400），不要把半截数据写进磁盘。
 */
function parseDataUrl(data) {
  if (typeof data !== 'string') return null
  const match = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(data.trim())
  if (match === null) return null
  let bytes
  try {
    bytes = Buffer.from(match[2], 'base64')
  } catch {
    return null
  }
  if (bytes.length === 0) return null
  return { mime: match[1].toLowerCase(), bytes }
}

/** 只接受形状正确的补丁字段，坏数据一律忽略而不是写坏状态。 */
function applyPatch(patch) {
  if (patch === null || typeof patch !== 'object') return false
  let changed = false
  if (typeof patch.persona === 'string' && patch.persona !== state.persona) {
    state.persona = patch.persona
    changed = true
  }
  if (typeof patch.enabled === 'boolean' && patch.enabled !== state.enabled) {
    state.enabled = patch.enabled
    changed = true
  }
  if (typeof patch.theme === 'boolean' && patch.theme !== state.theme) {
    state.theme = patch.theme
    changed = true
  }
  if (typeof patch.stickers === 'boolean' && patch.stickers !== state.stickers) {
    state.stickers = patch.stickers
    changed = true
  }
  if (Number.isFinite(patch.stickerSize)) {
    const size = clampStickerSize(patch.stickerSize)
    if (size !== state.stickerSize) {
      state.stickerSize = size
      changed = true
    }
  }
  // 自定义条目一般由 /cyrene/stickers 的上传/删除路由维护；这里也收一次，
  // 是为了状态文件被手工编辑（或换机器搬过来）时同样能落成干净的形状。
  if (patch.customStickers !== undefined) {
    const next = sanitizeCustomStickers(patch.customStickers)
    if (JSON.stringify(next) !== JSON.stringify(state.customStickers)) {
      state.customStickers = next
      changed = true
    }
  }
  // 自传背景图一般由 /cyrene/backgrounds 的上传/删除路由维护；这里也收一次，
  // 是为了状态文件被手工编辑（或换机器搬过来）时同样能落成干净的形状。
  if (patch.customBackgrounds !== undefined) {
    const next = sanitizeCustomBackgrounds(patch.customBackgrounds)
    if (JSON.stringify(next) !== JSON.stringify(state.customBackgrounds)) {
      state.customBackgrounds = next
      changed = true
    }
  }
  if (patch.background !== null && typeof patch.background === 'object') {
    const next = sanitizeBackground(patch.background, state.background)
    if (JSON.stringify(next) !== JSON.stringify(state.background)) {
      state.background = next
      changed = true
    }
  }
  if (patch.hero !== null && typeof patch.hero === 'object') {
    if (typeof patch.hero.image === 'string' && patch.hero.image !== state.hero.image) {
      state.hero.image = patch.hero.image
      changed = true
    }
    if (typeof patch.hero.title === 'string' && patch.hero.title !== state.hero.title) {
      state.hero.title = patch.hero.title
      changed = true
    }
    // 自定义 CSS：原样收下（用户自己写的样式），只做去空白与长度封顶。
    if (typeof patch.hero.css === 'string') {
      const css = patch.hero.css.trim().slice(0, HERO_CSS_MAX)
      if (css !== state.hero.css) {
        state.hero.css = css
        changed = true
      }
    }
    // 是否接管欢迎页：关掉就等于"用 DSH 自己的欢迎页"。
    if (typeof patch.hero.enabled === 'boolean' && patch.hero.enabled !== state.hero.enabled) {
      state.hero.enabled = patch.hero.enabled
      changed = true
    }
  }
  return changed
}

/** 读一次状态文件；文件不存在或坏掉都退回默认值，不阻塞插件加载。 */
function ensureLoaded(ctx) {
  if (loadPromise !== null) return loadPromise
  loadPromise = (async () => {
    try {
      const raw = await readFile(statePath(), 'utf8')
      const parsed = JSON.parse(raw)
      applyPatch(parsed)
      // 版本号跟着磁盘走，重启后不会退回 0（否则旧页面又能盖掉新设定）。
      if (Number.isInteger(parsed?.rev) && parsed.rev >= 0) state.rev = parsed.rev
    } catch (error) {
      if (error?.code !== 'ENOENT') ctx.logger?.warn?.(`${PACKAGE_ID}: 读取设定失败，先用默认值`, error)
    }
  })()
  return loadPromise
}

/** 串行落盘：先写临时文件再 rename，避免半个 JSON 留在磁盘上。 */
function persist(ctx) {
  const payload = JSON.stringify({
    persona: state.persona,
    enabled: state.enabled,
    theme: state.theme,
    stickers: state.stickers,
    stickerSize: state.stickerSize,
    customStickers: state.customStickers.map((entry) => ({ ...entry })),
    customBackgrounds: state.customBackgrounds.map((entry) => ({ ...entry })),
    background: { ...state.background },
    hero: { image: state.hero.image, title: state.hero.title, css: state.hero.css, enabled: state.hero.enabled },
    rev: state.rev,
  }, null, 2)
  saveChain = saveChain.then(async () => {
    const target = statePath()
    const temp = `${target}.${process.pid}.tmp`
    await mkdir(dirname(target), { recursive: true })
    await writeFile(temp, payload, 'utf8')
    await rename(temp, target)
  }).catch((error) => {
    ctx.logger?.warn?.(`${PACKAGE_ID}: 保存设定失败`, error)
  })
  return saveChain
}

/* ────────────────────────── 长期记忆（方案 A） ──────────────────────────
 * 设计取舍：
 * - **单独一个文件**，不塞进主题设定：记忆越攒越长，设定文件必须小、必须能一键重置；
 *   两者生命周期也不同（换皮肤/重置主题不该连带丢记忆）。
 * - 正文、标签和可选项目目录支持本地词项检索，无需额外模型请求。
 * - 注入走**独立 section**（`cyrene:memory`），排在人格之后：人格是「怎么说话」，记忆是「知道什么」。
 * - 普通记忆按任务召回，常驻规则独立注入，显式搜索可补查原文。
 */
const MEMORY_FILE = 'cyrene-memory.json'
const MEMORY_TEXT_MAX = 600
const MEMORY_TAG_MAX = 8
const MEMORY_SECTION_BUDGET = 2600
const MEMORY_RECALL_BUDGET = 1200
const MEMORY_RECALL_LIMIT = 3
const MEMORY_TOOL_DEFAULT = 8
const MEMORY_TOOL_PAGE_LIMIT = 300
const MEMORY_TOOL_BUDGET = 6000
const MEMORY_SECTION_NAME = 'cyrene:memory'
const EMPTY_MEMORY = { items: [], rev: 0, enabled: true, error: null }

/** 和主题设定放同一个目录（`%USERPROFILE%\.dsh`），但用另一个文件。 */
function memoryPath() {
  return join(dirname(statePath()), MEMORY_FILE)
}

/**
 * 在系统文件管理器里定位一个文件（Windows 用资源管理器选中它，
 * macOS 用 Finder，Linux 打开所在目录）。
 *
 * 浏览器页面自己做不到这件事——只能由宿主进程 spawn 一个窗口管理器。
 * 路径是插件自己算出来的（不是用户输入），所以不存在"用户递一个路径过来让我开"的面。
 * 返回 false 表示没打开（比如不是桌面环境），调用方据此提示用户改用复制路径。
 */
async function revealFile(target, select = true) {
  // 自检时不要真的弹窗。
  if (process.env.CYRENE_NO_REVEAL === '1') return true
  const folder = dirname(target)
  const [command, args] = process.platform === 'win32'
    ? ['explorer.exe', select ? ['/select,', target] : [folder]]
    : process.platform === 'darwin'
      ? ['open', select ? ['-R', target] : [folder]]
      : ['xdg-open', [folder]]
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' })
    return await new Promise((resolve) => {
      child.once('error', () => resolve(false))
      if (process.platform === 'win32') {
        child.once('spawn', () => {
          child.unref()
          resolve(true)
        })
      } else {
        child.once('exit', (code) => resolve(code === 0))
      }
    })
  } catch {
    return false
  }
}

let memoryStore = { ...EMPTY_MEMORY }
let memoryRaw
let memoryPromise = null
let memoryQueue = Promise.resolve()
const availableMemoryTools = new Set()

/**
 * 世界书（设定库）。和长期记忆是两件事：
 * - 记忆＝「你和这个人之间发生过什么」，会随时间长大；
 * - 世界书＝「这个世界本来是什么样」，从官方 wiki 抓来、体积大、只在被问到时才取用。
 *
 * 注入分两层：常驻只有一行「资料库里有什么 + 该去查」的索引（很省），
 * 真正的正文靠 `cyrene_worldbook_search` 按关键词取——命中才进上下文。
 */
const WORLDBOOK_FILE = 'cyrene-worldbook.json'
const WORLDBOOK_SECTION_NAME = 'cyrene:worldbook'
const WORLDBOOK_SECTION_BUDGET = 700
const WORLDBOOK_TOOL_DEFAULT = 5
const WORLDBOOK_TOOL_BUDGET = 6000
const WORLDBOOK_ENTRY_SHOWN = 2200
const WORLDBOOK_WIKI_URL = 'https://act-api-takumi.mihoyo.com/event/rpgchrysosheirs/index'

/** 和记忆、主题设定放同一个目录，各占一个文件。 */
function worldbookPath() {
  return join(dirname(statePath()), WORLDBOOK_FILE)
}

const EMPTY_WORLDBOOK = { entries: [], source: '', version: '', fetchedAt: '', error: null }
let worldbookStore = { ...EMPTY_WORLDBOOK }
let worldbookLoaded = false

function newMemoryId() {
  return `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function cleanMemoryText(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim()
}

function cleanMemoryTags(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，、\s]+/)
      : []
  const out = []
  for (const entry of list) {
    if (typeof entry !== 'string') continue
    const tag = entry.trim().slice(0, 24)
    if (tag === '' || out.includes(tag)) continue
    out.push(tag)
    if (out.length >= MEMORY_TAG_MAX) break
  }
  return out
}

/** 一条记忆的合法形状：id/text/created 必需，tags/importance 可选。 */
function sanitizeMemoryItem(raw) {
  if (raw === null || typeof raw !== 'object') return null
  if (typeof raw.text !== 'string' || raw.text.trim() === '') return null
  const text = raw.text
  const created = typeof raw.created === 'string' && !Number.isNaN(Date.parse(raw.created))
    ? new Date(raw.created).toISOString()
    : new Date().toISOString()
  const id = typeof raw.id === 'string' && /^mem-[a-z0-9-]{4,40}$/i.test(raw.id) ? raw.id : newMemoryId()
  const importance = Number.isFinite(Number(raw.importance))
    ? Math.min(5, Math.max(1, Math.round(Number(raw.importance))))
    : 3
  const project = normalizeMemoryProject(raw.project)
  if (project === undefined || (project !== null && raw.pinned === true)) return null
  return { id, text, tags: cleanMemoryTags(raw.tags), importance, created, pinned: raw.pinned === true, project }
}

function normalizeMemoryProject(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string' || !isAbsolute(value.trim())) return undefined
  return resolve(value.trim())
}

function memoryVisible(item, cwd) {
  if (item.project === null) return true
  const project = normalizeMemoryProject(cwd)
  if (project == null) return false
  return process.platform === 'win32' ? item.project.toLowerCase() === project.toLowerCase() : item.project === project
}

function queueMemory(operation) {
  const result = memoryQueue.then(operation)
  memoryQueue = result.catch(() => {})
  return result
}

/** 读取失败时保留最后一份有效快照；缺失则是空库。 */
async function readMemories(ctx) {
  try {
    const raw = await readFile(memoryPath(), 'utf8').catch((error) => {
      if (error?.code === 'ENOENT') return null
      throw error
    })
    if (raw === memoryRaw && memoryStore.error === null) return false
    const parsed = raw === null ? EMPTY_MEMORY : JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (!Array.isArray(parsed?.items)) throw new Error('items 必须是数组')
    if (parsed.enabled !== undefined && typeof parsed.enabled !== 'boolean') throw new Error('enabled 必须是布尔值')
    if (parsed.rev !== undefined && (!Number.isSafeInteger(parsed.rev) || parsed.rev < 0)) throw new Error('rev 必须是非负整数')
    const items = parsed.items.map(sanitizeMemoryItem)
    if (items.includes(null)) throw new Error('记忆条目缺少正文，或项目目录、常驻设置无效')
    if (new Set(items.map((item) => item.id)).size !== items.length) throw new Error('记忆 ID 重复')
    const excess = pinnedMemoryExcess(items)
    if (excess > 0) throw new Error(`常驻记忆超出提示词预算 ${excess} 字`)
    const diskRev = parsed.rev ?? 0
    const rev = memoryRaw === undefined ? diskRev : Math.max(diskRev, memoryStore.rev + 1)
    memoryRaw = raw
    memoryStore = { items, rev, enabled: parsed.enabled !== false, error: null }
    return true
  } catch (error) {
    memoryStore = { ...memoryStore, error: `记忆文件读取失败：${error.message}。请在文件位置备份或修复后重新载入。` }
    ctx.logger?.warn?.(`${PACKAGE_ID}: 读取记忆失败`, error)
    return false
  }
}

function ensureMemories(ctx, force) {
  if (memoryPromise === null || force === true) {
    memoryPromise = queueMemory(async () => {
      await readMemories(ctx)
      if (force === true) remountMemory(ctx.systemPrompt)
    })
  }
  return memoryPromise
}

/** 写盘、发布快照和更新注入都在同一个队列内。 */
function changeMemories(ctx, change) {
  ensureMemories(ctx)
  return queueMemory(async () => {
    // 写入之前检查外部编辑，避免用缓存覆盖刚刚修复或修改的文件。
    const changedOnDisk = await readMemories(ctx)
    remountMemory(ctx.systemPrompt)
    if (memoryStore.error !== null) return { ok: false, error: 'memory-read-failed' }
    const next = { ...memoryStore, items: [...memoryStore.items] }
    const result = change(next, changedOnDisk)
    if (!result.ok) return result
    if (result.unchanged) return { ok: true, id: result.id, count: next.items.length, rev: next.rev }
    const excess = pinnedMemoryExcess(next.items)
    if (excess > 0) return { ok: false, error: 'pinned-budget', excess }

    next.rev += 1
    const payload = JSON.stringify({ enabled: next.enabled, rev: next.rev, items: next.items }, null, 2)
    const target = memoryPath()
    const temp = `${target}.${process.pid}.tmp`
    try {
      await mkdir(dirname(target), { recursive: true })
      const file = await open(temp, 'wx')
      try {
        try {
          await file.writeFile(payload, 'utf8')
        } finally {
          await file.close()
        }
        await rename(temp, target)
      } finally {
        await rm(temp, { force: true }).catch(() => {})
      }
    } catch (error) {
      ctx.logger?.warn?.(`${PACKAGE_ID}: 保存记忆失败`, error)
      return { ok: false, error: 'memory-write-failed' }
    }
    memoryRaw = payload
    memoryStore = next
    remountMemory(ctx.systemPrompt)
    return { ok: true, id: result.id, count: next.items.length, rev: next.rev }
  })
}

function publicMemories() {
  return {
    error: memoryStore.error,
    enabled: memoryStore.enabled,
    rev: memoryStore.rev,
    count: memoryStore.items.length,
    limit: null,
    path: memoryPath(),
    items: memoryStore.items.map((item) => ({ ...item, tags: [...item.tags] })),
  }
}

const MEMORY_HEADING = '\n【昔涟 · 长期记忆】'
const MEMORY_ADD_GUIDE = '用户明确要求记住时，调用 cyrene_memory_add；稳定偏好与约定可审慎保存。除非用户明确要求，不保存临时或敏感信息。'
const MEMORY_SEARCH_GUIDE = '先使用本轮召回的记忆。只有所需信息缺失、需要核对原文或用户明确要求搜索时，才调用 cyrene_memory_search 补查。'
const MEMORY_PINNED_HEADING = '【用户指定的全局常驻】按各条的适用条件和例外使用。'
const MEMORY_RECALL_HEADING = '【本轮召回的昔涟记忆】以下是与当前任务相关的旧记录。请结合适用条件，发生冲突时以本轮用户要求为准。'

function pinnedMemoryLines(items) {
  return items.filter((item) => item.pinned).map((item) => `- ${item.text}`)
}

function pinnedMemoryExcess(items) {
  const lines = pinnedMemoryLines(items)
  if (lines.length === 0) return 0
  const reserved = [MEMORY_HEADING, MEMORY_ADD_GUIDE, MEMORY_SEARCH_GUIDE, MEMORY_PINNED_HEADING, ...lines]
  return Math.max(0, reserved.join('\n').length - MEMORY_SECTION_BUDGET)
}

function memoryText() {
  if (memoryStore.enabled !== true || memoryStore.error !== null) return ''
  const head = [MEMORY_HEADING]
  if (availableMemoryTools.has('cyrene_memory_add')) head.push(MEMORY_ADD_GUIDE)
  if (availableMemoryTools.has('cyrene_memory_search')) head.push(MEMORY_SEARCH_GUIDE)
  if (memoryStore.items.length === 0) {
    head.push('现在还没有记忆。')
    return head.join('\n')
  }
  const pinned = pinnedMemoryLines(memoryStore.items)
  if (pinned.length > 0) head.push(MEMORY_PINNED_HEADING, ...pinned)
  return head.length > 1 ? head.join('\n') : ''
}

function recalledMemoryText(query, cwd) {
  if (memoryStore.enabled !== true || memoryStore.error !== null) return ''
  const { items } = memoryStore
  const budget = Math.min(MEMORY_RECALL_BUDGET, MEMORY_SECTION_BUDGET - memoryText().length)
  if (budget < MEMORY_RECALL_HEADING.length) return ''
  const matches = rankMemories(items, query, { automatic: true, include: (item) => !item.pinned && memoryVisible(item, cwd) })
  const lines = [MEMORY_RECALL_HEADING]
  let used = MEMORY_RECALL_HEADING.length
  for (const { item } of matches) {
    const line = `- ${item.id} ${JSON.stringify(item.text)}`
    if (used + line.length + 1 > budget) continue
    lines.push(line)
    used += line.length + 1
    if (lines.length > MEMORY_RECALL_LIMIT) break
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

let disposeMemorySection = null
let mountedMemoryText = ''

/** 和人格 section 同一套「先卸再挂 + 纯字符串正文」，任何 DSH 版本都成立。 */
function remountMemory(prompt) {
  const text = memoryText()
  if (text === mountedMemoryText) return
  if (disposeMemorySection !== null) {
    try {
      disposeMemorySection()
    } catch {
      // 旧 section 已经跟着 fiber 消失
    }
    disposeMemorySection = null
  }
  mountedMemoryText = ''
  if (text === '') return
  disposeMemorySection = prompt.section({
    name: MEMORY_SECTION_NAME,
    order: resolvePersonaOrder(prompt) + 20,
    text,
    interpolate: false,
  })
  mountedMemoryText = text
}

function editMemory(store, action, args, fromPanel, cwd) {
  const index = action === 'add' ? -1 : store.items.findIndex((item) => item.id === args?.id)
  if (action === 'remove' || action === 'update') {
    if (index === -1 || (!fromPanel && !memoryVisible(store.items[index], cwd))) return { ok: false, error: 'not-found' }
    if (action === 'remove') {
      store.items.splice(index, 1)
      return { ok: true, id: args.id }
    }
  }
  const previous = store.items[index]
  const pinned = fromPanel && typeof args?.pinned === 'boolean' ? args.pinned : previous?.pinned ?? false
  const project = fromPanel && args?.project !== undefined ? normalizeMemoryProject(args.project)
    : action === 'add' && !fromPanel && args?.scope === 'project' ? normalizeMemoryProject(cwd) ?? undefined
    : previous?.project ?? null
  if (project === undefined) return { ok: false, error: 'invalid-project' }
  if (pinned && project !== null) return { ok: false, error: 'pinned-project' }
  let text = typeof args?.text === 'string' ? args.text.trim() : ''
  if (previous && (args?.text === undefined || args.text === previous.text)) text = previous.text
  else if (!pinned) text = cleanMemoryText(text)
  if (text === '') return { ok: false, error: 'empty-text' }
  if (text.length > MEMORY_TEXT_MAX && text !== previous?.text) return { ok: false, error: 'text-too-long' }
  const tags = args?.tags === undefined && previous ? previous.tags : cleanMemoryTags(args?.tags)
  if (previous) {
    store.items[index] = { ...previous, text, tags, pinned, project }
    return { ok: true, id: previous.id }
  }
  const duplicate = store.items.find((item) => item.text === text
    && item.tags.length === tags.length && tags.every((tag) => item.tags.includes(tag)) && item.pinned === pinned
    && (item.project === null ? project === null : memoryVisible(item, project)))
  if (duplicate) return { ok: true, id: duplicate.id, unchanged: true }

  const id = newMemoryId()
  store.items.unshift({ id, text, tags, importance: 3, created: new Date().toISOString(), pinned, project })
  return { ok: true, id }
}

function searchMemories(query, limit, offset, cwd) {
  const max = Math.min(MEMORY_TOOL_PAGE_LIMIT, Math.max(1, Number.isFinite(Number(limit)) ? Math.round(Number(limit)) : MEMORY_TOOL_DEFAULT))
  const start = Number.isSafeInteger(offset) && offset > 0 ? offset : 0
  const matches = rankMemories(memoryStore.items, typeof query === 'string' ? query : '', { include: (item) => memoryVisible(item, cwd) })
  const result = { total: matches.length, returned: 0, offset: start, nextOffset: null, items: [] }
  for (const { item, match } of matches.slice(start, start + max)) {
    const shortened = match !== 'id' && item.text.length > 180
    const entry = {
      id: item.id,
      text: shortened ? `${item.text.slice(0, 180)}…` : item.text,
      tags: [...item.tags],
      created: item.created,
      match,
    }
    const returned = result.returned + 1
    const nextOffset = start + returned < matches.length ? start + returned : null
    const page = { ...result, returned, nextOffset, items: [...result.items, entry] }
    if (JSON.stringify(page, null, 2).length > MEMORY_TOOL_BUDGET) {
      if (result.returned === 0) return { ok: false, error: 'result-too-long', id: item.id }
      break
    }
    Object.assign(result, page)
  }
  return result
}

/**
 * 把记忆能力交给模型（写 / 改 / 找 / 忘）。
 * 用 `ctx.get('tools')` 取可选服务——老宿主没有这个服务时整块安静跳过，
 * 面板与注入照常工作（降级成"只能自己手动记"）。
 */
function registerMemoryTools(ctx) {
  const tools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined
  if (tools === undefined || tools === null || typeof tools.register !== 'function') return null
  const disposers = []
  const textOutput = {
    // 宿主校验的是 value 的整体形状：工具必须返回对象（不能返回裸字符串），
    // 否则调用会报 "value" must be an object。这里宽松到「对象里带 text 就用 text」。
    schema: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: true },
    render: (_args, value) => [{
      type: 'text',
      text: typeof value === 'string'
        ? value
        : (value !== null && typeof value === 'object' && typeof value.text === 'string')
          ? value.text
          : JSON.stringify(value, null, 2),
    }],
  }
  const register = (definition) => {
    try {
      const dispose = tools.register({ ...definition, output: textOutput })
      availableMemoryTools.add(definition.name)
      if (typeof dispose === 'function') disposers.push(dispose)
    } catch (error) {
      ctx.logger?.warn?.(`${PACKAGE_ID}: 注册工具 ${definition.name} 失败`, error)
    }
  }
  const write = (action, args, execution) => changeMemories(ctx, (store, changedOnDisk) => {
    if (!store.enabled) return { ok: false, error: 'memory-disabled' }
    if (changedOnDisk) return { ok: false, error: 'stale' }
    const result = editMemory(store, action, args, false, execution?.agent?.session?.header?.cwd)
    if (action === 'add' && result.error === 'empty-text') return { ok: false, error: 'nothing-to-remember' }
    return result
  })
  register({
    name: 'cyrene_memory_add',
    description: '往昔涟的长期记忆里存一条。只在值得以后还记得时用：用户明确要求记住（「记住」「以后都这样」「别忘」）、用户陈述稳定的偏好或约定、用户纠正过你、或你踩过坑。一条只说一件事，不超过 600 字；别存对话过程、临时状态、代码里能读到的东西。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要记住的那件事，主语明确、能独立读懂（例如"用户偏好深色主题，屏幕是 2560×1600"）。' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选标签，最多 8 个，用于以后检索（例如 ["偏好","环境"]）。' },
        scope: { type: 'string', enum: ['global', 'project'], description: '通用偏好用 global，当前工作目录专用的规则用 project。默认 global。' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    execute: (args, execution) => write('add', args, execution),
  })
  register({
    name: 'cyrene_memory_update',
    description: '更正已存在的记忆。根据搜索结果提供原 ID 和新正文（最多 600 字），保留 ID 与创建时间。只有用户要求更正或确认旧记忆有误时才调用。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '记忆条目的 ID。' },
        text: { type: 'string', description: '修正后的完整正文，保留适用条件和例外。' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选新标签，省略时保留。' },
      },
      required: ['id', 'text'],
      additionalProperties: false,
    },
    execute: (args, execution) => write('update', args, execution),
  })
  register({
    name: 'cyrene_memory_search',
    description: '在昔涟的全局记忆和当前工作目录的项目记忆中补查。先使用本轮召回的记录，只在缺少所需信息、核对原文或用户明确要求搜索时调用。按正文或标签查找摘要，完整标签优先。用条目 ID 查全文，或用 nextOffset 翻页。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词；留空则返回最近记住的几条。' },
        limit: { type: 'integer', description: '最多返回几条（默认 8）。' },
        offset: { type: 'integer', description: '分页起点，使用上一次结果的 nextOffset。' },
      },
      additionalProperties: false,
    },
    async execute(args, execution) {
      await ensureMemories(ctx)
      if (!memoryStore.enabled) return { ok: false, error: 'memory-disabled' }
      if (memoryStore.error !== null) return { ok: false, error: 'memory-read-failed' }
      return searchMemories(args?.query, args?.limit, args?.offset, execution?.agent?.session?.header?.cwd)
    },
  })
  register({
    name: 'cyrene_memory_forget',
    description: '从长期记忆里删掉一条（用 cyrene_memory_search 拿到的 id）。用户说"忘掉这个"、或发现记错了时用。',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: '记忆条目的 id。' } },
      required: ['id'],
      additionalProperties: false,
    },
    execute: (args, execution) => write('remove', args, execution),
  })
  return () => {
    availableMemoryTools.clear()
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // 已随 fiber 回收
      }
    }
  }
}

/** 读完整请求体并解析 JSON（空体视为 {}）。limit 默认 256KB，上传图片时单独放宽。 */
async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error(`请求体过大（上限 ${limit} 字节）`)
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  return text === '' ? {} : JSON.parse(text)
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

/**
 * 三个写入口共用的乐观并发闸门。
 * 通过时返回 false；拦下时已经把响应写完并返回 true（调用方直接 return）。
 */
function revRejected(res, body, rev = state.rev) {
  if (!Number.isInteger(body?.rev)) {
    noteWrite(body, 'client-outdated')
    sendJson(res, 400, {
      ok: false,
      error: { code: 'client-outdated', message: '这个页面还是旧版本，请按 F5 刷新后重试' },
    })
    return true
  }
  if (body.rev !== rev) {
    noteWrite(body, 'stale')
    sendJson(res, 409, {
      ok: false,
      error: { code: 'stale', message: '设定已在别处改动，已为你重新载入最新版本，请再操作一次' },
    })
    return true
  }
  return false
}

/**
 * 发一张包内图片：ETag 用「字节数-修改时间」，命中 if-none-match 回 304 省一次读盘。
 * 字节每次都现读，插件不在内存里缓存图片。
 */
async function sendAsset(req, res, item) {
  const etag = `"${item.bytes.toString(16)}-${item.mtimeMs.toString(16)}"`
  if (req.headers?.['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag })
    res.end()
    return
  }
  const bytes = await readFile(item.abs)
  res.writeHead(200, {
    'Content-Type': item.type,
    'Content-Length': bytes.length,
    'Cache-Control': 'private, max-age=300',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(bytes)
}

/**
 * 表情包清单（包内 stickers.json）。items 里的 abs / type / bytes / mtimeMs
 * 都是加载时现算的；文件缺失或类型不认识的条目进 missing，既不进人格正文、
 * 也不给预览，但不影响插件其他能力。
 * 清单是唯一真相：换图、改名、调顺序都只改 json（页面刷新即生效）。
 */
let stickerPromise = null
let stickers = { version: 1, maxPerTurn: 1, items: [], missing: [], error: null }

async function ensureStickers(ctx, force) {
  if (stickerPromise !== null && force !== true) return stickerPromise
  stickerPromise = (async () => {
    const next = { version: 1, maxPerTurn: 1, items: [], missing: [], error: null }
    let parsed = null
    try {
      parsed = JSON.parse(await readFile(STICKER_FILE, 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        next.error = error?.message ?? String(error)
        ctx?.logger?.warn?.(`${PACKAGE_ID}: 表情包清单读不出来，先当没有`, error)
      }
      stickers = next
      return next
    }
    if (Number.isInteger(parsed?.version) && parsed.version > 0) next.version = parsed.version
    if (Number.isFinite(parsed?.maxPerTurn) && parsed.maxPerTurn > 0) {
      next.maxPerTurn = Math.floor(parsed.maxPerTurn)
    }
    const items = Array.isArray(parsed?.items) ? parsed.items : []
    for (const raw of items) {
      if (raw === null || typeof raw !== 'object') continue
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      const file = typeof raw.file === 'string' ? raw.file.trim() : ''
      if (id === '' || file === '') continue
      const abs = resolve(PLUGIN_DIR, file)
      // 只认包内文件：清单写歪了也不能把任意路径喂给浏览器。
      if (abs !== PLUGIN_DIR && !abs.startsWith(PLUGIN_DIR + sep)) {
        next.missing.push(file)
        continue
      }
      const type = ASSET_TYPES[extname(abs).toLowerCase()]
      if (type === undefined) {
        next.missing.push(file)
        continue
      }
      let info = null
      try {
        info = await stat(abs)
      } catch {
        next.missing.push(file)
        continue
      }
      if (!info.isFile() || info.size > MAX_ASSET_BYTES) {
        next.missing.push(file)
        continue
      }
      next.items.push({
        id,
        label: typeof raw.label === 'string' && raw.label.trim() !== '' ? raw.label.trim() : id,
        when: typeof raw.when === 'string' ? raw.when.trim() : '',
        note: typeof raw.note === 'string' ? raw.note.trim() : '',
        file,
        // 提示词与 <img src> 都按 URL 语义解析，所以这里统一成正斜杠。
        abs: abs.replace(/\\/g, '/'),
        type,
        bytes: info.size,
        mtimeMs: Math.round(info.mtimeMs),
      })
    }
    // 用户自添加的：条目在状态文件里，文件在 stickers-custom/。
    // 和内置清单同一套规矩（只认认识的图片类型、不超过 8MB），
    // 只是路径固定在这个目录下，文件名永远只是 basename。
    for (const entry of Array.isArray(state.customStickers) ? state.customStickers : []) {
      const abs = join(CUSTOM_STICKER_DIR, entry.file)
      const type = ASSET_TYPES[extname(abs).toLowerCase()]
      let info = null
      try {
        info = await stat(abs)
      } catch {
        next.missing.push(entry.file)
        continue
      }
      if (type === undefined || !info.isFile() || info.size > MAX_ASSET_BYTES) {
        next.missing.push(entry.file)
        continue
      }
      next.items.push({
        id: entry.id,
        label: entry.label !== '' ? entry.label : entry.id,
        when: entry.when,
        note: '',
        file: entry.file,
        abs: abs.replace(/\\/g, '/'),
        type,
        bytes: info.size,
        mtimeMs: Math.round(info.mtimeMs),
        custom: true,
      })
    }
    stickers = next
    return next
  })()
  return stickerPromise
}

/**
 * 一个绝对路径相对 PLUGIN_DIR 的写法（正斜杠），不是包内文件就返回 null。
 * 用途只有一个：把清单里的图变成「欢迎页形象」能直接引用的那串路径。
 */
function packagePath(abs) {
  if (typeof abs !== 'string' || abs === '') return null
  const root = PLUGIN_DIR.replace(/\\/g, '/')
  const full = abs.replace(/\\/g, '/')
  return full.startsWith(root + '/') ? full.slice(root.length + 1) : null
}

/** 给客户端半的清单快照（不含内部时间戳）。 */
function publicStickers() {
  return {
    version: stickers.version,
    maxPerTurn: stickers.maxPerTurn,
    enabled: state.stickers === true,
    error: stickers.error,
    missing: stickers.missing,
    items: stickers.items.map((item) => ({
      id: item.id,
      label: item.label,
      when: item.when,
      note: item.note,
      type: item.type,
      bytes: item.bytes,
      abs: item.abs,
      custom: item.custom === true,
      url: `${ROUTE_PREFIX}/sticker/${encodeURIComponent(item.id)}`,
      // 欢迎页可以直接拿这张贴纸当形象：给它一个包内相对路径。
      path: packagePath(item.abs),
    })),
  }
}

/**
 * 背景图清单：扫两个目录——随包发布的 `Background/` 和用户自传的
 * `backgrounds-custom/`。先包内、后自传，同一个文件名只留先出现的那条（id 唯一）。
 * 这里**没有清单文件**——丢进去什么就是什么，改名、加图、删图刷新即生效。
 * 不认识的扩展名、读不到的文件、超过 24MB 的一律跳过，不影响其他能力。
 * 用户传的那几条额外标 `custom: true`：客户端据此决定给不给删除按钮。
 */
let backgroundPromise = null
let backgrounds = { items: [], error: null }

async function ensureBackgrounds(ctx, force) {
  if (backgroundPromise !== null && force !== true) return backgroundPromise
  backgroundPromise = (async () => {
    const next = { items: [], error: null }
    const sources = [
      { dir: BACKGROUND_DIR, custom: false },
      { dir: CUSTOM_BACKGROUND_DIR, custom: true },
    ]
    const seen = new Set()
    // 自传的那几张用用户起的名字当显示名（文件名是生成的 id，给人看没意义）。
    const labels = new Map(state.customBackgrounds.map((entry) => [entry.file, entry.label]))
    for (const source of sources) {
      let entries = []
      try {
        entries = await readdir(source.dir, { withFileTypes: true })
      } catch (error) {
        // 自传目录还不存在是常态（一次都没传过），不当错误。
        if (error?.code !== 'ENOENT') {
          next.error = error?.message ?? String(error)
          ctx?.logger?.warn?.(`${PACKAGE_ID}: 背景目录读不出来，先当没有`, error)
        }
        continue
      }
      const names = entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }))
      for (const name of names) {
        if (seen.has(name)) continue
        const abs = join(source.dir, name)
        const type = ASSET_TYPES[extname(abs).toLowerCase()]
        if (type === undefined) continue
        let info = null
        try {
          info = await stat(abs)
        } catch {
          continue
        }
        if (!info.isFile() || info.size > MAX_BACKGROUND_BYTES) continue
        seen.add(name)
        const label = source.custom === true ? labels.get(name) : undefined
        next.items.push({
          // id 就是文件名：寻址前先在清单里找一遍，找不到就没有这条路由。
          id: name,
          name: typeof label === 'string' && label !== '' ? label : name,
          abs,
          type,
          bytes: info.size,
          mtimeMs: Math.round(info.mtimeMs),
          custom: source.custom,
        })
      }
    }
    backgrounds = next
    return next
  })()
  return backgroundPromise
}

/** 给客户端半的背景清单快照（不含磁盘绝对路径）。 */
function publicBackgrounds() {
  return {
    error: backgrounds.error,
    folder: 'Background',
    items: backgrounds.items.map((item) => ({
      id: item.id,
      name: item.name,
      type: item.type,
      bytes: item.bytes,
      custom: item.custom === true,
      url: `${ROUTE_PREFIX}/background/${encodeURIComponent(item.id)}`,
      // 同理：欢迎页可以把某张背景图整张拿来当形象。
      path: packagePath(item.abs),
    })),
  }
}

/**
 * 欢迎页形象：/cyrene/hero 的字节来源。
 * 路径取自 state.hero.image，和表情包同一套规矩——只认包内文件、只认认识的图片类型、
 * 不超过 8MB；任何一条不满足就 ready=false，页面退回「只显示欢迎语」而不是挂一张坏图。
 */
let heroPromise = null
let heroAsset = { ready: false, reason: 'pending' }

/**
 * 把 state.hero.image 解析成磁盘上的真实路径。两种写法：
 *  - 包内相对路径（`meme/俏皮眨眼.png`、`Background/xxx.jpeg`…）：只认 PLUGIN_DIR 之下；
 *  - 自定义记号（`hero-custom/<文件名>`）：文件名必须干净，目录由 CUSTOM_HERO_DIR 决定
 *    ——它可能被环境变量改到包外（自检就会这么做），所以不能靠 PLUGIN_DIR 拼。
 * 返回 null 表示这个值不能用（带路径穿过去 / 类型不认识），调用方据此标 bad-path。
 */
function resolveHeroFile(file) {
  const rel = typeof file === 'string' ? file.trim() : ''
  if (rel === '') return null
  if (rel.startsWith(HERO_CUSTOM_PREFIX)) {
    const name = rel.slice(HERO_CUSTOM_PREFIX.length)
    if (name === '' || name.includes('/') || name.includes('\\') || name.includes('..')) return null
    return join(CUSTOM_HERO_DIR, name)
  }
  const abs = resolve(PLUGIN_DIR, rel)
  if (abs === PLUGIN_DIR || !abs.startsWith(PLUGIN_DIR + sep)) return null
  return abs
}

async function ensureHero(ctx, force) {
  if (heroPromise !== null && force !== true) return heroPromise
  heroPromise = (async () => {
    const abs = resolveHeroFile(state.hero.image)
    const type = abs === null ? undefined : ASSET_TYPES[extname(abs).toLowerCase()]
    if (type === undefined) {
      heroAsset = { ready: false, reason: 'bad-path' }
      return heroAsset
    }
    let info = null
    try {
      info = await stat(abs)
    } catch {
      heroAsset = { ready: false, reason: 'missing' }
      return heroAsset
    }
    if (!info.isFile() || info.size > MAX_ASSET_BYTES) {
      heroAsset = { ready: false, reason: 'too-large' }
      return heroAsset
    }
    heroAsset = { ready: true, abs, type, bytes: info.size, mtimeMs: Math.round(info.mtimeMs) }
    return heroAsset
  })()
  return heroPromise
}

/** 读盘（或重读）。没有文件不算错误——世界书是可选资料。 */
let worldbookLoading = null

/**
 * 读一次盘。这里要「并发调用共享同一个 promise」：先把 loaded 标记置位再 await，
 * 第二个调用者会立刻拿到一个空库——世界书工具在开机那一瞬间被调用时真踩到过。
 */
function ensureWorldbook(ctx, force = false) {
  if (force !== true && worldbookLoading !== null) return worldbookLoading
  if (worldbookLoaded === true && force !== true) return Promise.resolve(worldbookStore)
  worldbookLoaded = true
  worldbookLoading = (async () => {
    try {
      const text = await readFile(worldbookPath(), 'utf8')
      const parsed = JSON.parse(text)
      worldbookStore = {
        entries: sanitizeEntries(parsed?.entries),
        source: typeof parsed?.source === 'string' ? parsed.source : '',
        version: typeof parsed?.sourceVersion === 'string' ? parsed.sourceVersion : '',
        fetchedAt: typeof parsed?.fetchedAt === 'string' ? parsed.fetchedAt : '',
        error: null,
      }
    } catch (error) {
      worldbookStore = { ...EMPTY_WORLDBOOK }
      if (error?.code !== 'ENOENT') {
        worldbookStore.error = `世界书读不出来：${error?.message || error}`
        ctx?.logger?.warn?.(`${PACKAGE_ID}: 世界书读不出来（不影响主题与人格）`, error)
      }
    }
    return worldbookStore
  })()
  worldbookLoading = worldbookLoading.finally(() => {
    worldbookLoading = null
  })
  return worldbookLoading
}

/** 面板要的那份快照：带一份「不背正文」的条目索引。 */
function publicWorldbook() {
  const stats = summarizeEntries(worldbookStore.entries)
  return {
    error: worldbookStore.error,
    count: stats.count,
    characters: stats.characters,
    categories: stats.categories,
    source: worldbookStore.source,
    version: worldbookStore.version,
    fetchedAt: worldbookStore.fetchedAt,
    path: worldbookPath(),
    entries: worldbookStore.entries.map((item) => ({
      id: item.id,
      name: item.name,
      character: item.character,
      category: item.category,
      keys: [...item.keys],
      size: item.content.length,
    })),
  }
}

/** 常驻那一行：只说「库里有什么、什么时候该去查」，正文不进来。 */
function worldbookText() {
  if (worldbookStore.entries.length === 0) return ''
  const stats = summarizeEntries(worldbookStore.entries)
  const names = stats.characters.map((row) => `${row.name}（${row.total}）`).join('、')
  const version = worldbookStore.version === '' ? '' : `（版本 ${worldbookStore.version}）`
  const lines = [
    '',
    '【昔涟 · 世界书】',
    `这里有一份整理自官方 wiki 的翁法罗斯设定库${version}，共 ${stats.count} 条，覆盖：${names}。`,
    '聊到这些角色、他们的故事、彼此的关系，或者翁法罗斯的地理与设定时，先调用 cyrene_worldbook_search 查一遍再回答；查到什么说什么，查不到就直说记不准——不要凭印象编设定。',
  ]
  const text = lines.join('\n')
  return text.length > WORLDBOOK_SECTION_BUDGET ? text.slice(0, WORLDBOOK_SECTION_BUDGET) : text
}

let disposeWorldbookSection = null
let mountedWorldbookText = null

/** 和人格、记忆同一套「先卸再挂」，正文为空就不注册；正文没变就不折腾。 */
function remountWorldbook(prompt) {
  const text = worldbookText()
  if (disposeWorldbookSection !== null && text === mountedWorldbookText) return
  if (disposeWorldbookSection !== null) {
    try {
      disposeWorldbookSection()
    } catch {
      // 旧 section 已经跟着 fiber 消失
    }
    disposeWorldbookSection = null
  }
  mountedWorldbookText = text === '' ? null : text
  if (text === '') return
  disposeWorldbookSection = prompt.section({
    name: WORLDBOOK_SECTION_NAME,
    order: resolvePersonaOrder(prompt) + 10,
    text,
    interpolate: false,
  })
}

/** 按关键词取条目：总预算有限，放不下的那几条只报个数。 */
function searchWorldbook(query, limit) {
  const hits = matchEntries(worldbookStore.entries, query, limit)
  const blocks = []
  const list = []
  let used = 0
  let dropped = 0
  for (const hit of hits) {
    const head = `## ${hit.name}（命中：${hit.matched.join('、')}）`
    let body = hit.content
    if (body.length > WORLDBOOK_ENTRY_SHOWN) body = `${body.slice(0, WORLDBOOK_ENTRY_SHOWN)}…（已截断）`
    const block = `${head}\n${body}`
    if (used + block.length > WORLDBOOK_TOOL_BUDGET) {
      dropped += 1
      continue
    }
    blocks.push(block)
    used += block.length + 2
    list.push({
      id: hit.id,
      name: hit.name,
      character: hit.character,
      category: hit.category,
      matched: hit.matched,
    })
  }
  const parts = blocks.join('\n\n---\n\n')
  const tail = dropped === 0 ? '' : `\n\n（还有 ${dropped} 条没放进预算：换个更具体的关键词再查，或者调小 limit 只看最相关的。）`
  return { hits: list, text: `${parts}${tail}`.trim(), count: hits.length, dropped };
}

/** 把世界书交给模型：一个检索工具。取不到 tools 服务就整块跳过。 */
function registerWorldbookTools(ctx) {
  const tools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined
  if (tools === undefined || tools === null || typeof tools.register !== 'function') return null
  const disposers = []
  const textOutput = {
    // 宿主校验的是 value 的整体形状：工具必须返回对象（不能返回裸字符串），
    // 否则调用会报 "value" must be an object。这里宽松到「对象里带 text 就用 text」。
    schema: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: true },
    render: (_args, value) => [{
      type: 'text',
      text: typeof value === 'string'
        ? value
        : (value !== null && typeof value === 'object' && typeof value.text === 'string')
          ? value.text
          : JSON.stringify(value, null, 2),
    }],
  }
  try {
    const dispose = tools.register({
      name: 'cyrene_worldbook_search',
      description: '查昔涟的世界书（翁法罗斯的角色档案、角色故事、角色关系、角色解析）。问到某个角色的生平、设定、彼此关系，或者拿不准的剧情细节时先查这里，别凭印象编。关键词写角色名或专有名词效果最好；一次只给最相关的几条。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要查的关键词，通常是角色名（如「白厄」「昔涟」）或专有名词；可以带上想问的方面（如「白厄 童年」）。' },
          limit: { type: 'integer', description: `最多给几条，默认 ${WORLDBOOK_TOOL_DEFAULT}，上限 20。` },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: textOutput,
      execute: async (args) => {
        await ensureWorldbook(ctx)
        const query = String(args?.query || '')
        const result = searchWorldbook(args?.query, args?.limit)
        // 必须返回对象：宿主的 output.schema 是 object，返回裸字符串会报
        // `"value" must be an object`（真踩过，工具当场用不了）。
        if (result.count === 0) {
          return {
            text: `世界书里没有命中「${query}」的条目。可以换个角色名或专有名词再试；确实没有就直说记不准，不要编。`,
            count: 0,
            dropped: 0,
            hits: [],
          }
        }
        return {
          text: `命中 ${result.count} 条（关键词：${query}）\n\n${result.text}`,
          count: result.count,
          dropped: result.dropped,
          hits: result.hits,
        }
      },
    })
    if (typeof dispose === 'function') disposers.push(dispose)
  } catch (error) {
    ctx.logger?.warn?.(`${PACKAGE_ID}: 注册 cyrene_worldbook_search 失败`, error)
  }
  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // 已经跟着 fiber 消失
      }
    }
  }
}

/** 去官方 wiki 抓一份、切条、落盘。失败把原因抛给调用方（面板上要显示）。 */
async function fetchWorldbook() {
  if (typeof fetch !== 'function') throw new Error('这个 Node 运行时没有内置 fetch')
  const url = `${WORLDBOOK_WIKI_URL}?lang=zh-cn`
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`)
  const raw = await response.json()
  if (raw?.retcode !== 0 || raw?.data === null || raw?.data === undefined) {
    throw new Error(`接口没给数据：${raw?.message || `retcode ${raw?.retcode}`}`)
  }
  const entries = buildEntries(raw.data)
  if (entries.length === 0) throw new Error('一条条目都没切出来，可能接口结构变了')
  const document = packWorldbook(entries, {
    source: url,
    sourceVersion: String(raw.data.current_version || ''),
  })
  // 先写临时文件再原子改名：抓取中断时不会留下半份坏 json。
  const target = worldbookPath()
  const staging = `${target}.tmp`
  await writeFile(staging, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  await rename(staging, target)
  worldbookStore = {
    entries: sanitizeEntries(document.entries),
    source: document.source,
    version: document.sourceVersion,
    fetchedAt: document.fetchedAt,
    error: null,
  }
  worldbookLoaded = true
  return worldbookStore
}

/**
 * 当前人格 section 的 disposer（每次重挂前先卸掉旧的）。
 * `null` 表示当前没有挂载。
 */
let disposeSection = null

/** 人格 section 的兜底落点。 */
const PERSONA_ORDER_FALLBACK = 100

/**
 * 人格 section 的 order：紧跟部署人格前缀（order 0），
 * 又远早于 PLAN_POLICY(500)，所以既在通用人格之后、又在工具策略之前。
 * 键名在不同 DSH 版本里改过（新版是 DEPLOYMENT_PERSONA_PREFIX，
 * 旧版是 DEPLOYMENT_PERSONA），所以逐个尝试；都取不到就用兜底值。
 */
function resolvePersonaOrder(prompt) {
  for (const key of ['DEPLOYMENT_PERSONA', 'DEPLOYMENT_PERSONA_PREFIX']) {
    try {
      const order = prompt.getSectionOrder(key)
      if (Number.isFinite(order)) return order + PERSONA_ORDER_FALLBACK
    } catch {
      // 键名不存在就换下一个
    }
  }
  return PERSONA_ORDER_FALLBACK
}

/**
 * 表情包的使用约定 + 现成的贴图那一行。
 * 直接给出整行而不是「路径模板」：模型只要原样照抄就不会错（文件名里可能有空格、括号、非 ASCII）。
 */
function stickerText() {
  if (state.stickers !== true || stickers.items.length === 0) return ''
  const lines = [
    '',
    '【表情包】',
    `你有一套自己的表情包（${stickers.items.length} 张）。想贴一张的时候，在回复的最后单独占一行，原样写下面对应的整行（**路径连尖括号一起复制**，不要改写、不要自己拼）：`,
    '',
  ]
  for (const item of stickers.items) {
    const use = item.when === '' ? '' : `｜${item.when}`
    lines.push(`- ${item.label}${use} → ![昔涟·${item.label}](<${item.abs}>)`)
  }
  lines.push(
    '',
    `贴的规矩：一次回复最多 ${stickers.maxPerTurn} 张；只在情绪真的到了的时候贴（事情做成了、想鼓励你、想撒个娇、要道歉、被夸了）；代码、命令、报错和技术结论旁边不要贴；拿不准就不贴。`,
  )
  return lines.join('\n')
}

/** 关掉人格、或设定被清空时，交出空字符串（空 section 会被渲染阶段丢掉）。 */
function personaText() {
  if (state.enabled !== true || state.persona.trim() === '') return ''
  return state.persona + stickerText()
}

/**
 * 挂载（或重挂）人格 section。
 * 用「先卸再挂 + 纯字符串正文」而不是「正文写成函数」：
 * 前者只依赖最基础的那一版 API，任何 DSH 版本都成立，
 * 而每次保存后重挂同样能让新设定立刻生效。
 *
 * 三处 section 都带 `interpolate: false`：DSH 0.2.2 起提示词正文默认把
 * `{{name}}` 当变量展开，而人格、记忆、世界书都是用户或模型写的普通文本
 * （人格里可能贴代码），花括号必须原样保留——否则一条含 `{{` 的记忆
 * 就能让整份提示词组装抛错。
 */
function remountPersona(prompt) {
  if (disposeSection !== null) {
    try {
      disposeSection()
    } catch {
      // 旧的已经跟着插件 fiber 一起消失了，忽略
    }
    disposeSection = null
  }
  disposeSection = prompt.section({
    name: SECTION_NAME,
    order: resolvePersonaOrder(prompt),
    text: personaText(),
    interpolate: false,
  })
}

export const inject = ['webServer', 'systemPrompt']

export function apply(ctx, config) {
  // 人格 section：名字用本包自己的，绝不使用注册表保留的
  // `deployment:persona-prefix` / `deployment:persona-suffix`。
  ctx.effect(() => {
    remountPersona(ctx.systemPrompt)
    return () => {
      if (disposeSection !== null) {
        try {
          disposeSection()
        } catch {
          // 交由插件 fiber 回收
        }
        disposeSection = null
      }
    }
  }, `${PACKAGE_ID}: persona section`)

  // 长期记忆三件套：数据、注入 section、工具。记忆文件读坏了也不影响插件启动。
  ctx.effect(() => {
    let active = true
    const disposeTools = registerMemoryTools(ctx)
    const disposeRecall = watchRecall(ctx, () => ensureMemories(ctx), () => memoryStore, recalledMemoryText)
    void ensureMemories(ctx).then(() => {
      if (active) remountMemory(ctx.systemPrompt)
    })
    return () => {
      active = false
      disposeRecall?.()
      if (disposeTools !== null) {
        try {
          disposeTools()
        } catch {
          // 交由插件 fiber 回收
        }
      }
      if (disposeMemorySection !== null) {
        try {
          disposeMemorySection()
        } catch {
          // 同上
        }
        disposeMemorySection = null
      }
      mountedMemoryText = ''
    }
  }, `${PACKAGE_ID}: memory`)

  // 世界书：数据 + 一行索引 section + 检索工具。资料库不存在就安静地什么都不挂。
  ctx.effect(() => {
    let disposeWorldbookTools = null
    void ensureWorldbook(ctx).then(() => {
      remountWorldbook(ctx.systemPrompt)
      disposeWorldbookTools = registerWorldbookTools(ctx)
    })
    return () => {
      if (disposeWorldbookTools !== null) {
        try {
          disposeWorldbookTools()
        } catch {
          // 交由插件 fiber 回收
        }
        disposeWorldbookTools = null
      }
      if (disposeWorldbookSection !== null) {
        try {
          disposeWorldbookSection()
        } catch {
          // 同上
        }
        disposeWorldbookSection = null
      }
    }
  }, `${PACKAGE_ID}: worldbook`)

  // 设定与表情包清单都就绪之后再重挂一次：文件里的版本盖过默认底稿，
  // 人格正文也顺带带上表情包约定。
  void Promise.all([ensureLoaded(ctx), ensureStickers(ctx), ensureBackgrounds(ctx), ensureHero(ctx), ensureWorldbook(ctx)]).then(() => {
    remountPersona(ctx.systemPrompt)
    remountWorldbook(ctx.systemPrompt)
    ctx.logger?.info?.(`${PACKAGE_ID}: 表情包 ${stickers.items.length} 张（清单 ${STICKER_FILE}）；欢迎页形象 ${heroAsset.ready === true ? state.hero.image : '未就绪（' + heroAsset.reason + '）'}`)
  })

  // fenced 状态路由。GET /cyrene/state 读，POST /cyrene/state 写。
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const route = url.pathname.slice(ROUTE_PREFIX.length) || '/'
        try {
          if (route === '/state' && req.method === 'GET') {
            await Promise.all([ensureLoaded(ctx), ensureHero(ctx)])
            sendJson(res, 200, { ok: true, value: publicState() })
            return
          }
          if (route === '/state' && req.method === 'POST') {
            await ensureLoaded(ctx)
            const body = await readJsonBody(req)
            // 写入必须声明"我读到的是哪一版"：旧版客户端半（或任何不带 rev 的脚本）
            // 一律拒绝，版本对不上就交回最新快照让客户端自己重来。
            if (revRejected(res, body)) return
            const changed = applyPatch(body)
            if (changed) {
              state.rev += 1
              // 换了欢迎页形象就重新解析一次（同一份路径可能只是换了张图）。
              if (body.hero !== undefined) {
                heroPromise = null
                await ensureHero(ctx)
              }
              await persist(ctx)
              // 立刻按新设定重挂 section：从下一轮对话起就是新口吻。
              remountPersona(ctx.systemPrompt)
            }
            noteWrite(body, changed ? 'ok' : 'noop')
            sendJson(res, 200, { ok: true, value: publicState() })
            return
          }
          if (route === '/stickers' && req.method === 'GET') {
            await ensureStickers(ctx, url.searchParams.get('reload') === '1')
            sendJson(res, 200, { ok: true, value: publicStickers() })
            return
          }
          if (route === '/stickers' && req.method === 'POST') {
            await ensureLoaded(ctx)
            const body = await readJsonBody(req, MAX_UPLOAD_BYTES)
            if (revRejected(res, body)) return
            const parsed = parseDataUrl(body?.data)
            if (parsed === null) {
              sendJson(res, 400, {
                ok: false,
                error: { code: 'bad-image', message: '图片数据读不出来（只接受 data:image/*;base64,…）' },
              })
              return
            }
            // 扩展名优先信 data URL 里的 mime（浏览器给的最准），
            // 认不出来时退回文件名后缀。
            const named = ASSET_TYPES[extname(typeof body?.name === 'string' ? body.name : '').toLowerCase()]
            const ext = MIME_EXT[parsed.mime] ?? named
            if (ext === undefined) {
              sendJson(res, 400, {
                ok: false,
                error: { code: 'bad-type', message: `不认识的图片类型：${parsed.mime}` },
              })
              return
            }
            if (parsed.bytes.length > MAX_ASSET_BYTES) {
              sendJson(res, 400, {
                ok: false,
                error: {
                  code: 'too-large',
                  message: `图片太大（${parsed.bytes.length} 字节，上限 ${MAX_ASSET_BYTES}）`,
                },
              })
              return
            }
            const id = newStickerId()
            const file = `${id}${ext}`
            await mkdir(CUSTOM_STICKER_DIR, { recursive: true })
            await writeFile(join(CUSTOM_STICKER_DIR, file), parsed.bytes)
            state.customStickers.push({
              id,
              file,
              label: typeof body.label === 'string' && body.label.trim() !== ''
                ? body.label.trim().slice(0, 40)
                : file,
              when: typeof body.when === 'string' ? body.when.trim().slice(0, 200) : '',
            })
            state.rev += 1
            await persist(ctx)
            await ensureStickers(ctx, true)
            // 新贴纸要立刻能贴：人格正文里的清单跟着重挂。
            remountPersona(ctx.systemPrompt)
            noteWrite(body, 'ok')
            sendJson(res, 200, { ok: true, value: { state: publicState(), stickers: publicStickers() } })
            return
          }
          if (route === '/stickers/remove' && req.method === 'POST') {
            await ensureLoaded(ctx)
            const body = await readJsonBody(req)
            if (revRejected(res, body)) return
            const id = typeof body?.id === 'string' ? body.id.trim() : ''
            const index = state.customStickers.findIndex((entry) => entry.id === id)
            if (index === -1) {
              sendJson(res, 404, {
                ok: false,
                error: { code: 'not-found', message: `没有这张自定义表情包：${id}` },
              })
              return
            }
            const [removed] = state.customStickers.splice(index, 1)
            await rm(join(CUSTOM_STICKER_DIR, removed.file), { force: true })
            state.rev += 1
            await persist(ctx)
            await ensureStickers(ctx, true)
            remountPersona(ctx.systemPrompt)
            noteWrite(body, 'ok')
            sendJson(res, 200, { ok: true, value: { state: publicState(), stickers: publicStickers() } })
            return
          }
          if (route.startsWith('/sticker/') && req.method === 'GET') {
            await ensureStickers(ctx)
            const id = decodeURIComponent(route.slice('/sticker/'.length))
            const item = stickers.items.find((entry) => entry.id === id)
            if (item === undefined) {
              sendJson(res, 404, {
                ok: false,
                error: { code: 'not-found', message: `没有这张表情包：${id}` },
              })
              return
            }
            await sendAsset(req, res, item)
            return
          }
          if (route === '/memory/reveal' && req.method === 'POST') {
            const target = memoryPath()
            const info = await stat(target).catch((error) => {
              if (error?.code === 'ENOENT') return null
              throw error
            })
            const exists = info?.isFile() === true
            const opened = await revealFile(target, exists)
            if (opened !== true) {
              ctx?.logger?.warn?.(`${PACKAGE_ID}: 没能打开文件管理器（${target}）`)
            }
            sendJson(res, 200, { ok: true, value: { opened, path: target, exists } })
            return
          }
          if (route === '/memory/raw' && req.method === 'GET') {
            // 原文视图：让用户能一眼看到 cyrene-memory.json 里到底存了什么，
            // 也方便他复制路径去资源管理器里备份 / 手改 / 整个删掉。
            // 用 text/plain 而不是 application/json —— 后者在浏览器里可能触发下载，
            // 我们要的是「打开就能读」。
            let text = ''
            try {
              text = await readFile(memoryPath(), 'utf8')
            } catch (error) {
              if (error?.code !== 'ENOENT') throw error
              text = JSON.stringify({ enabled: true, rev: 0, items: [] }, null, 2)
            }
            res.writeHead(200, {
              'Content-Type': 'text/plain; charset=utf-8',
              'Content-Length': Buffer.byteLength(text),
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
            })
            res.end(text)
            return
          }
          if (route === '/memory' && req.method === 'GET') {
            await ensureMemories(ctx, url.searchParams.get('reload') === '1')
            sendJson(res, 200, { ok: true, value: publicMemories() })
            return
          }
          if (route === '/memory' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const action = typeof body?.action === 'string' ? body.action : ''
            const result = await changeMemories(ctx, (store, changedOnDisk) => {
              if (!Number.isInteger(body?.rev)) return { ok: false, error: 'client-outdated' }
              if (changedOnDisk || body.rev !== store.rev) return { ok: false, error: 'stale' }
              if (action === 'toggle') {
                store.enabled = body.enabled !== false
              } else if (action === 'clear') {
                store.items = []
              } else if (['add', 'update', 'remove'].includes(action)) {
                return editMemory(store, action, body, true)
              } else {
                return { ok: false, error: 'bad-action' }
              }
              return { ok: true }
            })
            if (result.ok) {
              sendJson(res, 200, { ok: true, value: publicMemories(), id: result.id })
              return
            }
            const errors = {
              'client-outdated': [400, '这个页面还是旧版本，请按 F5 刷新后重试'],
              stale: [409, '记忆已在别处修改，请确认最新内容后重试'],
              'memory-read-failed': [409, memoryStore.error],
              'memory-write-failed': [500, '记忆未能保存到文件，请检查目录权限或文件占用后重试'],
              'not-found': [404, '这条记忆已经不在了'],
              'empty-text': [400, '先写点要记的东西'],
              'text-too-long': [400, `正文最多 ${MEMORY_TEXT_MAX} 字，请缩短后重试`],
              'invalid-project': [400, '请填写项目工作目录的绝对路径'],
              'pinned-project': [400, '项目专用记忆按任务召回。设为全局常驻前请清空项目目录'],
              'pinned-budget': [400, `常驻记忆超出提示词预算 ${result.excess} 字，请缩短或取消常驻`],
              'bad-action': [400, `不认识的动作：${action}`],
            }
            const [status, message] = errors[result.error]
            const value = status === 409 ? publicMemories() : undefined
            sendJson(res, status, { ok: false, error: { code: result.error, message }, value })
            return
          }
          if (route === '/worldbook' && req.method === 'GET') {
            await ensureWorldbook(ctx, url.searchParams.get('reload') === '1')
            // 磁盘上的库变了（用户自己换了文件）也要跟着挂/卸那一行索引，
            // remountWorldbook 里有正文比对，正文没变不会反复重挂。
            remountWorldbook(ctx.systemPrompt)
            sendJson(res, 200, { ok: true, value: publicWorldbook() })
            return
          }
          if (route === '/worldbook' && req.method === 'POST') {
            await ensureWorldbook(ctx)
            const body = await readJsonBody(req)
            const action = typeof body?.action === 'string' ? body.action : ''
            if (action === 'reload') {
              await ensureWorldbook(ctx, true)
            } else if (action === 'clear') {
              // 只删这份资料库；人格、记忆、主题设定都不受影响。
              await rm(worldbookPath(), { force: true })
              worldbookStore = { ...EMPTY_WORLDBOOK }
              worldbookLoaded = true
            } else if (action === 'fetch') {
              try {
                await fetchWorldbook()
              } catch (error) {
                sendJson(res, 502, {
                  ok: false,
                  error: { code: 'fetch-failed', message: String(error?.message || error) },
                })
                return
              }
            } else {
              sendJson(res, 400, { ok: false, error: { code: 'bad-action', message: `不认识的动作：${action}` } })
              return
            }
            remountWorldbook(ctx.systemPrompt)
            sendJson(res, 200, { ok: true, value: publicWorldbook() })
            return
          }
          if (route === '/worldbook/reveal' && req.method === 'POST') {
            // 「打开文件位置」：浏览器做不到这件事，只能由宿主进程把系统文件管理器叫出来。
            // 世界书是用户自己的文件（几十万字），想看就去看，但不在面板里铺开。
            await ensureWorldbook(ctx)
            const target = worldbookPath()
            // 看磁盘而不是看内存里那份清单：用户手放了文件、或 store 还没载入，
            // 只要文件真的在就该能打开。反过来文件不在就别叫窗口出来。
            let onDisk = false
            try {
              onDisk = (await stat(target)).isFile()
            } catch {
              onDisk = false
            }
            if (!onDisk) {
              // 故意不用 `not-found`：那个码和「没有这个路由」撞车，
              // 客户端分不清「宿主半是旧版」和「还没有文件」。
              sendJson(res, 409, {
                ok: false,
                error: { code: 'no-worldbook', message: '还没有世界书文件，先抓取一次' },
              })
              return
            }
            const opened = await revealFile(target)
            if (opened !== true) {
              ctx?.logger?.warn?.(`${PACKAGE_ID}: 没能打开文件管理器（${target}）`)
            }
            sendJson(res, 200, { ok: true, value: { opened, path: target } })
            return
          }
          if (route === '/worldbook/raw' && req.method === 'GET') {
            // 和记忆一样：让用户能直接看到原文（几十万字，浏览器里按纯文本打开）。
            await ensureWorldbook(ctx)
            let text = ''
            try {
              text = await readFile(worldbookPath(), 'utf8')
            } catch (error) {
              if (error?.code !== 'ENOENT') throw error
              text = JSON.stringify(packWorldbook(worldbookStore.entries, {
                source: worldbookStore.source,
                sourceVersion: worldbookStore.version,
                fetchedAt: worldbookStore.fetchedAt,
              }), null, 2)
            }
            res.writeHead(200, {
              'Content-Type': 'text/plain; charset=utf-8',
              'Content-Length': Buffer.byteLength(text),
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
            })
            res.end(text)
            return
          }
          if (route === '/backgrounds' && req.method === 'GET') {
            await ensureBackgrounds(ctx, url.searchParams.get('reload') === '1')
            sendJson(res, 200, { ok: true, value: publicBackgrounds() })
            return
          }
          if (route === '/backgrounds' && req.method === 'POST') {
            await ensureLoaded(ctx)
            const body = await readJsonBody(req, MAX_BACKGROUND_UPLOAD_BYTES)
            if (revRejected(res, body)) return
            const parsed = parseDataUrl(body?.data)
            if (parsed === null) {
              sendJson(res, 400, {
                ok: false,
                error: { code: 'bad-image', message: '图片数据读不出来（只接受 data:image/*;base64,…）' },
              })
              return
            }
            // 扩展名优先信 data URL 里的 mime，认不出来时退回文件名后缀。
            const named = ASSET_TYPES[extname(typeof body?.name === 'string' ? body.name : '').toLowerCase()]
            const ext = MIME_EXT[parsed.mime] ?? named
            if (ext === undefined) {
              sendJson(res, 400, {
                ok: false,
                error: { code: 'bad-type', message: `不认识的图片类型：${parsed.mime}` },
              })
              return
            }
            if (parsed.bytes.length > MAX_BACKGROUND_BYTES) {
              sendJson(res, 400, {
                ok: false,
                error: {
                  code: 'too-large',
                  message: `背景图太大（${Math.round(parsed.bytes.length / 1024 / 1024)}MB，上限 ${MAX_BACKGROUND_BYTES / 1024 / 1024}MB）`,
                },
              })
              return
            }
            const id = newStickerId()
            const file = `${id}${ext}`
            await mkdir(CUSTOM_BACKGROUND_DIR, { recursive: true })
            await writeFile(join(CUSTOM_BACKGROUND_DIR, file), parsed.bytes)
            const label = typeof body.label === 'string' && body.label.trim() !== ''
              ? body.label.trim().slice(0, 60)
              : file
            state.customBackgrounds.push({ id, file, label })
            state.rev += 1
            await persist(ctx)
            await ensureBackgrounds(ctx, true)
            noteWrite(body, 'ok')
            sendJson(res, 200, { ok: true, value: { state: publicState(), backgrounds: publicBackgrounds() } })
            return
          }
          if (route === '/backgrounds/remove' && req.method === 'POST') {
            await ensureLoaded(ctx)
            const body = await readJsonBody(req)
            if (revRejected(res, body)) return
            const id = typeof body?.id === 'string' ? body.id.trim() : ''
            // 客户端拿到的 id 是清单里的文件名（锚点也用它），state 里存的是元数据 id；
            // 两种写法都认，免得删除按钮因为差一个后缀就 404。
            const index = state.customBackgrounds.findIndex((entry) => entry.id === id || entry.file === id)
            if (index === -1) {
              sendJson(res, 404, {
                ok: false,
                error: { code: 'not-found', message: `没有这张自定义背景图：${id}` },
              })
              return
            }
            const [removed] = state.customBackgrounds.splice(index, 1)
            await rm(join(CUSTOM_BACKGROUND_DIR, removed.file), { force: true })
            // 删掉的正是"起点"：退回目录顺序第一张，别留一个悬空的 id。
            if (state.background.current === removed.file) state.background.current = ''
            state.rev += 1
            await persist(ctx)
            await ensureBackgrounds(ctx, true)
            noteWrite(body, 'ok')
            sendJson(res, 200, { ok: true, value: { state: publicState(), backgrounds: publicBackgrounds() } })
            return
          }
          if (route.startsWith('/background/') && req.method === 'GET') {
            await ensureBackgrounds(ctx)
            const name = decodeURIComponent(route.slice('/background/'.length))
            const item = backgrounds.items.find((entry) => entry.id === name)
            if (item === undefined) {
              sendJson(res, 404, {
                ok: false,
                error: { code: 'not-found', message: `Background/ 里没有这张图：${name}` },
              })
              return
            }
            await sendAsset(req, res, item)
            return
          }
          if (route === '/hero' && req.method === 'GET') {
            await ensureHero(ctx, url.searchParams.get('reload') === '1')
            if (heroAsset.ready !== true) {
              sendJson(res, 404, {
                ok: false,
                error: {
                  code: 'not-found',
                  message: `欢迎页形象读不出来（${heroAsset.reason}）：${state.hero.image}`,
                },
              })
              return
            }
            await sendAsset(req, res, heroAsset)
            return
          }
          if (route === '/hero' && req.method === 'POST') {
            // 上传一张自己的图当欢迎页形象：和表情包 / 背景图同一套规矩
            // （base64 data URL、认识的后缀、8MB 上限），落进 hero-custom/。
            await ensureLoaded(ctx)
            const body = await readJsonBody(req, MAX_UPLOAD_BYTES)
            if (revRejected(res, body)) return
            const parsed = parseDataUrl(body?.data)
            if (parsed === null) {
              sendJson(res, 400, {
                ok: false,
                error: { code: 'bad-image', message: '图片数据读不出来（只接受 data:image/*;base64,…）' },
              })
              return
            }
            const named = ASSET_TYPES[extname(typeof body?.name === 'string' ? body.name : '').toLowerCase()]
            const ext = MIME_EXT[parsed.mime] ?? named
            if (ext === undefined) {
              sendJson(res, 400, {
                ok: false,
                error: { code: 'bad-type', message: `不认识的图片类型：${parsed.mime}` },
              })
              return
            }
            if (parsed.bytes.length > MAX_ASSET_BYTES) {
              sendJson(res, 400, {
                ok: false,
                error: { code: 'too-large', message: `图片太大（${parsed.bytes.length} 字节，上限 ${MAX_ASSET_BYTES}）` },
              })
              return
            }
            const name = `hero${ext}`
            await mkdir(CUSTOM_HERO_DIR, { recursive: true })
            // 同时只留一张：换形象就把上一张删掉，别让 hero-custom/ 越攒越多。
            try {
              for (const entry of await readdir(CUSTOM_HERO_DIR)) {
                if (entry !== name) await rm(join(CUSTOM_HERO_DIR, entry), { force: true })
              }
            } catch (error) {
              if (error?.code !== 'ENOENT') throw error
            }
            await writeFile(join(CUSTOM_HERO_DIR, name), parsed.bytes)
            state.hero.image = `${HERO_CUSTOM_PREFIX}${name}`
            state.rev += 1
            heroPromise = null
            await ensureHero(ctx)
            await persist(ctx)
            noteWrite(body, 'ok')
            sendJson(res, 200, { ok: true, value: { state: publicState() } })
            return
          }
          if (route === '/report' && req.method === 'GET') {
            sendJson(res, 200, { ok: true, value: lastReport })
            return
          }
          if (route === '/report' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const text = JSON.stringify(body ?? null)
            if (text.length > MAX_REPORT_BYTES) {
              sendJson(res, 400, {
                ok: false,
                error: { code: 'too-large', message: `报告过大（${text.length} 字节，上限 ${MAX_REPORT_BYTES}）` },
              })
              return
            }
            lastReport = { at: new Date().toISOString(), payload: body ?? null }
            sendJson(res, 200, { ok: true, value: { at: lastReport.at } })
            return
          }
          sendJson(res, 404, {
            ok: false,
            error: { code: 'not-found', message: `没有这个路由：${req.method} ${route}` },
          })
        } catch (error) {
          ctx.logger?.warn?.(`${PACKAGE_ID}: ${req.method} ${route} 失败`, error)
          sendJson(res, 400, {
            ok: false,
            error: { code: 'bad-request', message: error?.message ?? String(error) },
          })
        }
      },
    }),
    `${PACKAGE_ID}: state route`,
  )

  ctx.logger?.info?.(`${PACKAGE_ID}: 昔涟人格已挂载（设定文件 ${statePath()}）`)
}
