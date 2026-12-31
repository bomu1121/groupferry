// Wensu panel SDK. Copy this file into your plugin; it has no dependencies.
//
// SDK_VERSION tracks this file, not the host app version. Host `apiVersion: 2`
// accepts SDK 1.x; the host's tools/sync-plugin-sdk.mjs writes sdk.lock.json
// beside every plugin copy so CI can detect a hand-edited or stale SDK.
export const SDK_VERSION = '1.3.0'
//
// The host loads a panel in an iframe, then speaks a small `pane:` protocol:
//   iframe -> host  pane:ready | pane:painted | pane:hydrated | pane:rpc | pane:cancel | pane:close
//   host -> iframe  pane:theme | pane:active | pane:rpc-progress | pane:rpc-result
// Capability ids and the methods they allow are declared in plugin.json.

export interface PaneTheme {
  theme: string
  mode: string
  tokens: Record<string, string>
}

export class PaneError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PaneError'
  }
}

export interface PaneProgress {
  stage: string
  percent: number
  message: string
}

export interface PaneCallOptions {
  /** Default per-call timeout. The host also enforces its own limits. */
  timeoutMs?: number
  /** Receives stage updates for long-running host capabilities. */
  onProgress?: (progress: PaneProgress) => void
  /** Cancel the host-side work when this signal aborts. */
  signal?: AbortSignal
}

export interface PaneClientOptions {
  /** Default per-call timeout. The host also enforces its own limits. */
  timeoutMs?: number
  /** How long `ready()` waits for the host theme before falling back. */
  readyTimeoutMs?: number
}

interface PendingCall {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: number
  onProgress?: (progress: PaneProgress) => void
  signal?: AbortSignal
  abortHandler?: () => void
}

interface PaneMessage {
  type?: string
  id?: string
  ok?: boolean
  result?: unknown
  error?: string
  value?: string | null
  theme?: string
  mode?: string
  tokens?: Record<string, string>
  active?: boolean
  stage?: string
  percent?: number
  message?: string
}

interface HostReply {
  resolve(reply: PaneMessage): void
  reject(error: Error): void
  timer: number
}

function isEmbedded(): boolean {
  try {
    return window.parent !== window
  } catch {
    return false
  }
}

export function createPaneClient(options: PaneClientOptions = {}) {
  const callTimeout = options.timeoutMs ?? 20_000
  const readyTimeout = options.readyTimeoutMs ?? 3_000
  const pending = new Map<string, PendingCall>()
  const hostPending = new Map<string, HostReply>()
  const themeHandlers = new Set<(theme: PaneTheme) => void>()
  const activeHandlers = new Set<(active: boolean) => void>()
  let sequence = 0
  let currentTheme: PaneTheme | null = null
  let readyResolve: ((theme: PaneTheme) => void) | null = null
  let painted = false
  let hydrated = false

  function post(message: Record<string, unknown>): void {
    if (!isEmbedded()) return
    window.parent.postMessage(message, '*')
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (isEmbedded() && event.source !== window.parent) return
    const data = event.data as PaneMessage | undefined
    if (!data || typeof data.type !== 'string') return

    if (data.type === 'host:storage-result' || data.type === 'host:browser-result') {
      const id = typeof data.id === 'string' ? data.id : ''
      const reply = hostPending.get(id)
      if (!reply) return
      hostPending.delete(id)
      window.clearTimeout(reply.timer)
      if (data.ok) reply.resolve(data)
      else reply.reject(new PaneError(data.error || '宿主拒绝了请求'))
      return
    }

    if (data.type === 'pane:rpc-result') {
      const id = typeof data.id === 'string' ? data.id : ''
      const call = pending.get(id)
      if (!call) return
      pending.delete(id)
      window.clearTimeout(call.timer)
      if (call.signal && call.abortHandler) call.signal.removeEventListener('abort', call.abortHandler)
      if (data.ok) call.resolve(data.result)
      else call.reject(new PaneError(data.error || '宿主拒绝了请求'))
      return
    }

    if (data.type === 'pane:rpc-progress') {
      const id = typeof data.id === 'string' ? data.id : ''
      const call = pending.get(id)
      if (!call || !call.onProgress) return
      call.onProgress({
        stage: typeof data.stage === 'string' ? data.stage : '',
        percent: typeof data.percent === 'number' ? data.percent : 0,
        message: typeof data.message === 'string' ? data.message : '',
      })
      return
    }

    if (data.type === 'pane:theme') {
      const theme: PaneTheme = {
        theme: typeof data.theme === 'string' ? data.theme : 'neutral',
        mode: typeof data.mode === 'string' ? data.mode : 'light',
        tokens: data.tokens && typeof data.tokens === 'object' ? data.tokens : {},
      }
      currentTheme = theme
      themeHandlers.forEach((handler) => handler(theme))
      readyResolve?.(theme)
      readyResolve = null
      return
    }

    if (data.type === 'pane:active') {
      const active = data.active !== false
      activeHandlers.forEach((handler) => handler(active))
    }
  })

  /** Tell the host the panel exists and wait for its theme tokens. */
  function ready(): Promise<PaneTheme> {
    if (!isEmbedded()) {
      const local: PaneTheme = { theme: 'neutral', mode: 'light', tokens: {} }
      currentTheme = local
      return Promise.resolve(local)
    }
    post({ type: 'pane:ready' })
    if (currentTheme) return Promise.resolve(currentTheme)
    return new Promise<PaneTheme>((resolve) => {
      readyResolve = resolve
      window.setTimeout(() => {
        if (!readyResolve) return
        readyResolve = null
        resolve(currentTheme ?? { theme: 'neutral', mode: 'light', tokens: {} })
      }, readyTimeout)
    })
  }

  /**
   * Signals that the real panel shell is on screen. The host removes its boot
   * overlay after this message; data loading stays inside the plugin with
   * QuietLoad. Idempotent and deferred two frames so callers cannot race the
   * first React/Preact commit.
   */
  function markPainted(): void {
    if (painted) return
    painted = true
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => post({ type: 'pane:painted' }))
    })
  }

  /**
   * Signals that the first real data is rendered. Used only for metrics and
   * diagnostics; it never controls whether the host overlay is visible.
   */
  function markHydrated(): void {
    if (hydrated) return
    hydrated = true
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => post({ type: 'pane:hydrated' }))
    })
  }

  function close(): void {
    post({ type: 'pane:close' })
  }

  /** Calls one host capability. `capability` must be declared in plugin.json. */
  function call<T = unknown>(
    capability: string,
    method: string,
    params: Record<string, unknown> = {},
    options: number | PaneCallOptions = {},
  ): Promise<T> {
    if (!isEmbedded()) {
      return Promise.reject(new PaneError('当前不是插件面板环境'))
    }
    const config = typeof options === 'number' ? { timeoutMs: options } : options
    const timeoutMs = config.timeoutMs ?? callTimeout
    const id = `rpc-${++sequence}`
    if (config.signal?.aborted) {
      return Promise.reject(new PaneError('已取消'))
    }
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const finish = (): boolean => {
        if (settled) return false
        settled = true
        pending.delete(id)
        window.clearTimeout(timer)
        if (config.signal && call.abortHandler) {
          config.signal.removeEventListener('abort', call.abortHandler)
        }
        return true
      }
      const stopHost = (): void => {
        post({ type: 'pane:cancel', id })
      }
      const timer = window.setTimeout(() => {
        if (!finish()) return
        stopHost()
        reject(new PaneError(`宿主在 ${timeoutMs}ms 内没有响应 ${capability}.${method}`))
      }, timeoutMs)
      const call: PendingCall = {
        resolve: (value) => {
          if (!finish()) return
          resolve(value as T)
        },
        reject: (error) => {
          if (!finish()) return
          reject(error)
        },
        timer,
        onProgress: config.onProgress,
        signal: config.signal,
      }
      if (config.signal) {
        call.abortHandler = () => {
          if (!finish()) return
          stopHost()
          reject(new PaneError('已取消'))
        }
        config.signal.addEventListener('abort', call.abortHandler, { once: true })
      }
      pending.set(id, call)
      post({ type: 'pane:rpc', id, capability, method, params })
    })
  }

  function askHost(type: string, payload: Record<string, unknown>): Promise<PaneMessage> {
    if (!isEmbedded()) return Promise.reject(new PaneError('当前不是插件面板环境'))
    const id = `host-${++sequence}`
    return new Promise<PaneMessage>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        hostPending.delete(id)
        reject(new PaneError('宿主没有响应'))
      }, 8_000)
      hostPending.set(id, { resolve, reject, timer })
      post({ type, id, ...payload })
    })
  }

  /** Reads this plugin's private storage. Requires storage:readwrite. */
  async function storageGet(key: string): Promise<string | null> {
    if (!key) throw new PaneError('存储 key 不能为空')
    if (!isEmbedded()) {
      try {
        return window.localStorage.getItem(`wensu.dev.${key}`)
      } catch {
        return null
      }
    }
    const reply = await askHost('host:storage-get', { key })
    if (!reply.ok) throw new PaneError(reply.error || '读取插件存储失败')
    return typeof reply.value === 'string' ? reply.value : null
  }

  /** Writes this plugin's private storage. Requires storage:readwrite. */
  async function storageSet(key: string, value: string): Promise<void> {
    if (!key) throw new PaneError('存储 key 不能为空')
    if (typeof value !== 'string') throw new PaneError('存储值必须是字符串')
    if (!isEmbedded()) {
      try {
        window.localStorage.setItem(`wensu.dev.${key}`, value)
      } catch {
        throw new PaneError('浏览器本地存储不可用')
      }
      return
    }
    const reply = await askHost('host:storage-set', { key, value })
    if (!reply.ok) throw new PaneError(reply.error || '保存插件存储失败')
  }

  /** Opens a URL in the host browser panel. Requires browser:open. */
  async function openBrowser(url: string): Promise<void> {
    if (!isEmbedded()) {
      const opened = window.open(url, '_blank', 'noopener,noreferrer')
      if (!opened) throw new PaneError('浏览器拦截了新窗口')
      return
    }
    const reply = await askHost('host:browser-open', { url })
    if (!reply.ok) throw new PaneError(reply.error || '宿主没有打开链接')
  }

  function onTheme(handler: (theme: PaneTheme) => void): () => void {
    themeHandlers.add(handler)
    if (currentTheme) handler(currentTheme)
    return () => themeHandlers.delete(handler)
  }

  function onActive(handler: (active: boolean) => void): () => void {
    activeHandlers.add(handler)
    return () => activeHandlers.delete(handler)
  }

  return {
    ready,
    markPainted,
    markHydrated,
    close,
    call,
    onTheme,
    onActive,
    storage: { get: storageGet, set: storageSet },
    browser: { open: openBrowser },
  }
}

export type PaneClient = ReturnType<typeof createPaneClient>

/** Copies host CSS variables onto `root` (defaults to <html>). */
export function applyThemeTokens(theme: PaneTheme, root: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(theme.tokens)) {
    if (name.startsWith('--')) root.style.setProperty(name, value)
  }
  root.dataset.theme = theme.theme
  root.dataset.mode = theme.mode
  root.style.colorScheme = theme.mode === 'dark' ? 'dark' : 'light'
}
