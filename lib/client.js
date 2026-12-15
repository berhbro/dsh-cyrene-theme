/**
 * dsh-cyrene-theme — 客户端半（Client half）。
 *
 * 这是一个**手写的 CJS bundle**，按 DSH 客户端的 module-loader 约定包装：
 *   window.__ModuleLoader__.load({ id, factory })
 * factory 里写普通 CommonJS，导出 `apply(ctx)` 与 `inject`（无需 JSX / TS / 构建）。
 * 本包不需要 React 之外任何外部模块；React 只为两个槽位组件服务，
 * 拿不到时主题照常生效（只是没有侧边栏入口）。
 *
 * 客户端半做三件事：
 *  1. 注入一份作用域化样式表（粉白渐变 + 毛玻璃 + 完整 --dsw-alias-* token 覆写）。
 *  2. 给 body 打上 data-dsh-cyrene / data-cyrene-skin 作用域；卸载时全部还原。
 *  3. 通过宿主半自己的 fenced 路由 /cyrene/state 读写人格设定，
 *     并把编辑器挂到 sidebar.footer.action 与 settings.section 两个槽位。
 *  4. 两处对话界面微调（不跟主题开关走，见 CSS 末尾一段）：
 *     用 conversation.hero.brand.mark 把新会话欢迎页的鱼换成昔涟的形象 + 艺术字欢迎语；
 *     用 CSS 把输入框的默认占位提示换成昔涟的招呼语。
 */
window.__ModuleLoader__.load({
  id: "dsh-cyrene-theme",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    /** 与 package.json 的 name 一致（module id 与归属标记）。 */
    const PACKAGE_ID = "dsh-cyrene-theme";
    /** 插件作用域属性：只要插件在，body 上就有它。 */
    const BODY_ATTR = "data-dsh-cyrene";
    /** 主题开关属性：on / off。 */
    const SKIN_ATTR = "data-cyrene-skin";
    /** 宿主半路由：<base>/cyrene/state。 */
    const API_PATH = "cyrene/state";
    /** 活页面取证路由：<base>/cyrene/report（诊断用，只存宿主内存）。 */
    const REPORT_PATH = "cyrene/report";
    /** 表情包清单：<base>/cyrene/stickers。 */
    const STICKERS_PATH = "cyrene/stickers";
    /** 单张表情包字节：<base>/cyrene/sticker/<id>（宿主半只服务包内文件）。 */
    const STICKER_PATH = "cyrene/sticker";
    /** 聊天贴图的 alt 前缀：`![昔涟·捧心](<绝对路径>)` 里的「昔涟·」。 */
    const STICKER_ALT_PREFIX = "昔涟·";
    /** 新会话欢迎页的形象字节：<base>/cyrene/hero（同样是包内文件）。 */
    const HERO_PATH = "cyrene/hero";
    /** 背景图清单：<base>/cyrene/backgrounds（Background/ 目录的实时扫描结果）。 */
    const BACKGROUNDS_PATH = "cyrene/backgrounds";
    /** 单张背景字节：<base>/cyrene/background/<文件名>（只能取到清单里的那张）。 */
    const BACKGROUND_PATH = "cyrene/background";
    /** 长期记忆：<base>/cyrene/memory（读 / 增 / 删 / 清空 / 开关都走这一条）。 */
    const MEMORY_PATH = "cyrene/memory";
    /** 只读的原文视图：在浏览器里直接看 cyrene-memory.json（text/plain，不缓存）。 */
    const MEMORY_RAW_PATH = "cyrene/memory/raw";
    /** 世界书：<base>/cyrene/worldbook（读索引 / 抓取 / 重载 / 清空 / 打开文件位置）。 */
    const WORLDBOOK_PATH = "cyrene/worldbook";
    /**
     * 一张背景图的可加载地址。宿主半在清单里已经给了 url（它自己拼的、带编码），
     * 优先用那个——不同外壳（桌面 / 手机 APK / 浏览器）的 baseURI 不一样，
     * 少拼一次路径就少一处对不上的机会；老宿主没有 url 时按老规矩拼。
     */
    function backgroundSrc(item) {
      const id = item && typeof item.id === "string" ? item.id : "";
      const raw = item && typeof item.url === "string" && item.url !== ""
        ? item.url
        : BACKGROUND_PATH + "/" + encodeURIComponent(id);
      try {
        return new URL(raw, document.baseURI).href;
      } catch {
        return raw;
      }
    }
    /**
     * 一张表情包的可加载地址：规矩同上（宿主给了 url 就用，老宿主按老规矩拼）。
     */
    function stickerSrc(item) {
      const id = item && typeof item.id === "string" ? item.id : "";
      const raw = item && typeof item.url === "string" && item.url !== ""
        ? item.url
        : STICKER_PATH + "/" + encodeURIComponent(id);
      try {
        return new URL(raw, document.baseURI).href;
      } catch {
        return raw;
      }
    }
    /** 色纱浓度兜底值 / 轮换间隔兜底值与下限（与宿主半的 0.2–0.85、15–3600 对齐）。 */
/** 色纱浓度兜底值 / 轮换间隔兜底值与下限（与宿主半的 0.2–1、15–3600 对齐）。 */
    const BG_DIM_FALLBACK = 0.6;
    const BG_INTERVAL_FALLBACK = 90;
    const BG_INTERVAL_MIN = 15;
    /** 欢迎语：宿主半没给出 title 时用这句。 */
    const HERO_TITLE_FALLBACK = "让昔涟来帮帮你吧🎵";
    /** 欢迎页那个单占位槽的名字（关掉自定义欢迎页时要把注册撤掉）。 */
    const HERO_SLOT = "conversation.hero.brand.mark";
    /**
     * 欢迎语那段字的**默认声明**。单一真相：主样式表里直接插这一段，
     * 设置页的文本框也拿它当初始内容——用户看到的就是"现在长这样"，
     * 改一行就是改一行，而不是从空白开始把整套覆盖掉。
     */
    const HERO_TITLE_CSS_DEFAULT = [
      "background:linear-gradient(168deg,#ff7cbb 0%,#ffa9d0 34%,#ffd8ea 68%,#fff7fc 100%);",
      "-webkit-background-clip:text;",
      "background-clip:text;",
      "-webkit-text-fill-color:transparent;",
      "color:transparent;",
      "-webkit-text-stroke:1.1px #e8699f;",
      "filter:drop-shadow(0 1px 0 rgba(255,255,255,.85)) drop-shadow(0 3px 8px rgba(206,100,152,.34));",
    ].join("\n");
    /** 输入框占位提示的替换文案（由 CSS 的 ::after 写出去，改这里就够）。 */
    const PLACEHOLDER_TEXT = "有问题？有任务？来找昔涟♪";
    /**
     * 取证扫描节奏：5 秒一次，报告内容没变就不重复上报。
     * 这是诊断旁路（桌面外壳的页面没法从沙箱里截图/读 DOM），
     * 把全页 DOM 扫一遍有成本，所以节奏放慢、内容不变不上报。
     */
    const REPORT_INTERVAL_MS = 5000;

    // ---------------------------------------------------------------------
    // 样式表
    // ---------------------------------------------------------------------
    const CSS = `
/* =====================================================================
   昔涟 · 粉白渐变毛玻璃主题
   作用域：body[data-dsh-cyrene][data-cyrene-skin="on"]
   全部规则随样式表移除而消失，不改动任何宿主文件。
   ===================================================================== */

/* ---- 浅色：表面 token ---- */
body[data-dsh-cyrene][data-cyrene-skin="on"]{
  --cy-ink:#4a2b3f;
  --cy-ink-soft:#87627a;
  --dsw-alias-bg-base:transparent;
  --dsw-alias-bg-layer-1:rgba(255,255,255,.62);
  --dsw-alias-bg-layer-2:rgba(255,255,255,.5);
  --dsw-alias-bg-layer-3:rgba(255,255,255,.4);
  --dsw-alias-bg-module-platform:rgba(255,255,255,.55);
  --dsw-alias-bg-overlay:rgba(255,247,252,.88);
  --dsw-alias-border-l1:rgba(239,150,192,.3);
  --dsw-alias-border-l2:rgba(229,120,176,.42);
  --dsw-alias-border-l2-darkmode-thin:rgba(229,120,176,.22);
  --dsw-alias-border-l3:rgba(214,96,160,.55);
  --dsw-alias-border-l4:rgba(198,74,146,.7);
  --dsw-alias-brand-primary:#d94b86;
  --dsw-alias-brand-text:#ffffff;
  --dsw-alias-button-elevated-fill:rgba(255,255,255,.86);
  --dsw-alias-button-floating-fill:rgba(255,250,253,.94);
  --dsw-alias-button-floating-hover:#ffe3f0;
  --dsw-alias-button-info-fill:#d94b86;
  --dsw-alias-button-info-hover:#c33e77;
  --dsw-alias-interactive-bg-active:rgba(239,107,168,.2);
  --dsw-alias-interactive-bg-hover:rgba(239,107,168,.1);
  --dsw-alias-interactive-bg-hover-solid:#ffe6f2;
  --dsw-alias-label-caption:#806675;
  --dsw-alias-label-deep-diving:#aa4a87;
  --dsw-alias-label-dimmed:#c1a2b3;
  --dsw-alias-label-primary:#4a2b3f;
  --dsw-alias-label-primary-bluish:#5b3a58;
  --dsw-alias-label-primary-dimmed:#8a6076;
  --dsw-alias-label-primary-foreground:#ffffff;
  --dsw-alias-label-primary-inverted:#fff8fc;
  --dsw-alias-label-secondary:#87627a;
  --dsw-alias-label-tertiary:#826477;
  --dsw-alias-markdown-code-block:rgba(255,255,255,.62);
  --dsw-alias-menu-group-header-fill:rgba(255,236,246,.85);
  --dsw-alias-scrollbar-bg-l2:rgba(239,107,168,.18);
  --dsw-alias-scrollbar-hover-l2:rgba(239,107,168,.36);
  --dsw-alias-state-business-primary:#ac6dc0;
  --dsw-alias-state-business-tertiary:#f3e6fb;
  --dsw-alias-state-error-primary:#ba4459;
  --dsw-alias-state-idle-primary:#c3a3b5;
  --dsw-alias-state-success-primary:#3f946e;
  --dsw-alias-state-warn-primary:#b6774a;
  --dsw-alias-state-warn-label:#9a5f27;
  --dsw-alias-state-warn-tertiary:#fdeee0;
  --dsw-alias-tooltip-bg:rgba(74,43,63,.94);
  --dsw-specific-bubble:rgba(255,255,255,.55);
  --dsw-specific-input-major:rgba(255,255,255,.72);
  --dsw-specific-menu:rgba(255,250,253,.95);
  --dsw-specific-selector:rgba(255,255,255,.8);
  --dsw-specific-sidebar-fill:rgba(255,241,248,.55);
  --dsw-specific-sidebar-nav-item-active-accent:rgba(239,107,168,.16);
  --dsw-static-neutral-bluish-00:#fdf6fa;
  --dsw-shadow-lv2:0 18px 48px rgba(214,96,160,.16), 0 2px 8px rgba(214,96,160,.1);
  background-color:transparent;
  color:var(--cy-ink);
}

/* ---- 深色：表面 token ---- */
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme]{
  --cy-ink:#faeef5;
  --cy-ink-soft:#cfa8bd;
  --dsw-alias-bg-base:transparent;
  --dsw-alias-bg-layer-1:rgba(58,38,54,.62);
  --dsw-alias-bg-layer-2:rgba(70,46,66,.5);
  --dsw-alias-bg-layer-3:rgba(84,56,78,.4);
  --dsw-alias-bg-module-platform:rgba(58,38,54,.55);
  --dsw-alias-bg-overlay:rgba(40,26,38,.9);
  --dsw-alias-border-l1:rgba(246,170,208,.22);
  --dsw-alias-border-l2:rgba(246,170,208,.32);
  --dsw-alias-border-l2-darkmode-thin:rgba(246,170,208,.16);
  --dsw-alias-border-l3:rgba(246,170,208,.45);
  --dsw-alias-border-l4:rgba(246,170,208,.6);
  --dsw-alias-brand-primary:#f7a6cd;
  --dsw-alias-brand-text:#2a1622;
  --dsw-alias-button-elevated-fill:rgba(74,48,68,.8);
  --dsw-alias-button-floating-fill:rgba(58,36,52,.92);
  --dsw-alias-button-floating-hover:rgba(92,56,80,.95);
  --dsw-alias-button-info-fill:#ef6ba8;
  --dsw-alias-button-info-hover:#f794c3;
  --dsw-alias-interactive-bg-active:rgba(247,166,205,.24);
  --dsw-alias-interactive-bg-hover:rgba(247,166,205,.14);
  --dsw-alias-interactive-bg-hover-solid:#4a2c40;
  --dsw-alias-label-caption:#b18fa3;
  --dsw-alias-label-deep-diving:#f7a6cd;
  --dsw-alias-label-dimmed:#9d7c90;
  --dsw-alias-label-primary:#faeef5;
  --dsw-alias-label-primary-bluish:#e9cedd;
  --dsw-alias-label-primary-dimmed:#cda9bd;
  --dsw-alias-label-primary-foreground:#2a1622;
  --dsw-alias-label-primary-inverted:#2a1622;
  --dsw-alias-label-secondary:#cfa8bd;
  --dsw-alias-label-tertiary:#b08fa2;
  --dsw-alias-markdown-code-block:rgba(30,20,28,.6);
  --dsw-alias-menu-group-header-fill:rgba(60,36,54,.9);
  --dsw-alias-scrollbar-bg-l2:rgba(247,166,205,.18);
  --dsw-alias-scrollbar-hover-l2:rgba(247,166,205,.38);
  --dsw-alias-state-business-primary:#c79ae6;
  --dsw-alias-state-business-tertiary:#3c2b48;
  --dsw-alias-state-error-primary:#f2708a;
  --dsw-alias-state-idle-primary:#8e6f81;
  --dsw-alias-state-success-primary:#6ccfa1;
  --dsw-alias-state-warn-primary:#eaa96f;
  --dsw-alias-state-warn-label:#f0b982;
  --dsw-alias-state-warn-tertiary:#43301f;
  /* 深色模式下 tooltip / toast 的字色由宿主硬绑到 --dsw-static-neutral-bluish-00，
     而这一档在本主题的深色块里是深色（#2a1a26）——深底 + 深字会看不清。
     所以这两种"小浮层"在深色下改成浅底：字仍然是那个深色，对比度约 13:1。 */
  --dsw-alias-tooltip-bg:rgba(255,246,251,.97);
  --dsw-alias-toast-bg:rgba(255,246,251,.97);
  --dsw-specific-bubble:rgba(58,36,52,.5);
  --dsw-specific-input-major:rgba(54,34,50,.75);
  --dsw-specific-menu:rgba(40,26,38,.96);
  --dsw-specific-selector:rgba(52,32,48,.85);
  --dsw-specific-sidebar-fill:rgba(46,28,44,.58);
  --dsw-specific-sidebar-nav-item-active-accent:rgba(247,166,205,.18);
  --dsw-static-neutral-bluish-00:#2a1a26;
  --dsw-shadow-lv2:0 20px 52px rgba(0,0,0,.45), 0 2px 10px rgba(0,0,0,.35);
  color:var(--cy-ink);
}

/* ---- 整页渐变底：固定在最底层的伪元素，不参与布局 ---- */
body[data-dsh-cyrene][data-cyrene-skin="on"]::before{
  content:"";
  position:fixed;
  inset:0;
  z-index:-1;
  pointer-events:none;
  background:
    radial-gradient(1100px 760px at 12% -6%, rgba(255,196,226,.95), rgba(255,196,226,0) 62%),
    radial-gradient(900px 700px at 88% 4%, rgba(206,190,255,.8), rgba(206,190,255,0) 60%),
    radial-gradient(760px 620px at 76% 96%, rgba(178,220,255,.65), rgba(178,220,255,0) 62%),
    radial-gradient(900px 800px at 8% 92%, rgba(255,214,233,.85), rgba(255,214,233,0) 65%),
    linear-gradient(158deg, #fff8fc 0%, #ffeef7 34%, #f7ecff 68%, #eef6ff 100%);
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme]::before{
  background:
    radial-gradient(1000px 720px at 14% -8%, rgba(150,72,124,.75), rgba(150,72,124,0) 62%),
    radial-gradient(880px 680px at 86% 2%, rgba(104,86,168,.7), rgba(104,86,168,0) 60%),
    radial-gradient(760px 620px at 70% 98%, rgba(70,96,150,.55), rgba(70,96,150,0) 62%),
    linear-gradient(158deg, #20141f 0%, #2a1727 36%, #241a33 70%, #1a1a2c 100%);
}
/* 顶部一层极淡的珠光，让毛玻璃有可折射的内容 */
body[data-dsh-cyrene][data-cyrene-skin="on"]::after{
  content:"";
  position:fixed;
  inset:0;
  z-index:-1;
  pointer-events:none;
  background:linear-gradient(180deg, rgba(255,255,255,.34), rgba(255,255,255,0) 42%);
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme]::after{
  background:linear-gradient(180deg, rgba(255,214,236,.1), rgba(255,255,255,0) 46%);
}

/* ---- 整页背景图：两层交叉淡入 + 一层色纱 ----
   这一层是 body 的真实子元素、z-index:-1，树序排在 body::before（粉白渐变）之后，
   所以有图时它盖住渐变；没有图时整层 display:none，渐变照旧。
   它 position:fixed 且 pointer-events:none：不参与布局、不接指针，不影响任何交互。
   图片走宿主半的 /cyrene/background/<文件名>（页面是 http 来源，file:// 加载不出来）。 */
body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-bg{
  position:fixed;
  inset:0;
  z-index:-1;
  pointer-events:none;
  overflow:hidden;
  background:#fff8fc;
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme] .cyre-bg{
  background:#20141f;
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-cyre-bg="off"] .cyre-bg{
  display:none;
}
/* ---- 窗口拖拽区：这一层必须退出宿主的 no-drag 减法 ----
   macOS 桌面（hiddenInset，没有原生标题栏）把 body 的每个直接子元素都标成 no-drag：
     html[data-platform=darwin] body > :not(#root){-webkit-app-region:no-drag}
   而 app-region 的合成分法是「文档顺序里最后一个包含该点的盒子说了算」
   （宿主 ui-web 的 window-drag/regions.ts）。
   背景层是插件 append 到 body 末尾的、position:fixed;inset:0 铺满视口 —— 它正好是
   最后那个盒子，于是把 [data-window-drag] 的整片拖拽区减掉：整扇窗拖不动，
   双击标题栏也不会缩放了。pointer-events:none 和 z-index:-1 都救不了它，
   因为合成只看 app-region 盒子的文档顺序，不看绘制顺序。
   用 initial 让它退出 drag / no-drag 合成（computed 值回到 none）。
   宿主那条选择器带 #root 的 id，普通声明压不住，所以必须 !important。 */
body[data-dsh-cyrene] > .cyre-bg{
  -webkit-app-region:initial !important;
  app-region:initial !important;
}
body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-bg-img{
  position:absolute;
  inset:0;
  background-position:center center;
  background-size:cover;
  background-repeat:no-repeat;
  opacity:0;
  transition:opacity 900ms ease;
}
body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-bg-img[data-active="1"]{
  opacity:1;
}
/* 色纱：把照片压到"能读字"的程度，配色也拉回主题那一套。
   浓度 --cyre-bg-dim（0.2–1）由控制板的滑杆写，越大越淡。 */
body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-bg-veil{
  position:absolute;
  inset:0;
  background:
    radial-gradient(1200px 800px at 12% -6%, rgba(255,196,226,calc(var(--cyre-bg-dim) * .55)), rgba(255,196,226,0) 62%),
    radial-gradient(900px 700px at 88% 4%, rgba(206,190,255,calc(var(--cyre-bg-dim) * .45)), rgba(206,190,255,0) 60%),
    rgba(255,250,253,var(--cyre-bg-dim));
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme] .cyre-bg-veil{
  background:
    radial-gradient(1000px 720px at 14% -8%, rgba(150,72,124,calc(var(--cyre-bg-dim) * .5)), rgba(150,72,124,0) 62%),
    radial-gradient(880px 680px at 86% 2%, rgba(104,86,168,calc(var(--cyre-bg-dim) * .45)), rgba(104,86,168,0) 60%),
    rgba(28,18,32,var(--cyre-bg-dim));
}

/* ---- 对话列：照片直接透上来，整列**不**刷白 ----
   之前给 [data-conversation-scroll] 铺了一层 90% 的白纸，结果背景图基本看不见。
   现在只对"对话本身"做处理，整列保持透明：
     · 对话气泡本来就用 --dsw-specific-bubble 上色，有图时把它调厚一点；
     · 正文（段落 / 列表 / 表格）加一圈很淡的光晕，压在照片最花的地方也读得动。
   光晕只落在真正的文字块上，所以预格式化的代码块（自带深色底）不受影响。
   这里同样**不能**用 backdrop-filter：输入框卡片（以及发送键那个没开 portal、
   气泡 position:fixed 的 Tooltip）是这一层的后代，一旦它成为 fixed 后代的
   包含块，鼠标停在发送键上时界面就会闪。 */
body[data-dsh-cyrene][data-cyrene-skin="on"][data-cyre-bg="on"]{
  --dsw-specific-bubble:rgba(255,255,255,.78);
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-cyre-bg="on"][data-ds-dark-theme]{
  --dsw-specific-bubble:rgba(66,44,62,.76);
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-cyre-bg="on"] [data-conversation-scroll] :is(p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th){
  text-shadow:0 1px 2px rgba(255,255,255,.92);
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-cyre-bg="on"][data-ds-dark-theme] [data-conversation-scroll] :is(p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th){
  text-shadow:0 1px 2px rgba(18,10,18,.85);
}

/* ---- 长对话渲染优化：只做"减负"，不做逐行隔离 ----
   曾经在 [data-chat-flow-key] 上开过 "content-visibility:auto"（配合
   contain-intrinsic-size）来跳过屏幕外的行，实测**会把消息里那些浮空提示吃掉**：
   这份 CSS 会给行加上 layout/paint containment，行因此变成 fixed 后代的包含块，
   而「复制 / 点赞 / 在新对话分支」这些按钮的气泡是没开 portal 的 fixed Tooltip——
   位置被按行内坐标重算、又被行的 paint 裁剪切掉，表现就是悬停时气泡/文字不出现。
   所以这里不再做逐行隔离，长对话的性能只从"每条规则都更便宜"下手：
   宿主窗格与输入框卡片不带 backdrop-filter、正文光晕只留 1px、卡片阴影收窄。 */

/* ---- 窗口画布兜底 ----
   桌面版窗口带原生材质（lib/main.js 里 backgroundMaterial: "acrylic"，
   renderer/assets/window-material.css 的注释也写着 "native material owns the blur"），
   而本主题把 --dsw-alias-bg-base 设成 transparent、body 也透明。
   如果连 html 画布都没有不透明底色，整扇窗就会透出系统模糊、看起来整屏发糊。
   这里给画布一个不透明底；可见的粉白渐变仍由上面的 ::before 提供。 */
html:has(body[data-dsh-cyrene][data-cyrene-skin="on"]){
  background-color:#fff8fc;
}
html:has(body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme]){
  background-color:#20141f;
}

/* ---- 毛玻璃：只加在小而临时的浮起表面 ----
   三条硬规矩：
   1) 不要给 [data-shell-overlay]（AppFrame 的 overlayLayer，永远存在且铺满整帧）
      或 [data-slot="shell.overlay"]（它的槽位宿主）加 backdrop-filter ——
      那会让整个窗口一起发糊。浮层本身用直接子元素来打。
   2) 不要给 [data-sidebar-right-panel]（右侧栏容器 .OUqwTW_panel）加：
      它 position:absolute;top:0;bottom:0;right:0 且自身没有背景，收起时只是把窗格
      设成 visibility:hidden（布局宽度仍在），于是那块区域会一直保持模糊 ——
      表现就是"打开设置页后右半边发雾、关掉也不散"。
   3) 不要给「会滚动的内容宿主」加：[data-dockkit-pane] / [data-dockkit-float]
      正是对话区的父级，[data-slot="sidebar"] 里也有自己的滚动列表 —— 模糊会随
      滚动每帧重新采样，表现为「拖历史时明显卡顿」。这些常驻大面一律用半透明
      底色代替，见下面那条。 */
/* 1) 绝不给「会滚动的内容宿主」加 backdrop-filter：[data-dockkit-pane] /
      [data-dockkit-float] 正是对话区的父级，模糊会随滚动每帧重新采样 ——
      拖动历史时掉帧（用户实测反馈）。2) 侧栏这种常驻大面用半透明底色代替，
      观感接近、成本低一个数量级。3) 只保留 dialog / 气泡 / 浮层子元素。 */
body[data-dsh-cyrene][data-cyrene-skin="on"] [role="dialog"],
body[data-dsh-cyrene][data-cyrene-skin="on"] [data-radix-popper-content-wrapper],
body[data-dsh-cyrene][data-cyrene-skin="on"] [data-shell-overlay] > *{
  -webkit-backdrop-filter:blur(16px) saturate(160%);
  backdrop-filter:blur(16px) saturate(160%);
}
/* 侧栏：半透明底，不模糊（它是常驻大面，模糊在这里最贵、收益最小）。 */
body[data-dsh-cyrene][data-cyrene-skin="on"] [data-slot="sidebar"],
body[data-dsh-cyrene][data-cyrene-skin="on"] [data-slot="sidebar.settings"]{
  background:linear-gradient(180deg, rgba(255,250,253,.78), rgba(255,244,250,.72));
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme] [data-slot="sidebar"],
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme] [data-slot="sidebar.settings"]{
  background:linear-gradient(180deg, rgba(40,25,40,.84), rgba(30,18,30,.8));
}

/* ---- 「已编辑」卡片的悬停预览：单独配一张不透光的纸 ----
   那张卡 hover 500ms 会弹出文件 diff。它浮在对话正文上方，而预览自己的
   头部（FileDiff.module.css 的 .header，写文件路径那一行）**没有底色**，
   只借宿主的浮层表面（--dsw-alias-bg-layer-2 = 半透明白）——于是底下正在
   显示的字会直接透上来，和路径叠成两层。
   它在我们的模糊组里也救不回来（模糊只作用在 wrapper 上，而且把正文字糊掉
   同样难受），所以这里直接给预览一张接近实色的纸：路径清楚，diff 的绿/红
   再加在它上面。只在皮肤开启时生效，关掉皮肤不留痕迹。 */
body[data-dsh-cyrene][data-cyrene-skin="on"] [data-changes-hover-preview]{
  background:#fffafd;
  border-radius:12px;
}
body[data-dsh-cyrene][data-cyrene-skin="on"] [data-changes-hover-preview] > *:first-child{
  background:linear-gradient(180deg, #fff3f9, #fffafd);
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme] [data-changes-hover-preview]{
  background:#241722;
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme] [data-changes-hover-preview] > *:first-child{
  background:linear-gradient(180deg, #2f1e2c, #241722);
}

/* ---- 输入框卡片的毛玻璃：画在静态伪元素上，不画在卡片自己身上 ----
   发送键外面套着一个 Tooltip（primitives 的），它没开 portal，气泡是
   position:fixed 且靠在 ResizeObserver 里反复"适应"视口换边。给卡片本身加
   backdrop-filter 会让卡片成为 fixed 后代的包含块、并立起层叠上下文，气泡的
   视口定位就被破坏 → 鼠标停在发送键上时界面抖/闪（delayMs 500ms 触发）。
   挪到 ::before 上：观感不变，定位不再被劫持。isolation:isolate 让 z-index:-1
   的伪元素只压在这张卡片自己下面，不会钻到别的内容后面去。 */
body[data-dsh-cyrene][data-cyrene-skin="on"] [data-composer-card]{
  isolation:isolate;
  border-radius:20px;
  box-shadow:0 10px 22px rgba(214,96,160,.14);
}
body[data-dsh-cyrene][data-cyrene-skin="on"] [data-composer-card]::before{
  content:"";
  position:absolute;
  inset:0;
  z-index:-1;
  border-radius:inherit;
  pointer-events:none;
  /* 不用 backdrop-filter：这张卡片 sticky 在滚动容器底部，模糊要跟着滚动每帧
     重新采样底层内容 —— 拖历史时的主要开销之一。改成一层的几乎不透明的渐变。 */
  background:linear-gradient(180deg, rgba(255,252,254,.96), rgba(255,246,251,.93));
}
body[data-dsh-cyrene][data-cyrene-skin="on"][data-ds-dark-theme] [data-composer-card]::before{
  background:linear-gradient(180deg, rgba(46,29,44,.96), rgba(36,22,34,.94));
}

/* ---- 聊天里贴图的大小 ----
   贴图就是 Markdown 图片（alt 是「昔涟·…」、地址是绝对路径），alt 原样保留，认 alt 比认 src
   稳（src 会被宿主按工作区重写）。宿主自己那条 ._imageButton_1ypvv_446
   ._image_1ypvv_287{max-height:360px} 特异度是 (0,2,0)，我们这条更高，不用 !important。
   故意不带 data-cyrene-skin：贴图大小是插件自己的设定，关了主题也该照样起作用。 */
body[data-dsh-cyrene]{
  --cyre-sticker-size:96px;
  --cyre-bg-dim:.6;
}
body[data-dsh-cyrene] img[alt^="昔涟·"]{
  max-width:var(--cyre-sticker-size);
  max-height:var(--cyre-sticker-size);
  width:auto;
  height:auto;
}
body[data-dsh-cyrene][data-cyrene-skin="on"] ::selection{
  background:rgba(255,190,220,.55);
  color:var(--cy-ink);
}
body[data-dsh-cyrene][data-cyrene-skin="on"] ::-webkit-scrollbar{width:10px;height:10px}
body[data-dsh-cyrene][data-cyrene-skin="on"] ::-webkit-scrollbar-track{background:transparent}
body[data-dsh-cyrene][data-cyrene-skin="on"] ::-webkit-scrollbar-thumb{
  background:linear-gradient(180deg, rgba(249,148,196,.75), rgba(201,168,255,.65));
  border-radius:999px;
  border:2px solid transparent;
  background-clip:padding-box;
}
body[data-dsh-cyrene][data-cyrene-skin="on"] ::-webkit-scrollbar-thumb:hover{
  background:linear-gradient(180deg, #ef6ba8, #c9a8ff);
  background-clip:padding-box;
}
body[data-dsh-cyrene][data-cyrene-skin="on"] *:focus-visible{
  outline:2px solid rgba(239,107,168,.55);
  outline-offset:2px;
}

/* =====================================================================
   插件自带 UI（侧边栏入口 / 浮动面板 / 设置页）：不依赖主题开关
   ===================================================================== */
body[data-dsh-cyrene]{
  --cy-ui-face:rgba(255,253,254,.9);
  --cy-ui-face2:rgba(255,240,248,.96);
  --cy-ui-line:rgba(233,138,181,.45);
  --cy-ui-text:#4a2b3f;
  --cy-ui-soft:#8a6076;
  --cy-ui-accent:#ef6ba8;
}
body[data-dsh-cyrene][data-ds-dark-theme]{
  --cy-ui-face:rgba(46,30,44,.92);
  --cy-ui-face2:rgba(62,38,58,.96);
  --cy-ui-line:rgba(247,166,205,.3);
  --cy-ui-text:#f9eef4;
  --cy-ui-soft:#cfa8bd;
  --cy-ui-accent:#f7a6cd;
}

.cyre-mark{color:var(--cy-ui-accent)}

.cyre-navbtn{
  display:inline-flex;
  align-items:center;
  gap:6px;
  width:100%;
  padding:6px 10px;
  border:1px solid var(--cy-ui-line);
  border-radius:12px;
  background:linear-gradient(135deg, rgba(255,214,233,.55), rgba(233,214,255,.45));
  color:var(--cy-ui-text);
  font:inherit;
  font-size:13px;
  cursor:pointer;
}
.cyre-navbtn:hover{background:linear-gradient(135deg, rgba(255,190,220,.8), rgba(214,190,255,.62))}

.cyre-overlay{
  position:fixed;
  right:24px;
  bottom:24px;
  z-index:2147483000;
  width:min(460px, calc(100vw - 48px));
  max-height:min(74vh, 760px);
  display:flex;
  flex-direction:column;
  overflow:hidden;
  padding:14px;
  border:1px solid var(--cy-ui-line);
  border-radius:20px;
  background:var(--cy-ui-face);
  -webkit-backdrop-filter:blur(22px) saturate(170%);
  backdrop-filter:blur(22px) saturate(170%);
  box-shadow:0 24px 64px rgba(180,80,140,.28);
  color:var(--cy-ui-text);
  font-family:inherit;
}
.cyre-overlay-head{display:flex;align-items:center;gap:8px;padding:0 2px 10px}
.cyre-overlay-title{font-size:14px;font-weight:600}
.cyre-close{
  margin-left:auto;
  width:26px;
  height:26px;
  border-radius:50%;
  border:1px solid var(--cy-ui-line);
  background:transparent;
  color:var(--cy-ui-soft);
  cursor:pointer;
  line-height:1;
}
.cyre-close:hover{background:rgba(239,107,168,.14)}

.cyre-editor{
  display:flex;
  flex-direction:column;
  gap:10px;
  min-height:0;
  /* 覆盖层是 max-height + overflow:hidden 的固定高度；编辑器必须自己滚，
     否则内容一多，最后几行（世界书入口）会被直接裁掉——看起来就像没做这个功能。 */
  flex:1 1 auto;
  overflow-y:auto;
  overflow-x:hidden;
  scrollbar-gutter:stable;
}
.cyre-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.cyre-switch{
  display:inline-flex;
  align-items:center;
  gap:6px;
  font-size:12.5px;
  color:var(--cy-ui-soft);
  cursor:pointer;
  user-select:none;
}
.cyre-switch input{accent-color:var(--cy-ui-accent)}
.cyre-status{margin-left:auto;font-size:12px;color:var(--cy-ui-soft)}
.cyre-status[data-tone="ok"]{color:#3f9d76}
.cyre-status[data-tone="error"]{color:#d4518f}
.cyre-text{
  min-height:220px;
  max-height:46vh;
  resize:vertical;
  padding:12px 14px;
  border:1px solid var(--cy-ui-line);
  border-radius:14px;
  background:var(--cy-ui-face2);
  color:var(--cy-ui-text);
  font-family:ui-monospace, "Cascadia Code", Consolas, "Microsoft YaHei", monospace;
  font-size:12.5px;
  line-height:1.75;
  outline:none;
}
.cyre-text:focus{border-color:var(--cy-ui-accent);box-shadow:0 0 0 3px rgba(239,107,168,.16)}
.cyre-btn{
  padding:6px 14px;
  border-radius:999px;
  border:1px solid var(--cy-ui-line);
  background:transparent;
  color:var(--cy-ui-text);
  font:inherit;
  font-size:12.5px;
  cursor:pointer;
}
.cyre-btn:hover{background:rgba(239,107,168,.12)}
.cyre-primary{
  border-color:transparent;
  background:linear-gradient(135deg, #f994c4, #c9a8ff);
  color:#3a1f30;
  font-weight:600;
}
.cyre-primary:hover{filter:brightness(1.06)}
.cyre-hint{margin:0;font-size:11.5px;line-height:1.7;color:var(--cy-ui-soft)}

.cyre-page{display:flex;flex-direction:column;gap:12px;max-width:820px;padding:4px 2px 16px}
.cyre-page-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap}
.cyre-page-title{margin:0;font-size:16px}
/* 版本号只是"装的是哪一份"的标记，安静一点，别抢标题。 */
.cyre-ver{
  font-size:11px;line-height:1;letter-spacing:.02em;padding:4px 9px;border-radius:999px;
  color:var(--cy-ui-soft);border:1px solid var(--cy-ui-line);background:rgba(255,255,255,.45);
  white-space:nowrap;font-variant-numeric:tabular-nums;
}
[data-ds-dark-theme] .cyre-ver{background:rgba(255,255,255,.06)}
.cyre-page-lead{margin:0;font-size:12.5px;line-height:1.75;color:var(--cy-ui-soft)}
.cyre-page .cyre-text{min-height:42vh}

.cyre-stickers{margin-top:6px;padding-top:12px;border-top:1px dashed var(--cy-ui-line)}
.cyre-stickers-head{display:flex;align-items:baseline;gap:8px;margin-bottom:8px;font-size:12.5px;color:var(--cy-ui-text)}
.cyre-stickers-head span{font-size:11.5px;color:var(--cy-ui-soft)}
.cyre-sticker-grid{
  display:grid;
  grid-template-columns:repeat(auto-fill, minmax(80px, 1fr));
  gap:8px;
  padding-right:2px;
}
.cyre-sticker{
  display:flex;
  flex-direction:column;
  align-items:center;
  gap:4px;
  min-width:0;
  max-width:100%;
  overflow:hidden;
  padding:6px;
  border:1px solid var(--cy-ui-line);
  border-radius:12px;
  background:var(--cy-ui-face2);
}
.cyre-sticker img{max-width:100%;width:min(72px, var(--cyre-sticker-size, 96px));height:min(72px, var(--cyre-sticker-size, 96px));object-fit:contain;border-radius:8px;background:rgba(255,255,255,.62)}
.cyre-sticker b{max-width:100%;font-size:11.5px;font-weight:600;color:var(--cy-ui-text);word-break:break-word;text-align:center}
.cyre-sticker em{max-width:100%;font-size:10.5px;font-style:normal;line-height:1.45;text-align:center;color:var(--cy-ui-soft);word-break:break-word}
.cyre-empty{margin:0;font-size:11.5px;line-height:1.7;color:var(--cy-ui-soft)}

/* ---- 背景：设置页一行入口 + 管理器里的缩略图卡片 ---- */
.cyre-bg-strip{
  display:grid;
  grid-template-columns:repeat(auto-fill, minmax(112px, 1fr));
  gap:8px;
  min-width:0;
  max-width:100%;
}
.cyre-bg-card{display:flex;flex-direction:column;gap:4px;min-width:0;max-width:100%}
.cyre-bg-actions{display:flex;gap:4px;justify-content:center;flex-wrap:wrap}
.cyre-bg-actions button{
  flex:0 0 auto;
  padding:3px 8px;
  border:1px solid var(--cy-ui-line);
  border-radius:999px;
  background:transparent;
  color:var(--cy-ui-soft);
  font:inherit;
  font-size:10.5px;
  line-height:1.2;
  cursor:pointer;
}
.cyre-bg-actions button:hover{background:rgba(239,107,168,.12);color:var(--cy-ui-text)}
.cyre-bg-actions button[data-on="1"]{
  border-color:var(--cy-ui-accent);
  background:rgba(239,107,168,.14);
  color:var(--cy-ui-text);
}
.cyre-bg-thumb{
  flex:0 0 auto;
  width:100%;
  max-width:100%;
  padding:4px;
  overflow:hidden;
  border:1px solid var(--cy-ui-line);
  border-radius:10px;
  background:var(--cy-ui-face2);
  color:var(--cy-ui-soft);
  font:inherit;
  font-size:10.5px;
  line-height:1.5;
  cursor:pointer;
  text-align:center;
}
.cyre-bg-thumb img{
  display:block;
  width:100%;
  height:58px;
  object-fit:cover;
  border-radius:6px;
  background:rgba(255,255,255,.5);
}
.cyre-bg-thumb span{display:block;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cyre-bg-thumb[data-on="1"]{
  border-color:var(--cy-ui-accent);
  box-shadow:0 0 0 2px rgba(239,107,168,.22);
  color:var(--cy-ui-text);
}
/* ---- 欢迎页：设置页一行入口 + 管理器里的预览与形象卡片 ---- */
.cyre-hero-board{
  display:flex;
  align-items:center;
  justify-content:center;
  min-height:118px;
  padding:18px 14px;
  overflow:hidden;
  border:1px solid var(--cy-ui-line);
  border-radius:14px;
  /* 和页面上那一行同款的粉白底：预览看起来才像真的 */
  background:linear-gradient(158deg,#fff8fc 0%,#ffeff7 38%,#f9f1ff 70%,#f2f8ff 100%);
}
/* 预览里的那一行按页面尺寸画（32px 艺术字 / 72px 形象），窄面板下允许换行，
   免得长欢迎语把预览顶出去——字号故意不缩，缩了就预览不准了。 */
.cyre-hero-board .cyre-hero{max-width:100%;flex-wrap:wrap;justify-content:center}
.cyre-hero-board .cyre-hero-title{max-width:100%;flex-wrap:wrap;justify-content:center}
.cyre-hero-grid{
  display:grid;
  grid-template-columns:repeat(auto-fill, minmax(84px, 1fr));
  gap:8px;
  min-width:0;
  max-width:100%;
}
.cyre-hero-card{
  display:flex;
  flex-direction:column;
  gap:3px;
  align-items:center;
  min-width:0;
  max-width:100%;
  padding:5px;
  overflow:hidden;
  border:1px solid var(--cy-ui-line);
  border-radius:10px;
  background:var(--cy-ui-face2);
  color:var(--cy-ui-soft);
  font:inherit;
  font-size:10.5px;
  line-height:1.45;
  cursor:pointer;
}
/* 棋盘格底：透明贴纸的轮廓一眼看得出来，照片则盖满整块 */
.cyre-hero-card img{
  display:block;
  width:100%;
  height:56px;
  object-fit:contain;
  border-radius:6px;
  background:repeating-conic-gradient(#fff 0% 25%, #f7eef4 0% 50%) 50% / 12px 12px;
}
.cyre-hero-card span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cyre-hero-card em{font-style:normal;font-size:10px;color:var(--cy-ui-soft)}
.cyre-hero-card[data-on="1"]{
  border-color:var(--cy-ui-accent);
  box-shadow:0 0 0 2px rgba(239,107,168,.22);
  color:var(--cy-ui-text);
}
/* 编辑器里的表单行：标签在上、控件在下，窄面板也不挤 */
.cyre-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.cyre-field > span{font-size:12px;color:var(--cy-ui-text)}
.cyre-field input[type="text"]{
  min-width:0;
  width:100%;
  padding:6px 9px;
  font:inherit;
  font-size:12px;
  color:var(--cy-ui-text);
  border:1px solid var(--cy-ui-line);
  border-radius:9px;
  background:var(--cy-ui-face);
}
.cyre-hero-css{
  min-height:78px;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  font-size:11.5px;
  line-height:1.55;
}
/* 风格二选一：背景图 / 简约（无图）。简约那档就是"没加背景之前"的样子。 */
/* 关掉接管时，下面的预览与候选项淡下去：它们还在配置，但页面上不看这一行了。 */
.cyre-manager[data-hero-on="off"] .cyre-hero-board,
.cyre-manager[data-hero-on="off"] .cyre-hero-grid,
.cyre-manager[data-hero-on="off"] .cyre-add{opacity:.45}
.cyre-mode{
  display:inline-flex;
  flex:none;
  padding:2px;
  border:1px solid var(--cy-ui-line);
  border-radius:999px;
  background:var(--cy-ui-face2);
}
.cyre-mode-btn{
  padding:4px 12px;
  border:none;
  border-radius:999px;
  background:transparent;
  color:var(--cy-ui-soft);
  font:inherit;
  font-size:12px;
  line-height:1.5;
  cursor:pointer;
}
.cyre-mode-btn[data-on="1"]{
  background:var(--cy-ui-face);
  box-shadow:0 2px 8px rgba(214,96,160,.18);
  color:var(--cy-ui-text);
  font-weight:600;
}
/* 简约档下，跟图片有关的那些控件（轮换 / 间隔 / 淡化 / 下一张 / 缩略图）淡下去。 */
[data-bg-mode="plain"] .cyre-bg-only{opacity:.4}
.cyre-mode-note{font-size:11.5px;line-height:1.5;color:var(--cy-ui-soft)}

/* ---- 表情包管理：大小滑杆 / 上传 / 删除 ---- */
.cyre-stickers-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;margin-bottom:10px}
.cyre-size{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--cy-ui-text)}
.cyre-size input[type="range"]{width:150px;accent-color:var(--cy-ui-accent)}
.cyre-size b{min-width:46px;font-weight:600;color:var(--cy-ui-accent)}
.cyre-add{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:10px}
.cyre-add input[type="text"],.cyre-add textarea[data-role="mem-text"]{
  min-width:0;
  flex:1 1 118px;
  max-width:100%;
  width:118px;
  padding:5px 8px;
  font:inherit;
  font-size:11.5px;
  color:var(--cy-ui-text);
  border:1px solid var(--cy-ui-line);
  border-radius:9px;
  background:var(--cy-ui-face);
}
.cyre-add textarea[data-role="mem-text"]{flex-basis:100%;resize:vertical}
.cyre-add input[type="file"]{
  min-width:0;
  max-width:100%;
  font-size:11px;
  color:var(--cy-ui-soft);
}
.cyre-del{
  align-self:flex-end;
  margin-top:2px;
  padding:1px 7px;
  font:inherit;
  font-size:10.5px;
  line-height:1.6;
  color:var(--cy-ui-soft);
  cursor:pointer;
  border:1px solid var(--cy-ui-line);
  border-radius:999px;
  background:transparent;
}
.cyre-del:hover{color:#fff;border-color:transparent;background:var(--cy-ui-accent)}

/* ---- 表情包管理器：单独一页，入口只有一行 ----
   管理器是一个覆盖层（.cyre-overlay--wide），高度由覆盖层自己封顶，里面的
   .cyre-manager-scroll 才负责滚动 —— 网格再长也只会在这块区域里滚，
   不会把卡片顶出面板外。卡片和文字都锁了 max-width/min-width:0 + 断词，
   窄面板下长名字也不会把格子撑破。 */
.cyre-overlay--wide{width:min(560px, calc(100vw - 48px))}
.cyre-manager{display:flex;flex-direction:column;gap:10px;min-height:0;flex:1 1 auto}
.cyre-manager-scroll{
  flex:1 1 auto;
  min-height:0;
  overflow-y:auto;
  overflow-x:hidden;
  padding-right:2px;
  display:flex;
  flex-direction:column;
  gap:10px;
}
/* 滚动容器是 flex 列，子项默认会「缩」而不是「滚」：条目一多，列表先被压扁，
   卡片就画到下面的说明文字上（世界书 279 条时一眼就看见文字叠在一起）。
   把直接子项钉成不缩放，让内容真的把容器撑高、由 overflow-y 接管。 */
.cyre-manager-scroll > *{flex:0 0 auto}
.cyre-manager-status{margin-left:auto;font-size:12px;color:var(--cy-ui-soft)}
.cyre-manager-status[data-tone="ok"]{color:#3f9d76}
.cyre-manager-status[data-tone="error"]{color:#d4518f}
/* 「看原文」的内联预览：桌面壳会把 target=_blank 的新窗口拦下来（点了像没反应），
   所以默认在这里就地展开；长文本自己滚，不把管理器撑爆。 */
.cyre-raw{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:12px;border:1px solid var(--cy-ui-line);background:var(--cy-ui-face2)}
.cyre-raw[hidden]{display:none}
.cyre-raw-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.cyre-raw-title{font-size:11.5px;color:var(--cy-ui-soft)}
.cyre-raw-actions{display:flex;gap:6px;flex-wrap:wrap}
.cyre-raw-actions .cyre-btn{font-size:11.5px;padding:3px 9px;margin:0}
.cyre-raw-body{
  margin:0;max-height:260px;overflow:auto;
  white-space:pre-wrap;word-break:break-word;
  font-size:11.5px;line-height:1.6;color:var(--cy-ui-text);
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
}
/* 「在浏览器打开」被壳拦下时，地址直接摆在点击的地方（可选中、可复制）。 */
.cyre-raw-url{
  display:block;padding:6px 8px;border-radius:8px;
  border:1px dashed var(--cy-ui-line);background:rgba(255,255,255,.5);
  font-size:11.5px;line-height:1.5;color:var(--cy-ui-text);word-break:break-all;
  user-select:text;-webkit-user-select:text;cursor:text;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
}
.cyre-raw-url[hidden]{display:none}
.cyre-entry{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  gap:8px;
  margin-top:6px;
  padding-top:12px;
  border-top:1px dashed var(--cy-ui-line);
}
.cyre-entry-info{display:flex;align-items:baseline;gap:8px;font-size:12.5px;color:var(--cy-ui-text)}
.cyre-entry-info span{font-size:11.5px;color:var(--cy-ui-soft)}
.cyre-entry .cyre-btn{margin-left:auto}
.cyre-mem-list{display:flex;flex-direction:column;gap:8px;min-height:0}
.cyre-mem-item{
  display:flex;flex-direction:column;gap:4px;
  padding:9px 11px;border-radius:12px;
  border:1px solid var(--cy-ui-line);
  background:var(--cy-ui-face2);
}
.cyre-mem-text{margin:0;font-size:12.5px;line-height:1.6;color:var(--cy-ui-text);word-break:break-word;white-space:pre-wrap}
.cyre-mem-meta{font-size:11px;line-height:1.4;color:var(--cy-ui-soft);font-variant-numeric:tabular-nums}
.cyre-mem-actions{display:flex;justify-content:flex-end;gap:6px;margin-top:2px}
.cyre-mem-actions .cyre-btn{font-size:11.5px;padding:3px 9px}
.cyre-mem-file{flex-wrap:wrap;align-items:center;gap:6px 8px;padding-top:2px}
.cyre-mem-path{
  flex:1 1 100%;min-width:0;font-size:11px;line-height:1.5;
  color:var(--cy-ui-soft);word-break:break-all;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
}

/* =====================================================================
   对话界面微调（不跟主题开关走：换掉新会话欢迎页的内置鱼 + 自带艺术字欢迎语，
   并把输入框的默认占位提示换成昔涟的招呼语）
   ===================================================================== */

/* ---- 新会话欢迎页：形象 + 艺术字欢迎语 ---- */
/* 内置文案（「探索未至之境」）和我们的形象同在一行 [class*="_headline"] 里，
   有我们的形象时把它藏掉。藏哪个 span 要按运行版来：运行版把它放在 [class*="_titleGroup"]
   里、是个没有 class 的 span（带 class 的同级是「预览版」badge）；早一些的构建则给它
   _headlineText。两种都写上；顺带把 grid 那版的首列从 34px 放开，72px 的头像才不被压扁。 */
[class*="_headline"]:has(.cyre-hero){grid-template-columns:auto}
[class*="_headline"]:has(.cyre-hero) [class*="_headlineText"],
[class*="_headline"]:has(.cyre-hero) [class*="_titleGroup"] > span:not([class]){display:none}
/* 官方那枚「预览版」徽标也一起收掉：有昔涟的形象和欢迎语时，这一行只留它们俩。 */
[class*="_headline"]:has(.cyre-hero) [class*="_previewBadge"]{display:none}
/* 整行都不接指针：这一行只剩昔涟的形象和欢迎语，点哪都不该有反应。
   写在行上（而不是只写在自己的容器上），免得宿主那层槽位外壳把点击接走。 */
[class*="_headline"]:has(.cyre-hero){pointer-events:none;user-select:none;-webkit-user-select:none}
.cyre-hero{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:12px;
  /* 这一行是纯装饰：形象点不响、文字选不中、图也拖不动。
     pointer-events / user-select 都会被继承，所以写在容器上就够；
     cursor:default 是给"手型光标"兜底（万一哪层宿主元素带了 cursor:pointer）。 */
  pointer-events:none;
  user-select:none;
  -webkit-user-select:none;
  cursor:default;
}
.cyre-hero-mark{
  display:block;
  height:72px;
  width:auto;
  max-width:96px;
  object-fit:contain;
  /* 素材本身就是带透明通道的贴纸（meme 里的 Q 版立绘），是"把图单独扣出来贴上去"的那种：
     所以这里**什么都不再画**——没有 border、没有底盘、没有 border-radius、没有遮罩，
     抠出来的轮廓自己就是边界，和背景之间没有任何过渡痕迹。
     这层投影是 drop-shadow，跟着 alpha 轮廓走（不是 box-shadow 那种方框影），
     只是让她像贴纸一样落在页面上；不想要的话删掉这一行即可。 */
  filter:drop-shadow(0 5px 12px rgba(198,110,158,.26));
  /* 不许拖拽：Chromium 里图片默认可以被拖出一个影子，这里关掉。 */
  -webkit-user-drag:none;
}
.cyre-hero-mark[data-cyre-missing="1"]{display:none}
.cyre-hero-title{
  display:inline-flex;
  align-items:baseline;
  gap:2px;
  /* 方正舒体打头（笔画细、有手写味），其次幼圆、华文琥珀；最后一定收在无衬线，
     免得哪个字重的字体没命中时掉回宋体那一类衬线字（「不要再像宋体」）。 */
  font-family:"FZShuTi","方正舒体","YouYuan","幼圆","STHupo","华文琥珀","Microsoft YaHei UI","微软雅黑",system-ui,sans-serif;
  font-size:32px;
  line-height:40px;
  font-weight:600;
  letter-spacing:1px;
}
.cyre-hero-title-text{
  /* 粉 → 白：上端是饱和的粉，越往下越浅，最后落到近白。
     这段声明和设置页里那个文本框共用同一份（HERO_TITLE_CSS_DEFAULT）：
     那边填的就是这里的内容，改哪行改哪行。 */
${HERO_TITLE_CSS_DEFAULT}
}
@supports not (background-clip:text){
  .cyre-hero-title-text{background:none;color:#d1538f;-webkit-text-fill-color:currentColor;text-shadow:0 1px 0 rgba(255,255,255,.8)}
}
.cyre-hero-note{
  font-family:inherit;
  font-size:.86em;
  color:#e0629f;
  -webkit-text-fill-color:currentColor;
  animation:cyre-note-float 2.8s ease-in-out infinite;
}
@keyframes cyre-note-float{
  0%,100%{transform:translateY(0) rotate(-7deg)}
  50%{transform:translateY(-5px) rotate(7deg)}
}
@media (prefers-reduced-motion: reduce){
  .cyre-hero-note{animation:none}
}
/* ---- 窄屏（手机 / 分屏 / 桌面小窗）----
   欢迎页那一行是「头像 + 32px 艺术字」，在 360px 宽的屏上会整行顶出去。
   窄屏时缩字号、允许换行、把形象收小；覆盖层也用满可用宽度。 */
@media (max-width: 620px){
  body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-hero{
    flex-wrap:wrap;
    gap:6px 8px;
    max-width:calc(100vw - 28px);
    padding:0 4px;
  }
  body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-hero-mark{height:52px;max-width:64px}
  body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-hero-title{
    flex-wrap:wrap;
    justify-content:center;
    max-width:100%;
    font-size:clamp(19px, 6.2vw, 26px);
    line-height:1.32;
    letter-spacing:.5px;
  }
  body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-hero-title-text{
    -webkit-text-stroke:.8px #e8699f;
    overflow-wrap:anywhere;
  }
  body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-hero-note{font-size:.8em}
  .cyre-overlay{
    width:calc(100vw - 20px);
    max-width:calc(100vw - 20px);
    max-height:calc(100vh - 28px);
    padding:14px 12px;
  }
  .cyre-overlay--wide{width:calc(100vw - 20px)}
}
/* 横屏手机 / 很矮的窗口：欢迎页只留一句能看的话，不再和输入框抢高度。 */
@media (max-height: 480px){
  body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-hero-mark{height:44px;max-width:56px}
  body[data-dsh-cyrene][data-cyrene-skin="on"] .cyre-hero-title{font-size:clamp(17px, 4.6vw, 22px);line-height:1.2}
}

/* ---- 输入框占位提示 ---- */
/* 可见的那句占位提示是 [data-composer-input] 的紧邻兄弟 [data-composer-placeholder]
   （宿主可在其中渲染默认纯文本或插槽内容）。把原字染成透明，再用自己的 ::after 写一句。
   闸门开在兄弟节点的 data-placeholder 前缀上：只有「默认」与「欢迎页默认」这两种
   文案会被换掉，「会话不可用 / 父会话已离线 / 排队插话 / 计划模式 / 选择工作区」
   这些状态提示原样保留。纯 CSS：不动 DOM、不碰宿主词典。 */
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="发消息或创建任务"] + [data-composer-placeholder],
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="描述你想要构建的内容"] + [data-composer-placeholder],
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="Message or run a task"] + [data-composer-placeholder],
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="Describe what you want to build"] + [data-composer-placeholder]{color:transparent}
/* 插槽里的带色文字、快捷键等有自己的样式。让整个子树透明，保留宿主占位的定位与输入法显隐。 */
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="发消息或创建任务"] + [data-composer-placeholder] > *,
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="描述你想要构建的内容"] + [data-composer-placeholder] > *,
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="Message or run a task"] + [data-composer-placeholder] > *,
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="Describe what you want to build"] + [data-composer-placeholder] > *{opacity:0}
/* 透明的那串原字仍然占着宽度：直接往后接一句会被它顶到右边去（欢迎页那版容器是
   -webkit-box + 两行 clamp，还会把新文案挤到第二行）。所以把新文案绝对定位钉回
   容器左上角——那正是原字的起点，也就和输入的文字同一个左边距。 */
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="发消息或创建任务"] + [data-composer-placeholder]::after,
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="描述你想要构建的内容"] + [data-composer-placeholder]::after,
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="Message or run a task"] + [data-composer-placeholder]::after,
body[data-dsh-cyrene] [data-composer-input][data-placeholder^="Describe what you want to build"] + [data-composer-placeholder]::after{
  content:"${PLACEHOLDER_TEXT}";
  position:absolute;
  left:0;
  top:0;
  text-align:left;
  white-space:nowrap;
  /* 明写一套无衬线：这句是中文，掉进衬线字库里就会像宋体 */
  font-family:"Microsoft YaHei UI","微软雅黑","PingFang SC","Hiragino Sans GB","Noto Sans SC",system-ui,sans-serif;
  font-size:inherit;
  line-height:inherit;
  color:var(--dsw-alias-label-caption, rgba(120,90,110,.78));
}
`;

    // ---------------------------------------------------------------------
    // 状态：客户端只缓存一份，真正的真相在宿主半
    // ---------------------------------------------------------------------
    const state = {
      persona: "", enabled: true, theme: true, stickers: true, rev: 0,
      /** 聊天里贴图的最大边长（px）：落到 body 上的 --cyre-sticker-size。 */
      stickerSize: 96,
      defaultPersona: "", statePath: "",
      /** 插件自己的版本号（宿主半从 package.json 读出来带过来的，只用于显示）。 */
      pluginVersion: "",
      /**
       * 新会话欢迎页：形象路径 / 欢迎语 / 欢迎语的自定义 CSS 都以宿主半的
       * state.hero 为准，这里只留一份可读的缓存（形象字节仍由 /cyrene/hero 发）。
       * heroStamp 是那张图的版本戳，换图后 <img> 的地址要跟着变，否则会用旧缓存。
       */
      heroTitle: "", heroImage: "", heroCss: "", heroStamp: "", heroReady: true,
      /** 是否接管欢迎页（关掉＝撤掉槽位注册，用 DSH 自己的鱼 + 「探索未至之境」）。 */
      heroEnabled: true,
      defaultHero: { image: "", title: "", css: "", enabled: true },
      /**
       * 整页背景图。current 是"锚点图"的文件名（空串＝按目录顺序第一张），
       * dim 是色纱浓度（越大越淡），rotate/interval 决定要不要自己换下一张。
       * 深浅色与背景图不绑定：外观走宿主主题服务，背景只看 current。
       * 轮换只发生在页面里，不会每次换图都回写宿主（省得写盘写不停）。
       */
      background: { enabled: true, current: "", rotate: false, interval: 90, dim: 0.6 },
    };
    /** 背景图清单（宿主半扫 Background/ 得来的快照）。 */
    let backgroundItems = [];
    let backgroundNote = "";
    /** 当前铺在页面上的那张在清单里的下标（轮换会推着它走）。 */
    let backgroundIndex = 0;
    /** 背景层与轮换定时器（都是模块级：刷新与轮换只动这一份）。 */
    let backgroundLayer = null;
    let rotationTimer = null;
    /** 上一次"按锚点铺图"的凭据：锚点或清单变了才重铺，免得把轮换进度拽回去。 */
    let backgroundAnchor = null;
    /**
     * 背景状态是否已经知道（`/cyrene/state` 回来，或明确失败）。
     * 清单和状态是两条并发请求：清单先到时 `state.background.current` 还是空串，
     * 直接按第一张铺会先闪一张错的图，等状态回来才换成锚点那张。知道该铺哪张
     * 之前只留渐变底——状态读不到时也放行，退回第一张。
     */
    /** 表情包清单（宿主半读包内 stickers.json 得来的快照）。 */
    let stickerItems = [];
    let stickerNote = "";
    let ready = false;
    // 初始状态加载成功或失败前，不使用默认锚点绘制背景。
    let initialStateSettled = false;
    let initialStateLoad = null;
    let failure = null;
    const watchers = new Set();
    /** 有未保存编辑的编辑器：外部同步要避开它们，免得盖掉正在写的东西。 */
    const pendingEdits = new Set();
    /** 欢迎语自定义 CSS 的那张 <style>：和主题样式分开，清空即还原。 */
    let heroStyleTag = null;
    /** 欢迎页槽位组件与它的注册 disposer（关掉开关时要撤掉，兜底才回来）。 */
    let heroComponent = null;
    let heroSlotDisposer = null;

    function log(level, message, error) {
      const emit = console[level] || console.log;
      if (error === undefined) emit("[" + PACKAGE_ID + "] " + message);
      else emit("[" + PACKAGE_ID + "] " + message, error);
    }

    function notify() {
      watchers.forEach((fn) => {
        try {
          fn();
        } catch (error) {
          log("error", "界面刷新失败", error);
        }
      });
    }

    /**
     * 欢迎页形象的地址。<img> 的 src 不会因为换图而变，浏览器就会一直端缓存里的
     * 旧图，所以带上宿主半算的版本戳（字节数 + mtime）：换图即换地址。
     */
    function heroSrc() {
      const base = new URL(HERO_PATH, document.baseURI).href;
      if (state.heroStamp === "") return base;
      return base + "?v=" + encodeURIComponent(state.heroStamp);
    }

    /**
     * 欢迎语怎么拆：末尾若是音符（♪ ♫ 🎵 🎶），它单独一个 span 自己晃。
     * 欢迎语不 trim，所以音符后面可能还跟着空格（"……吧♪  "）——把那段空白
     * 还给文字、音符照样认得出来，前后空格也不会被吃掉。
     */
    function splitHeroTitle(raw) {
      const title = typeof raw === "string" && raw !== "" ? raw : HERO_TITLE_FALLBACK;
      const parts = /^(.*?)([\u266A\u266B\u{1F3B5}\u{1F3B6}])(\s*)$/u.exec(title);
      if (parts === null) return { text: title, note: "" };
      return { text: parts[1] + parts[3], note: parts[2] };
    }

    /**
     * 用户写的那段 CSS 怎么落地：
     *  - 只写声明（`font-size:40px;`）→ 套到欢迎语那段字上，最省心、也不会误伤别处；
     *  - 含 `{` 的当成整条规则原样追加（想动整行 / 形象 / 伪元素时用，作用域自负）。
     * 两档都写进独立的一张 <style>：清空即还原，也不会跟主题样式互相打架。
     */
    function heroCssText(raw) {
      const text = typeof raw === "string" ? raw.trim() : "";
      if (text === "") return "";
      return text.indexOf("{") !== -1 ? text : ".cyre-hero-title-text{" + text + "}";
    }

    /** 把 state.heroCss 落到那张 <style> 上；开机、同步、保存后都走这里。 */
    function applyHeroCss() {
      if (heroStyleTag !== null) heroStyleTag.textContent = heroCssText(state.heroCss);
    }

    /**
     * 只比"声明本身"，不管换行、缩进与多余分号：
     * 用户把默认那段原样存回来时，按空串存（＝继续跟着插件默认走）。
     */
    function squashCss(text) {
      return String(text).replace(/\s+/g, " ").replace(/\s*;\s*/g, ";").replace(/;+$/, "").trim();
    }

    /** 文本框内容 → 要写进状态的那份：和默认一模一样就当空串。 */
    function normalizeHeroCss(raw) {
      const text = typeof raw === "string" ? raw.trim() : "";
      if (text === "") return "";
      return squashCss(text) === squashCss(HERO_TITLE_CSS_DEFAULT) ? "" : text;
    }

    /**
     * 挂 / 撤欢迎页的槽位注册。
     *
     * 槽位是 `single`：只要还有一条注册（哪怕优先级更低），宿主就不会渲染自己的
     * 兜底 —— 想回到 DSH 自己的鱼 + 「探索未至之境」，唯一干净的办法是把注册撤掉。
     * `slots.inject()` 返回的 disposer 管的就是"这一次注册"的生命周期，所以自己
     * 拿着它：关掉时调一次，重新打开时再注一次。
     */
    function syncHeroSlot(enabled) {
      const ctx = hostCtx;
      if (ctx === null || !ctx.slots || typeof ctx.slots.inject !== "function" || heroComponent === null) return;
      if (enabled === true) {
        if (heroSlotDisposer !== null) return;
        try {
          const dispose = ctx.slots.inject(HERO_SLOT, () => {
            try {
              return ctx.slots.register({ name: HERO_SLOT, priority: -1 }, heroComponent);
            } catch (error) {
              log("warn", "欢迎页槽位注册失败，跳过（主题其余部分照常）", error);
              return () => {};
            }
          });
          heroSlotDisposer = typeof dispose === "function" ? dispose : () => {};
        } catch (error) {
          log("warn", "欢迎页槽位注入失败，跳过（主题其余部分照常）", error);
          heroSlotDisposer = null;
        }
        return;
      }
      if (heroSlotDisposer === null) return;
      try {
        heroSlotDisposer();
      } catch (error) {
        log("warn", "撤掉欢迎页槽位失败（重载插件行即可）", error);
      }
      heroSlotDisposer = null;
    }

    function endpoint() {
      return new URL(API_PATH, document.baseURI).href;
    }

    /**
     * 读写宿主半的 fenced 路由；非 {ok:true,value} 的信封一律当失败。
     * POST 一律带上"我读到的是哪一版"（rev），宿主据此拒绝过期写入；
     * 失败时把宿主的错误码挂在 error.code 上，交给调用方决定要不要重新载入。
     */
    async function request(method, patch) {
      const response = await fetch(endpoint(), method === "POST"
        ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(Object.assign({ rev: state.rev }, patch || {})),
        }
        : { method: "GET" });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload === null || payload.ok !== true || !payload.value) {
        const message = payload && payload.error && payload.error.message
          ? payload.error.message
          : "HTTP " + response.status;
        const error = new Error(message);
        if (payload && payload.error && payload.error.code) error.code = payload.error.code;
        throw error;
      }
      return payload.value;
    }

    function absorb(value) {
      if (typeof value.persona === "string") state.persona = value.persona;
      if (typeof value.enabled === "boolean") state.enabled = value.enabled;
      if (typeof value.theme === "boolean") state.theme = value.theme;
      if (typeof value.stickers === "boolean") state.stickers = value.stickers;
      if (Number.isFinite(value.stickerSize)) state.stickerSize = value.stickerSize;
      if (value.hero !== null && typeof value.hero === "object") {
        const hero = value.hero;
        if (typeof hero.title === "string") state.heroTitle = hero.title;
        if (typeof hero.css === "string") state.heroCss = hero.css;
        if (typeof hero.image === "string") state.heroImage = hero.image;
        if (typeof hero.stamp === "string") state.heroStamp = hero.stamp;
        if (typeof hero.ready === "boolean") state.heroReady = hero.ready;
        if (typeof hero.enabled === "boolean") state.heroEnabled = hero.enabled;
      }
      if (value.defaultHero !== null && typeof value.defaultHero === "object") {
        const fallback = value.defaultHero;
        state.defaultHero = {
          image: typeof fallback.image === "string" ? fallback.image : "",
          title: typeof fallback.title === "string" ? fallback.title : "",
          css: typeof fallback.css === "string" ? fallback.css : "",
          enabled: fallback.enabled !== false,
        };
      }
      if (value.background !== null && typeof value.background === "object") {
        const bg = value.background;
        if (typeof bg.enabled === "boolean") state.background.enabled = bg.enabled;
        if (typeof bg.current === "string") state.background.current = bg.current;
        if (typeof bg.rotate === "boolean") state.background.rotate = bg.rotate;
        if (Number.isFinite(bg.interval)) state.background.interval = bg.interval;
        if (Number.isFinite(bg.dim)) state.background.dim = bg.dim;
      }
      if (Number.isInteger(value.rev) && value.rev >= 0) state.rev = value.rev;
      if (typeof value.defaultPersona === "string") state.defaultPersona = value.defaultPersona;
      if (typeof value.statePath === "string") state.statePath = value.statePath;
      if (typeof value.version === "string") state.pluginVersion = value.version;
      ready = true;
      failure = null;
      // 欢迎语的自定义 CSS 跟着快照走：别的窗口改过、或刚保存过，都在这里落地。
      applyHeroCss();
      // 接管开关同理：关掉就把槽位注册撤掉，宿主自己的欢迎页回来。
      syncHeroSlot(state.heroEnabled);
    }

    /** 主题开关落到 body 属性上；样式表只认 on。贴图大小与色纱浓度落到 CSS 变量上。 */
    function applySkin() {
      if (!document.body) return;
      document.body.setAttribute(SKIN_ATTR, state.theme ? "on" : "off");
      const size = Number.isFinite(state.stickerSize) ? Math.round(state.stickerSize) : 96;
      document.body.style.setProperty("--cyre-sticker-size", size + "px");
      applyBackground();
    }

    /** 把设置页里点选的文件读成 data URL（FileReader 在渲染进程里是同步可用的）。 */
    function readAsDataUrl(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
        reader.readAsDataURL(file);
      });
    }

    /**
     * 上传 / 删除自定义表情包：都走宿主半的 fenced 路由，成功回一份新快照。
     * 返回前顺手把新状态吸进 state（rev 也跟着 +1），调用方直接重画即可。
     */
    async function postStickers(action, payload) {
      const url = new URL(STICKERS_PATH + action, document.baseURI).href;
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.assign({ rev: state.rev }, payload || {})),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || body === null || body.ok !== true || !body.value) {
        const message = body && body.error && body.error.message
          ? body.error.message
          : "HTTP " + response.status;
        const error = new Error(message);
        if (body && body.error && body.error.code) error.code = body.error.code;
        throw error;
      }
      if (body.value.state) absorb(body.value.state);
      if (body.value.stickers) applyStickers(body.value.stickers);
      notify();
      return body.value;
    }

    /**
     * 背景图的上传 / 删除：和 /stickers 那两条一样，写操作必须带 rev；
     * 宿主回一份新状态 + 新清单，客户端整体吸收后重铺。
     */
    async function postBackgrounds(action, payload) {
      const url = new URL(BACKGROUNDS_PATH + action, document.baseURI).href;
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.assign({ rev: state.rev }, payload || {})),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || body === null || body.ok !== true || !body.value) {
        const message = body && body.error && body.error.message
          ? body.error.message
          : "HTTP " + response.status;
        const error = new Error(message);
        if (body && body.error && body.error.code) error.code = body.error.code;
        throw error;
      }
      if (body.value.state) absorb(body.value.state);
      if (body.value.backgrounds) applyBackgrounds(body.value.backgrounds);
      applySkin();
      notify();
      return body.value;
    }

    /**
     * 传一张自己的图当欢迎页形象（POST /cyrene/hero，body 是 data URL）。
     * 宿主回整份快照：换了形象之后 /cyrene/hero 的版本戳也会变，地址跟着刷新。
     */
    async function postHero(payload) {
      const url = new URL(HERO_PATH, document.baseURI).href;
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.assign({ rev: state.rev }, payload || {})),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || body === null || body.ok !== true || !body.value) {
        const message = body && body.error && body.error.message
          ? body.error.message
          : "HTTP " + response.status;
        const error = new Error(message);
        if (body && body.error && body.error.code) error.code = body.error.code;
        throw error;
      }
      if (body.value.state) absorb(body.value.state);
      notify();
      return body.value;
    }

    // ---------------------------------------------------------------------
    // 活页面取证（诊断旁路）
    // 桌面外壳的活页面在受限沙箱里既截不了图、也没有 DOM 读取通道，皮肤出现
    // 视觉问题时只能让页面自己把「谁带了 backdrop-filter、谁是大面积半透明」
    // 报给宿主（POST /cyrene/report，只存宿主内存）。任何一步失败都只是少一份
    // 诊断，绝不打扰主题与人格。
    // ---------------------------------------------------------------------
    const REPORT_ATTRS = [
      "data-slot", "data-dockkit-pane", "data-dockkit-float", "data-dockkit-host",
      "data-sidebar-right-panel", "data-sidebar-right-open", "data-shell-overlay", "role",
    ];

    /** 把元素描述成一行可读的标签（tag + 关键属性 + class/id）。 */
    function describeElement(el) {
      const parts = [];
      for (const name of REPORT_ATTRS) {
        const value = el.getAttribute ? el.getAttribute(name) : null;
        // 空字符串是布尔属性的常态（data-shell-overlay=""），照样要报出来。
        if (value === null || value === undefined) continue;
        parts.push(value === "" ? name : name + "=" + String(value).slice(0, 60));
      }
      const cls = el.getAttribute ? el.getAttribute("class") : null;
      if (cls) parts.push("class=" + String(cls).slice(0, 90));
      const id = el.getAttribute ? el.getAttribute("id") : null;
      if (id) parts.push("id=" + String(id).slice(0, 40));
      return el.tagName.toLowerCase() + (parts.length ? "[" + parts.join(" ") + "]" : "");
    }

    /** 从 CSS 颜色里抠出 alpha（不认识就当 1：宁可漏报，也不误报）。 */
    function alphaOf(color) {
      if (typeof color !== "string") return 1;
      const trimmed = color.trim();
      if (/^transparent$/i.test(trimmed)) return 0;
      const match = trimmed.match(/rgba?\(([^)]+)\)/);
      if (match === null) return 1;
      const parts = match[1].split(",").map((piece) => piece.trim());
      if (parts.length < 4) return 1;
      const alpha = Number(parts[3]);
      return Number.isFinite(alpha) ? alpha : 1;
    }

    /**
     * 扫一遍 body 下的元素，挑出「可能造成发糊」的：
     * 带 backdrop-filter 的，以及面积占视口 ≥15% 且背景半透明的。
     */
    function collectReport() {
      const body = document.body;
      if (!body) return null;
      const view = typeof window !== "undefined" ? window : null;
      const width = view && Number.isFinite(view.innerWidth) ? view.innerWidth : 0;
      const height = view && Number.isFinite(view.innerHeight) ? view.innerHeight : 0;
      const viewport = Math.max(1, width * height);
      const read = view && typeof view.getComputedStyle === "function" ? view.getComputedStyle.bind(view) : null;
      const entries = [];
      const queue = [body];
      while (queue.length > 0 && queue.length < 4000) {
        const el = queue.shift();
        if (el.children) for (const child of Array.from(el.children)) queue.push(child);
        if (read === null || typeof el.getBoundingClientRect !== "function") continue;
        const style = read(el);
        if (!style) continue;
        const blur = String(style.backdropFilter || style.webkitBackdropFilter || "none");
        const background = String(style.backgroundColor || "");
        const rect = el.getBoundingClientRect();
        const area = Math.max(0, Math.round(rect.width * rect.height));
        const share = Math.round((area / viewport) * 100);
        const alpha = alphaOf(background);
        const blurred = blur !== "" && blur !== "none";
        if (!blurred && !(alpha < 1 && share >= 15)) continue;
        entries.push({
          el: describeElement(el),
          blur: blurred ? blur : null,
          bg: background,
          alpha: Math.round(alpha * 100) / 100,
          share,
          rect: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)],
          position: style.position,
          visibility: style.visibility,
          zIndex: style.zIndex,
          opacity: style.opacity,
        });
      }
      entries.sort((a, b) => b.share - a.share);
      // 注意：这里刻意不带时间戳 —— 时间戳由 pushReport 在真正上报时加上，
      // 好让「内容没变就不重复上报」的去重真的成立。
      return {
        kind: "cyrene-dom-report",
        theme: state.theme === true,
        viewport: [width, height],
        blurCount: entries.filter((entry) => entry.blur !== null).length,
        entries: entries.slice(0, 60),
      };
    }

    let lastReportJson = "";
    let reportTimer = null;

    /** 上报一份取证；内容与上次相同就不重复发（force 用来抓开机快照）。 */
    async function pushReport(force) {
      const report = collectReport();
      if (report === null) return;
      const text = JSON.stringify(report);
      if (force !== true && text === lastReportJson) return;
      lastReportJson = text;
      const body = JSON.stringify({ ...report, at: new Date().toISOString() });
      try {
        const response = await fetch(new URL(REPORT_PATH, document.baseURI).href, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
        // 宿主半还是旧构建时这条路由不存在（404）：清掉去重标记，
        // 这样插件行重载之后无需再刷新页面也能把报告补上。
        if (response !== undefined && response !== null && response.ok === false) lastReportJson = "";
      } catch (error) {
        lastReportJson = "";
        log("warn", "取证上报失败（不影响主题）", error);
      }
    }

    async function load(force) {
      if (!initialStateSettled && initialStateLoad !== null) return initialStateLoad;
      if (ready && force !== true) return;
      const work = (async () => {
        try {
          absorb(await request("GET"));
        } catch (error) {
          failure = error;
          log("warn", "读不到宿主设置（" + endpoint() + "），先用本地默认值", error);
        } finally {
          initialStateSettled = true;
        }
        applySkin();
        notify();
      })();
      if (!initialStateSettled) initialStateLoad = work;
      return work;
    }

    /** 把宿主半给的清单快照吸进本地缓存（含缺失 / 解析失败的提示）。 */
    function applyStickers(value) {
      stickerItems = Array.isArray(value.items) ? value.items : [];
      const missing = Array.isArray(value.missing) ? value.missing.length : 0;
      if (missing > 0) stickerNote = "，另有 " + missing + " 个文件没找到";
      else if (value.error) stickerNote = "（清单解析失败）";
      else stickerNote = "";
      sweepBrokenStickers();
    }

    /**
     * 从 `alt="昔涟·捧心"` 里取出名字，回查清单里的 id。
     * 聊天里的贴图是 Markdown 的绝对路径，alt 是名字；名字→id 比路径可靠。
     */
    function stickerIdOfAlt(alt) {
      const raw = typeof alt === "string" ? alt : "";
      if (!raw.startsWith(STICKER_ALT_PREFIX)) return "";
      const name = raw.slice(STICKER_ALT_PREFIX.length).trim();
      if (name === "") return "";
      const hit = stickerItems.find((item) => item !== null && typeof item === "object" &&
        typeof item.label === "string" && item.label.trim() === name);
      return hit !== undefined && typeof hit.id === "string" ? hit.id : "";
    }

    /**
     * 一张聊天贴图加载失败时的兜底：按 alt 找回 id，改用宿主半的字节路由再试一次。
     * 路由只服务包内文件，不依赖路径写法，也不受 `file://` 策略影响。
     * 每张图只重试一次（打 `data-cyre-sticker-retry` 记号），避免死循环。
     */
    function repairStickerImage(img) {
      if (img === null || typeof img !== "object") return false;
      if (typeof img.getAttribute !== "function" || typeof img.setAttribute !== "function") return false;
      if (img.getAttribute("data-cyre-sticker-retry") === "1") return false;
      const id = stickerIdOfAlt(img.getAttribute("alt"));
      if (id === "") return false;
      img.setAttribute("data-cyre-sticker-retry", "1");
      img.setAttribute("src", new URL(STICKER_PATH + "/" + encodeURIComponent(id), document.baseURI).href);
      return true;
    }

    /** 扫一遍已经失败过的贴图（`complete` 了但 `naturalWidth` 还是 0）。 */
    function sweepBrokenStickers() {
      let list = [];
      try {
        list = document.querySelectorAll('img[alt^="' + STICKER_ALT_PREFIX + '"]') ?? [];
      } catch (error) {
        list = [];
      }
      for (const img of list) {
        if (img === null || img === undefined) continue;
        if (img.complete === true && img.naturalWidth === 0) repairStickerImage(img);
      }
    }

    /**
     * 读宿主半的表情包清单（包内 stickers.json + 用户自添加的那些）。
     * 失败只影响这块预览，不影响人格与主题。
     */
    async function loadStickers() {
      try {
        const response = await fetch(new URL(STICKERS_PATH, document.baseURI).href, { method: "GET" });
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload === null || payload.ok !== true || !payload.value) {
          throw new Error("HTTP " + response.status);
        }
        applyStickers(payload.value);
      } catch (error) {
        stickerItems = [];
        stickerNote = "（宿主未响应）";
        log("warn", "读不到表情包清单（不影响主题与人格）", error);
      }
      notify();
    }

    /**
     * 背景层：整页固定在最底层的一层，里面两张 .cyre-bg-img 轮流当"当前图"
     * （换图时新的淡入、旧的淡出，所以不用重建 DOM）+ 一层色纱。
     * 只在 body 上挂一个元素（z-index:-1、pointer-events:none），卸载时整块摘掉。
     */
    function ensureBackgroundLayer() {
      if (backgroundLayer !== null) return backgroundLayer;
      const el = document.createElement("div");
      el.className = "cyre-bg";
      el.setAttribute("aria-hidden", "true");
      const first = document.createElement("div");
      first.className = "cyre-bg-img";
      const second = document.createElement("div");
      second.className = "cyre-bg-img";
      const veil = document.createElement("div");
      veil.className = "cyre-bg-veil";
      el.append(first, second, veil);
      document.body.appendChild(el);
      backgroundLayer = { el, imgs: [first, second], active: 0 };
      return backgroundLayer;
    }

    /**
     * 现在该铺哪一张：只看 `state.background.current`（用户点的那张起点）。
     * 深浅色与背景图**不绑定**——外观归外观、背景归背景，各按各的喜好选。
     */
    function effectiveAnchor() {
      return typeof state.background.current === "string" ? state.background.current : "";
    }

    /** 锚点图在清单里的下标：找不到（被删了 / 还没读过清单）就用第一张。 */
    function anchoredIndex() {
      if (backgroundItems.length === 0) return -1;
      const anchor = effectiveAnchor();
      if (anchor !== "") {
        const found = backgroundItems.findIndex((item) => item.id === anchor);
        if (found >= 0) return found;
      }
      return 0;
    }

    /**
     * 把第 index 张铺上去（下标越界就绕回来）。fade 为 false 时不叠旧图，
     * 首屏直接亮起、不闪一下渐变。
     */
    function showBackground(index, fade) {
      if (backgroundItems.length === 0) return;
      const count = backgroundItems.length;
      const item = backgroundItems[((index % count) + count) % count];
      const layer = ensureBackgroundLayer();
      backgroundIndex = backgroundItems.indexOf(item);
      const next = 1 - layer.active;
      const img = layer.imgs[next];
      const src = backgroundSrc(item);
      img.style.backgroundImage = 'url("' + src + '")';
      // 手机外壳（dsh-mobile-apk）上出现过"图不出"的报告：这里探一次字节能不能取到。
      // CSS 背景的加载失败不会冒到 JS，只能靠这个 <img> 探针把失败记进日志。
      if (typeof Image === "function") {
        const probe = new Image();
        probe.onerror = () => log("warn", "背景图取不到：" + src);
        probe.src = src;
      }
      if (fade === true) layer.imgs[layer.active].removeAttribute("data-active");
      else for (const one of layer.imgs) one.removeAttribute("data-active");
      img.setAttribute("data-active", "1");
      layer.active = next;
    }

    function stopRotation() {
      if (rotationTimer !== null) clearInterval(rotationTimer);
      rotationTimer = null;
    }

    /** 轮换：只换页面上的图，不回写宿主（current 是用户手选的锚点，别被轮换推着走）。 */
    function startRotation() {
      stopRotation();
      if (backgroundItems.length < 2 || typeof setInterval !== "function") return;
      const seconds = Number.isFinite(state.background.interval) ? state.background.interval : BG_INTERVAL_FALLBACK;
      rotationTimer = setInterval(() => {
        showBackground(backgroundIndex + 1, true);
        notify();
      }, Math.max(BG_INTERVAL_MIN, seconds) * 1000);
      if (rotationTimer && typeof rotationTimer.unref === "function") rotationTimer.unref();
    }

    /**
     * 背景的总开关：跟着主题开关走（关掉主题就回到原生外观，图片也没地方透出来）。
     * 图还没读回来（清单为空）时整层不显示，页面上就是原来的粉白渐变。
     * 只有"锚点变了 / 清单变了"才重铺——否则会把轮换走的进度拽回去。
     */
    function applyBackground() {
      if (!document.body) return;
      const bg = state.background;
      const dim = Number.isFinite(bg.dim) ? bg.dim : BG_DIM_FALLBACK;
      document.body.style.setProperty("--cyre-bg-dim", String(dim));
      const on = initialStateSettled && state.theme === true && bg.enabled === true && backgroundItems.length > 0;
      document.body.setAttribute("data-cyre-bg", on ? "on" : "off");
      if (!on) {
        stopRotation();
        return;
      }
      const anchor = effectiveAnchor();
      const listKey = backgroundItems.map((item) => item.id).join("|") + "#" + anchor;
      if (backgroundAnchor === null
        || backgroundAnchor.listKey !== listKey
        || backgroundAnchor.anchorId !== anchor) {
        showBackground(anchoredIndex(), false);
        backgroundAnchor = { listKey, anchorId: anchor };
      }
      if (bg.rotate === true) startRotation();
      else stopRotation();
    }

    /** 把宿主半给的背景清单吸进本地缓存（含目录读不到 / 空的提示）。 */
    function applyBackgrounds(value) {
      backgroundItems = Array.isArray(value.items) ? value.items : [];
      if (value.error) backgroundNote = "（Background/ 读不出来）";
      else if (backgroundItems.length === 0) backgroundNote = "（Background/ 里还没有图）";
      else backgroundNote = "";
    }

    /**
     * 读背景清单（Background/ 的扫描结果）。每次都带 reload=1：
     * 这一份真相在磁盘上（用户随时往文件夹里丢图），宿主进程活得比页面久，
     * 不强制重扫的话刷新页面也看不到新图。
     * 失败或为空只影响这块：页面照旧是渐变底，主题与人格不受影响。
     */
    async function loadBackgrounds() {
      try {
        const url = new URL(BACKGROUNDS_PATH, document.baseURI);
        url.searchParams.set("reload", "1");
        const response = await fetch(url.href, { method: "GET" });
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload === null || payload.ok !== true || !payload.value) {
          throw new Error("HTTP " + response.status);
        }
        applyBackgrounds(payload.value);
      } catch (error) {
        backgroundItems = [];
        backgroundNote = "（宿主未响应）";
        log("warn", "读不到背景清单（不影响主题与人格）", error);
      }
      applyBackground();
      notify();
    }

    // ---------------------------------------------------------------------
    // 长期记忆：真相在宿主半的 cyrene-memory.json，这里只负责读写与展示。
    // 记忆不进 state（它有自己的 rev），所以单独一份缓存、单独一条 POST。
    // ---------------------------------------------------------------------
    let memoryBook = { error: null, enabled: true, rev: 0, count: 0, items: [] };

    /** 把宿主给的快照吸进本地缓存（字段一律兜底，老宿主少给字段也不崩）。 */
    function applyMemories(value) {
      memoryBook = {
        error: typeof value.error === "string" ? value.error : null,
        enabled: value.enabled !== false,
        rev: Number.isInteger(value.rev) ? value.rev : 0,
        count: Number.isInteger(value.count) ? value.count : (Array.isArray(value.items) ? value.items.length : 0),
        path: typeof value.path === "string" ? value.path : "",
        items: Array.isArray(value.items) ? value.items : [],
      };
    }

    async function loadMemories(reload) {
      try {
        const url = new URL(MEMORY_PATH, document.baseURI);
        if (reload === true) url.searchParams.set("reload", "1");
        const response = await fetch(url.href, { method: "GET" });
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload === null || payload.ok !== true || !payload.value) {
          throw new Error("HTTP " + response.status);
        }
        applyMemories(payload.value);
      } catch (error) {
        memoryBook = { ...memoryBook, error: "读取长期记忆失败，请重新载入。" };
        log("warn", "读不到长期记忆（不影响主题与人格）", error);
      }
      notify();
      return memoryBook.error === null;
    }

    /** 让宿主在文件管理器里定位记忆文件（不回快照，所以单独走一条）。 */
    async function revealMemoryFile() {
      const url = new URL(MEMORY_PATH + "/reveal", document.baseURI);
      const response = await fetch(url.href, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = await response.json().catch(() => null);
      if (body === null || body.ok !== true) {
        const code = body && body.error && body.error.code ? body.error.code : "HTTP " + response.status;
        const error = new Error(code);
        error.code = code;
        throw error;
      }
      return body.value ?? null;
    }

    /** 一个动作一条 POST；宿主回整份快照，直接顶掉本地缓存。 */
    async function postMemory(action, payload) {
      const url = new URL(MEMORY_PATH, document.baseURI);
      const response = await fetch(url.href, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.assign({ rev: memoryBook.rev, action }, payload || {})),
      });
      const body = await response.json().catch(() => null);
      if (body !== null && body.ok === true && body.value) {
        applyMemories(body.value);
        notify();
        return body.value;
      }
      const code = body && body.error && body.error.code ? body.error.code : "HTTP " + response.status;
      const error = new Error(body && body.error && body.error.message ? body.error.message : code);
      error.code = code;
      if (body && body.value && (code === "stale" || code === "memory-read-failed")) {
        applyMemories(body.value);
        notify();
        error.refreshed = memoryBook.error === null;
      } else if (code === "stale") {
        error.refreshed = await loadMemories();
      }
      throw error;
    }

    // ---------------------------------------------------------------------
    // 世界书：真相在宿主半的 cyrene-worldbook.json（几十万字，只在需要时取）。
    // 这一侧只拿「条目索引」，正文从不进浏览器内存——省内存也免得列表卡顿。
    // ---------------------------------------------------------------------
    let worldbookBook = {
      error: null,
      count: 0,
      version: "",
      fetchedAt: "",
      path: "",
      source: "",
      characters: [],
      categories: [],
      entries: [],
    };

    /** 吸一份宿主快照，字段一律兜底。 */
    function applyWorldbook(value) {
      worldbookBook = {
        error: typeof value.error === "string" ? value.error : null,
        count: Number.isInteger(value.count) ? value.count : (Array.isArray(value.entries) ? value.entries.length : 0),
        version: typeof value.version === "string" ? value.version : "",
        fetchedAt: typeof value.fetchedAt === "string" ? value.fetchedAt : "",
        path: typeof value.path === "string" ? value.path : "",
        source: typeof value.source === "string" ? value.source : "",
        characters: Array.isArray(value.characters) ? value.characters : [],
        categories: Array.isArray(value.categories) ? value.categories : [],
        entries: Array.isArray(value.entries) ? value.entries : [],
      };
    }

    async function loadWorldbook(reload) {
      try {
        const url = new URL(WORLDBOOK_PATH, document.baseURI);
        if (reload === true) url.searchParams.set("reload", "1");
        const response = await fetch(url.href, { method: "GET" });
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload === null || payload.ok !== true || !payload.value) {
          throw new Error("HTTP " + response.status);
        }
        applyWorldbook(payload.value);
      } catch (error) {
        worldbookBook = { ...worldbookBook, error: "（宿主未响应）", count: 0, entries: [], characters: [] };
        log("warn", "读不到世界书（不影响主题与人格）", error);
      }
      notify();
    }

    /** 一个动作一条 POST：reload / clear / fetch。宿主回整份索引。 */
    async function postWorldbook(action) {
      const url = new URL(WORLDBOOK_PATH, document.baseURI);
      const response = await fetch(url.href, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = await response.json().catch(() => null);
      if (body !== null && body.ok === true && body.value) {
        applyWorldbook(body.value);
        notify();
        return body.value;
      }
      const code = body && body.error && body.error.code ? body.error.code : "HTTP " + response.status;
      const error = new Error(body && body.error && body.error.message ? body.error.message : code);
      error.code = code;
      throw error;
    }

    /**
     * 打开世界书文件所在位置（交给系统文件管理器）。
     * 这条回的是 `{ opened, path }` 而不是整份索引，所以不能走 postWorldbook
     * ——否则会把快照当成索引冲掉。
     */
    async function revealWorldbookFile() {
      const url = new URL(WORLDBOOK_PATH + "/reveal", document.baseURI);
      const response = await fetch(url.href, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = await response.json().catch(() => null);
      if (body !== null && body.ok === true && body.value) return body.value;
      const code = body && body.error && body.error.code ? body.error.code : "HTTP " + response.status;
      const message = body && body.error && body.error.message ? body.error.message : "";
      const error = new Error(message || code);
      error.code = code;
      // 宿主的兜底 404 也是 `not-found`（「没有这个路由」），要和「文件还没抓」分清楚。
      if (code === "not-found" && message.includes("没有这个路由")) error.code = "no-route";
      throw error;
    }

    async function save(patch) {
      try {
        absorb(await request("POST", patch));
      } catch (error) {
        failure = error;
        log("error", "保存设定失败", error);
        // 版本对不上：宿主那份更新，拉回来让界面跟上（提示先显示，随后的同步会清掉它）。
        if (error.code === "stale" || error.code === "client-outdated") {
          void load(true).then(notify);
        }
      }
      applySkin();
      notify();
      return failure === null;
    }

    // ---------------------------------------------------------------------
    // 编辑器（纯 DOM，浮动面板与设置页共用同一个）
    // ---------------------------------------------------------------------
    function createEditor() {
      const root = document.createElement("div");
      root.className = "cyre-editor";
      root.innerHTML = [
        '<div class="cyre-row">',
        '<label class="cyre-switch"><input type="checkbox" data-role="enabled"><span>启用昔涟人格</span></label>',
        '<label class="cyre-switch"><input type="checkbox" data-role="theme"><span>粉白毛玻璃主题</span></label>',
        '<label class="cyre-switch"><input type="checkbox" data-role="stickers"><span>允许发表情包</span></label>',
        '<span class="cyre-status" data-role="status"></span>',
        "</div>",
        '<textarea class="cyre-text" data-role="persona" spellcheck="false" placeholder="在这里写下你希望昔涟遵循的人格设定……"></textarea>',
        '<div class="cyre-row">',
        '<button type="button" class="cyre-btn cyre-primary" data-role="save">保存设定</button>',
        '<button type="button" class="cyre-btn" data-role="reload">重新载入</button>',
        '<button type="button" class="cyre-btn" data-role="reset">恢复默认</button>',
        "</div>",
        '<p class="cyre-hint">保存后，之后每一次新对话都会以这段设定作为昔涟的人格。</p>',
        '<div class="cyre-entry">',
        '<span class="cyre-entry-info">✦ 表情包管理<span data-role="sticker-summary"></span></span>',
        '<button type="button" class="cyre-btn" data-role="open-stickers">打开管理器</button>',
        "</div>",
        '<div class="cyre-entry">',
        '<span class="cyre-entry-info">✦ 背景图管理<span data-role="bg-note"></span></span>',
        '<button type="button" class="cyre-btn" data-role="open-backgrounds">打开管理器</button>',
        "</div>",
        '<p class="cyre-hint">背景图在管理器里上传、切换「背景图 / 简约（无图）」（也可以直接丢进插件的 Background/ 文件夹）。</p>',
        '<div class="cyre-entry">',
        '<span class="cyre-entry-info">✦ 欢迎页<span data-role="hero-note"></span></span>',
        '<button type="button" class="cyre-btn" data-role="open-hero">打开设置</button>',
        "</div>",
        '<p class="cyre-hint">欢迎页那一行（形象 + 艺术字欢迎语）在这里改：换形象、改文案、加一段只作用于欢迎语的 CSS。</p>',
        '<div class="cyre-entry">',
        '<span class="cyre-entry-info">✦ 长期记忆<span data-role="memory-note"></span></span>',
        '<button type="button" class="cyre-btn" data-role="open-memory">打开管理器</button>',
        "</div>",
        '<p class="cyre-hint">记忆是昔涟自己攒下来的事实与约定：模型会用 cyrene_memory_add / search 读写，你也可以在这里手动加、删、清空。</p>',
        '<div class="cyre-entry">',
        '<span class="cyre-entry-info">✦ 世界书<span data-role="worldbook-note"></span></span>',
        '<button type="button" class="cyre-btn" data-role="open-worldbook">打开管理器</button>',
        "</div>",
        '<p class="cyre-hint">世界书是翁法罗斯的设定库（从官方 wiki 整理）：常驻只占一行索引，模型要用 cyrene_worldbook_search 才会取正文。</p>',
      ].join("");

      const pick = (role) => root.querySelector('[data-role="' + role + '"]');
      const textarea = pick("persona");
      const enabledBox = pick("enabled");
      const themeBox = pick("theme");
      const stickersBox = pick("stickers");
      const stickerSummary = pick("sticker-summary");
      const status = pick("status");
      const bgNote = pick("bg-note");
      const heroNote = pick("hero-note");
      const memoryNote = pick("memory-note");
      const worldbookNote = pick("worldbook-note");
      let dirty = false;
      /** 未保存标记同时登记到模块级，供"重新可见时同步"判断要不要让路。 */
      function markDirty(value) {
        dirty = value;
        if (value) pendingEdits.add(root);
        else pendingEdits.delete(root);
      }

      function setStatus(text, tone) {
        status.textContent = text || "";
        if (tone) status.setAttribute("data-tone", tone);
        else status.removeAttribute("data-tone");
      }

      function paint() {
        if (!dirty) textarea.value = state.persona;
        enabledBox.checked = state.enabled;
        themeBox.checked = state.theme;
        stickersBox.checked = state.stickers !== false;
        stickerSummary.textContent = stickerItems.length > 0
          ? "　" + stickerItems.length + " 张" + stickerNote
          : "　" + (stickerNote || "还没有素材");
        const bg = state.background;
        const bgOn = bg.enabled === true;
        // 入口行只报现状：外观二选一、开关与「背景图 / 简约（无图）」都搬进了管理器。
        bgNote.textContent = bgOn
          ? "　" + (backgroundItems.length > 0
            ? backgroundItems.length + " 张" + backgroundNote
            : (backgroundNote || "还没有图"))
          : "　简约（无图）";
        // 欢迎页入口只报现状：接管着就报「欢迎语 + 形象」，关掉就说一句用回宿主默认。
        const heroTitleText = state.heroTitle === "" ? HERO_TITLE_FALLBACK : state.heroTitle;
        const heroImageName = state.heroImage === "" ? "默认形象" : state.heroImage.split("/").pop();
        heroNote.textContent = state.heroEnabled === false
          ? "　已关闭（用 DSH 默认欢迎页）"
          : "　「" + heroTitleText + "」 · " + heroImageName + (state.heroCss === "" ? "" : " · 自定义样式");
        memoryNote.textContent = memoryBook.error ? "　读取有问题" : memoryBook.enabled !== true
          ? "　已关闭"
          : "　" + (memoryBook.count > 0 ? memoryBook.count + " 条" : "还没记过");
        worldbookNote.textContent = worldbookBook.count > 0
          ? "　" + worldbookBook.count + " 条" + (worldbookBook.version ? "（v" + worldbookBook.version + "）" : "")
          : (worldbookBook.error ? "　读取有问题" : "　还没建库");
        if (failure !== null) setStatus(failure.code ? failure.message : "宿主未响应：" + failure.message, "error");
        else if (ready) setStatus("", "");
      }

      textarea.addEventListener("input", () => {
        markDirty(true);
        setStatus("未保存", "");
      });

      enabledBox.addEventListener("change", () => {
        void save({ enabled: enabledBox.checked }).then(paint);
      });
      themeBox.addEventListener("change", () => {
        void save({ theme: themeBox.checked }).then(paint);
      });
      stickersBox.addEventListener("change", () => {
        void save({ stickers: stickersBox.checked }).then(paint);
      });

      root.addEventListener("click", (event) => {
        const button = event.target && event.target.closest ? event.target.closest("button[data-role]") : null;
        if (button === null) return;
        const role = button.getAttribute("data-role");
        if (role === "save") {
          // 只提交真正改过的字段：开关本身是即时保存的，把它们的缓存值一起
          // 回传会让"页面加载得比宿主改动更早"的旧快照把新值盖回去。
          const patch = {};
          if (dirty) patch.persona = textarea.value;
          if (Object.keys(patch).length === 0) {
            setStatus("没有需要保存的改动", "");
            return;
          }
          setStatus("保存中…", "");
          void save(patch).then((ok) => {
            if (ok) {
              markDirty(false);
              paint();
              setStatus("已保存 ✓", "ok");
            }
          });
          return;
        }
        if (role === "open-stickers") {
          openStickerManager();
          return;
        }
        if (role === "open-backgrounds") {
          openBackgroundManager();
          return;
        }
        if (role === "open-hero") {
          openHeroManager();
          return;
        }
        if (role === "open-memory") {
          openMemoryManager();
          return;
        }
        if (role === "open-worldbook") {
          openWorldbookManager();
          return;
        }
        if (role === "reload") {
          markDirty(false);
          setStatus("载入中…", "");
          void Promise.all([load(true), loadStickers(), loadBackgrounds(), loadMemories(true), loadWorldbook()]).then(() => {
            paint();
            setStatus(memoryBook.error || "已重新载入", memoryBook.error ? "error" : "ok");
          });
          return;
        }
        if (role === "reset") {
          if (!window.confirm("用默认的昔涟设定覆盖当前编辑框内容？")) return;
          textarea.value = state.defaultPersona;
          markDirty(true);
          setStatus("已填回默认设定，记得点保存", "");
        }
      });

      watchers.add(paint);
      paint();
      void load().then(paint);
      void loadStickers();
      void loadBackgrounds();
      void loadMemories();
      void loadWorldbook();

      return {
        el: root,
        paint,
        destroy() {
          watchers.delete(paint);
          pendingEdits.delete(root);
          root.remove();
        },
      };
    }

    // ---------------------------------------------------------------------
    // 表情包管理器（单独一页；编辑器里只有一行入口按钮）
    // ---------------------------------------------------------------------
    /**
     * 管理器本体：大小滑杆 + 添加行 + 网格，全部塞在一个 .cyre-manager-scroll 里。
     * 高度由外层覆盖层封顶（.cyre-overlay 有 max-height 且 overflow:hidden），
     * 所以素材再多也只是这块区域内部滚动，不会顶出页面范围。
     * 图片走宿主半 /cyrene/sticker/<id>：页面是 http 来源，本地 file:// 路径浏览器不给加载。
     */
    function createStickerManager() {
      const root = document.createElement("div");
      root.className = "cyre-manager";
      root.innerHTML = [
        '<div class="cyre-manager-scroll">',
        '<div class="cyre-stickers-tools">',
        '<label class="cyre-size">聊天里的贴图大小',
        '<input type="range" min="48" max="240" step="8" data-role="sticker-size">',
        '<b data-role="sticker-size-label"></b></label>',
        '<span class="cyre-manager-status" data-role="mstatus"></span>',
        "</div>",
        '<div class="cyre-add">',
        '<input type="text" data-role="new-label" maxlength="40" placeholder="名字（如：大笑）">',
        '<input type="text" data-role="new-when" maxlength="200" placeholder="什么时候贴（如：特别开心的时候）">',
        '<input type="file" data-role="new-file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif">',
        '<button type="button" class="cyre-btn" data-role="add" disabled>添加</button>',
        "</div>",
        '<div class="cyre-sticker-grid" data-role="sticker-grid"></div>',
        '<p class="cyre-empty" data-role="manager-note"></p>',
        "</div>",
      ].join("");

      const pick = (role) => root.querySelector('[data-role="' + role + '"]');
      const stickerGrid = pick("sticker-grid");
      const noteEl = pick("manager-note");
      const sizeRange = pick("sticker-size");
      const sizeLabel = pick("sticker-size-label");
      const newLabel = pick("new-label");
      const newWhen = pick("new-when");
      const newFile = pick("new-file");
      const addButton = pick("add");
      const status = pick("mstatus");

      // 没挑到文件之前不给点（HTML 里也有 disabled，这里再显式写一次属性，
      // 免得别的路径把按钮重新点亮后没人管）。
      addButton.disabled = true;

      function setStatus(text, tone) {
        status.textContent = text || "";
        if (tone) status.setAttribute("data-tone", tone);
        else status.removeAttribute("data-tone");
      }

      function renderStickers() {
        stickerGrid.textContent = "";
        noteEl.textContent = stickerItems.length > 0
          ? "共 " + stickerItems.length + " 张" + stickerNote + "。包内的素材改 stickers.json，自己加的可以在这里删。"
          : (stickerNote || "还没有素材。");
        for (const item of stickerItems) {
          const card = document.createElement("div");
          card.className = "cyre-sticker";
          const img = document.createElement("img");
          img.src = stickerSrc(item);
          img.alt = item.label || item.id;
          img.loading = "lazy";
          const name = document.createElement("b");
          name.textContent = item.label || item.id;
          const when = document.createElement("em");
          when.textContent = item.when || "";
          card.append(img, name, when);
          // 只有自添加的能删：包内清单是仓库的一部分，删它该去改 stickers.json。
          if (item.custom === true) {
            const del = document.createElement("button");
            del.type = "button";
            del.className = "cyre-del";
            del.setAttribute("data-role", "del-sticker");
            del.setAttribute("data-id", item.id);
            del.textContent = "删除";
            card.appendChild(del);
          }
          stickerGrid.appendChild(card);
        }
      }

      function paint() {
        const size = Number.isFinite(state.stickerSize) ? Math.round(state.stickerSize) : 96;
        sizeRange.value = String(size);
        sizeLabel.textContent = size + "px";
        renderStickers();
        if (failure !== null) setStatus(failure.code ? failure.message : "宿主未响应：" + failure.message, "error");
        else if (ready) setStatus("", "");
      }

      // 拖动时先就地预览（直接改 CSS 变量），松手才落盘。
      sizeRange.addEventListener("input", () => {
        sizeLabel.textContent = sizeRange.value + "px";
        document.body.style.setProperty("--cyre-sticker-size", sizeRange.value + "px");
      });
      sizeRange.addEventListener("change", () => {
        void save({ stickerSize: Number(sizeRange.value) }).then(paint);
      });

      newFile.addEventListener("change", () => {
        addButton.disabled = !(newFile.files && newFile.files.length > 0);
      });
      addButton.addEventListener("click", () => {
        const file = newFile.files && newFile.files[0];
        if (!file) return;
        addButton.disabled = true;
        setStatus("上传中…", "");
        void readAsDataUrl(file)
          .then((data) => postStickers("", {
            name: file.name,
            label: newLabel.value.trim(),
            when: newWhen.value.trim(),
            data,
          }))
          .then(() => {
            newLabel.value = "";
            newWhen.value = "";
            newFile.value = "";
            paint();
            setStatus("已添加 ✓", "ok");
          })
          .catch((error) => {
            log("error", "添加表情包失败", error);
            setStatus(error.message || "添加失败", "error");
            addButton.disabled = false;
          });
      });

      root.addEventListener("click", (event) => {
        const button = event.target && event.target.closest ? event.target.closest("button[data-role]") : null;
        if (button === null || button.getAttribute("data-role") !== "del-sticker") return;
        const id = button.getAttribute("data-id") || "";
        if (!window.confirm("删除这张自定义表情包？")) return;
        setStatus("删除中…", "");
        void postStickers("/remove", { id })
          .then(() => {
            paint();
            setStatus("已删除 ✓", "ok");
          })
          .catch((error) => {
            log("error", "删除表情包失败", error);
            setStatus(error.message || "删除失败", "error");
          });
      });

      watchers.add(paint);
      paint();
      void loadStickers().then(paint);

      return {
        el: root,
        paint,
        destroy() {
          watchers.delete(paint);
          root.remove();
        },
      };
    }

    let stickerPage = null;
    let stickerKeyHandler = null;

    function closeStickerManager() {
      if (stickerPage === null) return;
      if (stickerKeyHandler !== null) document.removeEventListener("keydown", stickerKeyHandler);
      stickerPage.manager.destroy();
      stickerPage.el.remove();
      stickerPage = null;
      stickerKeyHandler = null;
    }

    /** 打开管理器：入口按钮点一下就到这里，和自己那份编辑器互不干扰。 */
    function openStickerManager() {
      if (stickerPage !== null) return;
      const el = document.createElement("div");
      el.className = "cyre-overlay cyre-overlay--wide";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", "昔涟 · 表情包管理");

      const head = document.createElement("div");
      head.className = "cyre-overlay-head";
      const mark = document.createElement("span");
      mark.className = "cyre-mark";
      mark.textContent = "✦";
      const title = document.createElement("span");
      title.className = "cyre-overlay-title";
      title.textContent = "表情包管理";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "cyre-close";
      close.setAttribute("aria-label", "关闭");
      close.textContent = "✕";
      close.addEventListener("click", () => closeStickerManager());
      head.append(mark, title, close);

      const manager = createStickerManager();
      el.append(head, manager.el);
      document.body.appendChild(el);
      stickerPage = { el, manager };

      stickerKeyHandler = (event) => {
        if (event.key === "Escape") closeStickerManager();
      };
      document.addEventListener("keydown", stickerKeyHandler);
    }

    // ---------------------------------------------------------------------
    // 背景图管理器（单独一页；编辑器里只有一行入口 + 风格二选一）
    // ---------------------------------------------------------------------
    /**
     * 外观（浅色 / 深色）、上传 / 选起点 / 删除 / 轮换与淡化都在这一页。
     * 和表情包管理器同一套骨架：外层 .cyre-overlay 封高，内层 .cyre-manager-scroll 滚，
     * 所以图再多也不会把页面撑出去。
     */
    /** 宿主上下文：只有 apply 里拿得到，背景管理器要靠它去取主题服务。 */
    let hostCtx = null;

    /**
     * 取宿主的主题服务（`ctx.theme`，由 `dsh-client-ui-theme` 提供）。
     * 用反射层的 `ctx.get` 而不是声明注入：这个服务只有带界面的外壳才有，
     * 声明成必需会让插件在没有界面的宿主里直接起不来。
     */
    function themeService() {
      try {
        const ctx = hostCtx;
        if (ctx === null || typeof ctx.get !== "function") return null;
        const service = ctx.get("theme");
        return service !== null && typeof service === "object" && typeof service.setTheme === "function"
          ? service
          : null;
      } catch (error) {
        log("warn", "拿不到宿主的主题服务", error);
        return null;
      }
    }

    /**
     * 当前外观**偏好**：`light` / `dark` / `system`。
     * 优先读主题服务的快照（`getTheme().preference`），老一点的外壳只暴露
     * `preference` 属性；两样都没有就返回 null，调用方退回看 body 上的深浅标记。
     */
    function themePreference() {
      const service = themeService();
      if (service === null) return null;
      try {
        if (typeof service.getTheme === "function") {
          const snapshot = service.getTheme();
          if (snapshot !== null && typeof snapshot === "object" && typeof snapshot.preference === "string") {
            return snapshot.preference;
          }
        }
      } catch (error) {
        log("warn", "读外观偏好失败", error);
      }
      return typeof service.preference === "string" ? service.preference : null;
    }

    /**
     * 把应用切到指定的外观（"light" / "dark" / "system"）；返回 false 表示这台外壳
     * 既没有主题服务、也没有可以改的文档对象。偏好由宿主的 theme 服务自己写进设置，
     * 所以下次打开还是这个外观——`system` 也走同一条路（宿主自己盯着系统的深色开关）。
     * 没有主题服务时退到直接改 body 上的标记（宿主用同一个标记表达深色）：
     * 这时 `system` 只能按当前 `prefers-color-scheme` 落一次，偏好不会被记住。
     */
    function applyAppearance(mode) {
      const service = themeService();
      if (service !== null) {
        if (themePreference() === mode) return true;
        try {
          service.setTheme(mode);
          return true;
        } catch (error) {
          log("warn", "切外观失败：" + mode, error);
        }
      }
      if (!document.body) return false;
      if (mode === "system") {
        const dark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
        if (dark) document.body.setAttribute("data-ds-dark-theme", "");
        else document.body.removeAttribute("data-ds-dark-theme");
        return true;
      }
      if (mode === "dark") document.body.setAttribute("data-ds-dark-theme", "");
      else document.body.removeAttribute("data-ds-dark-theme");
      return true;
    }

    /** 当前外观：宿主用 body 上的 `data-ds-dark-theme` 表达深色。 */
    function currentAppearance() {
      if (!document.body) return "light";
      return document.body.hasAttribute("data-ds-dark-theme") ? "dark" : "light";
    }

    function createBackgroundManager() {
      const root = document.createElement("div");
      root.className = "cyre-manager";
      root.innerHTML = [
        '<div class="cyre-manager-scroll">',
        '<div class="cyre-row">',
        '<span class="cyre-mode-note">外观</span>',
        '<span class="cyre-mode" data-role="bg-appearance">',
        '<button type="button" class="cyre-mode-btn" data-role="bg-appearance-light" data-mode="light">浅色</button>',
        '<button type="button" class="cyre-mode-btn" data-role="bg-appearance-dark" data-mode="dark">深色</button>',
        '<button type="button" class="cyre-mode-btn" data-role="bg-appearance-system" data-mode="system">跟随系统</button>',
        "</span>",
        '<span class="cyre-mode-note" data-role="appearance-note"></span>',
        "</div>",
        '<div class="cyre-row">',
        '<span class="cyre-mode" data-role="bg-mode">',
        '<button type="button" class="cyre-mode-btn" data-role="bg-mode-image" data-mode="image">背景图</button>',
        '<button type="button" class="cyre-mode-btn" data-role="bg-mode-plain" data-mode="plain">简约（无图）</button>',
        "</span>",
        '<span class="cyre-mode-note" data-role="bg-mode-note"></span>',
        "</div>",
        '<div class="cyre-row">',
        '<label class="cyre-switch"><input type="checkbox" data-role="bg-rotate"><span>自动轮换</span></label>',
        '<label class="cyre-size">间隔 <input type="range" min="15" max="600" step="15" data-role="bg-interval"><b data-role="bg-interval-label"></b></label>',
        '<label class="cyre-size">淡化 <input type="range" min="0.2" max="1" step="0.05" data-role="bg-dim"><b data-role="bg-dim-label"></b></label>',
        '<button type="button" class="cyre-btn" data-role="bg-next">下一张</button>',
        '<span class="cyre-manager-status" data-role="mstatus"></span>',
        "</div>",
        '<p class="cyre-hint" data-role="dark-note"></p>',
        '<div class="cyre-add">',
        '<input type="file" accept="image/*" data-role="bg-file">',
        '<input type="text" maxlength="60" data-role="bg-label" placeholder="给这张起个名（可留空）">',
        '<button type="button" class="cyre-btn cyre-primary" data-role="bg-upload">上传</button>',
        "</div>",
        '<p class="cyre-hint">点缩略图设为起点；自己传的那几张角上有「删除」。单张上限 24MB。</p>',
        '<div class="cyre-bg-strip" data-role="bg-strip"></div>',
        "</div>",
      ].join("");

      const pick = (role) => root.querySelector('[data-role="' + role + '"]');
      const appearanceLight = pick("bg-appearance-light");
      const appearanceDark = pick("bg-appearance-dark");
      const appearanceSystem = pick("bg-appearance-system");
      const appearanceNote = pick("appearance-note");
      const modeImage = pick("bg-mode-image");
      const modePlain = pick("bg-mode-plain");
      const modeNote = pick("bg-mode-note");
      const rotateBox = pick("bg-rotate");
      const intervalRange = pick("bg-interval");
      const intervalLabel = pick("bg-interval-label");
      const dimRange = pick("bg-dim");
      const dimLabel = pick("bg-dim-label");
      const status = pick("mstatus");
      const strip = pick("bg-strip");
      const darkNote = pick("dark-note");
      const fileInput = pick("bg-file");
      const labelInput = pick("bg-label");
      const uploadButton = pick("bg-upload");

      function setStatus(text, tone) {
        status.textContent = text || "";
        if (tone) status.setAttribute("data-tone", tone);
        else status.removeAttribute("data-tone");
      }

      /** 缩略图卡片：清单没变就不重建（重建会让图片重新加载、闪一下）。 */
      let stripKey = "";
      let cards = [];
      function renderStrip() {
        const key = backgroundItems.map((item) => item.id).join("|");
        if (key !== stripKey) {
          stripKey = key;
          cards = [];
          strip.textContent = "";
          for (const item of backgroundItems) {
            const card = document.createElement("div");
            card.className = "cyre-bg-card";
            card.setAttribute("data-id", item.id);
            const thumb = document.createElement("button");
            thumb.type = "button";
            thumb.className = "cyre-bg-thumb";
            thumb.setAttribute("data-role", "bg-pick");
            thumb.setAttribute("data-id", item.id);
            thumb.title = item.name;
            const img = document.createElement("img");
            // 地址统一走 backgroundSrc：宿主给了 url 就用宿主的（手机外壳上也一样）。
            img.src = backgroundSrc(item);
            img.alt = "";
            img.loading = "lazy";
            const name = document.createElement("span");
            name.textContent = item.name;
            thumb.append(img, name);

            const actions = document.createElement("div");
            actions.className = "cyre-bg-actions";
            // 随包发的那几张不给删：删了下次装回来又有了，也没法真的改动安装目录。
            if (item.custom === true) {
              const del = document.createElement("button");
              del.type = "button";
              del.setAttribute("data-role", "bg-del");
              del.setAttribute("data-id", item.id);
              del.textContent = "删除";
              actions.appendChild(del);
            }

            card.append(thumb, actions);
            strip.appendChild(card);
            cards.push({ id: item.id, el: thumb });
          }
        }
        const live = backgroundItems[backgroundIndex];
        const liveId = live === undefined ? "" : live.id;
        for (const card of cards) {
          if (card.id === liveId) card.el.setAttribute("data-on", "1");
          else card.el.removeAttribute("data-on");
        }
      }

      function paint() {
        const bg = state.background;
        // 外观三档：偏好从主题服务读（可能是 system），解析出来的深浅看 body 上的标记。
        const preference = themePreference();
        const resolved = currentAppearance();
        const active = preference === null ? resolved : preference;
        const appearanceButtons = {
          light: appearanceLight,
          dark: appearanceDark,
          system: appearanceSystem,
        };
        for (const mode of Object.keys(appearanceButtons)) {
          const button = appearanceButtons[mode];
          if (button === null || button === undefined) continue;
          if (mode === active) button.setAttribute("data-on", "1");
          else button.removeAttribute("data-on");
        }
        if (appearanceNote) {
          if (active === "system") {
            appearanceNote.textContent = "跟随系统（现在解析成" + (resolved === "dark" ? "深色" : "浅色") + "）";
          } else {
            appearanceNote.textContent = resolved === "dark" ? "现在是深色模式" : "现在是浅色模式";
          }
        }
        const bgOn = bg.enabled === true;
        if (bgOn) modeImage.setAttribute("data-on", "1");
        else modeImage.removeAttribute("data-on");
        if (bgOn) modePlain.removeAttribute("data-on");
        else modePlain.setAttribute("data-on", "1");
        root.setAttribute("data-bg-mode", bgOn ? "image" : "plain");
        modeNote.textContent = bgOn
          ? "照片铺在最底层，对话内容浮在上面"
          : "回到没加背景图之前的样子：只有粉白渐变";
        rotateBox.checked = bg.rotate === true;
        const interval = Number.isFinite(bg.interval) ? Math.round(bg.interval) : BG_INTERVAL_FALLBACK;
        intervalRange.value = String(interval);
        intervalLabel.textContent = interval + "s";
        const dim = Number.isFinite(bg.dim) ? bg.dim : BG_DIM_FALLBACK;
        dimRange.value = String(dim);
        dimLabel.textContent = Math.round(dim * 100) + "%";
        if (darkNote) {
          darkNote.textContent =
            "「浅色 / 深色 / 跟随系统」切的是整个应用的外观（宿主会记住），和背景图选哪张互不影响。淡化 20% 起、100%＝盖回渐变底（越大照片越淡、正文越清楚）。";
        }
        renderStrip();
      }

      rotateBox.addEventListener("change", () => {
        void save({ background: { rotate: rotateBox.checked } }).then(paint);
      });
      // 拖动时就地预览（只改 CSS 变量），松手才落盘。
      intervalRange.addEventListener("input", () => {
        intervalLabel.textContent = intervalRange.value + "s";
      });
      intervalRange.addEventListener("change", () => {
        void save({ background: { interval: Number(intervalRange.value) } }).then(paint);
      });
      dimRange.addEventListener("input", () => {
        dimLabel.textContent = Math.round(Number(dimRange.value) * 100) + "%";
        if (document.body) document.body.style.setProperty("--cyre-bg-dim", dimRange.value);
      });
      dimRange.addEventListener("change", () => {
        void save({ background: { dim: Number(dimRange.value) } }).then(paint);
      });

      uploadButton.addEventListener("click", () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) {
          setStatus("先选一张图片", "error");
          return;
        }
        setStatus("上传中…", "");
        uploadButton.disabled = true;
        readAsDataUrl(file)
          .then((data) => postBackgrounds("", { data, name: file.name, label: labelInput.value }))
          .then(() => {
            fileInput.value = "";
            labelInput.value = "";
            setStatus("已加入 ✓", "ok");
            paint();
          })
          .catch((error) => {
            setStatus(error && error.code ? error.message : "上传失败：" + (error && error.message), "error");
          })
          .then(() => {
            uploadButton.disabled = false;
          });
      });

      root.addEventListener("click", (event) => {
        const button = event.target && event.target.closest ? event.target.closest("button[data-role]") : null;
        if (button === null) return;
        const role = button.getAttribute("data-role");
        const id = button.getAttribute("data-id") || "";
        if (role === "bg-appearance-light" || role === "bg-appearance-dark" || role === "bg-appearance-system") {
          const next = role === "bg-appearance-dark" ? "dark" : role === "bg-appearance-system" ? "system" : "light";
          if (themePreference() === next || (themePreference() === null && currentAppearance() === next)) {
            paint();
            return;
          }
          if (applyAppearance(next)) {
            const label = next === "dark" ? "已切到深色" : next === "system" ? "已切到跟随系统" : "已切到浅色";
            setStatus(label, "ok");
          } else {
            setStatus("这台外壳没有主题接口，切不动", "error");
          }
          paint();
          return;
        }
        if (role === "bg-mode-image" || role === "bg-mode-plain") {
          // 「简约（无图）」= enabled:false，也就是没加背景图之前那种样子：
          // 整层收掉、对话列素着，其余设定（起点 / 间隔 / 浓度）留着不动。
          const next = role === "bg-mode-image";
          if ((state.background.enabled === true) === next) {
            paint();
            return;
          }
          void save({ background: { enabled: next } }).then(paint);
          return;
        }
        if (role === "bg-pick") {
          void save({ background: { current: id } }).then(paint);
          return;
        }
        if (role === "bg-del") {
          setStatus("删除中…", "");
          postBackgrounds("/remove", { id })
            .then(() => {
              setStatus("已删除", "ok");
              paint();
            })
            .catch((error) => {
              setStatus(error && error.code ? error.message : "删除失败", "error");
            });
          return;
        }
        if (role === "bg-next") {
          if (backgroundItems.length > 0) {
            showBackground(backgroundIndex + 1, true);
            notify();
            paint();
          }
          return;
        }
      });

      watchers.add(paint);
      paint();

      return {
        el: root,
        paint,
        destroy() {
          watchers.delete(paint);
          root.remove();
        },
      };
    }

    let backgroundPage = null;
    let backgroundKeyHandler = null;
    let appearanceObserver = null;

    function closeBackgroundManager() {
      if (backgroundPage === null) return;
      if (backgroundKeyHandler !== null) document.removeEventListener("keydown", backgroundKeyHandler);
      if (appearanceObserver !== null) {
        appearanceObserver.disconnect();
        appearanceObserver = null;
      }
      backgroundPage.manager.destroy();
      backgroundPage.el.remove();
      backgroundPage = null;
      backgroundKeyHandler = null;
    }

    function openBackgroundManager() {
      if (backgroundPage !== null) return;
      const el = document.createElement("div");
      el.className = "cyre-overlay cyre-overlay--wide";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", "昔涟 · 背景图");

      const head = document.createElement("div");
      head.className = "cyre-overlay-head";
      const mark = document.createElement("span");
      mark.className = "cyre-mark";
      mark.textContent = "✦";
      const title = document.createElement("span");
      title.className = "cyre-overlay-title";
      title.textContent = "背景图";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "cyre-close";
      close.setAttribute("aria-label", "关闭");
      close.textContent = "✕";
      close.addEventListener("click", () => closeBackgroundManager());
      head.append(mark, title, close);

      const manager = createBackgroundManager();
      el.append(head, manager.el);
      document.body.appendChild(el);
      backgroundPage = { el, manager };

      // 外观也可能在别处被切（宿主自己的主题开关 / 系统深色）：盯着同一个 body 标记，
      // 管理器开着的时候把高亮和那行字跟着刷新，别让它显示一个过期状态。
      if (typeof MutationObserver === "function") {
        appearanceObserver = new MutationObserver(() => manager.paint());
        appearanceObserver.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
      }

      backgroundKeyHandler = (event) => {
        if (event.key === "Escape") closeBackgroundManager();
      };
      document.addEventListener("keydown", backgroundKeyHandler);
    }

    // ---------------------------------------------------------------------
    // 欢迎页管理器（单独一页；编辑器里只有一行入口）
    // ---------------------------------------------------------------------
    /**
     * 一页管三样：形象（点卡片换 / 传一张自己的）、欢迎语、欢迎语的 CSS。
     * 最上面先摆一条和页面上一样的预览——改字、改样式都先在预览里看得见。
     * 形象候选直接取两份现成清单（表情包 / 背景图），所以不必再维护第三份素材表。
     */
    function createHeroManager() {
      const root = document.createElement("div");
      root.className = "cyre-manager";
      root.innerHTML = [
        '<div class="cyre-manager-scroll">',
        '<div class="cyre-hero-board">',
        '<span class="cyre-hero" data-role="hero-preview">',
        '<img class="cyre-hero-mark" data-role="preview-mark" alt="" draggable="false">',
        '<span class="cyre-hero-title">',
        '<span class="cyre-hero-title-text" data-role="preview-text"></span>',
        '<span class="cyre-hero-note" data-role="preview-note"></span>',
        "</span>",
        "</span>",
        "</div>",
        '<div class="cyre-row">',
        '<label class="cyre-switch"><input type="checkbox" data-role="hero-on"><span>接管欢迎页（昔涟的形象 + 艺术字）</span></label>',
        '<span class="cyre-manager-status" data-role="mstatus"></span>',
        "</div>",
        '<p class="cyre-hint">关掉就回到 DSH 自己的欢迎页（那条鱼 + 「探索未至之境」）；下面这些设置留着，重新打开还是它们。</p>',
        '<div class="cyre-row">',
        '<span class="cyre-mode-note">形象</span>',
        '<button type="button" class="cyre-btn" data-role="hero-reset">恢复默认</button>',
        "</div>",
        '<div class="cyre-hero-grid" data-role="hero-grid"></div>',
        '<div class="cyre-add">',
        '<input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" data-role="hero-file">',
        '<button type="button" class="cyre-btn cyre-primary" data-role="hero-upload">上传新形象</button>',
        "</div>",
        '<p class="cyre-hint">点卡片即换形象：<b>贴纸</b>是透明底立绘（推荐），<b>照片</b>会带方框。单张上限 8MB；也可以直接把图丢进插件的 hero-custom/ 文件夹。</p>',
        '<label class="cyre-field"><span>欢迎语</span>',
        '<input type="text" maxlength="60" data-role="hero-title" placeholder="' + HERO_TITLE_FALLBACK + '">',
        "</label>",
        '<p class="cyre-hint">留空就用默认那句。首尾空格会原样保留（不 trim）。末尾若是音符（♪ ♫ 🎵 🎶），它会单独轻轻晃。</p>',
        '<label class="cyre-field"><span>文本自定义 CSS</span>',
        '<textarea class="cyre-text cyre-hero-css" data-role="hero-css" spellcheck="false" rows="9"></textarea>',
        "</label>",
        '<p class="cyre-hint">框里就是现在生效的那套样式（不是空白）——改哪一行就改哪一行，别整段删。只写声明就作用在欢迎语那段字上；含 { } 的会当成整条规则原样追加。改完点保存；和默认一模一样时按空串存，继续跟着插件默认走。</p>',
        '<div class="cyre-row">',
        '<button type="button" class="cyre-btn cyre-primary" data-role="hero-save">保存</button>',
        '<button type="button" class="cyre-btn" data-role="hero-css-default">填回默认样式</button>',
        "</div>",
        "</div>",
      ].join("");

      const pick = (role) => root.querySelector('[data-role="' + role + '"]');
      const grid = pick("hero-grid");
      const onBox = pick("hero-on");
      const titleInput = pick("hero-title");
      const cssInput = pick("hero-css");
      const fileInput = pick("hero-file");
      const uploadButton = pick("hero-upload");
      const status = pick("mstatus");
      const previewMark = pick("preview-mark");
      const previewText = pick("preview-text");
      const previewNote = pick("preview-note");

      /** 两个输入框各自记"有没有动过"：外部同步不能盖掉正在写的东西。 */
      let titleDirty = false;
      let cssDirty = false;

      function setStatus(text, tone) {
        status.textContent = text || "";
        if (tone) status.setAttribute("data-tone", tone);
        else status.removeAttribute("data-tone");
      }

      /** 预览跟着输入框走（还没保存的那份也要能看见效果）。 */
      function paintPreview() {
        const raw = titleInput.value === "" ? HERO_TITLE_FALLBACK : titleInput.value;
        const { text, note } = splitHeroTitle(raw);
        previewText.textContent = text;
        previewNote.textContent = note;
        previewMark.src = heroSrc();
        previewMark.style.display = state.heroReady === false ? "none" : "";
      }

      /** 候选：表情包的贴纸在前（透明底，最适合当形象），背景图的照片在后。 */
      function heroCandidates() {
        const list = [];
        for (const item of stickerItems) {
          if (typeof item.path !== "string" || item.path === "") continue;
          list.push({
            path: item.path,
            name: item.label || item.id,
            url: stickerSrc(item),
            kind: "贴纸",
          });
        }
        for (const item of backgroundItems) {
          if (typeof item.path !== "string" || item.path === "") continue;
          list.push({
            path: item.path,
            name: item.name || item.id,
            url: backgroundSrc(item),
            kind: "照片",
          });
        }
        return list;
      }

      /** 卡片网格：清单没变就不重建（重建会让图片重新加载、闪一下）。 */
      let gridKey = "";
      let gridCards = [];
      function renderGrid() {
        const list = heroCandidates();
        const key = list.map((item) => item.path + "=" + item.url).join("|");
        if (key !== gridKey) {
          gridKey = key;
          gridCards = [];
          grid.textContent = "";
          for (const item of list) {
            const card = document.createElement("button");
            card.type = "button";
            card.className = "cyre-hero-card";
            card.setAttribute("data-role", "hero-pick");
            card.setAttribute("data-path", item.path);
            card.title = item.name + "（" + item.kind + "）";
            const img = document.createElement("img");
            img.src = item.url;
            img.alt = "";
            img.loading = "lazy";
            const name = document.createElement("span");
            name.textContent = item.name;
            const kind = document.createElement("em");
            kind.textContent = item.kind;
            card.append(img, name, kind);
            grid.appendChild(card);
            gridCards.push({ path: item.path, el: card });
          }
        }
        for (const card of gridCards) {
          if (card.path === state.heroImage) card.el.setAttribute("data-on", "1");
          else card.el.removeAttribute("data-on");
        }
      }

      function paint() {
        onBox.checked = state.heroEnabled !== false;
        root.setAttribute("data-hero-on", state.heroEnabled === false ? "off" : "on");
        if (!titleDirty) titleInput.value = state.heroTitle;
        // 空串＝跟着插件默认走，文本框里就把默认那套摆出来，让用户看着改。
        if (!cssDirty) cssInput.value = state.heroCss === "" ? HERO_TITLE_CSS_DEFAULT : state.heroCss;
        renderGrid();
        paintPreview();
        if (failure !== null) setStatus(failure.code ? failure.message : "宿主未响应：" + failure.message, "error");
        else if (ready) setStatus("", "");
      }

      onBox.addEventListener("change", () => {
        setStatus(onBox.checked ? "接管中…" : "交还中…", "");
        void save({ hero: { enabled: onBox.checked } }).then((ok) => {
          paint();
          if (ok) setStatus(onBox.checked ? "已接管 ✓" : "已交还给 DSH ✓", "ok");
        });
      });

      titleInput.addEventListener("input", () => {
        titleDirty = true;
        paintPreview();
        setStatus("未保存", "");
      });
      // CSS 边写边预览：直接落到那张 <style> 上，点保存才写进宿主状态。
      cssInput.addEventListener("input", () => {
        cssDirty = true;
        if (heroStyleTag !== null) heroStyleTag.textContent = heroCssText(cssInput.value);
        setStatus("未保存", "");
      });

      uploadButton.addEventListener("click", () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) {
          setStatus("先选一张图片", "error");
          return;
        }
        setStatus("上传中…", "");
        uploadButton.disabled = true;
        readAsDataUrl(file)
          .then((data) => postHero({ data, name: file.name }))
          .then(() => {
            fileInput.value = "";
            paint();
            setStatus("已换上新形象 ✓", "ok");
          })
          .catch((error) => {
            log("error", "上传欢迎页形象失败", error);
            setStatus(error && error.code ? error.message : "上传失败：" + (error && error.message), "error");
          })
          .then(() => {
            uploadButton.disabled = false;
          });
      });

      root.addEventListener("click", (event) => {
        const button = event.target && event.target.closest ? event.target.closest("button[data-role]") : null;
        if (button === null) return;
        const role = button.getAttribute("data-role");
        if (role === "hero-pick") {
          const path = button.getAttribute("data-path") || "";
          if (path === "" || path === state.heroImage) return;
          setStatus("切换中…", "");
          void save({ hero: { image: path } }).then((ok) => {
            paint();
            if (ok) setStatus("形象已换 ✓", "ok");
          });
          return;
        }
        if (role === "hero-save") {
          setStatus("保存中…", "");
          // 欢迎语**不 trim**：首尾空格是用户自己写的，原样留着。
          void save({ hero: { title: titleInput.value, css: normalizeHeroCss(cssInput.value) } }).then((ok) => {
            if (ok) {
              titleDirty = false;
              cssDirty = false;
              paint();
              setStatus("已保存 ✓", "ok");
            }
          });
          return;
        }
        if (role === "hero-css-default") {
          cssInput.value = HERO_TITLE_CSS_DEFAULT;
          cssDirty = true;
          if (heroStyleTag !== null) heroStyleTag.textContent = heroCssText(cssInput.value);
          setStatus("已填回默认样式，点保存生效", "");
          return;
        }
        if (role === "hero-reset") {
          if (!window.confirm("把欢迎页的形象、欢迎语和自定义 CSS 一起恢复成默认？")) return;
          setStatus("恢复中…", "");
          void save({ hero: { ...state.defaultHero } }).then((ok) => {
            if (ok) {
              titleDirty = false;
              cssDirty = false;
              paint();
              setStatus("已恢复默认 ✓", "ok");
            }
          });
          return;
        }
      });

      watchers.add(paint);
      paint();
      // 清单可能是别处先载入的，这里补一次，另开一页改了素材也能跟上。
      void loadStickers();
      void loadBackgrounds();

      return {
        el: root,
        paint,
        destroy() {
          watchers.delete(paint);
          // 没保存就关掉：把预览时临时写进去的 CSS 还原成状态里那份。
          if (cssDirty) {
            cssDirty = false;
            applyHeroCss();
          }
          root.remove();
        },
      };
    }

    let heroPage = null;
    let heroKeyHandler = null;

    function closeHeroManager() {
      if (heroPage === null) return;
      if (heroKeyHandler !== null) document.removeEventListener("keydown", heroKeyHandler);
      heroPage.manager.destroy();
      heroPage.el.remove();
      heroPage = null;
      heroKeyHandler = null;
    }

    function openHeroManager() {
      if (heroPage !== null) return;
      const el = document.createElement("div");
      el.className = "cyre-overlay cyre-overlay--wide";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", "昔涟 · 欢迎页");

      const head = document.createElement("div");
      head.className = "cyre-overlay-head";
      const mark = document.createElement("span");
      mark.className = "cyre-mark";
      mark.textContent = "✦";
      const title = document.createElement("span");
      title.className = "cyre-overlay-title";
      title.textContent = "欢迎页";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "cyre-close";
      close.setAttribute("aria-label", "关闭");
      close.textContent = "✕";
      close.addEventListener("click", () => closeHeroManager());
      head.append(mark, title, close);

      const manager = createHeroManager();
      el.append(head, manager.el);
      document.body.appendChild(el);
      heroPage = { el, manager };

      heroKeyHandler = (event) => {
        if (event.key === "Escape") closeHeroManager();
      };
      document.addEventListener("keydown", heroKeyHandler);
    }

    // ---------------------------------------------------------------------
    // 长期记忆管理器（挂 body 的覆盖层，和表情包 / 背景图同一套壳）
    // ---------------------------------------------------------------------
    function createMemoryManager() {
      const root = document.createElement("div");
      root.className = "cyre-manager";
      root.innerHTML = [
        '<div class="cyre-manager-scroll">',
        '<div class="cyre-row">',
        '<label class="cyre-switch"><input type="checkbox" data-role="mem-enabled"><span>启用长期记忆</span></label>',
        '<span class="cyre-manager-status" data-role="mstatus"></span>',
        "</div>",
        '<p class="cyre-hint">关掉之后既不注入、也不允许模型再写；文件本身不会丢，重新打开就还在。</p>',
        '<div class="cyre-row cyre-mem-file">',
        '<span class="cyre-mem-path" data-role="mem-path"></span>',
        '<button type="button" class="cyre-btn" data-role="mem-reveal" title="在系统文件管理器里定位这份 JSON；桌面壳拉不起来时退回浏览器原文视图">打开文件位置</button>',
        '<button type="button" class="cyre-btn" data-role="mem-reload">重新载入</button>',
        "</div>",
        '<div class="cyre-add">',
        '<textarea data-role="mem-text" rows="2" maxlength="600" placeholder="要记住的一件事（短、具体、能独立读懂）"></textarea>',
        '<input type="text" data-role="mem-tags" maxlength="80" placeholder="标签（可留空，逗号分隔）">',
        '<input type="text" data-role="mem-project" aria-label="项目工作目录的绝对路径，留空为全局" placeholder="项目工作目录（留空为全局）">',
        '<label class="cyre-switch"><input type="checkbox" data-role="mem-pinned"><span>全局常驻</span></label>',
        '<button type="button" class="cyre-btn cyre-primary" data-role="mem-add">记住</button>',
        '<button type="button" class="cyre-btn" data-role="mem-cancel" hidden>取消编辑</button>',
        "</div>",
        '<div class="cyre-row">',
        '<input type="search" data-role="mem-search" placeholder="在记忆里搜…">',
        '<button type="button" class="cyre-btn" data-role="mem-clear">清空全部</button>',
        "</div>",
        '<div class="cyre-mem-list" data-role="mem-list"></div>',
        '<p class="cyre-hint" data-role="mem-hint"></p>',
        "</div>",
      ].join("");

      const pick = (role) => root.querySelector('[data-role="' + role + '"]');
      const enabledBox = pick("mem-enabled");
      const textInput = pick("mem-text");
      const tagsInput = pick("mem-tags");
      const projectInput = pick("mem-project");
      const pinnedBox = pick("mem-pinned");
      const addButton = pick("mem-add");
      const cancelButton = pick("mem-cancel");
      const searchInput = pick("mem-search");
      const clearButton = pick("mem-clear");
      const list = pick("mem-list");
      const hint = pick("mem-hint");
      const status = pick("mstatus");
      const pathText = pick("mem-path");
      const revealButton = pick("mem-reveal");
      const reloadButton = pick("mem-reload");

      let keyword = "";
      let renderedItems = null;
      let renderedNeedle = null;
      let renderedError = null;
      let editingId = null;
      let editingTags = "";
      let saving = false;
      const buttons = [];
      function setStatus(text, tone) {
        status.textContent = text;
        if (tone) status.setAttribute("data-tone", tone);
        else status.removeAttribute("data-tone");
      }

      function failMessage(error) {
        if (error && error.code === "stale" && error.refreshed) return "记忆在别处改过，已刷新，请确认后重试";
        if (error && error.code === "empty-text") return "先写点要记的东西";
        return (error && error.message) ? error.message : "操作失败";
      }

      /** 只重建有变化的列表：搜索框每敲一个字都重建的话，输入焦点会跳。 */
      function render() {
        const items = memoryBook.items;
        const needle = keyword.trim().toLowerCase();
        if (items === renderedItems && needle === renderedNeedle && memoryBook.error === renderedError) return;
        renderedItems = items;
        renderedNeedle = needle;
        renderedError = memoryBook.error;
        const shown = needle === ""
          ? items
          : items.filter((item) => String(item.text || "").toLowerCase().includes(needle)
            || (Array.isArray(item.tags) && item.tags.some((tag) => String(tag).toLowerCase().includes(needle))));
        for (const button of buttons) button.disabled = true;
        buttons.length = 0;
        list.textContent = "";
        if (shown.length === 0) {
          const empty = document.createElement("p");
          empty.className = "cyre-hint";
          empty.textContent = memoryBook.error ? "记忆暂时无法读取。" : needle === ""
            ? "还没有记忆。模型觉得该记的会自己写进来，你也可以在上面手动加一条。"
            : "没有匹配的记忆。";
          list.appendChild(empty);
          return;
        }
        for (const item of shown) {
          const card = document.createElement("div");
          card.className = "cyre-mem-item";
          const text = document.createElement("p");
          text.className = "cyre-mem-text";
          text.textContent = String(item.text || "");
          const meta = document.createElement("div");
          meta.className = "cyre-mem-meta";
          const day = typeof item.created === "string" ? item.created.slice(0, 10) : "";
          const tags = Array.isArray(item.tags) && item.tags.length > 0 ? "　#" + item.tags.join(" #") : "";
          meta.textContent = day + tags + (item.pinned === true ? "　全局常驻" : item.project ? "　项目：" + item.project : "");
          const edit = document.createElement("button");
          edit.type = "button";
          edit.className = "cyre-btn";
          edit.setAttribute("data-role", "mem-edit");
          edit.textContent = "编辑";
          edit.disabled = memoryBook.error !== null;
          edit.addEventListener("click", () => {
            if (saving) return;
            editDraft(item);
            setStatus("正在编辑记忆", "");
          });
          const remove = document.createElement("button");
          remove.type = "button";
          remove.className = "cyre-btn";
          remove.setAttribute("data-role", "mem-del");
          remove.setAttribute("data-id", String(item.id || ""));
          remove.textContent = "删除";
          remove.disabled = memoryBook.error !== null;
          remove.addEventListener("click", () => {
            remove.disabled = true;
            setStatus("删除中…", "");
            void postMemory("remove", { id: String(item.id || "") })
              .then(() => {
                setStatus("已删除", "ok");
                paint();
              })
              .catch((error) => {
                remove.disabled = memoryBook.error !== null;
                setStatus(failMessage(error), "error");
              });
          });
          buttons.push(edit, remove);
          const actions = document.createElement("div");
          actions.className = "cyre-mem-actions";
          actions.append(edit, remove);
          card.append(text, meta, actions);
          list.appendChild(card);
        }
      }

      function paint() {
        enabledBox.checked = memoryBook.enabled === true;
        enabledBox.disabled = memoryBook.error !== null;
        addButton.disabled = saving || memoryBook.error !== null;
        clearButton.disabled = memoryBook.error !== null;
        if (memoryBook.error && memoryBook.error !== "") setStatus(String(memoryBook.error), "error");
        const filePath = typeof memoryBook.path === "string" ? memoryBook.path : "";
        pathText.textContent = filePath !== "" ? filePath : "（宿主还没给出路径）";
        pathText.title = filePath;
        revealButton.disabled = filePath === "";
        hint.textContent = memoryBook.error && memoryBook.count > 0 ? "下面显示的是上次成功读取的记忆。" : memoryBook.count === 0
          ? "记忆存在宿主那边的 cyrene-memory.json 里（插件目录之外），换皮肤、重置主题都不会丢。"
          : "共 " + memoryBook.count + " 条。全局常驻规则优先加入提示词，其余按本轮任务和工作目录召回。";
        render();
      }

      function editDraft(item) {
        editingId = item?.id ?? null;
        textInput.value = item?.text ?? "";
        editingTags = item?.tags?.join(", ") ?? "";
        tagsInput.value = editingTags;
        projectInput.value = item?.project ?? "";
        pinnedBox.checked = item?.pinned === true;
        addButton.textContent = editingId === null ? "记住" : "保存修改";
        cancelButton.hidden = editingId === null;
      }

      cancelButton.addEventListener("click", () => {
        if (saving) return;
        editDraft(null);
        setStatus(memoryBook.error || "", memoryBook.error ? "error" : "");
      });

      reloadButton.addEventListener("click", async () => {
        reloadButton.disabled = true;
        setStatus("载入中…", "");
        const ok = await loadMemories(true);
        reloadButton.disabled = false;
        setStatus(ok ? "已重新载入" : memoryBook.error, ok ? "ok" : "error");
      });

      enabledBox.addEventListener("change", () => {
        void postMemory("toggle", { enabled: enabledBox.checked })
          .then(() => setStatus(enabledBox.checked ? "已打开" : "已关闭", "ok"))
          .catch((error) => {
            paint();
            setStatus(failMessage(error), "error");
          });
      });

      addButton.addEventListener("click", () => {
        const text = textInput.value;
        if (text.trim() === "") {
          setStatus("先写点要记的东西", "error");
          return;
        }
        saving = true;
        addButton.disabled = true;
        for (const field of [textInput, tagsInput, projectInput, pinnedBox]) field.disabled = true;
        const editing = editingId !== null;
        const tags = editing && tagsInput.value === editingTags ? undefined : tagsInput.value;
        setStatus("保存中…", "");
        void postMemory(editing ? "update" : "add", { id: editingId ?? undefined, text, tags, pinned: pinnedBox.checked, project: projectInput.value.trim() })
          .then(() => {
            editDraft(null);
            setStatus(editing ? "已保存修改" : "已记住", "ok");
          })
          .catch((error) => {
            setStatus(failMessage(error), "error");
          })
          .finally(() => {
            saving = false;
            for (const field of [textInput, tagsInput, projectInput, pinnedBox]) field.disabled = false;
            paint();
          });
      });

      searchInput.addEventListener("input", () => {
        keyword = searchInput.value;
        render();
      });

      clearButton.addEventListener("click", () => {
        if (memoryBook.count === 0) {
          setStatus("本来就是空的", "");
          return;
        }
        if (!window.confirm("清空全部 " + memoryBook.count + " 条记忆？这一步不会进撤销队列。")) return;
        void postMemory("clear")
          .then(() => {
            setStatus("已清空", "ok");
            paint();
          })
          .catch((error) => setStatus(failMessage(error), "error"));
      });

      // 「打开文件位置」：浏览器自己开不了资源管理器，交给宿主进程 spawn。
      // 桌面壳没这一手（远程页面 / 手机端）时，退回浏览器里看原文。
      revealButton.addEventListener("click", () => {
        const filePath = typeof memoryBook.path === "string" ? memoryBook.path : "";
        if (filePath === "") {
          setStatus("宿主还没给出路径", "error");
          return;
        }
        revealButton.disabled = true;
        setStatus("正在打开…", "");
        const done = (value) => {
          revealButton.disabled = false;
          if (value !== null && value !== undefined && value.opened === false) {
            try {
              window.open(new URL(MEMORY_RAW_PATH, document.baseURI).href, "_blank", "noopener");
            } catch (error) {
              setStatus("打不开，路径在上面这行", "error");
              return;
            }
            setStatus("已在浏览器里打开原文", "ok");
            return;
          }
          setStatus(value?.exists === false ? "已打开记忆文件所在目录" : "已在文件管理器里定位到它", "ok");
        };
        const fail = (error) => {
          revealButton.disabled = false;
          setStatus(failMessage(error), "error");
        };
        revealMemoryFile().then(done, fail);
      });

      watchers.add(paint);
      paint();

      return {
        el: root,
        paint,
        destroy() {
          watchers.delete(paint);
          root.remove();
        },
      };
    }

    let memoryPage = null;
    let memoryKeyHandler = null;

    function closeMemoryManager() {
      if (memoryPage === null) return;
      if (memoryKeyHandler !== null) document.removeEventListener("keydown", memoryKeyHandler);
      memoryPage.manager.destroy();
      memoryPage.el.remove();
      memoryPage = null;
      memoryKeyHandler = null;
    }

    function openMemoryManager() {
      if (memoryPage !== null) return;
      const el = document.createElement("div");
      el.className = "cyre-overlay cyre-overlay--wide";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", "昔涟 · 长期记忆");

      const head = document.createElement("div");
      head.className = "cyre-overlay-head";
      const mark = document.createElement("span");
      mark.className = "cyre-mark";
      mark.textContent = "✦";
      const title = document.createElement("span");
      title.className = "cyre-overlay-title";
      title.textContent = "长期记忆";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "cyre-close";
      close.setAttribute("aria-label", "关闭");
      close.textContent = "✕";
      close.addEventListener("click", () => closeMemoryManager());
      head.append(mark, title, close);

      const manager = createMemoryManager();
      el.append(head, manager.el);
      document.body.appendChild(el);
      memoryPage = { el, manager };
      // 打开时重读一次：可能刚在别的窗口里被模型写过。
      void loadMemories().then(() => manager.paint());

      memoryKeyHandler = (event) => {
        if (event.key === "Escape") closeMemoryManager();
      };
      document.addEventListener("keydown", memoryKeyHandler);
    }

    // ---------------------------------------------------------------------
    // 世界书管理器：只有索引（条目名 + 分类 + 字数），正文留在宿主那边。
    // 抓取 / 重载 / 清空三个动作都走 POST，宿主做完回一份新索引。
    // ---------------------------------------------------------------------
    function createWorldbookManager() {
      const root = document.createElement("div");
      root.className = "cyre-manager";
      // 这一页只放「干什么」：库有多大、什么时候抓的、三个动作。
      // 抓到的条目与原文都留在磁盘上，不往面板里铺——想看就点「打开文件位置」。
      root.innerHTML = [
        '<div class="cyre-manager-scroll">',
        '<div class="cyre-row">',
        '<span class="cyre-manager-status" data-role="wstatus"></span>',
        "</div>",
        '<p class="cyre-hint" data-role="wmeta"></p>',
        '<div class="cyre-row">',
        '<button type="button" class="cyre-btn cyre-primary" data-role="wb-fetch">从官方 wiki 抓取 / 更新</button>',
        '<button type="button" class="cyre-btn" data-role="wb-reveal">打开文件位置</button>',
        '<button type="button" class="cyre-btn" data-role="wb-clear">清空</button>',
        "</div>",
        '<p class="cyre-hint">库本身不进提示词，只挂一行索引；正文要等模型调用 cyrene_worldbook_search 时才会取几条回来。想翻原文就点「打开文件位置」——那是磁盘上的一份 json，交给你自己的编辑器看。</p>',
        "</div>",
      ].join("");

      const pick = (role) => root.querySelector('[data-role="' + role + '"]');
      const status = pick("wstatus");
      const meta = pick("wmeta");
      const fetchButton = pick("wb-fetch");
      const revealButton = pick("wb-reveal");
      const clearButton = pick("wb-clear");

      function setStatus(text, tone) {
        status.textContent = text;
        if (tone) status.setAttribute("data-tone", tone);
        else status.removeAttribute("data-tone");
      }

      function errorText(error) {
        if (error && error.code === "fetch-failed") return "抓取失败：" + (error.message || "接口没回数据");
        if (error && error.code === "no-worldbook") return "还没有世界书文件，先抓取一次";
        if (error && error.code === "no-route") return "宿主半还是旧版（缺这条路由）：先重载插件行（或重启 DSH），再试一次";
        if (error && error.code === "not-found") return "这条路由没找到：宿主半可能还是旧版，重载插件行后再试";
        return (error && error.message) ? error.message : "操作失败";
      }

      function paint() {
        const version = worldbookBook.version === "" ? "（版本未知）" : "v" + worldbookBook.version;
        const fetched = worldbookBook.fetchedAt === "" ? "" : "　抓取于 " + worldbookBook.fetchedAt.slice(0, 10);
        meta.textContent = worldbookBook.count === 0
          ? "还没有资料库（抓一次约 3 MB，几秒钟）" + (worldbookBook.path === "" ? "" : "　" + worldbookBook.path)
          : version + "　" + worldbookBook.count + " 条　" + worldbookBook.characters.length + " 位角色" + fetched
            + (worldbookBook.path === "" ? "" : "　" + worldbookBook.path);
        if (worldbookBook.error && worldbookBook.error !== "") setStatus(String(worldbookBook.error), "error");
      }

      fetchButton.addEventListener("click", () => {
        fetchButton.disabled = true;
        setStatus("抓取中…（官方接口约 3 MB，几秒钟）", "");
        void postWorldbook("fetch")
          .then(() => {
            setStatus("抓好了：" + worldbookBook.count + " 条", "ok");
            paint();
          })
          .catch((error) => setStatus(errorText(error), "error"))
          .finally(() => {
            fetchButton.disabled = false;
          });
      });

      revealButton.addEventListener("click", () => {
        revealButton.disabled = true;
        setStatus("叫文件管理器…", "");
        void revealWorldbookFile()
          .then((value) => {
            if (value && value.opened === true) {
              setStatus("已在文件管理器里打开", "ok");
              return;
            }
            setStatus("没打开文件管理器，文件在这儿：" + (value && value.path ? value.path : worldbookBook.path), "");
          })
          .catch((error) => setStatus(errorText(error), "error"))
          .finally(() => {
            revealButton.disabled = false;
          });
      });

      clearButton.addEventListener("click", () => {
        const ok = typeof window.confirm === "function"
          ? window.confirm("清空世界书？删的是那份 json，人格、记忆、主题设定都不动。")
          : true;
        if (!ok) return;
        clearButton.disabled = true;
        void postWorldbook("clear")
          .then(() => {
            setStatus("已清空", "ok");
            paint();
          })
          .catch((error) => setStatus(errorText(error), "error"))
          .finally(() => {
            clearButton.disabled = false;
          });
      });

      const paintWatcher = () => paint();
      watchers.add(paintWatcher);
      queueMicrotask(paint);

      return {
        el: root,
        paint,
        destroy: () => {
          watchers.delete(paintWatcher);
          root.remove();
        },
      };
    }

    let worldbookPage = null;
    let worldbookKeyHandler = null;

    function closeWorldbookManager() {
      if (worldbookPage === null) return;
      if (worldbookKeyHandler !== null) document.removeEventListener("keydown", worldbookKeyHandler);
      worldbookPage.manager.destroy();
      worldbookPage.el.remove();
      worldbookPage = null;
      worldbookKeyHandler = null;
    }

    function openWorldbookManager() {
      if (worldbookPage !== null) return;
      const el = document.createElement("div");
      el.className = "cyre-overlay cyre-overlay--wide";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", "昔涟 · 世界书");

      const head = document.createElement("div");
      head.className = "cyre-overlay-head";
      const mark = document.createElement("span");
      mark.className = "cyre-mark";
      mark.textContent = "✦";
      const title = document.createElement("span");
      title.className = "cyre-overlay-title";
      title.textContent = "世界书";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "cyre-close";
      close.setAttribute("aria-label", "关闭");
      close.textContent = "✕";
      close.addEventListener("click", () => closeWorldbookManager());
      head.append(mark, title, close);

      const manager = createWorldbookManager();
      el.append(head, manager.el);
      document.body.appendChild(el);
      worldbookPage = { el, manager };
      void loadWorldbook().then(() => manager.paint());

      worldbookKeyHandler = (event) => {
        if (event.key === "Escape") closeWorldbookManager();
      };
      document.addEventListener("keydown", worldbookKeyHandler);
    }

    // ---------------------------------------------------------------------
    // 浮动面板
    // ---------------------------------------------------------------------
    let panel = null;
    let panelKeyHandler = null;

    function closePanel() {
      if (panel === null) return;
      if (panelKeyHandler !== null) document.removeEventListener("keydown", panelKeyHandler);
      panel.editor.destroy();
      panel.el.remove();
      panel = null;
      panelKeyHandler = null;
    }

    function openPanel() {
      if (panel !== null) {
        const area = panel.el.querySelector("textarea");
        if (area !== null) area.focus();
        return;
      }
      const el = document.createElement("div");
      el.className = "cyre-overlay";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", "昔涟 · 人格设定");

      const head = document.createElement("div");
      head.className = "cyre-overlay-head";
      const mark = document.createElement("span");
      mark.className = "cyre-mark";
      mark.textContent = "✦";
      const title = document.createElement("span");
      title.className = "cyre-overlay-title";
      title.textContent = "昔涟 · 人格设定";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "cyre-close";
      close.setAttribute("aria-label", "关闭");
      close.textContent = "✕";
      close.addEventListener("click", () => closePanel());
      head.append(mark, title, close);

      const editor = createEditor();
      el.append(head, editor.el);
      document.body.appendChild(el);
      panel = { el, editor };

      panelKeyHandler = (event) => {
        if (event.key === "Escape") closePanel();
      };
      document.addEventListener("keydown", panelKeyHandler);
    }

    // ---------------------------------------------------------------------
    // 槽位组件
    // ---------------------------------------------------------------------
    function createComponents() {
      let react = null;
      try {
        react = require("react");
      } catch (error) {
        log("warn", "React 不可用，侧边栏入口已跳过（主题与设置页之外的能力不受影响）", error);
        return null;
      }
      const h = react.createElement;

      /** 侧边栏底部、设置按钮旁边的入口；ownerProps 只有 { wide }。 */
      function CyreneAction(props) {
        const wide = !props || props.wide !== false;
        return h("button", {
          type: "button",
          className: "cyre-navbtn",
          title: "昔涟 · 人格设定",
          "aria-label": "昔涟 · 人格设定",
          onClick: () => openPanel(),
        }, h("span", { className: "cyre-mark" }, "✦"), wide ? h("span", null, "昔涟") : null);
      }

      /** 设置页里的同一份编辑器。 */
      function CyreneSettings() {
        const host = react.useRef(null);
        const [, bump] = react.useState(0);
        // 版本号要等第一份状态回来才有，所以跟别的块一样订阅一次刷新。
        react.useEffect(() => {
          const refresh = () => bump((n) => n + 1);
          watchers.add(refresh);
          return () => watchers.delete(refresh);
        }, []);
        react.useEffect(() => {
          const editor = createEditor();
          host.current.appendChild(editor.el);
          return () => editor.destroy();
        }, []);
        const version = state.pluginVersion;
        return h("div", { className: "cyre-page" },
          h("div", { className: "cyre-page-head" },
            h("h2", { className: "cyre-page-title" }, "✦ 昔涟 · 人格与主题"),
            version === ""
              ? null
              : h("span", {
                className: "cyre-ver",
                "data-role": "version",
                title: "插件版本：package.json 里的 version（重装才会换）",
              }, "v" + version)),
          h("p", { className: "cyre-page-lead" }, "这里写下的设定就是昔涟的人格底稿：每一次新对话都会以这段口吻回答。改完点保存即可，不必重载插件。"),
          h("div", { ref: host }));
      }

      /**
       * 新会话欢迎页：把内置那条动态鱼换成昔涟的形象，并自带一句艺术字欢迎语。
       * 槽位 conversation.hero.brand.mark 是单占位、官方包不占，兜底才是鱼；
       * 我们占位后就由这里渲染（形象字节走宿主半的 /cyrene/hero）。
       * 欢迎语末尾若是音符（♪ ♫ 🎵 🎶）就单独拆一个 span，让它自己轻轻晃。
       */
      function CyreneHero() {
        const [, bump] = react.useState(0);
        const [broken, setBroken] = react.useState(false);
        react.useEffect(() => {
          const refresh = () => bump((n) => n + 1);
          watchers.add(refresh);
          return () => watchers.delete(refresh);
        }, []);
        const { text, note } = splitHeroTitle(state.heroTitle);
        return h("span", { className: "cyre-hero" },
          broken || state.heroReady === false ? null : h("img", {
            className: "cyre-hero-mark",
            src: heroSrc(),
            alt: "",
            draggable: false,
            onError: () => setBroken(true),
          }),
          h("span", { className: "cyre-hero-title" },
            h("span", { className: "cyre-hero-title-text" }, text),
            note === "" ? null : h("span", { className: "cyre-hero-note" }, note)));
      }

      return { CyreneAction, CyreneSettings, CyreneHero };
    }

    // ---------------------------------------------------------------------
    // 入口
    // ---------------------------------------------------------------------
    function apply(ctx) {
      hostCtx = ctx;

      // 样式表：随插件卸载自动移除。
      ctx.effect(() => {
        const tag = document.createElement("style");
        tag.setAttribute("data-plugin-css", PACKAGE_ID);
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => tag.remove();
      }, PACKAGE_ID + ": stylesheet");

      // 欢迎语的自定义 CSS：单独一张 <style>，内容由 state.heroCss 决定。
      // 放在主题样式后面，同权重的声明天然能盖住默认那套粉白渐变。
      ctx.effect(() => {
        const tag = document.createElement("style");
        tag.setAttribute("data-plugin-css", PACKAGE_ID + "-hero");
        tag.textContent = heroCssText(state.heroCss);
        document.head.appendChild(tag);
        heroStyleTag = tag;
        return () => {
          heroStyleTag = null;
          tag.remove();
        };
      }, PACKAGE_ID + ": hero stylesheet");

      // body 作用域：卸载时还原（含主题开关属性）。
      ctx.effect(() => {
        document.body.setAttribute(BODY_ATTR, "");
        return () => {
          document.body.removeAttribute(BODY_ATTR);
          document.body.removeAttribute(SKIN_ATTR);
        };
      }, PACKAGE_ID + ": body scope");

      // 客户端 loader 会把没有 data-plugin 的 <style> 盖上本插件 id，
      // 卸载时会连带删掉别的插件的运行时样式；把不属于本包的标记摘掉。
      ctx.effect(() => () => {
        const claimed = document.querySelectorAll('style[data-plugin="' + PACKAGE_ID + '"]:not([data-plugin-css])');
        for (const tag of claimed) tag.removeAttribute("data-plugin");
      }, PACKAGE_ID + ": release styles claimed by the loader");

      // 页面重新可见 / 重新获得焦点时，从宿主同步一次：外部或其他窗口改过的
      // 设定不必刷新页面就能对上；有未保存的编辑时跳过，免得盖掉正在写的内容。
      // 背景清单也一起重扫：往 Background/ 里新丢一张图，切回来就看得见。
      ctx.effect(() => {
        const resync = () => {
          if (document.visibilityState === "hidden") return;
          if (pendingEdits.size > 0) return;
          void load(true);
          void loadBackgrounds();
          sweepBrokenStickers();
        };
        document.addEventListener("visibilitychange", resync);
        window.addEventListener("focus", resync);
        return () => {
          document.removeEventListener("visibilitychange", resync);
          window.removeEventListener("focus", resync);
        };
      }, PACKAGE_ID + ": resync on focus");

      // 聊天里的贴图是 Markdown 的绝对路径：路径写错、或者外壳把 `file://` 拦掉时，
      // DSH 只会显示「图片无法预览」。这里兜一手——按 `alt` 里的名字回查清单里的 id，
      // 改用宿主半的字节路由再试一次（面板缩略图走的就是这条路，不依赖路径写法）。
      // 只在真的失败时（`error` 事件、或 `complete` 但 `naturalWidth` 为 0）才动手。
      ctx.effect(() => {
        const onError = (event) => {
          const target = event === null || event === undefined ? null : event.target;
          if (target !== null && target !== undefined && String(target.tagName).toUpperCase() === "IMG") repairStickerImage(target);
        };
        document.addEventListener("error", onError, true);
        sweepBrokenStickers();
        return () => document.removeEventListener("error", onError, true);
      }, PACKAGE_ID + ": sticker repair");

      // 背景层：body 上挂一层（z-index:-1、pointer-events:none，不参与布局也不接指针），
      // 开机就把清单读回来；卸载时把层和轮换定时器一起收走。
      // 深浅色和背景图**不绑定**：切外观不重铺背景，换背景也不动外观。
      ctx.effect(() => {
        ensureBackgroundLayer();
        void loadBackgrounds();
        return () => {
          stopRotation();
          if (backgroundLayer !== null) backgroundLayer.el.remove();
          backgroundLayer = null;
          backgroundAnchor = null;
          backgroundItems = [];
        };
      }, PACKAGE_ID + ": background layer");

      // 活页面取证：开机抓一份，之后每 5 秒在内容变化时抓一份。
      // 只在主题开着的时候跑；setInterval 在 node 里 unref，免得拖住测试进程。
      ctx.effect(() => {
        const tick = () => {
          if (state.theme !== true) return;
          void pushReport(false);
        };
        void pushReport(true);
        if (typeof setInterval !== "function") return () => {};
        reportTimer = setInterval(tick, REPORT_INTERVAL_MS);
        if (reportTimer && typeof reportTimer.unref === "function") reportTimer.unref();
        return () => {
          if (reportTimer !== null) clearInterval(reportTimer);
          reportTimer = null;
        };
      }, PACKAGE_ID + ": dom report");

      const components = createComponents();
      if (components !== null) {
        // 槽位注册的失败必须留在自己这一层。single 槽不允许同优先级重复注册，抛出去会被
        // 算到「声明这个槽位的宿主入口」头上——在 DSH Desktop 上就是整个客户端入口激活失败、
        // GUI 起不来（issue #1）。所以每处 inject 的回调内部单独兜住，只记一条 warn。
        const safeInject = (name, register) => {
          try {
            ctx.slots.inject(name, () => {
              try {
                return register();
              } catch (error) {
                log("warn", `槽位 ${name} 注册失败，跳过（主题其余部分照常）`, error);
                return () => {};
              }
            });
          } catch (error) {
            log("warn", `槽位 ${name} 注入失败，跳过（主题其余部分照常）`, error);
          }
        };

        safeInject("sidebar.footer.action", () => ctx.slots.register({
          name: "sidebar.footer.action",
          id: "cyrene-persona",
          order: 20,
          label: () => "昔涟",
        }, components.CyreneAction));

        safeInject("settings.section", () => ctx.slots.register({
          name: "settings.section",
          id: "cyrene-theme",
          order: 30,
          label: () => "昔涟 · 主题",
        }, components.CyreneSettings));

        // 欢迎页那个单占位槽位单独管：它在设置里带开关，关掉时要把注册**撤掉**
        // 宿主自己的鱼 + 「探索未至之境」才会回来（single 槽只要有注册就不走兜底）。
        // 这里先按默认（开）挂上，等 /cyrene/state 读回来再按 hero.enabled 校正。
        heroComponent = components.CyreneHero;
        syncHeroSlot(state.heroEnabled);
        ctx.effect(() => () => syncHeroSlot(false), PACKAGE_ID + ": hero slot");
      }

      void load().then(() => {
        applySkin();
        log("info", state.theme ? "昔涟主题已启用" : "昔涟主题已关闭（设置里可重新打开）");
      });
    }

    exports.apply = apply;
    exports.inject = ["slots"];
    return module.exports;
  },
});
