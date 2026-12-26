# Little Moments

Little Moments is a self-hosted family gallery built with Google Drive, Cloudflare Workers and D1. Approved Gmail accounts can contribute to a shared album, keep personal favorites and save selected originals for offline viewing in the installed app.

This repository contains the application code and a configuration template. To join an existing album, ask its administrator for the private address. To host your own, start with [local setup](#local-setup).

[Use the gallery](#use-the-gallery) · [Offline files](#offline-files-and-device-storage) · [Local setup](#local-setup) · [Testing](#testing) · [Deployment](#deployment) · [Operations](#operations)

## Use the gallery

### Sign in and request access

Choose **Continue with Google** and select a verified `@gmail.com` account. If the account needs approval, select **Request access**. The confirmation survives a refresh. **Choose a Google account** opens the account picker, and **Back to sign in** returns to the welcome page. After approval, sign in again with the approved address.

Approved viewers can also use **Menu → Request access for someone**. Administrators review requests in **Menu → Manage access**. The request is stored in D1 even if the email notification fails.

### Browse and share

| Action | How it works |
| --- | --- |
| Find media | Filter by photos, videos, favorites, month or year. Filters cover the whole collection. |
| Collapse dates | Select a month or day heading. Its count covers the current page. Collapsed groups stay closed while browsing in the same session. |
| Change pages | **Newer** and **Older** move through up to 500 items per page, including within a month. |
| View media | Open a card. Use the arrows or keyboard to move between items and across pages. Swipe horizontally on photos. Videos keep their playback controls. |
| Return to the grid | Use **Back**, **Escape** or the close button. **Forward** can reopen the last item while it remains on the current page. |
| Keep a favorite | Select **Favorite** in the viewer. Favorites belong to the signed-in account. |
| Rotate or download | Rotation changes the current view. **Download** retrieves the original file. |
| Upload | Select **Upload** and choose nonempty images or videos. SVG is excluded. The batch limit is 1 GiB, shown as 1 GB in the app. |

Uploads run sequentially in 4 MiB chunks. Keep the dialog open if a transfer fails. Retry skips completed files, checks the last confirmed offset and restarts a failed session when needed. The gallery requests a Drive refresh after the batch completes.

### Install the app

Choose **Install App** on the sign-in page or in **Menu**. The app opens the browser’s installation prompt when available. Otherwise it shows instructions for the current browser. Firefox on Android uses its own menu. On iPhone or iPad, use **Share → Add to Home Screen**.

A shortcut that opens a regular browser tab may lack offline controls. Little Moments shows those controls when launched in standalone or minimal UI mode, or when the device reports an installed iOS app.

## Offline files and device storage

**Use offline saves only on trusted devices.** Anyone who can open the installed app while disconnected can view saved files. The app does not encrypt local copies. Removing online access cannot erase a disconnected device or copies already downloaded outside the app.

1. Open the installed app while connected. Tap the **cloud with a down arrow** at the top left of a photo or video thumbnail, or open the item and select **Offline**. The separate download button at the top right saves a regular file outside the app.
2. Wait for the cloud to turn green and show a check mark before closing the app or disconnecting. You can browse other items while the save finishes.
3. Open **Menu → Saved offline** to review saved items. Starting the app without a connection shows only this collection.
4. Tap the checked cloud or choose **Remove offline** in the viewer to delete a local copy. Saves and removals update other open windows sharing the same browser storage. Removing the item being viewed closes it. Other items can stay open. The Drive original stays in place.

When the connection returns, the app checks the account. If access is still valid, the current viewer stays open until you close it. Sign-out, a confirmed unauthenticated session or a change of account clears saved files. A saved original is a snapshot. Remove it and save again to pick up changes.

| Storage | Contents and limits | Cleanup |
| --- | --- | --- |
| Service worker Cache Storage | Public app shell, scripts, styles, manifest and icons. Private API responses bypass this cache. | A new cache version replaces the previous shell. |
| Thumbnail IndexedDB | Website and PWA. A genuine grid preview qualifies after at least half the loaded thumbnail stays visible for three continuous seconds in the foreground. Up to 1,000 previews of 100,000 bytes each, about 100 MB of image data. | Oldest entries are evicted first. Use **Menu → Clear thumbnail cache** or sign out. |
| Offline IndexedDB | Explicitly saved originals and optional Drive previews. These use separate device storage outside the thumbnail limit. | **Remove offline**, sign-out or account change. |

A quick scroll, hidden tab or open viewer interrupts the thumbnail timer. The app checks the account, file and modification time online before reusing a stored thumbnail. Clearing thumbnails leaves offline saves intact. Clearing browser site data or storage eviction can remove both. Keep originals in Drive.

## Local setup

Use Node.js **22.19.0 or newer** with npm. The locked Wrangler version requires at least 22.19.0, and the tests use `node:sqlite`. Commands below use PowerShell from the repository root. Other shells can use `npm` and `npx` in place of `npm.cmd` and `npx.cmd`.

```powershell
npm.cmd ci
```

### Connect Google services

1. Configure a Google OAuth web client. Register the exact callback for each origin, including the port. The Worker redirects local sign-in from `127.0.0.1` to `localhost`. With the default development port, use `http://localhost:8787/auth/callback`. For a deployment at `https://gallery.example.com`, register `https://gallery.example.com/auth/callback`.
2. Enable the Drive API and share the gallery root with the read-only service account. The Worker scans nested folders. Gallery sign-in requests only `openid email profile`.
3. For uploads, provide an owner-authorized refresh token for the configured OAuth client with permission to create files in the target folder. Choose the gallery root or a readable subfolder so uploaded files appear in the timeline.
4. For approval emails, enable the Gmail API and configure one sender option below. Access requests still appear in **Manage access** without a sender.

Local D1 isolates database records. Google operations still use the configured accounts, folders and email recipients. Use a test folder and test accounts for development.

### Configure bindings and secrets

For a new checkout, copy [wrangler.example.jsonc](wrangler.example.jsonc) to the ignored local file `wrangler.jsonc`. Keep an existing local configuration if you already have one.

```powershell
if (-not (Test-Path ./wrangler.jsonc)) {
  Copy-Item ./wrangler.example.jsonc ./wrangler.jsonc
}
```

Choose a Worker `name` and a D1 `database_name` for your deployment. Use `npx.cmd wrangler d1 list` to find an existing database or `npx.cmd wrangler d1 create family-album-db` to create the example database in your Cloudflare account. Replace `YOUR_D1_DATABASE_ID` in the local file. Keep the binding names `DB` and `ASSETS`. The Worker builds approval email links from the origin serving the request.

Keep deployment addresses, database identifiers, personal email addresses, Drive links and private media out of public commits. The [public/](public/) directory is served directly. Store family media in the configured Drive folder. Before pushing, review `git diff --cached` and check that `git check-ignore wrangler.jsonc .dev.vars` lists both private files.

Create an ignored `.dev.vars` file in the repository root. Replace the empty values privately. Omit optional settings for features you do not use.

```dotenv
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
ADMIN_EMAILS=
SESSION_SECRET=
SERVICE_ACCOUNT_JSON=
DRIVE_FOLDER_ID=
UPLOAD_REFRESH_TOKEN=
UPLOAD_FOLDER_ID=
GMAIL_SENDER_EMAIL=
GMAIL_REFRESH_TOKEN=
```

| Setting | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Web sign-in and OAuth refresh-token exchanges. |
| `ADMIN_EMAILS` | One or more Gmail addresses separated by commas or whitespace. Admin access comes from this list. |
| `SESSION_SECRET` | Private signing secret for sessions and OAuth state. Generate a separate value per environment. |
| `SERVICE_ACCOUNT_JSON` | Complete Drive service-account JSON on one line, including `client_email` and `private_key`. Preserve escaped newlines inside the key. |
| `DRIVE_FOLDER_ID` | Root folder ID for listing and checking access to media. |
| `UPLOAD_REFRESH_TOKEN` | Upload owner’s refresh token. The Worker accepts `DRIVE_REFRESH_TOKEN` as a fallback. |
| `UPLOAD_FOLDER_ID` | Optional destination. Defaults to `DRIVE_FOLDER_ID`. |
| `GMAIL_REFRESH_TOKEN`, `GMAIL_SENDER_EMAIL` | Preferred email option. Use a sender authorized to send approval requests. |
| `GMAIL_SERVICE_ACCOUNT_JSON`, `GMAIL_DELEGATED_USER` | Alternative email option for a service account configured to send as a delegated user. |

Generate a signing secret locally and store the output privately.

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

### Initialize D1 and start the app

```powershell
npx.cmd wrangler d1 migrations list DB --local
npx.cmd wrangler d1 migrations apply DB --local
npm.cmd run dev
```

Open the local address printed by Wrangler. Sign in as an administrator and use **Menu → Refresh** to populate the new catalog. Browsing reads D1, so a fresh database can legitimately show an empty gallery before its first sync.

The active [migrations/](migrations/) start with the `0013` baseline. Apply all pending migrations in order, including `0018_gallery_pages.sql` for paging and monthly totals and `0019_camera_dates.sql` for camera filename ordering and the pending-date index. The [archived migrations](archive/migrations-0001-0012/) are historical fixtures for upgrade tests. Leave them outside the active migration directory.

Both `npm run dev` and `npm run deploy` run [prepare-player.js](prepare-player.js) first. It copies the pinned [libmedia player](https://github.com/zhaohappy/libmedia/tree/v1.4.0) and license, downloads missing WebAssembly modules and verifies their SHA-256 checksums. The first build needs network access. If invoking Wrangler directly, run `node prepare-player.js` first. The generated `public/player/` directory is ignored by Git.

## Testing

```powershell
npm.cmd test
npm.cmd audit
```

If the environment prevents Node from spawning test processes, run the suite in one process.

```powershell
npm.cmd test -- --test-isolation=none
```

The tests in [test/](test/) cover authentication, Drive access, uploads, dates, migrations, pagination, activity, install prompts, thumbnails and service-worker behavior. Database tests use in-memory SQLite.

For browser checks, install Microsoft Edge and make `playwright-core` available. It is an optional test dependency. This PowerShell example keeps it outside the project and leaves the lockfile unchanged.

```powershell
npm.cmd install --prefix "$env:TEMP\little-moments-pwa-check" --ignore-scripts --no-save playwright-core
$env:NODE_PATH = "$env:TEMP\little-moments-pwa-check\node_modules"
node test-support/offline-smoke.cjs
```

The [browser test](test-support/offline-smoke.cjs) starts a loopback server with synthetic media and simulated API responses. It checks a 500-item grid, cache clearing, touch and keyboard navigation, responsive layouts, Back and Forward, offline restart, reconnect during playback, cross-window removal and sign-out, and access-request confirmation after reload. It simulates installed mode in Edge. Real-device installation, Google consent and delivery of approval emails require separate checks.

## Deployment

1. Check the Worker name and D1 binding in your local `wrangler.jsonc`. Verify the target account with `npx.cmd wrangler whoami` and review pending remote migrations.
2. Configure production secrets with Wrangler. Repeat the secret command for each required setting. Keep `.dev.vars`, private keys, tokens and database exports out of source control.
3. Run the tests, apply pending migrations and deploy the Worker and public assets together.

For initial setup or an intentional secret change, use `npx.cmd wrangler secret put SETTING_NAME` with the actual binding name. Replacing `SESSION_SECRET` invalidates existing sessions.

```powershell
npx.cmd wrangler whoami
npx.cmd wrangler d1 migrations list DB --remote
npx.cmd wrangler d1 migrations apply DB --remote
npm.cmd run deploy
```

After deployment, verify the sign-in page, `/manifest.webmanifest`, icons and `/sw.js`. Confirm a signed-out media request returns HTTP 401. With an approved test account, check the timeline and playback. Open the installed app online before testing a disconnected restart. When changing the shell, review `SHELL_URLS` and `CACHE_NAME` in [public/sw.js](public/sw.js) and the asset versions in [public/index.html](public/index.html).

## Operations

### Sync and timeline dates

| Worker cron in UTC | Job |
| --- | --- |
| `30 */2 * * *` | Scan the Drive tree every two hours, on even hours in India Standard Time. |
| `2-59/5 * * * *` | Check up to eight pending embedded capture dates every five minutes, starting at minute 2. |

The sync groups up to 20 parent folders per Drive query, compares 500 records at a time and skips unchanged writes. It retains file IDs for deletion checks. An incomplete scan can add or update records. Only a complete listing marks missing items as deleted. A later scan restores returning files. File and folder metadata can be reused for up to five minutes in a Worker instance.

The timeline groups items by India Standard Time. It prefers an embedded capture date when available, then Drive capture metadata, recognized camera or WhatsApp filenames, modification time and Drive creation time. Date-only WhatsApp files follow timed items on the same day. Unknown dates appear last. Background checks can move items to earlier dates without changing the originals.

Check the remaining date queue in D1 with this read-only query.

```sql
SELECT count(*) AS pending_dates
FROM media_metadata
WHERE deleted_at IS NULL AND needs_embedded_date = 1;
```

### Administrator tools

- **Manage access** lists viewers and requests. Approve or deny requests, grant or revoke viewer access and review catalog counts. **Refetch from Drive** starts another sync. **Delete deleted metadata** permanently removes database records already marked deleted and leaves Drive files alone.
- **Website activity** shows individual visits and visible time. The client sends a heartbeat every 10 seconds and refreshes the visible activity panel every five seconds. A session without an end time appears online if its last pulse was within 25 seconds.
- Upload notices appear in the gallery for administrators. Gmail is used for access requests. A missing email does not establish that a request failed.

### Playback and access checks

The Worker verifies Google identity tokens, checks the administrator list or approved viewers, and issues signed HttpOnly session cookies lasting up to seven days. Media requests recheck authorization and gallery membership. A revoked account loses access on the next authenticated check. Logs, visit records and database exports can include email addresses, filenames and activity history.

Online playback streams originals with byte-range support. If a photo cannot be displayed, the viewer tries a larger Drive preview and then a thumbnail. For unsupported MOV or MP4 playback, the online viewer tries a self-hosted browser decoder. Offline videos depend on native device support. Viewing, rotating and saving locally do not create Drive files.

### Troubleshooting

| Symptom | What to check |
| --- | --- |
| Empty or stale timeline | Run **Menu → Refresh**. Check the root folder ID, service-account sharing, active migrations and Worker logs. A failed refresh can leave the saved catalog visible. |
| Google rejects the redirect | Match the exact scheme, hostname, port and `/auth/callback` path to the OAuth web client. |
| Upload succeeds but media is missing | Check that the destination is under the scanned root and readable by the service account, then refresh. |
| Request email never arrives | Check **Manage access** first, then the Gmail sender credentials and Worker logs. |
| No **Offline** button | Launch the installed app from its icon. Check that the device allows site storage. |
| Offline video will not play | Reconnect to try the browser decoder or download the original for a compatible player. |

## Project map

| Path | Responsibility |
| --- | --- |
| [wrangler.example.jsonc](wrangler.example.jsonc) | Template for asset and database bindings, logging and schedules |
| [src/worker.js](src/worker.js) | OAuth, sessions, access requests, Drive integration, uploads, media streaming, analytics and schedules |
| [src/google-auth.js](src/google-auth.js) | Gmail identity and ID token checks |
| [src/gallery-pages.js](src/gallery-pages.js) | D1 cursor pagination, filters and totals |
| [src/media-dates.js](src/media-dates.js) and [public/timeline-dates.js](public/timeline-dates.js) | Metadata extraction, filename dates, sorting and IST display |
| [public/app.js](public/app.js) and [public/styles.css](public/styles.css) | Sign-in, gallery, viewer, uploads and admin UI |
| [public/upload-validation.js](public/upload-validation.js) | Shared file type and size checks |
| [public/install.js](public/install.js), [manifest](public/manifest.webmanifest) and [service worker](public/sw.js) | Installation, icons and public shell caching |
| [public/thumbnails.js](public/thumbnails.js) and [public/offline.js](public/offline.js) | Device storage, visibility timers and cross-window changes |
| [public/play-movie.js](public/play-movie.js) and [prepare-player.js](prepare-player.js) | Online video fallback and generated player assets |
| [test-support/](test-support/) | Local D1 adapter, migration helpers and browser smoke test |
