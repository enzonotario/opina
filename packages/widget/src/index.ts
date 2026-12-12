type Appearance = {
  background?: string
  button?: string
  text?: string
  position?: 'left' | 'right'
  scaleStyle?: 'emojis' | 'numbers' | 'stars'
  lowLabel?: Record<string, string>
  highLabel?: Record<string, string>
  options?: Array<{ value: number, label: Record<string, string> }>
  imageUrl?: string
  locale?: string
  includeScreenshot?: boolean
}

type Frequency =
  | { mode: 'until_submit' }
  | { mode: 'once' }
  | { mode: 'always' }
  | { mode: 'cooldown', days: number }
  | { days?: number } // legacy

type Survey = {
  id: string
  type: string
  question: Record<string, string>
  followUp: Record<string, string> | null
  thanks: Record<string, string> | null
  appearance: Appearance
  trigger: Record<string, unknown>
  targeting: {
    include?: string[]
    exclude?: string[]
    sampleRate?: number
    devices?: Array<'desktop' | 'tablet' | 'mobile'>
  }
  frequency: Frequency
}

type Config = {
  projectId: string
  settings?: Record<string, unknown>
  surveys: Survey[]
}

type ShowOptions = {
  force?: boolean
  expanded?: boolean
  /**
   * Anchor for popover placement (footer “Dejá tu opinión”, data-opina, …).
   * Accepts an Element, a click Event, or a CSS selector.
   * Prefer above the trigger; flips below when there is not enough space.
   */
  anchor?: Element | Event | string | null
}

type OpinaApi = {
  /** Force-open (footer / data-opina). Skips frequency gates. */
  show: (surveyId?: string, opts?: ShowOptions) => void
  /**
   * Soft-open for host-driven prompts. Respects frequency, path and device.
   * Use after your own visit/cooldown gates.
   */
  prompt: (surveyId?: string, opts?: Omit<ShowOptions, 'force'>) => void
  hide: () => void
  setMeta: (meta: Record<string, unknown>) => void
  setLocale: (locale: string) => void
  on: (event: string, handler: (...args: unknown[]) => void) => void
}

const EMOJIS = ['😠', '🙁', '😐', '🙂', '😍']

const DEFAULT_HELPFUL_OPTIONS: Array<{ value: number, label: Record<string, string> }> = [
  { value: 4, label: { es: 'Muy útil', en: 'Very helpful' } },
  { value: 3, label: { es: 'Útil', en: 'Helpful' } },
  { value: 2, label: { es: 'No útil', en: 'Not helpful' } },
  { value: 1, label: { es: 'Confuso', en: 'Confusing' } },
]

const state = {
  key: '',
  baseUrl: '',
  config: null as Config | null,
  meta: {} as Record<string, unknown>,
  locale: typeof navigator !== 'undefined' ? navigator.language : 'en',
  visitorId: '',
  host: null as HTMLElement | null,
  shadow: null as ShadowRoot | null,
  shownAt: 0,
  handlers: new Map<string, Array<(...args: unknown[]) => void>>(),
  armed: new Set<string>(),
  mountedSlots: new Set<string>(),
  escHandler: null as ((ev: KeyboardEvent) => void) | null,
  anchor: null as HTMLElement | null,
  popoverReposition: null as (() => void) | null,
}

function emit(event: string, payload?: unknown) {
  for (const handler of state.handlers.get(event) || []) {
    try {
      handler(payload)
    }
    catch { /* ignore listener errors */ }
  }
}

function quiet<T>(fn: () => T): T | undefined {
  try {
    return fn()
  }
  catch {
    return undefined
  }
}

async function quietAsync(fn: () => Promise<void>) {
  try {
    await fn()
  }
  catch { /* ignore */ }
}

function t(map: Record<string, string> | null | undefined, fallback: string) {
  if (!map) return fallback
  const short = state.locale.slice(0, 2)
  return map[state.locale] || map[short] || map.es || map.en || fallback
}

function storageKey(surveyId: string, pathScoped = false) {
  if (pathScoped) return `opina:freq:${state.key}:${surveyId}:${location.pathname}`
  return `opina:freq:${state.key}:${surveyId}`
}

type FreqMode =
  | { mode: 'until_submit' }
  | { mode: 'once' }
  | { mode: 'always' }
  | { mode: 'cooldown', days: number }

function freqMode(survey: Survey): FreqMode {
  const f = survey.frequency || { mode: 'once' }
  if ('mode' in f && f.mode === 'until_submit') return { mode: 'until_submit' }
  if ('mode' in f && f.mode === 'once') return { mode: 'once' }
  if ('mode' in f && f.mode === 'always') return { mode: 'always' }
  if ('mode' in f && f.mode === 'cooldown') {
    return { mode: 'cooldown', days: Number((f as { days?: number }).days) || 30 }
  }
  if (typeof (f as { days?: number }).days === 'number') {
    const days = (f as { days: number }).days
    if (days === 0) return { mode: 'always' }
    return { mode: 'cooldown', days }
  }
  return { mode: 'once' }
}

function isPathScoped(survey: Survey) {
  return survey.type === 'helpful'
}

function isFrequencyBlocked(survey: Survey) {
  const f = freqMode(survey)
  if (f.mode === 'always') return false
  const raw = quiet(() => localStorage.getItem(storageKey(survey.id, isPathScoped(survey))))
  if (!raw) return false
  if (raw === '1') return true
  const until = Number(raw)
  return Number.isFinite(until) && Date.now() < until
}

function markFrequency(survey: Survey, reason: 'submit' | 'dismiss') {
  const f = freqMode(survey)
  if (f.mode === 'always') return
  if (f.mode === 'until_submit' && reason === 'dismiss') return
  const key = storageKey(survey.id, isPathScoped(survey))
  if (f.mode === 'cooldown') {
    const until = Date.now() + f.days * 86400000
    quiet(() => localStorage.setItem(key, String(until)))
    return
  }
  quiet(() => localStorage.setItem(key, '1'))
}

function device(): 'mobile' | 'tablet' | 'desktop' {
  const w = window.innerWidth
  if (w < 768) return 'mobile'
  if (w < 1024) return 'tablet'
  return 'desktop'
}

function ensureVisitorId() {
  const key = `opina:vid:${state.key}`
  let id = quiet(() => localStorage.getItem(key)) || ''
  if (!id) {
    id = `v_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
    quiet(() => localStorage.setItem(key, id))
  }
  state.visitorId = id
}

function matchGlob(pattern: string, path: string) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE::/g, '.*')
  return new RegExp(`^${escaped}$`).test(path)
}

function pathAllowed(survey: Survey) {
  const path = location.pathname
  const include = survey.targeting?.include || []
  const exclude = survey.targeting?.exclude || []
  if (exclude.some(p => matchGlob(p, path))) return false
  if (include.length && !include.some(p => matchGlob(p, path))) return false
  return true
}

function deviceAllowed(survey: Survey) {
  const allowed = survey.targeting?.devices
  if (!allowed || !allowed.length) return true
  return allowed.includes(device())
}

function sampleAllows(survey: Survey) {
  const rate = Number(survey.targeting?.sampleRate ?? 100)
  if (rate >= 100) return true
  if (rate <= 0) return false
  const key = `opina:sample:${state.key}:${survey.id}`
  let bucket = quiet(() => localStorage.getItem(key))
  if (bucket == null) {
    bucket = String(Math.floor(Math.random() * 100))
    quiet(() => localStorage.setItem(key, bucket!))
  }
  return Number(bucket) < rate
}

function canAutoShow(survey: Survey) {
  return !isFrequencyBlocked(survey)
    && pathAllowed(survey)
    && deviceAllowed(survey)
    && sampleAllows(survey)
}

async function loadConfig() {
  const url = `${state.baseUrl}/api/v1/widget/config?key=${encodeURIComponent(state.key)}`
  const res = await fetch(url, { credentials: 'omit' })
  if (!res.ok) throw new Error('config failed')
  state.config = await res.json() as Config
}

const LIGHT_BG = '#ffffff'
const LIGHT_TEXT = '#18181b'
const DARK_BG = '#18181b'
const DARK_TEXT = '#f4f4f5'

type ThemeTarget = { root: ShadowRoot, appearance: Appearance }
const themeTargets = new Set<ThemeTarget>()
let themeObserver: MutationObserver | null = null
let themeMedia: MediaQueryList | null = null

function parseHex(color: string): { r: number, g: number, b: number } | null {
  const c = color.trim().toLowerCase()
  if (c === 'white') return { r: 255, g: 255, b: 255 }
  if (c === 'black') return { r: 0, g: 0, b: 0 }
  const short = /^#([0-9a-f]{3})$/.exec(c)
  if (short) {
    const h = short[1]!
    return {
      r: Number.parseInt(h[0]! + h[0], 16),
      g: Number.parseInt(h[1]! + h[1], 16),
      b: Number.parseInt(h[2]! + h[2], 16),
    }
  }
  const full = /^#([0-9a-f]{6})$/.exec(c)
  if (full) {
    const h = full[1]!
    return {
      r: Number.parseInt(h.slice(0, 2), 16),
      g: Number.parseInt(h.slice(2, 4), 16),
      b: Number.parseInt(h.slice(4, 6), 16),
    }
  }
  return null
}

function relativeLuminance(color: string): number | null {
  const rgb = parseHex(color)
  if (!rgb) return null
  const lin = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b)
}

function isLightColor(color: string) {
  const L = relativeLuminance(color)
  return L != null && L > 0.6
}

function isDarkColor(color: string) {
  const L = relativeLuminance(color)
  return L != null && L < 0.4
}

/** Host dark mode: Tailwind/Nuxt `.dark`, data-theme, color-scheme, then prefers-color-scheme. */
function isHostDark() {
  if (typeof document === 'undefined') return false
  const root = document.documentElement
  const body = document.body
  if (root.classList.contains('dark') || body?.classList.contains('dark')) return true
  if (root.classList.contains('light') || body?.classList.contains('light')) return false
  const theme = root.getAttribute('data-theme')
    || root.getAttribute('data-color-mode')
    || root.dataset.theme
  if (theme === 'dark') return true
  if (theme === 'light') return false
  try {
    const scheme = getComputedStyle(root).colorScheme || ''
    if (scheme === 'dark') return true
    if (scheme === 'light') return false
  }
  catch { /* ignore */ }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function themeVars(a: Appearance) {
  let bg = a.background || LIGHT_BG
  let text = a.text || LIGHT_TEXT
  const btn = a.button || '#16a34a'
  const side = a.position === 'left' ? 'left' : 'right'
  let border = 'rgba(0,0,0,.12)'
  let borderSoft = 'rgba(0,0,0,.08)'
  let borderInput = 'rgba(0,0,0,.15)'
  let shadow = 'rgba(0,0,0,.14)'
  let grip = 'rgba(0,0,0,.14)'

  // Light default cards follow host dark mode; explicit dark cards stay as configured.
  if (isHostDark() && isLightColor(bg)) {
    bg = DARK_BG
    if (!a.text || isDarkColor(text)) text = DARK_TEXT
    border = 'rgba(255,255,255,.14)'
    borderSoft = 'rgba(255,255,255,.1)'
    borderInput = 'rgba(255,255,255,.18)'
    shadow = 'rgba(0,0,0,.45)'
    grip = 'rgba(255,255,255,.2)'
  }

  return `--opina-bg:${bg};--opina-btn:${btn};--opina-text:${text};--opina-side:${side};--opina-border:${border};--opina-border-soft:${borderSoft};--opina-border-input:${borderInput};--opina-shadow:${shadow};--opina-grip:${grip};`
}

function applyCssVars(el: HTMLElement, vars: string) {
  for (const part of vars.split(';')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const i = trimmed.indexOf(':')
    if (i < 0) continue
    el.style.setProperty(trimmed.slice(0, i).trim(), trimmed.slice(i + 1).trim())
  }
}

function applyThemeToRoot(root: ShadowRoot, a: Appearance) {
  const vars = themeVars(a)
  root.querySelectorAll<HTMLElement>('.wrap, .teaser').forEach((el) => {
    applyCssVars(el, vars)
  })
}

function bindTheme(root: ShadowRoot, a: Appearance) {
  for (const t of [...themeTargets]) {
    if (t.root === root) themeTargets.delete(t)
  }
  themeTargets.add({ root, appearance: a })
  ensureThemeWatch()
}

function ensureThemeWatch() {
  if (typeof document === 'undefined') return
  if (!themeObserver) {
    themeObserver = new MutationObserver(() => {
      for (const t of themeTargets) applyThemeToRoot(t.root, t.appearance)
    })
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-color-mode', 'style'],
    })
    if (document.body) {
      themeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-color-mode'],
      })
    }
  }
  if (!themeMedia) {
    themeMedia = window.matchMedia('(prefers-color-scheme: dark)')
    themeMedia.addEventListener('change', () => {
      for (const t of themeTargets) applyThemeToRoot(t.root, t.appearance)
    })
  }
}

function isMobileViewport() {
  return window.innerWidth < 768
}

function resolveAnchor(anchor?: Element | Event | string | null): HTMLElement | null {
  if (!anchor) return null
  if (typeof anchor === 'string') {
    return document.querySelector(anchor)
  }
  if (typeof Event !== 'undefined' && anchor instanceof Event) {
    const t = anchor.target
    if (t instanceof Element) {
      return (t.closest('button, [role="button"], [data-opina], a') as HTMLElement | null)
        || (t as HTMLElement)
    }
    return null
  }
  if (anchor instanceof Element) return anchor as HTMLElement
  return null
}

function clearPopoverWatch() {
  if (state.popoverReposition) {
    window.removeEventListener('scroll', state.popoverReposition, true)
    window.removeEventListener('resize', state.popoverReposition)
    state.popoverReposition = null
  }
}

function clearPopover() {
  clearPopoverWatch()
  state.anchor = null
}

function positionPopover(wrap: HTMLElement, anchor: HTMLElement) {
  const gap = 10
  const pad = 8
  const rect = anchor.getBoundingClientRect()
  wrap.style.visibility = 'hidden'
  wrap.style.top = '0px'
  wrap.style.left = '0px'
  wrap.style.right = 'auto'
  wrap.style.bottom = 'auto'
  const size = wrap.getBoundingClientRect()
  const w = size.width || Math.min(360, window.innerWidth - pad * 2)
  const h = size.height || 180
  const spaceAbove = rect.top - pad
  const spaceBelow = window.innerHeight - rect.bottom - pad
  const placeAbove = spaceAbove >= h + gap || (spaceAbove >= spaceBelow && spaceAbove > gap)
  let top = placeAbove ? rect.top - h - gap : rect.bottom + gap
  let left = rect.left + rect.width / 2 - w / 2
  left = Math.max(pad, Math.min(left, window.innerWidth - w - pad))
  top = Math.max(pad, Math.min(top, window.innerHeight - h - pad))
  wrap.style.top = `${Math.round(top)}px`
  wrap.style.left = `${Math.round(left)}px`
  wrap.style.visibility = ''
  wrap.dataset.placement = placeAbove ? 'top' : 'bottom'
  const arrowX = rect.left + rect.width / 2 - left
  wrap.style.setProperty(
    '--opina-arrow-x',
    `${Math.round(Math.max(16, Math.min(arrowX, w - 16)))}px`,
  )
}

function bindPopover(wrap: HTMLElement | null, anchor: HTMLElement | null) {
  clearPopoverWatch()
  if (!wrap || !anchor) {
    state.anchor = null
    return
  }
  state.anchor = anchor
  const reposition = () => {
    if (!state.anchor || !document.contains(state.anchor)) return
    const el = state.shadow?.querySelector<HTMLElement>('.wrap.popover')
    if (el) positionPopover(el, state.anchor)
  }
  state.popoverReposition = reposition
  requestAnimationFrame(reposition)
  window.addEventListener('scroll', reposition, true)
  window.addEventListener('resize', reposition)
}

function css() {
  return `
:host{all:initial}
*{box-sizing:border-box;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.wrap{position:fixed;bottom:16px;z-index:2147483646;max-width:360px;width:calc(100vw - 32px)}
.wrap.right{right:16px;left:auto}
.wrap.left{left:16px;right:auto}
.wrap.popover{bottom:auto;right:auto;left:0;top:0;width:min(360px,calc(100vw - 16px));max-width:min(360px,calc(100vw - 16px))}
.wrap.popover .card{position:relative}
.wrap.popover .card::before{content:'';position:absolute;width:12px;height:12px;background:var(--opina-bg,#fff);border:1px solid var(--opina-border-soft,rgba(0,0,0,.08));transform:rotate(45deg);left:var(--opina-arrow-x,50%);margin-left:-6px;box-sizing:border-box;z-index:0}
.wrap.popover[data-placement="top"] .card::before{bottom:-7px;border-top:0;border-left:0}
.wrap.popover[data-placement="bottom"] .card::before{top:-7px;border-bottom:0;border-right:0}
.wrap.popover .card>*{position:relative;z-index:1}
.card{background:var(--opina-bg,#fff);color:var(--opina-text,#18181b);border:1px solid var(--opina-border-soft,rgba(0,0,0,.08));border-radius:16px;box-shadow:0 12px 40px var(--opina-shadow,rgba(0,0,0,.14));padding:16px}
.h{display:flex;justify-content:flex-end;margin-bottom:4px}
.q{font-size:15px;font-weight:600;line-height:1.35;margin:0 0 12px}
.x{border:0;background:transparent;color:inherit;opacity:.55;cursor:pointer;font-size:18px;line-height:1;padding:0 2px}
.scores{display:flex;gap:6px;flex-wrap:nowrap;justify-content:space-between}
.btn{border:1px solid var(--opina-border,rgba(0,0,0,.12));background:transparent;color:inherit;border-radius:12px;min-width:44px;height:44px;cursor:pointer;font-size:22px;line-height:1;display:flex;align-items:center;justify-content:center}
.btn:hover,.btn:focus-visible{border-color:var(--opina-btn,#16a34a);outline:none}
.btn.on{border-color:var(--opina-btn,#16a34a);box-shadow:0 0 0 2px color-mix(in srgb, var(--opina-btn,#16a34a) 35%, transparent)}
.labels{display:flex;justify-content:space-between;font-size:10px;opacity:.7;margin:6px 0 12px}
.actions{display:flex;justify-content:flex-end;gap:8px;margin-top:8px}
.send{border:0;border-radius:10px;background:var(--opina-btn,#16a34a);color:#fff;padding:8px 12px;font-weight:600;cursor:pointer}
.send:disabled{opacity:.4;cursor:not-allowed}
.back{border:0;background:transparent;color:inherit;opacity:.7;cursor:pointer;font-size:13px}
.follow{display:flex;flex-direction:column;gap:8px}
.ta{width:100%;min-height:72px;resize:vertical;border-radius:10px;border:1px solid var(--opina-border-input,rgba(0,0,0,.15));padding:8px 10px;font:inherit;background:transparent;color:inherit}
.thanks{font-size:15px;font-weight:600;margin:8px 0 16px;text-align:center}
.hp{position:absolute;left:-9999px;opacity:0;height:0;width:0}
.teaser{position:fixed;left:0;right:0;bottom:0;z-index:2147483646;width:100%;max-width:none;padding:0}
.teaser .card{position:relative;border-radius:14px 14px 0 0;padding:18px 12px 10px;display:flex;align-items:center;gap:6px;box-shadow:0 -6px 24px var(--opina-shadow,rgba(0,0,0,.14));cursor:pointer}
.teaser .grip{width:28px;height:3px;border-radius:99px;background:var(--opina-grip,rgba(0,0,0,.14));position:absolute;top:7px;left:50%;transform:translateX(-50%)}
.teaser .q{margin:0;flex:1;font-size:12px;font-weight:500;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.teaser .chev{border:0;background:transparent;color:inherit;opacity:.45;font-size:14px;padding:2px;cursor:pointer;line-height:1}
.teaser .x{padding:2px;font-size:16px}
.inline{position:relative;max-width:100%;width:100%;z-index:auto}
.inline .card{box-shadow:none;border-radius:12px;padding:14px 16px}
.inline .q{font-size:14px;font-weight:600;margin:0 0 10px}
.inline-head{display:flex;align-items:center;gap:10px;margin:0 0 12px}
.inline-head .q{margin:0;flex:1;min-width:0}
.logo{width:36px;height:36px;object-fit:contain;flex-shrink:0;border-radius:8px}
.pills{display:flex;flex-wrap:wrap;gap:8px}
.pill{border:1px solid var(--opina-border,rgba(0,0,0,.12));background:transparent;color:inherit;border-radius:999px;padding:7px 14px;cursor:pointer;font-size:13px;font-weight:500;line-height:1.2}
.pill:hover,.pill:focus-visible{border-color:var(--opina-btn,#16a34a);outline:none}
.pill.on{border-color:var(--opina-btn,#16a34a);background:color-mix(in srgb, var(--opina-btn,#16a34a) 12%, transparent);box-shadow:0 0 0 2px color-mix(in srgb, var(--opina-btn,#16a34a) 28%, transparent)}
.inline .thanks{margin:4px 0;text-align:left;font-size:14px}
@media (max-width:767px){
  .wrap:not(.teaser):not(.inline):not(.popover){left:0!important;right:0!important;bottom:0;width:100%;max-width:none;padding:0}
  .wrap:not(.teaser):not(.inline):not(.popover) .card{border-radius:16px 16px 0 0;max-height:min(78vh,640px);overflow:auto;box-shadow:0 -8px 32px var(--opina-shadow,rgba(0,0,0,.16))}
  .scores .btn{min-width:0;flex:1}
}
`
}

function ensureHost() {
  if (state.host && state.shadow) return
  const host = document.createElement('div')
  host.id = 'opina-root'
  const shadow = host.attachShadow({ mode: 'closed' })
  document.documentElement.appendChild(host)
  state.host = host
  state.shadow = shadow
}

function clearEsc() {
  if (state.escHandler) {
    document.removeEventListener('keydown', state.escHandler)
    state.escHandler = null
  }
}

function hide() {
  clearEsc()
  clearPopover()
  if (state.shadow) {
    for (const t of [...themeTargets]) {
      if (t.root === state.shadow) themeTargets.delete(t)
    }
    state.shadow.innerHTML = ''
  }
  emit('dismiss')
}

function ui(survey: Survey, key: string, fallback: string) {
  const locale = survey.appearance?.locale || state.locale
  const short = locale.slice(0, 2)
  const map: Record<string, Record<string, string>> = {
    next: { es: 'Siguiente', en: 'Next' },
    send: { es: 'Enviar', en: 'Send' },
    back: { es: 'Atrás', en: 'Back' },
    close: { es: 'Cerrar', en: 'Close' },
  }
  return map[key]?.[locale] || map[key]?.[short] || map[key]?.es || fallback
}

function loadScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`)
    if (existing) {
      resolve()
      return
    }
    const s = document.createElement('script')
    s.src = src
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('capture load failed'))
    document.head.appendChild(s)
  })
}

async function captureScreenshot(): Promise<string | null> {
  try {
    await loadScript(`${state.baseUrl}/capture.js?v=ms2`)
    const fn = window.__opinaCapture
    if (!fn) return null
    return await fn()
  }
  catch {
    return null
  }
}

async function uploadScreenshot(survey: Survey, responseId: string, image: string) {
  await fetch(`${state.baseUrl}/api/v1/widget/screenshots`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    body: JSON.stringify({
      key: state.key,
      surveyId: survey.id,
      responseId,
      visitorId: state.visitorId,
      image,
    }),
  })
}

async function capturePageWithoutWidget() {
  if (!state.host) return captureScreenshot()
  state.host.style.visibility = 'hidden'
  try {
    return await captureScreenshot()
  }
  finally {
    state.host.style.visibility = ''
  }
}

async function submit(survey: Survey, score: number, comment: string, hp: string) {
  const wantShot = survey.appearance?.includeScreenshot === true
  // Capture in parallel with the response POST so the UI is not blocked.
  const shotPromise = wantShot ? capturePageWithoutWidget() : Promise.resolve(null)

  const payload = await submitResponse(survey, score, comment, hp, state.shownAt)
  if (payload === false) return
  showThanks(survey)

  if (wantShot && payload.id) {
    quietAsync(async () => {
      const image = await shotPromise
      if (image) await uploadScreenshot(survey, payload.id!, image)
    })
  }
}

function showThanks(survey: Survey) {
  const shadow = state.shadow!
  const a = survey.appearance || {}
  const side = a.position === 'left' ? 'left' : 'right'
  const anchor = state.anchor
  const wrapClass = anchor ? 'wrap popover' : `wrap ${side}`
  const msg = t(survey.thanks, t({ es: '¡Gracias por tus comentarios!', en: 'Thanks for your feedback!' }, 'Thanks!'))
  shadow.innerHTML = `
    <style>${css()}</style>
    <div class="${wrapClass}" style="${themeVars(a)}">
      <div class="card" role="dialog" aria-label="Thanks">
        <div class="h"><button class="x" type="button" aria-label="Close" data-x>×</button></div>
        <p class="thanks">${escapeHtml(msg)}</p>
        <div class="actions"><button class="send" type="button" data-close>${escapeHtml(ui(survey, 'close', 'Close'))}</button></div>
      </div>
    </div>
  `
  bindTheme(shadow, a)
  if (anchor) bindPopover(shadow.querySelector<HTMLElement>('.wrap.popover'), anchor)
  const close = () => hide()
  shadow.querySelector('[data-x]')?.addEventListener('click', close)
  shadow.querySelector('[data-close]')?.addEventListener('click', close)
  setTimeout(close, 2500)
}

function scoreButtons(survey: Survey): Array<{ value: number, label: string }> {
  if (survey.type === 'thumbs') {
    return [
      { value: 1, label: '👍' },
      { value: 0, label: '👎' },
    ]
  }
  const style = survey.appearance?.scaleStyle || 'emojis'
  return [1, 2, 3, 4, 5].map((n) => {
    if (style === 'stars') return { value: n, label: '★' }
    if (style === 'numbers') return { value: n, label: String(n) }
    return { value: n, label: EMOJIS[n - 1]! }
  })
}

function helpfulOptions(survey: Survey): Array<{ value: number, label: string }> {
  const raw = survey.appearance?.options
  const source = Array.isArray(raw) && raw.length === 4
    ? raw
    : DEFAULT_HELPFUL_OPTIONS
  return [...source]
    .sort((a, b) => b.value - a.value)
    .map(o => ({
      value: o.value,
      label: t(o.label, String(o.value)),
    }))
}

function helpfulLogoHtml(a: Appearance) {
  const url = (a.imageUrl || '').trim()
  if (!url) return ''
  return `<img class="logo" src="${escapeHtml(url)}" alt="" width="36" height="36" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`
}

function helpfulHeadHtml(title: string, a: Appearance, id = 'opina-helpful-q') {
  const logo = helpfulLogoHtml(a)
  const q = `<p class="q" id="${id}">${escapeHtml(title)}</p>`
  if (!logo) return q
  return `<div class="inline-head">${logo}${q}</div>`
}

function screenResolution(): string | undefined {
  try {
    const w = window.screen?.width
    const h = window.screen?.height
    if (!w || !h) return undefined
    return `${Math.round(w)}x${Math.round(h)}`
  }
  catch {
    return undefined
  }
}

async function submitResponse(
  survey: Survey,
  score: number,
  comment: string,
  hp: string,
  shownAt: number,
) {
  if (Date.now() - shownAt < 800) return false
  const resolution = screenResolution()
  const body = {
    key: state.key,
    surveyId: survey.id,
    score,
    comment: comment || null,
    path: location.pathname,
    host: location.host,
    locale: state.locale,
    visitorId: state.visitorId,
    metadata: {
      ...state.meta,
      ...(resolution ? { resolution } : {}),
    },
    device: device(),
    shownAt,
    hp,
  }
  const res = await fetch(`${state.baseUrl}/api/v1/widget/responses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error('submit failed')
  const payload = await res.json() as { ok?: boolean, id?: string }
  markFrequency(survey, 'submit')
  emit('submit', { surveyId: survey.id, score, comment })
  return payload
}

function renderHelpful(slot: HTMLElement, survey: Survey, opts?: { force?: boolean }) {
  const mountKey = `${survey.id}:${location.pathname}:${slot.getAttribute('data-opina-slot') || ''}`
  if (state.mountedSlots.has(mountKey) && !opts?.force) return
  if (!opts?.force) {
    if (isFrequencyBlocked(survey) || !pathAllowed(survey) || !deviceAllowed(survey) || !sampleAllows(survey)) {
      emit('suppressed', { surveyId: survey.id, reason: 'gates' })
      return
    }
  }

  state.mountedSlots.add(mountKey)
  const shadow = slot.shadowRoot || slot.attachShadow({ mode: 'closed' })
  const a = survey.appearance || {}
  const question = t(survey.question, 'Was this helpful?')
  const follow = survey.followUp
    ? t(survey.followUp, '')
    : t({ es: 'Cuéntanos más (opcional)', en: 'Tell us more (optional)' }, 'Tell us more (optional)')
  const thanksMsg = t(survey.thanks, t({ es: '¡Gracias por tus comentarios!', en: 'Thanks for your feedback!' }, 'Thanks!'))
  const shownAt = Date.now()
  let chosen: number | null = null
  let step: 'rating' | 'comment' | 'thanks' = 'rating'

  const paint = () => {
    if (step === 'thanks') {
      shadow.innerHTML = `
        <style>${css()}</style>
        <div class="wrap inline" style="${themeVars(a)}">
          <div class="card" role="status" aria-live="polite">
            ${helpfulHeadHtml(thanksMsg, a, 'opina-helpful-thanks')}
          </div>
        </div>
      `
      bindTheme(shadow, a)
      return
    }

    if (step === 'comment') {
      shadow.innerHTML = `
        <style>${css()}</style>
        <div class="wrap inline" style="${themeVars(a)}">
          <div class="card" role="group" aria-label="Feedback">
            ${helpfulHeadHtml(follow, a, 'opina-helpful-follow')}
            <div class="follow">
              <textarea class="ta" data-comment maxlength="2000"></textarea>
              <input class="hp" tabindex="-1" autocomplete="off" data-hp aria-hidden="true" />
              <div class="actions">
                <button class="back" type="button" data-back>${escapeHtml(ui(survey, 'back', 'Back'))}</button>
                <button class="send" type="button" data-send>${escapeHtml(ui(survey, 'send', 'Send'))}</button>
              </div>
            </div>
          </div>
        </div>
      `
      bindTheme(shadow, a)
      shadow.querySelector('[data-back]')?.addEventListener('click', () => {
        step = 'rating'
        paint()
      })
      shadow.querySelector('[data-send]')?.addEventListener('click', () => {
        if (chosen == null) return
        const comment = shadow.querySelector<HTMLTextAreaElement>('[data-comment]')?.value || ''
        const hp = shadow.querySelector<HTMLInputElement>('[data-hp]')?.value || ''
        quietAsync(async () => {
          const ok = await submitResponse(survey, chosen!, comment, hp, shownAt)
          if (ok === false) return
          step = 'thanks'
          paint()
        })
      })
      shadow.querySelector<HTMLTextAreaElement>('[data-comment]')?.focus()
      return
    }

    shadow.innerHTML = `
      <style>${css()}</style>
      <div class="wrap inline" style="${themeVars(a)}">
        <div class="card" role="group" aria-label="Page feedback">
          ${helpfulHeadHtml(question, a)}
          <div class="pills" data-pills role="group" aria-labelledby="opina-helpful-q"></div>
        </div>
      </div>
    `
    bindTheme(shadow, a)
    const pills = shadow.querySelector('[data-pills]')!
    for (const item of helpfulOptions(survey)) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'pill' + (chosen === item.value ? ' on' : '')
      b.textContent = item.label
      b.setAttribute('aria-label', item.label)
      b.addEventListener('click', () => {
        chosen = item.value
        step = 'comment'
        paint()
      })
      pills.appendChild(b)
    }
  }

  paint()
  emit('shown', { surveyId: survey.id, inline: true })
}

function mountHelpfulSlots() {
  const surveys = (state.config?.surveys || []).filter(s => s.type === 'helpful')
  if (!surveys.length) return
  const slots = Array.from(document.querySelectorAll<HTMLElement>('[data-opina-slot]'))
  for (const slot of slots) {
    const attr = slot.getAttribute('data-opina-slot')
    const survey = attr
      ? surveys.find(s => s.id === attr) || null
      : surveys[0] || null
    if (!survey) continue
    renderHelpful(slot, survey)
  }
}

function watchHelpfulSlots() {
  if (typeof MutationObserver === 'undefined') return
  const obs = new MutationObserver(() => {
    if (!state.config) return
    mountHelpfulSlots()
  })
  obs.observe(document.documentElement, { childList: true, subtree: true })
}

function render(survey: Survey, opts?: { startCollapsed?: boolean, force?: boolean, anchor?: HTMLElement | null }) {
  if (survey.type === 'helpful') {
    const id = survey.id
    const slot = document.querySelector<HTMLElement>(`[data-opina-slot="${id}"]`)
      || document.querySelector<HTMLElement>('[data-opina-slot]')
    if (slot) renderHelpful(slot, survey, { force: opts?.force })
    return
  }
  ensureHost()
  clearEsc()
  const shadow = state.shadow!
  const a = survey.appearance || {}
  const side = a.position === 'left' ? 'left' : 'right'
  const anchor = opts?.anchor || null
  const wrapClass = anchor ? 'wrap popover' : `wrap ${side}`
  const question = t(survey.question, 'How was this page?')
  const follow = survey.followUp ? t(survey.followUp, '') : ''
  const hasFollow = Boolean(follow)
  state.shownAt = Date.now()

  let chosen: number | null = null
  let step: 'rating' | 'comment' = 'rating'
  // Anchored opens always expand; teaser would detach from the trigger.
  let collapsed = Boolean(!anchor && opts?.startCollapsed && isMobileViewport())

  const afterPaint = () => {
    bindTheme(shadow, a)
    if (anchor) bindPopover(shadow.querySelector<HTMLElement>('.wrap.popover'), anchor)
  }

  const paintTeaser = () => {
    shadow.innerHTML = `
      <style>${css()}</style>
      <div class="teaser" style="${themeVars(a)}">
        <div class="card" role="button" tabindex="0" aria-expanded="false" aria-label="${escapeHtml(question)}" data-teaser>
          <span class="grip" aria-hidden="true"></span>
          <p class="q">${escapeHtml(question)}</p>
          <button class="chev" type="button" aria-label="Open" data-open>⌃</button>
          <button class="x" type="button" aria-label="Close" data-x>×</button>
        </div>
      </div>
    `
    const expand = (ev?: Event) => {
      ev?.stopPropagation()
      collapsed = false
      state.shownAt = Date.now()
      paint()
      emit('expanded', { surveyId: survey.id })
    }
    shadow.querySelector('[data-teaser]')?.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).closest?.('[data-x]')) return
      expand(ev)
    })
    shadow.querySelector('[data-teaser]')?.addEventListener('keydown', (ev) => {
      const ke = ev as KeyboardEvent
      if (ke.key === 'Enter' || ke.key === ' ') {
        ke.preventDefault()
        expand(ke)
      }
    })
    shadow.querySelector('[data-open]')?.addEventListener('click', expand)
    shadow.querySelector('[data-x]')?.addEventListener('click', (ev) => {
      ev.stopPropagation()
      markFrequency(survey, 'dismiss')
      hide()
    })
    bindTheme(shadow, a)
    ;(shadow.querySelector('[data-teaser]') as HTMLElement | null)?.focus()
  }

  const paint = () => {
    if (collapsed) {
      paintTeaser()
      return
    }

    if (step === 'comment') {
      shadow.innerHTML = `
        <style>${css()}</style>
        <div class="${wrapClass}" style="${themeVars(a)}">
          <div class="card" role="dialog" aria-modal="true" aria-label="Feedback">
            <div class="h"><button class="x" type="button" aria-label="Close" data-x>×</button></div>
            <p class="q">${escapeHtml(follow)}</p>
            <div class="follow">
              <textarea class="ta" data-comment maxlength="2000"></textarea>
              <input class="hp" tabindex="-1" autocomplete="off" data-hp aria-hidden="true" />
              <div class="actions">
                <button class="back" type="button" data-back>${escapeHtml(ui(survey, 'back', 'Back'))}</button>
                <button class="send" type="button" data-send>${escapeHtml(ui(survey, 'send', 'Send'))}</button>
              </div>
            </div>
          </div>
        </div>
      `
      afterPaint()
      bindChrome()
      shadow.querySelector('[data-back]')?.addEventListener('click', () => {
        step = 'rating'
        paint()
      })
      shadow.querySelector('[data-send]')?.addEventListener('click', () => {
        if (chosen == null) return
        const comment = shadow.querySelector<HTMLTextAreaElement>('[data-comment]')?.value || ''
        const hp = shadow.querySelector<HTMLInputElement>('[data-hp]')?.value || ''
        quietAsync(() => submit(survey, chosen!, comment, hp))
      })
      shadow.querySelector<HTMLTextAreaElement>('[data-comment]')?.focus()
      return
    }

    const labels = survey.type === 'csat'
      ? `<div class="labels"><span>${escapeHtml(t(a.lowLabel, 'Low'))}</span><span>${escapeHtml(t(a.highLabel, 'High'))}</span></div>`
      : ''

    shadow.innerHTML = `
      <style>${css()}</style>
      <div class="${wrapClass}" style="${themeVars(a)}">
        <div class="card" role="dialog" aria-modal="true" aria-label="Feedback">
          <div class="h"><button class="x" type="button" aria-label="Close" data-x>×</button></div>
          <p class="q" id="opina-q">${escapeHtml(question)}</p>
          <div class="scores" data-scores role="group" aria-labelledby="opina-q"></div>
          ${labels}
          <input class="hp" tabindex="-1" autocomplete="off" data-hp aria-hidden="true" />
          <div class="actions">
            <button class="send" type="button" data-next disabled>${escapeHtml(hasFollow ? ui(survey, 'next', 'Next') : ui(survey, 'send', 'Send'))}</button>
          </div>
        </div>
      </div>
    `
    afterPaint()
    bindChrome()
    const scores = shadow.querySelector('[data-scores]')!
    const nextBtn = shadow.querySelector<HTMLButtonElement>('[data-next]')!
    for (const item of scoreButtons(survey)) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'btn' + (chosen === item.value ? ' on' : '')
      b.textContent = item.label
      b.setAttribute('aria-label', `Score ${item.value}`)
      b.addEventListener('click', () => {
        chosen = item.value
        paint()
      })
      scores.appendChild(b)
    }
    nextBtn.disabled = chosen == null
    nextBtn.addEventListener('click', () => {
      if (chosen == null) return
      if (hasFollow) {
        step = 'comment'
        paint()
        return
      }
      const hp = shadow.querySelector<HTMLInputElement>('[data-hp]')?.value || ''
      quietAsync(() => submit(survey, chosen!, '', hp))
    })
    ;(shadow.querySelector('.btn') as HTMLElement | null)?.focus()
  }

  function bindChrome() {
    shadow.querySelector('[data-x]')?.addEventListener('click', () => {
      markFrequency(survey, 'dismiss')
      hide()
    })
  }

  state.escHandler = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      markFrequency(survey, 'dismiss')
      hide()
    }
  }
  document.addEventListener('keydown', state.escHandler)

  paint()
  emit('shown', { surveyId: survey.id, collapsed })
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function resolveSurvey(surveyId?: string) {
  const surveys = state.config?.surveys || []
  if (!surveys.length) return null
  if (surveyId) return surveys.find(s => s.id === surveyId) || null
  return surveys[0] || null
}

function show(surveyId?: string, opts?: ShowOptions) {
  quietAsync(async () => {
    if (!state.config) await loadConfig()
    const survey = resolveSurvey(surveyId)
    if (!survey) return
    // Manual opens (Opina.show / data-opina) skip frequency, path and device gates.
    if (!opts?.force && isFrequencyBlocked(survey)) {
      emit('suppressed', { surveyId: survey.id, reason: 'frequency' })
      return
    }
    if (!opts?.force && !pathAllowed(survey)) {
      emit('suppressed', { surveyId: survey.id, reason: 'path' })
      return
    }
    if (!opts?.force && !deviceAllowed(survey)) {
      emit('suppressed', { surveyId: survey.id, reason: 'device' })
      return
    }
    const startCollapsed = !opts?.force && !opts?.expanded
    const anchor = resolveAnchor(opts?.anchor ?? null)
    render(survey, { startCollapsed, force: opts?.force, anchor })
  })
}

function armTriggers() {
  const surveys = state.config?.surveys || []
  for (const survey of surveys) {
    if (survey.type === 'helpful') continue
    if (state.armed.has(survey.id) || !canAutoShow(survey)) continue
    const type = String(survey.trigger?.type || 'manual')
    if (type === 'manual') continue
    state.armed.add(survey.id)

    if (type === 'immediate') {
      show(survey.id)
    }

    if (type === 'delay') {
      const ms = Number(survey.trigger.ms ?? 2000)
      setTimeout(() => { if (canAutoShow(survey)) show(survey.id) }, ms)
    }

    if (type === 'scroll') {
      const percent = Number(survey.trigger.percent || 50)
      const onScroll = () => {
        const doc = document.documentElement
        const max = doc.scrollHeight - window.innerHeight
        const pct = max <= 0 ? 100 : (window.scrollY / max) * 100
        if (pct >= percent) {
          window.removeEventListener('scroll', onScroll)
          if (canAutoShow(survey)) show(survey.id)
        }
      }
      window.addEventListener('scroll', onScroll, { passive: true })
    }

    if (type === 'exit_intent') {
      const onLeave = (ev: MouseEvent) => {
        if (ev.clientY > 0) return
        document.removeEventListener('mouseout', onLeave)
        if (canAutoShow(survey)) show(survey.id)
      }
      document.addEventListener('mouseout', onLeave)
    }

    if (type === 'pageviews') {
      const need = Number(survey.trigger.count || 2)
      const key = `opina:pv:${state.key}`
      const count = Number(quiet(() => sessionStorage.getItem(key)) || 0) + 1
      quiet(() => sessionStorage.setItem(key, String(count)))
      if (count >= need && canAutoShow(survey)) show(survey.id)
    }
  }
}

const api: OpinaApi = {
  show(surveyId, opts) {
    show(surveyId, { ...opts, force: true, expanded: true })
  },
  prompt(surveyId, opts) {
    show(surveyId, { expanded: false, ...opts, force: false })
  },
  hide,
  setMeta(meta) { state.meta = { ...state.meta, ...meta } },
  setLocale(locale) { state.locale = locale },
  on(event, handler) {
    const list = state.handlers.get(event) || []
    list.push(handler)
    state.handlers.set(event, list)
  },
}

function boot() {
  const script = document.currentScript as HTMLScriptElement | null
    || document.querySelector<HTMLScriptElement>('script[data-key][src*="widget.js"]')
  if (!script) return
  state.key = script.getAttribute('data-key') || ''
  if (!state.key) return
  const dataBase = script.getAttribute('data-base')?.trim()
  try {
    state.baseUrl = dataBase
      ? new URL(dataBase, location.href).origin
      : new URL(script.src, location.href).origin
  }
  catch {
    state.baseUrl = location.origin
  }
  ensureVisitorId()
  window.Opina = api

  document.addEventListener('click', (ev) => {
    const el = (ev.target as Element | null)?.closest?.('[data-opina]') as HTMLElement | null
    if (!el) return
    ev.preventDefault()
    const id = el.getAttribute('data-opina') || undefined
    show(id === '' ? undefined : id, { force: true, expanded: true, anchor: el })
  })

  quietAsync(async () => {
    await loadConfig()
    mountHelpfulSlots()
    watchHelpfulSlots()
    armTriggers()
  })
}

declare global {
  interface Window {
    Opina: OpinaApi
    __opinaCapture?: () => Promise<string | null>
  }
}

boot()

export {}
