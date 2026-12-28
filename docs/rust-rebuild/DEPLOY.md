# Publishing the Rust rebuild (GitHub Pages)

This file explains how the Rust game gets onto the web — and, just as
importantly, how it **does not** accidentally replace the live site.

## The short version

- The real, live game is the TypeScript build, published by `.github/workflows/pages.yml`
  from the `main` branch. Nothing in this Rust workflow can change that on its own.
- `.github/workflows/pages-rust.yml` ("Pages (Rust rebuild)") runs **only** on:
  - pushes to the `rust-browser-rebuild` branch (documentation-only pushes under
    `docs/**` are ignored), and
  - a manual click **Run workflow** (`workflow_dispatch`).
- Pushes only **build and check** the Rust game. They upload a test package
  (called an "artifact") but never put it live.
- The Rust game goes live **only** if you manually run the workflow. That
  replaces the TypeScript site at the same web address. Only do it on purpose.

## Build and try it on your own computer

You need Rust with the browser target, plus `wasm-pack`:

```powershell
rustup target add wasm32-unknown-unknown
cargo install wasm-pack   # or download a prebuilt wasm-pack release
```

Then, from the repo folder (`skyfly-rust`):

```powershell
cargo test --lib                                  # optional quick check first
wasm-pack build --target web --release --out-dir pkg
python -m http.server 8000
```

Open <http://localhost:8000> in the browser. (The game must be served over
`http://`, not opened as a file — browsers block that for the game files.
Close the server with `Ctrl+C`.)

What ends up in the published package:

| File | What it is |
| --- | --- |
| `index.html` | The page. The little plane icon (favicon) is built into the page itself, so there is no separate icon file. |
| `web/glue.js`, `web/style.css` | Page helpers and styling. |
| `pkg/skyfly_rust.js`, `pkg/skyfly_rust_bg.wasm` | The compiled Rust game (the `.wasm` file is about 1.9 MB today). |

The island map data (`src/simulation/isles.bin`) is **not** copied into the
package. The Rust code carries it inside the game file itself
(`include_bytes!` in `src/world.rs`), so the package needs no extra files.

## How the automatic checks work (pushes)

When you push to `rust-browser-rebuild`, GitHub runs the Rust workflow:

1. Installs Rust (stable) and `wasm-pack`.
2. Runs the tests (`cargo test --lib`). If a test fails, the run stops there —
   nothing is packaged, and nothing can go live from a broken build.
3. Builds the browser package (`wasm-pack build --target web --release --out-dir pkg`).
4. Packs `index.html`, `web/`, and the two `pkg/` game files into a test
   package ("artifact") and uploads it to that run.

That is all. The "deploy" step is switched off for pushes, so the live
TypeScript site keeps serving visitors undisturbed. To look at a test
package, open the finished run under the repo's **Actions** tab and download
its `github-pages` artifact; unzip it and serve it locally as above.

Pushes to `main` never trigger this workflow (it listens only to
`rust-browser-rebuild`), and pushes that only change files under `docs/`
are skipped on purpose.

## Publishing the Rust game on purpose

Do this only when you mean it: a successful manual run **replaces the live
TypeScript site** at the usual address. There is no separate preview address
for the same repo.

One-time setup (probably already done, because the TypeScript site uses it):

1. Repo **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. The deploy job uses its own environment, **`github-pages-rust`**
   (auto-created on first manual run, no branch restriction), because the
   shared `github-pages` environment only allows deploys from `main`. The TS
   site's environment and deployment path are not modified.

To publish:

1. Push the branch you want to publish to `rust-browser-rebuild` on GitHub
   (the workflow file must exist on GitHub before it can be run by hand).
2. Repo **Actions → Pages (Rust rebuild) → Run workflow**, branch
   `rust-browser-rebuild`, then **Run workflow**.
3. Wait for the build, then the deploy step. When it finishes, the Rust game
   is the live site. The run summary shows the live address.

Do not start this at the same moment as a TypeScript publish. There is only
one live site, and whichever publish finishes last wins.

## Undoing it (rollback)

If the Rust site needs to come back down:

1. Repo **Actions → Deploy to GitHub Pages** (the TypeScript workflow,
   `pages.yml`) **→ Run workflow**, branch `main`.
2. It rebuilds and republishes the TypeScript game at the same address,
   within a few minutes. The Rust code on its branch is untouched — nothing
   is lost by switching back.

## Known limits

- **Browser:** the Rust game needs WebGPU, so use a recent Chrome or Edge.
  Other browsers will show a "WebGPU unavailable" message instead of a scene.
- **One thread only, by design:** GitHub Pages cannot send the special
  browser headers (`COOP`/`COEP`) that multi-threaded WebAssembly needs.
  The Rust build is therefore single-threaded on purpose — do not add a
  thread pool expecting it to speed things up on Pages.
- **`wasm-opt` stays off:** `Cargo.toml` turns off the wasm optimizer, and
  that setting is part of the repo, so it applies in CI exactly as it does on
  this computer. CI does not switch it back on. That keeps the size around
  1.9 MB, which is fine; changing it is a separate, deliberate decision, not
  part of publishing.
- **Toolchain versions float:** CI installs the current stable Rust and a
  prebuilt `wasm-pack`. If a future version breaks the build, the test/build
  steps fail loudly and (because deploy needs a green build) nothing goes
  live — fix forward or roll back as above.
