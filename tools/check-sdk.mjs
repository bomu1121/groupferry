// Fails when src/lib/wensu-pane.ts no longer matches sdk.lock.json.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const sdkPath = path.join(root, 'src', 'lib', 'wensu-pane.ts')
const lockPath = path.join(root, 'sdk.lock.json')

function fail(message) {
  console.error(`sdk-check: ${message}`)
  process.exit(1)
}

if (!fs.existsSync(sdkPath)) fail('src/lib/wensu-pane.ts is missing')
if (!fs.existsSync(lockPath)) fail('sdk.lock.json is missing; regenerate the scaffold or copy from margin')

const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
const text = fs.readFileSync(sdkPath, 'utf8')
const version = text.match(/export const SDK_VERSION = '([^']+)'/)?.[1]
const sha256 = crypto.createHash('sha256').update(text).digest('hex')

if (!version) fail('src/lib/wensu-pane.ts has no SDK_VERSION')
if (version !== lock.version) fail(`SDK_VERSION ${version} != sdk.lock.json ${lock.version}`)
if (sha256 !== lock.sha256) fail(`SDK bytes drifted (expected ${String(lock.sha256).slice(0, 12)}, got ${sha256.slice(0, 12)})`)

console.log(`sdk-check: ok (SDK ${version}, ${sha256.slice(0, 12)})`)
