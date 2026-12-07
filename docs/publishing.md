# Publishing the CoMPhy Lab blog

The repository is the publication source. Obsidian remains a Markdown editor;
Obsidian Publish is not the HTML host. Quartz reads this vault directly and
emits only Markdown pages with `publish: true`. Linked `_AtomicNotes` pages keep
their routes even though they are hidden from the primary navigation. A page
with `unlisted: true` is likewise published but left out of the Explorer and
folder listings. Lecture notes with a numeric filename prefix are listed in
numeric course order (1, 1.5, 1.75, 2, …). A course taught in several years
can keep year-specific teaching information in year folders. Introduction to
Soft Matter shares subject notes outside those folders; its old 2025 subject
pages contain one-line links to the new locations, without HTTP redirects.
Pre-existing legacy redirects remain in `_quartz/quartz/static/_redirects`.
Their PDF rules point to the full subject PDFs. Direct 2025 download URLs under
`/_Media/PDF/Lecture-Notes/Intro-Soft-Matter/2025/` remain PDFs of the one-line
notices; browsers holding a cached 301 to those URLs also receive the notices.
Tracked media, including existing
PDFs, is copied into the static site.

## Authoring

Authors edit in Obsidian, and Obsidian Sync delivers their edits to a single
Git checkout of this repository. Other synced copies of the vault carry no
`.git`, and Sync excludes `.git/` and `_quartz/`, so build tooling never
syncs. In the checkout, the author's edits are uncommitted changes. They are
reviewed against the privacy boundary in `AGENTS.md` and committed on their
own before any other change; they are never reset, cleaned or stashed. A
publish then typesets changed lecture notes and talks (see below), passes
`npm run build:cloudflare` and pushes `main`. The push is the release.

## Production build

The `comphy-blogs` Cloudflare Worker serves Quartz's static assets. The
**Blog deploy** GitHub Actions workflow (`.github/workflows/deploy.yml`) is the
production publisher. On a push to `main`, or a manual run on `main`, it
installs with `npm ci` on Node 22, runs `npm run build:deploy` in `_quartz`,
and then runs `npm run deploy`, which uploads `public/` as declared by
`wrangler.jsonc`. The account ID is pinned in `wrangler.jsonc`. On a pull
request a separate job runs the same build and `wrangler deploy --dry-run`
without an environment or credentials. The Worker and its domain are
Cloudflare configuration; repository changes alone do not prove a deployment
or domain cutover.

The deploy job runs in the `production` GitHub environment. Before the first
deploy, create that environment (repository **Settings → Environments**),
limit its deployment branches to `main`, and store `CLOUDFLARE_API_TOKEN` there
as an environment secret, not as a repository or organisation secret, so a
pull-request job cannot read it. Without the secret the deploy step fails at
Wrangler authentication and nothing is published.

Production runs wait in one queue (`queue: max`) and never cancel one another,
so an upload is not cut off and a delayed older run cannot displace the newest
push. A queued run whose commit is no longer `origin/main` stops at its first
step without building; `npm run deploy` checks again just before Wrangler. The
build and the upload have separate time limits; the upload's covers
Cloudflare's one-hour asset-upload session. To redeploy the current `main`,
start a manual run on `main`.

Cloudflare Workers Builds previously ran the same build command; its Git
trigger must stay disconnected so `main` is not deployed twice. To return to
Workers Builds, first disable the **Blog deploy** workflow in GitHub Actions.
Disabling does not stop runs already started, so cancel any queued run and
wait until no **Blog deploy** run is queued or in progress; then reconnect the
Workers Builds trigger with build command `npm run build:deploy` and root
`_quartz`. The script keeps its Workers Builds paths for this purpose. To
restore an earlier site without changing publishers, roll the `comphy-blogs`
Worker back to a previous version in Cloudflare.

### Canonical domain and redirects

`https://blogs.comphy-lab.org` is a custom domain of the `comphy-blogs` Worker,
declared in `_quartz/wrangler.jsonc`. Cloudflare manages its DNS record; do not
restore the former Obsidian CNAME or add a second origin for this hostname.
The legacy `https://blogs-comphy-lab.org` hostname retains a permanent redirect
to the canonical hostname, preserving paths and query strings. Keep that
redirect when changing build or deployment settings so existing links continue
to work.

Both build commands install Playwright Chromium and verify it can launch before
restoring the plugins pinned in `quartz.lock.json`, running an uncached
TypeScript check and unit tests, and building Quartz. Workers Builds, kept as
the rollback publisher, uses an unprivileged build user. On its Ubuntu 24.04 x64 image, the script uses APT's
signed package indexes and dependency resolver to download missing Chromium
runtime packages into `.quartz-cache/browser-runtime`, then extracts them
without installing packages or changing the system. Only browser processes
receive the resulting library and font configuration paths. Unsupported build
images fail before compilation. GitHub Actions explicitly sets
`PLAYWRIGHT_INSTALL_SYSTEM_DEPS=1` to install system dependencies on its runner.
It starts the pinned local
Wrangler preview on a free loopback port, renders PDFs from that preview into
`public/_Media/PDF/`, and adds missing PDF links to generated HTML. `build:cloudflare` then
stops and restarts Wrangler on the same port so its asset snapshot contains
the PDFs and updated pages before the full browser suite runs. It terminates
its own preview process in a `finally` block. Any failed step exits nonzero.
The script never calls `wrangler deploy`.

The production build is `npm run build:deploy`, the same script with
`--deploy-only`. It installs only Chromium's headless shell and runs every step
above that shapes `public/`, plus the type check and unit tests, then checks
that the index, 404 page and build receipt exist. It skips the full browser
suite, which takes several minutes and changes no output. Any failed step
still prevents the deploy step from publishing. The browser suite runs in the
**Blog site** GitHub Actions workflow on every pull request and on every push,
including `main`; a red run on `main` is the signal to roll back.

Plugin restoration fetches only each plugin's locked commit, falling back to
a full clone if the host refuses a fetch by commit. Each plugin's `prepare`
script runs during its locked `npm ci`; when that script is `npm run build`,
the build is not repeated. At most three independent plugins build at once,
and all results are checked before the plugin index is generated. Set
`QUARTZ_PLUGIN_BUILD_CONCURRENCY` to an integer from 1 to 4 to tune a build
environment without changing the pinned versions or dropping validation.

The separate native deploy command is `npm run deploy`. Before invoking the
pinned Wrangler CLI, it requires `public/build-info.json` to name local HEAD
and to report `dirty: false`, checks that the local worktree is still clean,
and reads `origin/main` afresh with `git ls-remote`. It refuses to deploy an
older queued build once `main` has moved. This is a stale-build guard, not an
atomic compare-and-swap across the subsequent Wrangler API call. It suppresses
Git error output that could expose credentials; Wrangler keeps its deployment
diagnostics visible.

After Quartz builds, the gate writes `public/build-info.json` with the full Git
commit SHA, UTC generation time and a dirty-worktree flag. The browser suite
checks the file as a generated asset. After deployment, read it from the live
site and compare `commit` with the intended `main` SHA; a successful build log
alone does not prove which version the custom domain serves.

From a local checkout, the same gate is:

```bash
cd _quartz
npm ci
npm run build:cloudflare
```

The **Blog site** GitHub Actions workflow separately verifies pushes and pull
requests and retains browser/site artifacts for review. It does not deploy.
Use the **Blog deploy** run log and Cloudflare's deployment receipt plus a live check of
`blogs.comphy-lab.org` to confirm production, including the expected commit,
published routes, graph assets, PDF downloads, and the 404 response. Keep the
previous Worker version available for rollback if a live check fails.

## PDFs

The source repository retains its existing `_Media/PDF/` copies. Lecture notes
and talks use fresh locally typeset PDFs when available; other sections keep
browser PDFs. Both use the existing download URLs: Blog paths are flat, and other sections mirror the
full source path at any depth under `_Media/PDF/`.

### Typesetting lecture notes and talks locally

Install Pandoc 3.10, TeX Live 2026 (LuaLaTeX, latexmk, TeX Gyre, DejaVu and
tcolorbox) and `rsvg-convert` on the authoring machine. Then run:

```bash
cd _quartz
npm run build:tex-pdfs
# Or regenerate one published page:
npm run build:tex-pdfs -- --only Lecture-Notes/Basilisk101/1-conduction-takeaways.md
# Or regenerate one talk:
npm run build:tex-pdfs -- --only Talks/Seminar-Singular-Bursting-Bubbles.md
```

The command selects `publish: true` Markdown pages anywhere under
`Lecture-Notes/` and `Talks/`. It normalises Obsidian maths with Quartz's own helper,
resolves vault links with Quartz's resolver, converts images locally and uses
Pandoc plus the template/filter in `scripts/tex/` to produce LuaLaTeX PDFs.
It preserves source Markdown. The title comes from the first H1, the date
from frontmatter, and the course from the nearest ancestor `0-README.md` H1,
or that folder's `index.md` H1 before trying its parent (with a folder-name
fallback); talks use the label "Talks", including in nested
folders. Footnotes, numbered references, links, tables,
code and callouts are typeset locally. Videos become labelled links; YouTube
links retain the selected start time. Bibliography/CSL frontmatter and Pandoc
citations use citeproc when provided. Remote images must first be saved in the
vault; conversion failures use the browser fallback.

Year folders use their own README title, including the year. The title-page
course label retains the full H1; the running header shortens long titles at a
word boundary, preserving a trailing year. Unicode maths uses bold italic
Latin and Greek for `\boldsymbol`, `\bm` and `\mathbf`, and bold calligraphic
letters for nested `\mathcal` tensors. To check the actual PDF glyphs locally,
run `node scripts/tex/verify-maths.mjs` from `_quartz` (requires `pdftotext`
from Poppler as well as Pandoc and LuaLaTeX).

Review the PDFs, then commit `tex-pdfs/manifest.json` together with the relevant
`tex-pdfs/Lecture-Notes/**/*.pdf` and `tex-pdfs/Talks/**/*.pdf` files. These
tracked source assets deliberately
live under `_quartz/`, which Quartz excludes from its ordinary asset copy.
They cannot be overwritten by the browser exporter. Intermediate Markdown,
Pandoc JSON, `.tex`, compilation logs and converted images stay in the ignored
`.quartz-cache/tex-pdfs/` directory. The per-page summary is `summary.json` there.
Individual conversion failures are reported and omitted from the manifest;
missing tools and filesystem failures exit nonzero. TeX runs without shell
escape, and this command never downloads a TeX distribution.

Maths and raw TeX containing file access, execution or token/macro rewriting
commands are refused with a browser-fallback reason. LuaLaTeX additionally uses
paranoid file access (`openin_any=p`, `openout_any=p`) and no shell escape.
SVGs must be self-contained: resource references may use only `#fragment` or
`data:` URLs; external resources and declarations/escapes that hide them are
refused.

Print raster derivatives never upscale and retain their natural aspect ratio.
Their width is capped at 1900 pixels times the displayed text-width fraction
(approximately 300 dpi), reduced further when the template's height limit
constrains the displayed width. PNG sources, diagrams and images with alpha stay
lossless PNG. JPEG sources without alpha use JPEG quality 88 and 4:4:4 chroma
when the derivative is at least 900 pixels wide; this deliberately conservative
photograph heuristic avoids applying lossy compression to PNG line art.
The derivative policy is included in freshness hashing; original media stay
unchanged.

Each page uses its source file's last Git commit time as `SOURCE_DATE_EPOCH`
with `FORCE_SOURCE_DATE=1`, falling back to 1 January 2000 UTC without Git
history. LuaLaTeX omits volatile PDF dates, source-path metadata and the
automatic trailer ID. With identical inputs and toolchain, clean conversions
produce identical PDF bytes.

### Freshness and deployment

The manifest binds each page to SHA-256 hashes of its Markdown, course README or index hub,
referenced local images and bibliography/CSL files, the converter, shared
helpers, template, Lua filter, dependency lock and Quartz configuration.
Each PDF also records the candidate filenames for the local links it uses,
including unresolved links, and the absent course READMEs and index hubs checked during title
selection. A new competing link target or newly available course title makes
that PDF stale; adding an unrelated page does not. PDF bytes have a separate
integrity hash; toolchain versions
are recorded for provenance. Deploys do not run TeX or verify a local TeX
installation.

During `build:cloudflare` or `build:deploy`, `build-pdfs.mjs` validates the
manifest using Node.
A fresh TeX PDF is copied to its public download path. Missing, stale or
damaged TeX output produces a page-specific warning and a new browser PDF.
Staleness never blocks a build in GitHub Actions or Workers Builds: both fall
back and continue. The report is `output/tex-pdf-status.json`, with a non-blocking
GitHub step summary in CI. Run locally, `npm run build:cloudflare` and
`npm run build:deploy` both fail instead
when a page with a manifest entry falls back, an entry's note has moved or
gone, or the manifest is missing or unusable. Editing a note, or adding, renaming or
removing any vault file, causes this until `npm run build:tex-pdfs` is rerun. Set `ALLOW_STALE_TEX_PDFS=1` to accept
the fallback locally. Pages without an entry (new, or refused by the
converter) still fall back with a warning.
Previously checked-in `_Media/PDF/` assets are replaced in generated `public/`
by whichever exporter was selected, so an old copy cannot silently win.

Rendering and missing download-link injection change only generated `public/`
output. `PDF-EXPORT-IGNORE-START/END` and `BLOG-PDF-LINK-START/END` blocks are
excluded from TeX input; the download callout stays on the website. The final
browser suite checks every published lecture's download link, PDF response
signature and trailer, alongside the existing page-layout checks. The former
`_scripts/blog-pdf/publish-with-pdfs.sh` entrypoint fails closed and cannot
publish HTML to the old service.

Site presentation lives in `_quartz/quartz.config.yaml` and
`_quartz/quartz/styles/`. Cloudflare response headers and domain redirects are
managed on Cloudflare; see [browser security](browser-security.md) for the
boundary between repository content and live platform configuration.
