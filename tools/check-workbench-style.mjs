// Fails when the shared workbench style copy drifts from workbench-style.lock.json.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const stylePath = path.join(root, 'src', 'styles', 'workbench-base.css')
const lockPath = path.join(root, 'workbench-style.lock.json')

function fail(message) {
  console.error(`styles-check: ${message}`)
  process.exit(1)
}

if (!fs.existsSync(stylePath)) fail('src/styles/workbench-base.css is missing; run `npm run styles:sync` in the main app')
if (!fs.existsSync(lockPath)) fail('workbench-style.lock.json is missing; run `npm run styles:sync` in the main app')

const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
// Line endings are a checkout artifact (text=auto / core.autocrlf), so fold CRLF
// to LF before hashing to keep the lock stable across platforms.
const text = fs.readFileSync(stylePath, 'utf8').replace(/\r\n/g, '\n')
const sha256 = crypto.createHash('sha256').update(text).digest('hex')
if (sha256 !== lock.sha256) {
  fail(`style bytes drifted (expected ${String(lock.sha256).slice(0, 12)}, got ${sha256.slice(0, 12)})`)
}

for (const token of ['--wf-commandbar-h', '--wf-topbar-h', '--wf-content-toolbar-h', '--wf-sidebar-width', '--wf-inspector-width', '--wf-workspace-rail']) {
  if (!text.includes(token)) fail(`shared base is missing ${token}`)
}

if (!/--wf-commandbar-h:\s*38px\s*;/.test(text)) {
  fail('--wf-commandbar-h must stay 38px: below the 46px host titlebar')
}
if (!/--wf-topbar-h:\s*var\(--wf-commandbar-h\)/.test(text)) {
  fail('--wf-topbar-h must remain a compatibility alias of --wf-commandbar-h')
}
if (!/--wf-content-toolbar-h:\s*36px\s*;/.test(text)) {
  fail('--wf-content-toolbar-h must stay 36px: lighter than the workspace commandbar')
}
if (!/--wf-sidebar-width:\s*232px\s*;/.test(text)) {
  fail('--wf-sidebar-width must stay 232px: distinct from the 52px host rail')
}

for (const selector of [
  '.wf-workbench',
  '.wf-workbench.is-single',
  '.wf-workbench.is-canvas',
  '.wf-canvas-stage',
  '.wf-inspector',
  '.wf-dock',
  '.wf-embed-rail',
  '.wf-commandbar',
  '.wf-commandbar-title',
  '.wf-commandbar-context',
  '.wf-commandbar-actions',
  '.wf-content-toolbar',
  '.wf-content-toolbar-title',
  '.wf-content-toolbar-meta',
  '.wf-content-toolbar-actions',
  '.wf-subbar',
  '.wf-topbar',
  '.wf-topbar-title',
  '.wf-topbar-context',
  '.wf-topbar-actions',
  '.wf-sidebar',
  '.wf-sidebar-head',
  '.wf-sidebar-search',
  '.wf-sidebar-label',
  '.wf-sidebar-nav',
  '.wf-sidebar-row',
  '.wf-sidebar-footer',
  '.wf-main',
  '.wf-page',
  '.wf-page-head',
  '.wf-workspace-section',
  '.wf-input',
  '.wf-btn',
  '.wf-tabs',
  '.wf-seg',
  '.wf-check',
  '.wf-quiet',
  '.wf-quiet-line',
]) {
  if (!text.includes(selector)) fail(`shared base is missing ${selector}`)
}

if (!/\.wf-commandbar,\s*\n\.wf-topbar\s*\{/.test(text)) {
  fail('.wf-topbar must stay an alias of .wf-commandbar')
}
if (!text.includes('grid-template-areas:\n    "commandbar commandbar"\n    "sidebar main"')) {
  fail('standard workbench must reserve the commandbar row above sidebar and main')
}
if (!text.includes('"commandbar commandbar"\n    "stage inspector"\n    "dock inspector"')) {
  fail('canvas workbench must define commandbar, stage, inspector and dock regions together')
}
if (!text.includes('"commandbar"\n      "sidebar"\n      "main"')) {
  fail('narrow workbench must stack commandbar, sidebar strip and main')
}
if (/\.wf-content-toolbar[^{}]*\{[^{}]*position:\s*sticky/s.test(text)) {
  fail('.wf-content-toolbar must not stick or imitate a second top bar')
}

const entryCandidates = ['src/main.ts', 'src/main.tsx', 'src/styles.css', 'index.html']
const imports = []
for (const name of entryCandidates) {
  const file = path.join(root, name)
  if (!fs.existsSync(file)) continue
  const source = fs.readFileSync(file, 'utf8')
  const patterns = [
    /(?:@import\s+|from\s+|import\s+)['"]([^'"]*workbench-base\.css)['"]/g,
    /href=["']([^"']*workbench-base\.css)["']/g,
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) imports.push({ file, specifier: match[1] })
  }
}
if (!imports.length) fail('entry styles do not import workbench-base.css')

const unresolved = imports.filter(({ file, specifier }) => {
  if (!specifier.startsWith('.')) return false
  return !fs.existsSync(path.resolve(path.dirname(file), specifier))
})
if (unresolved.length) {
  fail(`workbench-base.css import cannot be resolved: ${unresolved.map(({ file, specifier }) => `${path.relative(root, file)} -> ${specifier}`).join(', ')}`)
}

console.log(`styles-check: ok (${sha256.slice(0, 12)})`)
