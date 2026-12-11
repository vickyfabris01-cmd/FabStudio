# The public site as one app

`site/index.html` is the only public page. `site/js/app.js` is the router: it reads the address, loads that page's module, and swaps it
into `#outlet` without reloading. The header, footer, account chip and floating player stay put.

| Address | Module | Notes |
|---|---|---|
| `/` | `js/home.js` | live strip, filter chips, feed. The hero is gone. |
| `/p/<id>` | `js/poem.js` | the player page. `/poem/?id=<id>` still works and is redirected here. |
| `/search/` | `js/search-page.js` | |
| `/profile/` | `js/profile-page.js` | |
| `/policies/` | `js/policies-page.js` | text moved over unchanged |
| `/about/` | `js/about-page.js` | new; holds the old hero (picture of the day). Text still to be written. |
| anything else | "Page not found" | `/live/`, `/auth/`, `/studio/` are real files and open with a normal page load |

## Adding or changing a page
1. Add a module that exports `mount(page)` (it may return a cleanup function) and a line in `ROUTES` (and `PATHS`) in `js/app.js`.
2. Write the page into `page.view`. Attach listeners with `page.on(target, type, fn)`, auth listeners with `page.onAuth(fn)`, anything else
   to undo with `page.cleanup(fn)`. They are removed when the page is left. After every `await`, check `page.alive()`.
3. Wireframe: pick one in `js/skeletons.js` (`page.sk`). Put cards into view with `page.reveal.add(cards)`.

## Files
- `js/app.js` router, page swapping, the floating-player hand-over, links, exit guard
- `js/pip.js` the floating player window; `js/reveal.js` scroll reveal; `js/skeletons.js` wireframes (a classic script so the first paint has one)
- `css/app.css` wireframes, reveal, page-change animation, About; `functions/p/[id].js` serves `index.html` with the poem's share tags

## Deploying on Cloudflare Pages
- There must be **no top-level `404.html`**: Pages then serves `index.html` for every address that is not a real file, which is what makes
  `/about/`, `/search/` and a refresh on any page work. `/live/`, `/auth/` and `/studio/` are real files and are not affected.
- `_routes.json` is unchanged (`/p/*` still runs the share function).
- `sw.js` cache version is bumped (`fabris-public-v10`).
- The old `site/poem/`, `site/search/`, `site/profile/`, `site/policies/` folders and `js/shell.js` are deleted.
- The Studio still opens published items at `/poem/?id=` (redirected). Change it to `/p/<id>` when convenient.

## Behaviour worth knowing
- Home keeps the feed in memory per viewer (signed in vs visitor): coming back shows it at once and refreshes quietly. Scroll position is restored.
- The page change uses the browser's cross-fade where supported; it is skipped for reduced motion.
- Reveal and shimmer are off for people who prefer reduced motion.
