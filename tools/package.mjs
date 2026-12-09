import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { zipSync } from 'fflate'

const root = path.resolve(import.meta.dirname, '..')
const pluginDir = path.join(root, 'plugin')
const siteDir = path.join(root, 'site')
const distDir = path.join(root, 'dist')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
const id = manifest.id
const version = pkg.version

function fail(message) {
  console.error(`package: ${message}`)
  process.exit(1)
}
function assert(condition, message) {
  if (!condition) fail(message)
}
function walk(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    return entry.isDirectory() ? walk(path.join(dir, entry.name), relative) : [relative]
  })
}

assert(manifest.version === version, `plugin.json version ${manifest.version} must match package.json ${version}`)
assert(fs.existsSync(path.join(siteDir, 'index.html')), 'site/index.html is missing; run npm run build first')

fs.rmSync(distDir, { recursive: true, force: true })
const staging = path.join(distDir, id)
fs.mkdirSync(staging, { recursive: true })
fs.cpSync(pluginDir, staging, { recursive: true })
fs.cpSync(siteDir, path.join(staging, 'site'), { recursive: true })

const entries = {}
for (const relative of walk(staging)) entries[`${id}/${relative}`] = new Uint8Array(fs.readFileSync(path.join(staging, relative)))
const zipped = zipSync(entries, { level: 9 })
const zipName = `${id}-${version}.zip`
const zipPath = path.join(distDir, zipName)
fs.writeFileSync(zipPath, Buffer.from(zipped))
const digest = crypto.createHash('sha256').update(zipped).digest('hex')
fs.writeFileSync(`${zipPath}.sha256`, `${digest}  ${zipName}\n`)

const repository = (process.env.REPOSITORY_URL || manifest.repository || '').trim().replace(/\.git$/, '')
if (repository) {
  assert(/^https:\/\/[^\s]+$/.test(repository), 'repository must be an https URL')
  const registry = { plugins: [{ id, version, zip: `${repository}/releases/download/v${version}/${zipName}`, sha256: digest, minAppVersion: manifest.minAppVersion }] }
  fs.writeFileSync(path.join(distDir, 'registry.json'), JSON.stringify(registry, null, 2) + '\n')
}
console.log(`Packaged ${id} ${version}`)
console.log(`ZIP: ${zipPath}`)
console.log(`SHA256: ${digest}`)
