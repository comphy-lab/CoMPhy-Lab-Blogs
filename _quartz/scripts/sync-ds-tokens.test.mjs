import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { partialPath, renderPartial, vendoredPath } from "./sync-ds-tokens.mjs"

const vendored = readFileSync(vendoredPath, "utf8")

test("the design-system token partial is in sync with the vendored tokens.css", () => {
  assert.equal(readFileSync(partialPath, "utf8"), renderPartial(vendored))
})

test("the partial keys the dark tokens on Quartz's saved-theme attribute", () => {
  const partial = renderPartial(vendored)
  assert.match(partial, /^:root\[saved-theme="dark"\] \{/m)
})

test("the partial carries tokens only, never element rules", () => {
  const partial = renderPartial(vendored).replace(/\/\*[\s\S]*?\*\//g, "")
  const selectors = [...partial.matchAll(/^([^\s/}][^{}]*)\{/gm)].map((m) => m[1].trim())
  assert.deepEqual(selectors, [":root", ':root[saved-theme="dark"]'])
})

test("a stray element style inside a token block is rejected", () => {
  const css = ':root { --a: 1; color: red; }\n:root[data-theme="dark"] { --a: 2; }\n'
  assert.throws(() => renderPartial(css), /unexpected declaration/)
})

test("token blocks nested inside an at-rule are ignored", () => {
  const css =
    ':root { --a: 1; }\n:root[data-theme="dark"] { --a: 2; }\n' +
    "@media print { .marker {} :root { --print: 1; } }\n"
  const partial = renderPartial(css)
  assert.doesNotMatch(partial, /--print/)
  assert.match(partial, /^:root \{ --a: 1; \}$/m)
})

test("braces inside CSS strings do not change the nesting depth", () => {
  for (const rule of ['.marker::before { content: "{"; }', ".other::after { content: '\\'}'; }"]) {
    for (const css of [
      `${rule}\n:root { --a: 1; }\n:root[data-theme="dark"] { --a: 2; }\n`,
      `:root { --a: 1; }\n:root[data-theme="dark"] { --a: 2; }\n${rule}\n`,
    ]) {
      const partial = renderPartial(css)
      assert.match(partial, /^:root \{ --a: 1; \}$/m, css)
      assert.match(partial, /^:root\[saved-theme="dark"\] \{ --a: 2; \}$/m, css)
    }
  }
})

test("links and buttons get the teal and button tokens in both themes", () => {
  const partial = renderPartial(vendored)
  const dark = partial.slice(partial.indexOf(':root[saved-theme="dark"]'))
  const light = partial.slice(0, partial.indexOf(':root[saved-theme="dark"]'))
  for (const block of [light, dark]) {
    for (const token of ["--c-accent-teal", "--c-accent-teal-hover", "--c-btn-fg"]) {
      assert.match(block, new RegExp(`^\\s*${token}:`, "m"), token)
    }
  }
})
