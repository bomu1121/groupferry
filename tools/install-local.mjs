import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const pluginSource = path.join(root, 'plugin')
const siteSource = path.join(root, 'site')
const manifest = JSON.parse(fs.readFileSync(path.join(pluginSource, 'plugin.json'), 'utf8'))
const args = process.argv.slice(2)
const targetIndex = args.indexOf('--target')
const explicitTarget = targetIndex >= 0 ? args[targetIndex + 1] : ''
const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
const pluginRoot = path.resolve(appData, 'com.yebian.notes', 'plugins')
const target = explicitTarget ? path.resolve(explicitTarget) : path.join(pluginRoot, manifest.id)
const id = manifest.id

if (!fs.existsSync(path.join(siteSource, 'index.html'))) throw new Error('site/index.html is missing; run npm run build first')
if (!fs.existsSync(path.join(pluginSource, 'plugin.json'))) throw new Error('plugin/plugin.json is missing')
if (path.basename(target) !== id) throw new Error(`Refusing to install into ${target}: the folder name must be ${id}`)
if (!explicitTarget && !target.startsWith(`${pluginRoot}${path.sep}`)) throw new Error(`Refusing to install outside the plugin root: ${target}`)

fs.rmSync(target, { recursive: true, force: true })
fs.mkdirSync(target, { recursive: true })
fs.cpSync(pluginSource, target, { recursive: true })
fs.cpSync(siteSource, path.join(target, 'site'), { recursive: true })
console.log(`Installed ${manifest.name} to ${target}`)
console.log('Restart or refresh Wensu, then enable the plugin in /plugins.')
