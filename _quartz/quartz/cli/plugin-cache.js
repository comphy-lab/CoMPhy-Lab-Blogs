import crypto from "node:crypto"
import { execFile, execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

// Bump when the archive layout or validation rules change; older archives then
// miss and are pruned.
const CACHE_FORMAT = 1
const ARCHIVE_PATTERN = /^qpc\d+-[a-z0-9][a-z0-9-]*-[0-9a-f]{12}-[0-9a-f]{20}\.tgz$/
const SAFE_NAME = /^[a-z0-9][a-z0-9-]*$/
const FULL_COMMIT = /^[0-9a-f]{40}$/i

/**
 * Built-plugin cache. Disabled unless QUARTZ_PLUGIN_CACHE_DIR names a
 * directory, so ordinary local restores behave exactly as before.
 */
export function pluginCacheDir(env = process.env) {
  const dir = env.QUARTZ_PLUGIN_CACHE_DIR
  return dir ? path.resolve(dir) : null
}

/**
 * A restored archive runs in the build that uses it, so the cache is only as
 * trustworthy as the builds that write it. QUARTZ_PLUGIN_CACHE_READONLY=1 lets
 * a less trusted build (another branch) read without saving, discarding or
 * pruning entries.
 */
export function pluginCacheWritable(env = process.env) {
  return env.QUARTZ_PLUGIN_CACHE_READONLY !== "1"
}

let runtimeLibc
function libc() {
  runtimeLibc ??= process.report?.getReport?.().header?.glibcVersionRuntime ?? "none"
  return runtimeLibc
}

let npmVersionCache
function npmVersion(env) {
  const match = /\bnpm\/(\S+)/.exec(env.npm_config_user_agent ?? "")
  if (match) return match[1]
  try {
    npmVersionCache ??= execFileSync("npm", ["--version"], { encoding: "utf8" }).trim()
  } catch {
    npmVersionCache = "unknown"
  }
  return npmVersionCache
}

/**
 * Everything that can change a built plugin directory: the pinned source, the
 * runtime that ran its install and build (native modules such as sharp are
 * platform- and ABI-specific), and the build procedure itself.
 */
export function pluginCacheKey(name, entry, { buildRecipe, env = process.env } = {}) {
  if (!SAFE_NAME.test(name)) throw new Error(`Unsafe plugin name for cache: ${name}`)
  if (!FULL_COMMIT.test(entry.commit ?? "")) throw new Error(`${name}: not a pinned commit`)
  const identity = JSON.stringify({
    format: CACHE_FORMAT,
    name,
    resolved: entry.resolved,
    commit: entry.commit.toLowerCase(),
    platform: process.platform,
    arch: process.arch,
    libc: libc(),
    nodeMajor: process.versions.node.split(".")[0],
    nodeAbi: process.versions.modules,
    npm: npmVersion(env),
    // Settings that change what the plugin installs keep their own entries.
    npmSettings: [
      "NODE_ENV",
      "npm_config_omit",
      "npm_config_include",
      "npm_config_production",
      "npm_config_registry",
    ].map((name) => env[name] ?? null),
    buildRecipe: crypto
      .createHash("sha256")
      .update(buildRecipe ?? "")
      .digest("hex"),
  })
  const digest = crypto.createHash("sha256").update(identity).digest("hex")
  return `qpc${CACHE_FORMAT}-${name}-${entry.commit.slice(0, 12).toLowerCase()}-${digest.slice(0, 20)}`
}

function sha256File(file) {
  const hash = crypto.createHash("sha256")
  const fd = fs.openSync(file, "r")
  try {
    const buffer = Buffer.allocUnsafe(1 << 20)
    let read
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest("hex")
}

function archivePaths(cacheDir, key) {
  const archive = path.join(cacheDir, `${key}.tgz`)
  return { archive, checksum: `${archive}.sha256` }
}

function discard(cacheDir, key) {
  const { archive, checksum } = archivePaths(cacheDir, key)
  fs.rmSync(checksum, { force: true })
  fs.rmSync(archive, { force: true })
}

/**
 * Extract a cached build into pluginDir. Returns false (leaving no pluginDir)
 * on a miss or on any integrity failure, so the caller falls back to clone and
 * build. `validate(dir)` must confirm the pinned commit and built entries.
 */
export function restoreCachedPlugin({ cacheDir, key, pluginDir, validate, writable = true }) {
  const { archive, checksum } = archivePaths(cacheDir, key)
  if (!fs.existsSync(archive) || !fs.existsSync(checksum)) return { hit: false }

  const name = path.basename(pluginDir)
  const staging = path.join(path.dirname(pluginDir), `.cache-restore-${name}-${process.pid}`)
  fs.rmSync(staging, { recursive: true, force: true })
  try {
    const expected = fs.readFileSync(checksum, "utf8").trim()
    if (!/^[0-9a-f]{64}$/.test(expected) || sha256File(archive) !== expected) {
      throw new Error("checksum mismatch")
    }
    fs.mkdirSync(staging, { recursive: true })
    execFileSync("tar", ["-xzf", archive, "-C", staging, "--no-same-owner"], { stdio: "ignore" })
    const entries = fs.readdirSync(staging)
    if (entries.length !== 1 || entries[0] !== name) throw new Error("unexpected archive layout")
    const extracted = path.join(staging, name)
    if (!fs.lstatSync(extracted).isDirectory()) throw new Error("archive root is not a directory")
    if (!validate(extracted)) throw new Error("restored build failed validation")
    fs.renameSync(extracted, pluginDir)
    return { hit: true }
  } catch (error) {
    // A corrupt or stale entry is dropped so the rebuilt plugin replaces it.
    // Dropping it is best effort: a miss must still fall back to clone and build.
    if (writable) {
      try {
        discard(cacheDir, key)
      } catch {}
    }
    return { hit: false, reason: error.message }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

/**
 * Archive a freshly built plugin. Written under temporary names and renamed
 * archive-first, checksum-last, so a reader never trusts a partial entry.
 * Failures only cost the next build a rebuild; they never fail this build.
 */
export async function saveCachedPlugin({ cacheDir, key, pluginDir }) {
  // Returns the archive size in bytes, or an Error when the entry was not saved.
  const { archive, checksum } = archivePaths(cacheDir, key)
  const suffix = `.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
  try {
    fs.mkdirSync(cacheDir, { recursive: true })
    await execFileAsync("tar", [
      "--use-compress-program=gzip -1",
      "-cf",
      archive + suffix,
      "-C",
      path.dirname(pluginDir),
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      path.basename(pluginDir),
    ])
    const digest = sha256File(archive + suffix)
    fs.rmSync(checksum, { force: true })
    fs.renameSync(archive + suffix, archive)
    fs.writeFileSync(checksum + suffix, `${digest}\n`)
    fs.renameSync(checksum + suffix, checksum)
    return fs.statSync(archive).size
  } catch (error) {
    fs.rmSync(archive + suffix, { force: true })
    fs.rmSync(checksum + suffix, { force: true })
    return error instanceof Error ? error : new Error(String(error))
  }
}

/**
 * Remove archives the current pin set no longer uses, and temporaries left by
 * an interrupted save more than an hour ago. Only the trusted (writing) build
 * prunes, so the cache tracks its pin set and stays near one site's plugins.
 */
export function prunePluginCache(cacheDir, keepKeys, now = Date.now()) {
  if (!fs.existsSync(cacheDir)) return 0
  const keep = new Set(keepKeys)
  let removed = 0
  for (const file of fs.readdirSync(cacheDir)) {
    const filePath = path.join(cacheDir, file)
    if (/^qpc\d+-.*\.tmp-\d+-[0-9a-f]{8}$/.test(file)) {
      if (now - fs.statSync(filePath).mtimeMs > 3_600_000) fs.rmSync(filePath, { force: true })
      continue
    }
    const stem = file.replace(/\.sha256$/, "")
    if (!ARCHIVE_PATTERN.test(stem) || keep.has(stem.slice(0, -".tgz".length))) continue
    fs.rmSync(filePath, { force: true })
    if (!file.endsWith(".sha256")) removed++
  }
  return removed
}
