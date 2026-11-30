import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

// Restores spawned here must never read, write or prune a real plugin cache.
const {
  QUARTZ_PLUGIN_CACHE_DIR: _cacheDir,
  QUARTZ_PLUGIN_CACHE_READONLY: _cacheReadOnly,
  ...uncachedEnv
} = process.env

function verifyRestoreRepair({ rootExport, prebuilt = false }) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "quartz-plugin-restore-"))
  const pluginDir = path.join(workspace, ".quartz", "plugins", "fixture")

  try {
    fs.mkdirSync(pluginDir, { recursive: true })
    fs.writeFileSync(
      path.join(pluginDir, "package.json"),
      JSON.stringify({
        name: "@quartz-community/fixture",
        version: "1.0.0",
        exports: { ".": rootExport },
        scripts: { prepare: "node prepare.cjs", build: "node build.cjs" },
      }),
    )
    fs.writeFileSync(
      path.join(pluginDir, "prepare.cjs"),
      "require('node:fs').writeFileSync('prepared', 'yes')\n",
    )
    fs.writeFileSync(
      path.join(pluginDir, "build.cjs"),
      "const fs = require('node:fs'); fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.js', 'export const fixture = true'); fs.writeFileSync('dist/index.d.ts', 'export declare const fixture: true'); fs.writeFileSync('dist/conditional.js', 'export const conditional = true')\n",
    )

    execFileSync(
      "npm",
      ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: pluginDir, stdio: "ignore" },
    )
    execFileSync("git", ["init", "-q"], { cwd: pluginDir })
    execFileSync("git", ["add", "."], { cwd: pluginDir })
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Quartz Test",
        "-c",
        "user.email=quartz-test@example.invalid",
        "commit",
        "-qm",
        "Add fixture plugin",
      ],
      { cwd: pluginDir },
    )
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: pluginDir,
      encoding: "utf8",
    }).trim()
    fs.writeFileSync(
      path.join(workspace, "quartz.lock.json"),
      JSON.stringify({
        version: "1.0.0",
        plugins: { fixture: { commit, resolved: "unused" } },
      }),
    )
    if (prebuilt) {
      fs.mkdirSync(path.join(pluginDir, "dist"))
      fs.writeFileSync(path.join(pluginDir, "dist", "index.js"), "export const fixture = true")
      fs.writeFileSync(
        path.join(pluginDir, "dist", "index.d.ts"),
        "export declare const fixture: true",
      )
    }

    const handlerPath = pathToFileURL(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "plugin-git-handlers.js"),
    ).href
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { handlePluginRestore } from ${JSON.stringify(handlerPath)}; await handlePluginRestore()`,
      ],
      {
        cwd: workspace,
        env: { ...uncachedEnv, npm_config_ignore_scripts: "true" },
        encoding: "utf8",
      },
    )

    assert.match(output, /fixture: repairing incomplete build/)
    assert.equal(fs.readFileSync(path.join(pluginDir, "prepared"), "utf8"), "yes")
    assert.ok(fs.existsSync(path.join(pluginDir, "dist", "index.js")))
    assert.ok(fs.existsSync(path.join(pluginDir, "dist", "index.d.ts")))
    assert.ok(fs.existsSync(path.join(pluginDir, "dist", "conditional.js")))
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true })
  }
}

test("restore repairs a pinned plugin with missing build outputs", () => {
  verifyRestoreRepair({
    rootExport: { import: "./dist/index.js", types: "./dist/index.d.ts" },
  })
})

test("restore checks nested conditional export targets", () => {
  verifyRestoreRepair({
    rootExport: {
      import: "./dist/index.js",
      types: "./dist/index.d.ts",
      default: { node: "./dist/conditional.js" },
    },
    prebuilt: true,
  })
})

test("restore joins successful builds before reporting a sibling failure", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "quartz-plugin-failure-"))
  const pluginsDir = path.join(workspace, ".quartz", "plugins")

  function createPlugin(name, succeeds) {
    const pluginDir = path.join(pluginsDir, name)
    fs.mkdirSync(pluginDir, { recursive: true })
    fs.writeFileSync(
      path.join(pluginDir, "package.json"),
      JSON.stringify({
        name: `@quartz-community/${name}`,
        version: "1.0.0",
        exports: { ".": { import: "./dist/index.js", types: "./dist/index.d.ts" } },
        scripts: { prepare: "node build.cjs", build: "node build.cjs" },
      }),
    )
    fs.writeFileSync(
      path.join(pluginDir, "build.cjs"),
      succeeds
        ? "const fs = require('node:fs'); setTimeout(() => { fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.js', 'export const Good = true'); fs.writeFileSync('dist/index.d.ts', 'declare const Good: true; export { Good }') }, 120)\n"
        : "process.exitCode = 1\n",
    )
    execFileSync(
      "npm",
      ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: pluginDir, stdio: "ignore" },
    )
    execFileSync("git", ["init", "-q"], { cwd: pluginDir })
    execFileSync("git", ["add", "."], { cwd: pluginDir })
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Quartz Test",
        "-c",
        "user.email=quartz-test@example.invalid",
        "commit",
        "-qm",
        "Add fixture",
      ],
      { cwd: pluginDir },
    )
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: pluginDir,
      encoding: "utf8",
    }).trim()
  }

  try {
    const goodCommit = createPlugin("good", true)
    const badCommit = createPlugin("bad", false)
    fs.writeFileSync(
      path.join(workspace, "quartz.lock.json"),
      JSON.stringify({
        version: "1.0.0",
        plugins: {
          good: { commit: goodCommit, resolved: "unused" },
          bad: { commit: badCommit, resolved: "unused" },
        },
      }),
    )
    const handlerPath = pathToFileURL(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "plugin-git-handlers.js"),
    ).href
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { handlePluginRestore } from ${JSON.stringify(handlerPath)}; await handlePluginRestore()`,
          ],
          {
            cwd: workspace,
            env: {
              ...uncachedEnv,
              QUARTZ_PLUGIN_BUILD_CONCURRENCY: "2",
              QUARTZ_PLUGIN_CACHE_DIR: path.join(workspace, "cache"),
            },
            encoding: "utf8",
            stdio: "pipe",
          },
        ),
      (error) => {
        assert.equal(error.status, 1)
        assert.match(error.stdout, /Restored 1 plugin\(s\), 1 failed/)
        assert.match(error.stdout, /Plugin build cache: .*not saved after a failure/)
        return true
      },
    )
    assert.ok(fs.existsSync(path.join(pluginsDir, "good", "dist", "index.d.ts")))
    assert.ok(!fs.existsSync(path.join(workspace, "cache")))
    const barrel = fs.readFileSync(path.join(pluginsDir, "index.ts"), "utf8")
    assert.match(barrel, /from "\.\/good"/)
    assert.doesNotMatch(barrel, /from "\.\/bad"/)
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})

test("restore fetches only the locked commit and builds it once", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "quartz-plugin-shallow-"))
  const upstream = path.join(workspace, "upstream")
  const pluginDir = path.join(workspace, ".quartz", "plugins", "fixture")
  const git = (args, cwd = upstream) =>
    execFileSync(
      "git",
      ["-c", "user.name=Quartz Test", "-c", "user.email=quartz-test@example.invalid", ...args],
      { cwd, encoding: "utf8" },
    ).trim()

  try {
    fs.mkdirSync(upstream)
    fs.writeFileSync(
      path.join(upstream, "package.json"),
      JSON.stringify({
        name: "@quartz-community/fixture",
        version: "1.0.0",
        exports: { ".": { import: "./dist/index.js", types: "./dist/index.d.ts" } },
        scripts: { prepare: "npm run build", build: "node build.cjs" },
      }),
    )
    fs.writeFileSync(
      path.join(upstream, "build.cjs"),
      "const fs = require('node:fs'); fs.mkdirSync('dist', { recursive: true }); fs.appendFileSync('builds', 'x'); fs.writeFileSync('dist/index.js', 'export const fixture = true'); fs.writeFileSync('dist/index.d.ts', 'export declare const fixture: true')\n",
    )
    execFileSync(
      "npm",
      ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: upstream, stdio: "ignore" },
    )
    git(["init", "-q"])
    git(["add", "."])
    git(["commit", "-qm", "Locked fixture"])
    const locked = git(["rev-parse", "HEAD"])
    fs.writeFileSync(path.join(upstream, "later.txt"), "after the lock\n")
    git(["add", "."])
    git(["commit", "-qm", "Later fixture"])

    fs.writeFileSync(
      path.join(workspace, "quartz.lock.json"),
      JSON.stringify({
        version: "1.0.0",
        plugins: { fixture: { commit: locked, resolved: pathToFileURL(upstream).href } },
      }),
    )
    const handlerPath = pathToFileURL(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "plugin-git-handlers.js"),
    ).href
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { handlePluginRestore } from ${JSON.stringify(handlerPath)}; await handlePluginRestore()`,
      ],
      { cwd: workspace, env: uncachedEnv, encoding: "utf8" },
    )

    assert.match(output, /Restored 1 plugin\(s\)/)
    assert.equal(git(["rev-parse", "HEAD"], pluginDir), locked)
    assert.equal(git(["rev-list", "--count", "HEAD"], pluginDir), "1")
    assert.ok(!fs.existsSync(path.join(pluginDir, "later.txt")))
    assert.ok(fs.existsSync(path.join(pluginDir, "dist", "index.js")))
    assert.equal(fs.readFileSync(path.join(pluginDir, "builds"), "utf8"), "x")
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})

test("restore reuses a cached build of the pinned commit and rebuilds a corrupt entry", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "quartz-plugin-cache-"))
  const upstream = path.join(workspace, "upstream")
  const cacheDir = path.join(workspace, "cache")
  const pluginDir = path.join(workspace, ".quartz", "plugins", "fixture")
  const git = (args, cwd = upstream) =>
    execFileSync(
      "git",
      ["-c", "user.name=Quartz Test", "-c", "user.email=quartz-test@example.invalid", ...args],
      { cwd, encoding: "utf8" },
    ).trim()
  const handlerPath = pathToFileURL(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "plugin-git-handlers.js"),
  ).href
  const restore = (extraEnv = {}) =>
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { handlePluginRestore } from ${JSON.stringify(handlerPath)}; await handlePluginRestore()`,
      ],
      {
        cwd: workspace,
        env: { ...uncachedEnv, QUARTZ_PLUGIN_CACHE_DIR: cacheDir, ...extraEnv },
        encoding: "utf8",
      },
    )
  const archives = () => fs.readdirSync(cacheDir).filter((file) => file.endsWith(".tgz"))

  try {
    fs.mkdirSync(upstream)
    fs.writeFileSync(
      path.join(upstream, "package.json"),
      JSON.stringify({
        name: "@quartz-community/fixture",
        version: "1.0.0",
        exports: { ".": { import: "./dist/index.js", types: "./dist/index.d.ts" } },
        scripts: { prepare: "npm run build", build: "node build.cjs" },
      }),
    )
    fs.writeFileSync(
      path.join(upstream, "build.cjs"),
      "const fs = require('node:fs'); fs.mkdirSync('dist', { recursive: true }); fs.appendFileSync('builds', 'x'); fs.writeFileSync('dist/index.js', 'export const fixture = true'); fs.writeFileSync('dist/index.d.ts', 'declare const fixture: true; export { fixture }')\n",
    )
    execFileSync(
      "npm",
      ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: upstream, stdio: "ignore" },
    )
    git(["init", "-q"])
    git(["add", "."])
    git(["commit", "-qm", "Locked fixture"])
    const locked = git(["rev-parse", "HEAD"])
    const writeLock = (commit) =>
      fs.writeFileSync(
        path.join(workspace, "quartz.lock.json"),
        JSON.stringify({
          version: "1.0.0",
          plugins: { fixture: { commit, resolved: pathToFileURL(upstream).href } },
        }),
      )
    writeLock(locked)

    // Cold: clone, build once, archive.
    assert.match(restore(), /0 restored, 1 rebuilt, 1 saved \(\d+ MiB\), 0 pruned/)
    assert.equal(archives().length, 1)
    const [archive] = archives()

    // Warm: the archive replaces clone and build; the build ran only once.
    fs.rmSync(path.join(workspace, ".quartz"), { recursive: true })
    let output = restore()
    assert.match(output, /fixture restored from build cache/)
    assert.doesNotMatch(output, /cloning/)
    assert.equal(fs.readFileSync(path.join(pluginDir, "builds"), "utf8"), "x")
    assert.equal(git(["rev-parse", "HEAD"], pluginDir), locked)
    assert.match(
      fs.readFileSync(path.join(workspace, ".quartz", "plugins", "index.ts"), "utf8"),
      /\.\/fixture/,
    )

    // Corrupt: the checksum rejects it, restore rebuilds and re-saves.
    fs.rmSync(path.join(workspace, ".quartz"), { recursive: true })
    fs.appendFileSync(path.join(cacheDir, archive), "corrupt")
    output = restore()
    assert.match(output, /cached build rejected \(checksum mismatch\)/)
    assert.match(output, /0 restored, 1 rebuilt, 1 saved \(/)
    assert.equal(fs.readFileSync(path.join(pluginDir, "builds"), "utf8"), "x")

    // A cached build that is not at the pinned commit is never used.
    fs.rmSync(path.join(workspace, ".quartz"), { recursive: true })
    const checksumPath = path.join(cacheDir, `${archive}.sha256`)
    const staging = path.join(workspace, "staging")
    fs.mkdirSync(staging)
    execFileSync("tar", ["-xzf", path.join(cacheDir, archive), "-C", staging])
    fs.writeFileSync(path.join(staging, "fixture", "later.txt"), "x")
    git(["add", "."], path.join(staging, "fixture"))
    git(["commit", "-qm", "Drifted"], path.join(staging, "fixture"))
    execFileSync("tar", ["-czf", path.join(cacheDir, archive), "-C", staging, "fixture"])
    const digest = execFileSync("sha256sum", [path.join(cacheDir, archive)], { encoding: "utf8" })
    fs.writeFileSync(checksumPath, `${digest.split(" ")[0]}\n`)
    output = restore()
    assert.match(output, /cached build rejected \(restored build failed validation\)/)
    assert.equal(git(["rev-parse", "HEAD"], pluginDir), locked)
    assert.ok(!fs.existsSync(path.join(pluginDir, "later.txt")))

    // A read-only build (another branch) still reads the cache but never writes it.
    fs.rmSync(path.join(workspace, ".quartz"), { recursive: true })
    assert.match(restore({ QUARTZ_PLUGIN_CACHE_READONLY: "1" }), /1 restored, 0 rebuilt, read-only/)

    // A new pin misses, and the archive for the old pin is pruned.
    fs.rmSync(path.join(workspace, ".quartz"), { recursive: true })
    fs.writeFileSync(path.join(upstream, "later.txt"), "after the lock\n")
    git(["add", "."])
    git(["commit", "-qm", "Next fixture"])
    writeLock(git(["rev-parse", "HEAD"]))
    assert.match(restore(), /0 restored, 1 rebuilt, 1 saved \(\d+ MiB\), 1 pruned/)
    assert.equal(archives().length, 1)
    assert.notEqual(archives()[0], archive)
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
