# Vendored libraries (self-hosted so the app starts offline)

| File | Package | Version | Source |
|---|---|---|---|
| supabase.js | @supabase/supabase-js | 2.118.0 | dist/umd/supabase.js |
| dexie.min.js | dexie | 4.4.7 | dist/dexie.min.js |

To upgrade: `npm i <package>@<version>`, copy the file named above over the old one,
and test sign-in, offline writing and sync before deploying.

| chart.umd.js | chart.js | 4.5.1 | dist/chart.umd.js (loaded on demand by the Performance page; a global `Chart`) |
| lame.iife.js | @breezystack/lamejs | 1.2.7 | dist/lamejs.iife.js (MP3 encoder for audio downloads, loaded only in shared/mp3-worker.js; LGPL-3.0, see lame.LICENSE.txt) |
