# Nevercry Studio

Custom Discord Rich Presence studio: login with Discord, verify your membership in the Nevercry Studio community server, build an activity, and keep it live even when the tab is closed.

Zero dependencies. Node.js >= 22 (uses native `fetch` and `WebSocket`).

## Run

```sh
cd nevercry-studio
cp .env.example .env   # fill in your Discord credentials
npm start             # http://localhost:3000
npm test              # unit tests for config/presence building
```

## Discord Developer Portal setup

1. Create an application at <https://discord.com/developers/applications>.
2. Enable the **Discord Social SDK** for the app: in the app's left sidebar open **Discord Social SDK → Getting Started**, fill the short form, and **Submit**. This unlocks the `sdk.social_layer_presence` scope. Without it, login fails with `?error=invalid_scope`.
3. **OAuth2**:
   - Add redirect URI: `http://localhost:3000/auth/callback` (or `${PUBLIC_URL}/auth/callback` in production).
   - Copy the Client ID and Client Secret into `.env`.
   - The app requests scopes `identify`, `sdk.social_layer_presence` and `guilds.members.read`. The last scope lets the dashboard check whether the logged-in user is in the Discord server and has the verified role. Leave `DISCORD_SCOPES` unset (or include `guilds.members.read` if you override it), otherwise verification cannot work.
4. Copy the application **ID** into `DISCORD_CLIENT_ID` as well; it is used as the RPC `application_id`.
5. Under **Rich Presence / Art Assets** you may upload assets, but this project uses external image URLs, which are registered automatically via the `external-assets` API. Images uploaded directly in the studio are stored behind `/media/<id>` and served from the app's public URL.

Optional: `DISCORD_SCOPES` overrides the requested scopes (e.g. `openid sdk.social_layer_presence`, which is the Social SDK's documented default presence scope set).

## Architecture

- **Web (Vercel serverless)** — `api/index.js` + `public/`. Serves the site, login, and API. Stateless: sessions, OAuth states, user configs and tokens live in Upstash Redis (REST).
- **Worker (always-on process)** — `worker.js`. Runs 24/7 and holds the Discord Gateway WebSocket for each user with online status or RPC activity enabled; handles pushes, preset rotation, the sleep timer and automatic reconnects. It polls Redis for changes, updates each user's presence/status, and stops sessions for deleted users.
- **Local / single-host mode** — `local.js` serves the web app and embeds the worker on the local JSON store (`data/db.json`).

Because Vercel functions cannot hold a WebSocket open for 24/7, the worker must run on a host that keeps a Node process alive (Termux/Android, VPS, Fly, etc.). It can be anywhere as long as it can reach the same Redis and `gateway.discord.gg`.

## Deploy: Vercel frontend + Pterodactyl/Termux backend (tanpa Upstash)

Cocok kalau panel Pterodactyl tidak punya custom domain/HTTPS: Vercel memberi URL HTTPS gratis dan hanya mem-proxy route dinamis ke backend Node.js yang jalan di panel (yang menyimpan `data/db.json` dan worker di proses yang sama). Tidak perlu Upstash.

1. **Panel Pterodactyl** — ganti egg ke **Node.js** (nest Programming languages → pilih egg Node.js, bukan Python; image Node ≥22). Upload folder proyek (tanpa `data/` lama kalau mau fresh). Pastikan startup menjalankan `npm start` atau `node local.js` (di egg Node.js biasanya variable `JS_FILE`/main file → isi `local.js`). Buat `.env` di folder server:
   ```env
   DISCORD_CLIENT_ID=...
   DISCORD_CLIENT_SECRET=...
   PUBLIC_URL=https://<project>.vercel.app
   HOST=0.0.0.0
   # PORT / SERVER_PORT ikut allocation panel (contoh 2069)
   PROXY_SECRET=<string-random-panjang>
   ```
   Pastikan environment panel tidak meng-override `DISCORD_SCOPES` dengan scope lama tanpa `guilds.members.read`; hapus variable itu atau isi `identify sdk.social_layer_presence guilds.members.read`. Start server; cek console muncul `Nevercry Studio listening on port ... (file store, embedded worker)`.
2. **Vercel** — deploy folder ini. Di Project → Settings → Environment Variables isi hanya:
   - `BACKEND_URL` = `http://eu-es-01.decibelnodes.xyz:2069` (alamat allocation panel, tanpa slash di akhir)
   - `PROXY_SECRET` = sama dengan di `.env` panel
   Tidak perlu Upstash atau Discord creds di Vercel untuk mode ini.
3. **Discord Developer Portal** → OAuth2 → Redirects tambahkan `https://<project>.vercel.app/auth/callback`.
4. Buka URL Vercel → login → dashboard → Save & Push RPC. Vercel menyajikan file statis dari `public/` dan mem-proxy `/login`, `/auth/*`, `/logout`, `/site-links.js`, `/api/*`, `/media/*` ke backend panel.

Catatan: hop Vercel → panel memakai HTTP polos (alamat allocation panel), jadi cookie sesi lewat HTTP di jaringan tersebut — `PROXY_SECRET` mencegah akses langsung ke API panel, tapi bukan enkripsi. Untuk keamanan penuh pakai mode Upstash + HTTPS atau pasang Cloudflare Tunnel di panel.

## Deploy: Vercel + Worker (24/7) + Upstash Redis

1. Create an **Upstash Redis** database (free tier works; console.upstash.com or Vercel Marketplace). Copy the REST URL and REST token.
2. Deploy this folder to Vercel (import the repo, or `npx vercel`). In **Project → Settings → Environment Variables** add:
   - `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`
   - `PUBLIC_URL` = `https://<your-project>.vercel.app`
   - `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`
   - optional `DISCORD_SCOPES`, `LINK_*`
3. In the Discord Developer Portal → OAuth2 → Redirects add `https://<your-project>.vercel.app/auth/callback`.
4. Run the worker on an always-on machine (e.g. Termux). Put the same Discord creds, `PUBLIC_URL`, and the two Upstash vars in `.env`, then:
   ```sh
   npm run worker
   ```
   On Termux keep it alive across screen-off / reboots:
   ```sh
   termux-wake-lock
   # foreground test: npm run worker
   # autostart via termux-services: create ~/.termux/service/nevercry/run containing
   #   #!/data/data/com.termux/files/usr/bin/sh
   #   cd ~/nevercry-studio && exec node worker.js
   # then: sv-enable nevercry
   ```
5. Open the Vercel URL, log in, then **Save & Push RPC**. The web request writes `reqId` to Redis and waits for the worker's ack (up to ~10s). If the worker is offline or slow, the UI reports "queued" and the worker pushes on its next poll; if Discord rejects the push, the API returns the error and turns presence off.

Notes:
- `worker.js` defaults to polling every 8s so a free Upstash database stays within its monthly command quota for 24/7 operation. Set `WORKER_POLL_MS=2000` if you have a paid/self-hosted Redis and want faster confirmations; the worker also switches to 1.5s polling for 15s after each handled request.
- `vercel.json` rewrites API/OAuth routes and falls back to `api/index.js` (which also serves `public/` if the CDN doesn't).
- Do not run `npm run worker` against the local JSON FileStore while `npm start` is also running — the FileStore is single-process. In local mode just use `npm start` (embedded worker). Standalone `npm run worker` is meant for Redis mode.

## Deploy: single host (alternative)

Any host that keeps a long-running Node process (VPS, Fly.io, Railway, Render, home server) can run everything in one process:

1. Set `PUBLIC_URL` to the public https URL and add `${PUBLIC_URL}/auth/callback` as redirect URI in the Discord portal.
2. Run `npm start` (web + embedded worker on `data/db.json`) behind a reverse proxy or the platform's TLS.
3. Keep `DATA_DIR` on a persistent volume.

With Redis configured, `local.js` does not embed the worker unless `EMBED_WORKER=1`; in that case run `npm run worker` alongside it.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DISCORD_CLIENT_ID` | yes | OAuth client ID / RPC application ID |
| `DISCORD_CLIENT_SECRET` | yes | OAuth client secret |
| `DISCORD_SCOPES` | no | OAuth scopes (default `identify sdk.social_layer_presence guilds.members.read`; must include `guilds.members.read`) |
| `DISCORD_INVITE_URL` | no | Discord server invite shown on the verification gate (default `https://discord.gg/Pabs24KGAy`) |
| `DISCORD_GUILD_ID` | no | Community server ID used for membership checks (default `1513487980390649987`) |
| `DISCORD_VERIFY_CHANNEL_ID` | no | Verification channel linked in the guide (default `1570691073070858310`) |
| `DISCORD_VERIFY_CHANNEL_NAME` | no | Verification channel label shown to users (default `✅・tools-verification`) |
| `DISCORD_VERIFY_ROLE_ID` | no | Role that must be present on the member (default `1513487980642439342`) |
| `DISCORD_VERIFY_ROLE_NAME` | no | Verified role label shown to users (default `@RPC users`) |
| `VERIFY_CACHE_MS` | no | How long a verification lookup is cached in memory (default `60000`) |
| `VERIFY_DISABLED` | no | Set `1` to disable the verification gate (local development only; default off) |
| `PUBLIC_URL` | production | Public base URL, e.g. `https://rpc.example.com`; used to build the redirect URI and cookies |
| `UPSTASH_REDIS_REST_URL` | Vercel + worker | Upstash Redis REST URL (shared state) |
| `UPSTASH_REDIS_REST_TOKEN` | Vercel + worker | Upstash Redis REST token |
| `BACKEND_URL` | Vercel proxy mode | URL backend `local.js` (mis. `http://host:2069`); aktifkan mode proxy tanpa Upstash |
| `PROXY_SECRET` | opsional | Shared secret header `x-proxy-secret` antara Vercel dan backend panel/Termux |
| `REDIS_PREFIX` | no | Redis key prefix (default `nc`) |
| `WORKER_POLL_MS` | no | Worker poll interval (default 8000 with Redis, 1500 with FileStore) |
| `ACK_TIMEOUT_MS` | no | How long web requests wait for the worker ack (default 10500) |
| `EMBED_WORKER` | no | `0`/`1` to disable/force the embedded worker in `local.js` |
| `PORT` | no | HTTP port (default `3000`) |
| `DATA_DIR` | no | Where `db.json` and the games cache live in local mode (default `./data`) |
| `LINK_SUPPORT` / `LINK_YOUTUBE` / `LINK_GITHUB` | no | Footer / menu links |

Without client credentials the site still starts, but login is disabled (redirects to `/?error=not_configured`).

## How it works

- **Auth**: Discord OAuth2 (`identify sdk.social_layer_presence guilds.members.read`), HttpOnly session cookie `nc_sid`. Any Discord account can log in, but the dashboard stays locked on the Live page until verification passes. Sessions and OAuth states are stored server-side in the store (Redis or JSON file).
- **Verification gate**: the Live page shows the server invite, verification channel, required role and a "Cek verifikasi" button. The backend reads `GET /users/@me/guilds/{guildId}/member` with the user's OAuth token and requires role `DISCORD_VERIFY_ROLE_ID`. `/api/me` and `/api/verify` stay available; every other API route (presence, config, presets, automation, media uploads, game search) returns `403 verification_required` until verified. The worker also checks the role and stops presence if an account is not verified. Users with an older session token (missing `guilds.members.read`) are prompted to reconnect Discord once; after the role is removed, access closes again within the cache window.
- **Presence**: the worker opens a WebSocket to the Discord Gateway (`wss://gateway.discord.gg/?v=9&encoding=json`) and sends opcode 3 presence updates with the OAuth bearer token. The online-status switch (`statusOn`) and the RPC-activity switch (`presence`) are independent; either one keeps the gateway session alive. The selected online status (`online`, `idle`, `dnd`, or `offline`, sent to Discord as `invisible`) applies while `statusOn` is on; RPC-only mode uses `online` so the activity stays visible.
- **Images**: public `https` URLs are registered with `POST /applications/{id}/external-assets` and sent as `mp:external/...` assets. Studio uploads are compressed client-side, stored via the store (`data/media/` or Redis), and exposed as public `/media/<id>` URLs so Discord can fetch them.
- **Game art**: `GET /api/games` uses Discord's detectable catalogue with `cover_image_hash` fallback; `GET /api/gameinfo` enriches the selected game through the public `GET /applications/{id}/rpc` endpoint so the square icon and canonical name still load when detectable omits `icon_hash`. Results are cached (catalogue 7 days, RPC 6 hours; `refresh=1` bypasses the RPC cache only).
- **Header icons**: the activity payload canonicalises provider names (`ROBLOX`, `League of Legends`) and sends Discord's platform values (`desktop`, `ps5`, `ps4`, `xbox`, `meta_quest`, `android`, `ios`).
- **Presets**: saved presets are shared across logged-in users through `GET /api/presets?q=...`; another user's preset can be loaded (`useGlobal`) but cannot be copied/re-saved, keeping the public list free of duplicates.
- **Automation**: the worker checks template rotation (`autoCards`, managed separately from shared presets in the Automate tab) and the sleep timer on every poll. Rotation defaults off.
- **Storage**: Upstash Redis (REST) in Vercel+worker mode, or `data/db.json` locally; 7-day cache of Discord's detectable game list. Uploaded images live in `data/media/` locally or Redis keys under the same prefix.

## Ikon game & badge platform

- Preview Live, Studio, kartu preset, dan kartu automation menampilkan ikon monokrom di samping teks status (`Playing`).
- PlayStation 5/4, Xbox, Meta Quest/VR memakai ikon platform. `ROBLOX` dan League of Legends memakai ikon provider. Game lain memakai artwork game sebagai ikon; aktivitas custom di Android/iOS memakai ikon perangkat.
- Di Discord asli, ikon di samping `Playing` dirender oleh klien Discord hanya untuk platform Xbox, PlayStation, Meta Quest dan nama provider yang dikenali Discord (nama provider dicocokkan case-sensitive). Teks Roblox sengaja dikirim kapital sebagai `ROBLOX` di UI maupun payload; kalau ikon provider Roblox di header activity Discord tidak muncul lagi, itu efek dari perubahan kapitalisasi nama provider. Game lain tetap menampilkan artwork di badan activity, bukan ikon di header.
- Kalau ikon game lama belum muncul di kartu preset, buka Studio → pilih game / tekan **Refresh art** → **Save & Push RPC** agar URL ikon baru tersimpan.

## Status online & mode

- Di tab **Live** ada dua baris tombol horizontal: **Status online** (`Online`, `Idle`, `DND`, `Offline`) dan **Mode profil** (`On Mobile`, `Desktop`, `Console`, `VR`).
- Ada dua switch terpisah: **Status online** di panel status dan **RPC activity** di header Live. Nyalakan status online saja untuk memasang status + mode tanpa menampilkan activity; nyalakan RPC activity saja untuk menampilkan activity (status dibiarkan `online`); nyalakan keduanya untuk activity dengan status pilihanmu. Matikan keduanya untuk memutus sesi Gateway dan mengembalikan status Discord milikmu sendiri.
- Mengklik tombol status/mode otomatis menyalakan switch **Status online** lalu langsung push ke worker. Kalau worker sedang online, API menunggu ack sehingga perubahan langsung terlihat; kalau worker offline, perubahan diantrikan.
- Preview status di Live mengikuti switch **Status online**, bukan status aktifnya RPC: `Online` hijau, `Idle` kuning, `DND` merah, `Offline` abu-abu. Saat switch status mati tetapi RPC aktif, preview menampilkan status online bawaan.
- `Online` / `Idle` / `DND` dikirim sebagai status Gateway `online` / `idle` / `dnd`. `Offline` disimpan sebagai `offline` dan dikirim ke Discord sebagai `invisible` (tetap terhubung, tampil offline di Discord).
- **Profil (avatar) vs header activity**: baris **Status online** mengirim opcode 3 `status` (`online`/`idle`/`dnd`/`invisible`) yang mengatur indikator status di foto profil (hijau Online, kuning Idle, merah DND, abu-abu Offline). Baris **Mode profil** hanya mengatur `properties` saat Gateway `IDENTIFY` agar Discord mengklasifikasikan sesi ke platform yang benar: `Desktop` → `browser: Discord Client` (`desktop`), `On Mobile` → `Discord Android`/`Discord iOS` (`mobile`), `VR` → `Discord VR` (`vr`), `Console` → `Discord Embedded` (`embedded`). Baris ini tidak mengubah platform activity.
- **Mode profil dan platform activity terpisah**: pilihan **PLATFORM AKTIVITAS** di Studio (Desktop, PlayStation 5/4, Xbox, Meta Quest/VR, Android/iOS/Samsung) hanya menentukan `activity.platform` untuk ikon di header `Playing`, bukan mode online. Jadi status **Online + VR** bisa berjalan bersamaan dengan activity game **GTA VI + PlayStation 5**: sesi Gateway di-IDENTIFY sebagai `Discord VR` (indikator VR di avatar) sementara activity dikirim dengan `platform: ps5` (header `Playing on PlayStation`). Mengganti platform activity saja tidak menurunkan atau mengubah mode profil; mengganti mode profil tidak menimpa pilihan platform activity.
- Karena Discord menentukan platform sesi saat `IDENTIFY`, mengganti mode profil menutup sesi Gateway lama lalu membuka sesi baru dengan `IDENTIFY` yang sesuai; mengganti status online saja tidak perlu reconnect dan cukup mengirim opcode 3 di sesi yang sama. Perubahan platform activity dikirim lewat opcode 3 di sesi yang sama (kecuali identitas detail profil sekeluarga ikut berubah, misalnya Android↔iOS saat mode profil mobile). Worker menyesuaikan perubahannya otomatis.
- Preset/automation tidak mengubah switch, status online, maupun mode profil yang sedang dipakai saat dimuat atau dirotasi; semuanya tetap setelan global Live. Template hanya memuat isi activity (game, detail, gambar, platform activity). Sleep timer hanya mematikan RPC activity dan membiarkan status online tetap aktif.
- Catatan Discord: indikator avatar mobile/VR hanya digambar klien Discord saat status `Online` (bukan Idle/DND/Offline), dan `isMobileOnline` milik Discord mensyaratkan sesi `mobile` online sementara `desktop` dan `vr` tidak online. Kalau aplikasi Discord desktop kamu juga sedang online, pilih Offline/Invisible di sana atau tutup dulu agar ikon mobile muncul; sesi VR online tetap ditampilkan sebagai ikon VR. Mode Console terdaftar sebagai sesi `embedded` (ikon platform console tidak punya badge avatar khusus di web; ikon header activity tetap mengikuti platform Xbox/PlayStation). Status `invisible` membuat activity tidak terlihat publik, dan ikon platform di samping `Playing` tetap mengikuti aturan klien Discord (lihat bagian di atas).

## Notes

- Discord must accept the presence scope for your application; if presence updates fail, the API returns the Discord error and the dashboard shows it.
- Buttons may not appear on your own profile: check from another account.
- The presence runs from the server, not your browser, so it stays active after you close the page.
