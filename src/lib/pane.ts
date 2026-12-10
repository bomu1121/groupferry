import { applyThemeTokens, createPaneClient, type PaneTheme } from './wensu-pane'

export const pane = createPaneClient()

const THEMES = new Set(['neutral', 'warm', 'graphite', 'noblue'])

const TOKEN_MAP: Array<[string, string]> = [
  ['--paper', '--shell-canvas'],
  ['--surface', '--shell-surface'],
  ['--rail', '--shell-rail-bg'],
  ['--ink', '--shell-ink'],
  ['--ink-2', '--shell-ink-2'],
  ['--ink-3', '--shell-ink-3'],
  ['--line', '--shell-border'],
  ['--line-2', '--shell-border-strong'],
  ['--blue-soft', '--shell-selected'],
]

/** Host tokens win for structure; local themes keep the accent palette. */
export function applyHostTheme(theme: PaneTheme): void {
  if (THEMES.has(theme.theme)) applyThemeTokens(theme)
  else applyThemeTokens({ ...theme, theme: 'neutral' })
  const root = document.documentElement
  for (const [local, host] of TOKEN_MAP) {
    const value = theme.tokens[host]
    if (value) root.style.setProperty(local, value)
  }
}
