import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const pluginDir = path.join(root, 'plugin')
const siteDir = path.join(root, 'site')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))

function fail(message) {
  console.error(`verify: ${message}`)
  process.exit(1)
}
function assert(condition, message) {
  if (!condition) fail(message)
}

assert(/^\d+\.\d+\.\d+$/.test(pkg.version), `package.json version must be x.y.z, got ${pkg.version}`)
assert(manifest.version === pkg.version, `plugin.json version ${manifest.version} must match package.json ${pkg.version}`)
assert(/^[a-z0-9][a-z0-9._-]{1,63}$/.test(manifest.id), `plugin.json id is invalid: ${manifest.id}`)
assert(manifest.apiVersion === 2, 'plugin.json apiVersion must be 2')
assert(manifest.main === 'main.js', 'plugin.json main must be main.js')
assert(fs.existsSync(path.join(pluginDir, 'main.js')), 'plugin/main.js is missing')
assert(Array.isArray(manifest.panels) && manifest.panels.length > 0, 'plugin.json must declare at least one panel')
for (const panel of manifest.panels) {
  assert(panel.context === 'workbench', `panel ${panel.id} context must be workbench`)
  assert(panel.local === 'index.html', `panel ${panel.id} local must be index.html`)
  assert(Array.isArray(panel.capabilities), `panel ${panel.id} capabilities must be an array`)
  if (panel.devPaneUrl) {
    assert(/^http:\/\/(?:127\.0\.0\.1|localhost):\d+/.test(panel.devPaneUrl), `panel ${panel.id} devPaneUrl must be a loopback http URL with a port`)
  }
}

assert(fs.existsSync(path.join(siteDir, 'index.html')), 'site/index.html is missing; run npm run build first')
const html = fs.readFileSync(path.join(siteDir, 'index.html'), 'utf8')
const assets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1])
for (const asset of assets) {
  if (/^(?:https?:|data:|#)/.test(asset)) continue
  const relative = asset.replace(/^\.\//, '').split('?')[0]
  assert(!relative.startsWith('/'), `site/index.html contains an absolute asset path: ${asset}`)
  assert(fs.existsSync(path.join(siteDir, relative)), `site asset is missing: ${relative}`)
}

const assetDir = path.join(siteDir, 'assets')
assert(fs.existsSync(assetDir), 'site/assets is missing; run npm run build first')
const bundles = fs.readdirSync(assetDir).filter((name) => name.endsWith('.js')).map((name) => fs.readFileSync(path.join(assetDir, name), 'utf8')).join('\n')
assert(bundles.includes('pane:rpc'), 'built bundle must speak the pane: protocol')
assert(bundles.includes('pane:ready'), 'built bundle must call pane.ready()')
assert(fs.statSync(path.join(pluginDir, 'plugin.json')).size <= 64 * 1024, 'plugin.json exceeds 64 KiB')
assert(fs.statSync(path.join(pluginDir, 'main.js')).size <= 512 * 1024, 'plugin/main.js exceeds 512 KiB')

console.log(`Verified ${manifest.name} ${pkg.version}`)
console.log(`Panels: ${manifest.panels.length} · Permissions: ${manifest.permissions.join(', ') || 'none'}`)
