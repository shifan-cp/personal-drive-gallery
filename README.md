<img src="public/icon-192.png" width="72" height="72" alt="Little Moments app icon" />

# Little Moments

**A private baby album on your own Google Drive, shared with the people you choose.**

Grandma caught the first giggle on video. You took the birthday photos. Little Moments brings them together in one timeline so the people closest to your baby can watch them grow, even from far away.

![Little Moments desktop album with a first birthday video, a cuddle with Grandma and everyday family photos](docs/screenshots/timeline.png)

[Join a family album](#join-a-family-album) · [Start your own](#start-your-own-album) · [Explore the app](#screenshots) · [Upload photos and videos](#browse-and-share) · [Hosting guide](#local-setup)

## Join a family album

1. Ask the parent or album host for their private gallery link. Each family runs its own gallery.
2. Open the link and choose **Continue with Google**. Use the Gmail address you shared with the host. If prompted, select **Request access** and sign in again after approval.
3. Open a photo, swipe through the day or tap the heart to keep a personal favorite. Choose **Upload** to add your own photos and videos when uploads are enabled.

[Install the app](#install-the-app) to keep the album on your home screen. You can [save a few favorites offline](#offline-files-and-device-storage) to show grandparents on a visit without Wi-Fi.

## Start your own album

1. **Choose a dedicated Google Drive folder.** Put only the photos and videos you want everyone in the album to see there. Little Moments includes nested folders, so you can organize them by month or milestone.
2. **Set up your family's gallery.** Follow the [setup guide](#local-setup) and [deployment steps](#deployment). The originals stay in Google Drive. A Cloudflare Worker serves the gallery, and D1 stores the album index and access records.
3. **Share the gallery link privately.** Approve each person's Gmail account in **Menu → Manage access**. Relatives can also request access for someone else, and you decide who joins.

> **Before sharing baby photos**
>
> Everyone you approve can see the shared album and download originals. Favorites are personal, but marking a photo as a favorite doesn't hide it from others. Removing access can't take back downloads or erase copies on a disconnected device. Agree with family members before reposting or forwarding photos.

## Screenshots

The timeline groups photos and videos by date. Jump to a birthday month, filter for videos or open **Favorites** to revisit the moments you saved.

| Browse on your phone | See a photo up close | Add a family memory |
| :---: | :---: | :---: |
| [![Dark mobile timeline of baby photos and a birthday video](docs/screenshots/mobile.png)](docs/screenshots/mobile.png) | [![Grandma holding the baby in the viewer with download and offline controls](docs/screenshots/viewer.png)](docs/screenshots/viewer.png) | [![Upload panel with First steps.jpg selected](docs/screenshots/upload.png)](docs/screenshots/upload.png) |

<details>
<summary>See page navigation and display settings</summary>

| Jump to a page | Browse older memories | Adjust appearance |
| :---: | :---: | :---: |
| [![Page picker with a Go to page field](docs/screenshots/pages.png)](docs/screenshots/pages.png) | [![Page numbers and Back to top below the photos](docs/screenshots/navigation.png)](docs/screenshots/navigation.png) | [![Account menu with appearance and performance settings](docs/screenshots/preferences.png)](docs/screenshots/preferences.png) |

</details>

*These screenshots show the app running locally with a fictional family, AI-generated photos and sample album data. No private album photos were used.*

## Use the gallery

### Sign in and request access

Choose **Continue with Google** and select a verified `@gmail.com` account. If the account needs approval, select **Request access**. The confirmation survives a refresh. **Choose a Google account** opens the account picker, and **Back to sign in** returns to the welcome page. After approval, sign in again with the approved address.

<details>
<summary>View the welcome screen</summary>

![Welcome screen with Continue with Google, Install app and Appearance controls](docs/screenshots/welcome.png)

</details>

Select your initial in the upper-right corner to open **Menu**. Approved viewers can also use **Menu → Request access for someone**. Administrators review requests in **Menu → Manage access**. The request is stored in D1 even if the email notification fails.

### Appearance and performance

Choose **Appearance** on the welcome screen or in the account menu. **System** follows the device, including changes while the app is open. **Light** and **Dark** stay selected on this device when browser storage is available. The offline gallery includes both preferences under **Display settings**.

The account menu shows the active **Auto** performance level. Data Saver, a slow reported network, up to four CPU threads or up to 4 GB of reported device memory select **Lite**. Devices reporting eight or more threads or at least 8 GB of memory can use **Full**. Other devices use **Balanced**. Choose Lite or Full manually if Auto does not suit your phone. Changing the level returns to the first page.

| Level | Items per page | Concurrent grid requests | Load ahead |
| --- | ---: | ---: | ---: |
| Lite | 48 | 2 | 60 px |
| Balanced | 96 | 4 | 180 px |
| Full | 160 | 6 | 320 px |

Lite opens large photos with a smaller Drive preview when available. **Load original** opens the source file. Downloads and explicit offline saves keep the original quality in every mode. Lite and touch devices skip hover video players. Saved files use a local index and small posters. The app reads individual originals when opened. Older saves are indexed one at a time on the first visit to Saved offline.

### Browse and share

| Action | How it works |
| --- | --- |
| Find media | Choose **All**, **Photos**, **Videos** or **Favorites**. The tabs stay at the bottom on phones. Use **All dates** to select a year or month across the whole collection. |
| Show file details | Select the list icon beside the date picker for filenames, sizes and times. The app remembers this setting on your device. |
| Collapse dates | Select a month or day heading. Its count covers the current page. Collapsed groups stay closed while browsing in the same session. |
| Change pages | Use **Newer** and **Older** at the top or the arrows and page numbers at the bottom. To jump farther, select the page count, enter a number in **Go to page** and select **Go**. |
| View media | Open a card. Use the arrows or keyboard to move between items and across pages. Swipe horizontally on photos. Videos keep their playback controls. |
| Return to the grid | Use **Back**, **Escape** or the close button. **Forward** can reopen the last item while it remains on the current page. |
| Keep a favorite | Select **Favorite** in the viewer. Favorites belong to the signed-in account. |
| Rotate or download | Rotation changes the current view. **Download** retrieves the original file. |
| Upload | Select **Upload** (the up arrow on small phones) to choose photos and videos or drag files into the dialog. Review the selection and total size, then press **Upload**. SVG is excluded. The batch limit is 1 GiB, shown as 1 GB in the app. |

**Keep browsing while you upload.** Choose **Minimize** to keep a progress button on screen. Tap **Restore** to return to the upload. Keep the app open until it finishes. Your phone may suspend uploads if you switch apps or lock the screen.

Choose **Pause** to stop and **Resume** to continue. If the connection drops, reconnect and choose **Retry**. Keep the selection open or minimized. Closing a paused upload or reloading the app loses its local progress. The app checks what Drive received, skips completed files and requests an album refresh when the batch finishes.

### Install the app

Choose **Install App** on the sign-in page or in **Menu**. The app opens the browser’s installation prompt when available. Otherwise it shows instructions for the current browser. Firefox on Android uses its own menu. On iPhone or iPad, use **Share → Add to Home Screen**.

A shortcut that opens a regular browser tab may lack offline controls. Little Moments shows those controls when launched in standalone or minimal UI mode, or when the device reports an installed iOS app.

## Offline files and device storage

**Use offline saves only on trusted devices.** Anyone who can open the installed app while disconnected can view saved files. The app does not encrypt local copies. Removing online access cannot erase a disconnected device or copies already downloaded outside the app.

1. Open the installed app while connected. Tap the **cloud with a down arrow** at the top left of a photo or video thumbnail, or open the item and select **Offline**. Use **Download** in the viewer to save a regular file outside the app.
2. Wait for the cloud to turn green and show a check mark before closing the app or disconnecting. You can browse other items while the save finishes.
3. Select the cloud beside **Upload** or open **Menu → Saved offline** to review saved items. Starting the app without a connection shows only this collection.
4. Tap the checked cloud or choose **Remove offline** in the viewer to delete a local copy. Saves and removals update other open windows sharing the same browser storage. Removing the item being viewed closes it. Other items can stay open. The Drive original stays in place.

When the connection returns, the app checks the account. If access is still valid, the current viewer stays open until you close it. Sign-out, a confirmed unauthenticated session or a change of account clears saved files. A saved original is a snapshot. Remove it and save again to pick up changes.

| Storage | Contents and limits | Cleanup |
| --- | --- | --- |
| Service worker Cache Storage | Public app shell, scripts, styles, manifest and icons. Private API responses bypass this cache. | A new cache version replaces the previous shell. |
| Thumbnail IndexedDB | Website and PWA. A genuine grid preview qualifies after at least half the loaded thumbnail stays visible for three continuous seconds in the foreground. Up to 1,000 previews of 100,000 bytes each, about 100 MB of image data. | Oldest entries are evicted first. Use **Menu → Clear thumbnail cache** or sign out. |
| Offline IndexedDB | Explicitly saved originals and optional Drive previews. These use separate device storage outside the thumbnail limit. | **Remove offline**, sign-out or account change. |

A quick scroll, hidden tab or open viewer interrupts the thumbnail timer. The app checks the account, file and modification time online before reusing a stored thumbnail. Clearing thumbnails leaves offline saves intact. Clearing browser site data or storage eviction can remove both. Keep originals in Drive.

## Local setup

This section is for the person hosting the album. Family members only need the [gallery link and an approved Gmail account](#join-a-family-album).

[Testing](#testing) · [Deployment](#deployment) · [Operations](#operations) · [Troubleshooting](#troubleshooting) · [Project map](#project-map)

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

Open the local address printed by Wrangler. Sign in as an administrator and use **Menu → Refresh album** to populate the new catalog. Browsing reads D1, so a fresh database can legitimately show an empty gallery before its first sync.

The active [migrations/](migrations/) start with the `0013` baseline. Apply all pending migrations in order, including `0018_gallery_pages.sql` for paging and monthly totals and `0019_camera_dates.sql` for camera filename ordering and the pending-date index. Apply `0020_sync.sql` and `0021_refresh_progress.sql` before deploying the Worker. They add staging, coordination and resumable Drive scans in the existing D1 database. The [archived migrations](archive/migrations-0001-0012/) are historical fixtures for upgrade tests. Leave them outside the active migration directory.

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

For cross-browser checks, run the following commands after installing dependencies.

```powershell
node node_modules/playwright-core/cli.js install firefox webkit chromium
npm.cmd run test:compat
```

The compatibility suite uses desktop and touch layouts, simulates standalone mode and tests saved images with a local service worker. Firefox uses a narrow touch viewport. WebKit exercises Safari's rendering engine. Real phones are still needed to check home-screen installation, device codecs, and OS storage behavior. The gallery targets current browsers with JavaScript modules. Use HTTPS in production for installation and offline support.

For the extended browser checks, install Microsoft Edge. The project includes Playwright Core in its development dependencies.

```powershell
node test-support/offline-smoke.cjs
```

The [browser test](test-support/offline-smoke.cjs) starts a loopback server with synthetic media and simulated API responses. It checks a simulated 100,000-item album under 4× CPU throttling, a 500-item grid, cache clearing, touch and keyboard navigation, responsive layouts, Back and Forward, offline restart, reconnect during playback, cross-window removal and sign-out, and access-request confirmation after reload. It simulates installed mode in Edge. Real-device installation, Google consent and delivery of approval emails require separate checks.

## Deployment

1. Check the Worker name and D1 binding in your local `wrangler.jsonc`. Verify the target account with `npx.cmd wrangler whoami` and review pending remote migrations.
2. Configure production secrets with Wrangler. Repeat the secret command for each required setting. Keep `.dev.vars`, private keys, tokens and database exports out of source control.
3. Run the tests, apply pending migrations and deploy the Worker and public assets together.

Use `npm run deploy` in automated builds as well as locally. Supply the private `wrangler.jsonc` in the build environment before deployment. A static-only deployment can serve the sign-in screen while returning 404 for every API route. Do not publish the `public/` directory by itself.

The template lists the required login and Drive secrets under `secrets.required`. Include the upload and email credentials your deployment uses. For a new Worker, supply production values with `npm.cmd run deploy -- --secrets-file <private-file>` using a private file outside the repository. For an existing Worker, use `npx.cmd wrangler secret put SETTING_NAME` for intentional changes. Replacing `SESSION_SECRET` invalidates existing sessions.

```powershell
npx.cmd wrangler whoami
npx.cmd wrangler d1 migrations list DB --remote
npx.cmd wrangler d1 migrations apply DB --remote
npm.cmd run deploy
```

After deployment, verify the sign-in page, `/manifest.webmanifest`, icons and `/sw.js`. Confirm a signed-out media request returns HTTP 401. With an approved test account, check the timeline and playback. Open the installed app online before testing a disconnected restart. When changing the shell, review `SHELL_URLS` and `CACHE_NAME` in [public/sw.js](public/sw.js) and the asset versions in [public/index.html](public/index.html).

## Operations

### Review duplicate photos and videos

Open **Menu → Duplicate review** as an administrator. **Identical content** means the Drive checksums match, even for renamed files. **Possible duplicate** means two small Drive previews look similar. This can catch compressed messaging-app copies. Videos use a single preview frame and a duration check when available. Crops, edits, missing thumbnails and different video frames can lead to misses. Similar shots can be different moments.

Compare both originals before choosing which to keep. Resolution and size are clues. A larger file can be an upscale, and a video may have different audio. **Copy filename** helps you locate the copy on your phone. **Open in Drive** targets that specific file and requires its own Drive permissions. The gallery never deletes either file. If you remove one from Drive, the pair disappears after the next successful full sync. Use **Menu → Refresh album** to start one sooner, then reopen the list.

**Not a duplicate** hides that pair for all admins. **Undo last dismissal** is available during the review session. A rename keeps the decision, while replacement content is evaluated again.

Choose **Video review** to include clips with identical durations or those within 100 ms with the same capture day and similar aspect ratios. These timing leads may be unrelated. Use **Play video** on both sides to check the footage and audio before deciding.

Both video review filters compare clips dated no more than seven calendar days apart in India, including the same day. Choose **Videos within 7 days** for pairs whose durations differ by at most 100 ms. This view works before previews finish scanning and includes different filenames and resolutions.

Apply `0022_duplicates.sql` and `0023_video_review.sql` before deploying. The first complete sync backfills checksums. The scheduled scanner prioritizes up to five videos per batch and compares small JPEG previews in the Worker, storing only signatures and review data in D1. Unavailable previews retry after a day. Files lacking Drive checksums are excluded.

### Sync and timeline dates

| Worker cron in UTC | Job |
| --- | --- |
| `30 */2 * * *` | Start or continue a scan on even hours in India Standard Time. |
| `2-59/5 * * * *` | Continue an unfinished scan every five minutes, starting at minute 2. When idle, check up to two embedded capture dates. |
| `4-59/5 * * * *` | Process up to six pending duplicate previews every five minutes, starting at minute 4. |

### Refresh and Free plan usage

Each Worker invocation checks one Drive page with up to 160 entries across up to 20 parent folders. The new cursor and a packed list of the page's IDs are saved in D1. Changed files stay in staging. Publication and removal of missing files happen together after every page succeeds. If Drive reports an incomplete search, the album keeps its previous contents. Temporary timeouts leave the last complete page available for retry. The Worker checks for stale locks after 90 seconds and restarts abandoned scans after an hour without progress.

**Menu → Refresh album** runs consecutive steps while the app is open. **Finish now** continues a scheduled scan. A single browser action runs at most 100 steps. The background schedule continues if the tab closes. Uploads start a fresh listing so a file in a previously scanned directory can be picked up. When a refresh is busy, wait briefly and use **Retry**. Do not delete the lock or staging rows by hand.

An example with 1,619 files and no subfolders takes 11 full or partial Drive pages. In the background that can take about 50 minutes. A manual refresh can finish much sooner. The thumbnail queue limits simultaneous requests to six, or two when the browser reports Data Saver. Private previews are still verified online before reuse.

This uses the existing database, Worker and two schedules. Monitor CPU time and request counts in Workers Metrics alongside D1 rows read and written. Paid services are unnecessary for these changes. Usage varies with folder layout, account activity, uploads and other projects sharing the account.

The timeline groups items by India Standard Time. It prefers an embedded capture date when available, then Drive capture metadata, recognized camera or WhatsApp filenames, modification time and Drive creation time. Date-only WhatsApp files follow timed items on the same day. Unknown dates appear last. Background checks can move items to earlier dates without changing the originals.

Check the remaining date queue in D1 with this read-only query.

```sql
SELECT count(*) AS pending_dates
FROM media_metadata
WHERE deleted_at IS NULL AND needs_embedded_date = 1;
```

### Administrator tools

- **Manage access** lists viewers and requests. Approve or deny requests, grant or revoke viewer access and review catalog counts. **Refetch from Drive** starts or resumes a sync. **Delete deleted metadata** permanently removes database records already marked deleted and leaves Drive files alone.
- **Website activity** shows individual visits and visible time. The client sends a heartbeat every 30 seconds while visible. The latest activity page refreshes every 15 seconds while visible. Older pages stay still. A session without an end time appears online if its last pulse was within 75 seconds.
- Upload notices appear in the gallery for administrators. Gmail is used for access requests. A missing email does not establish that a request failed.

### Playback and access checks

The Worker verifies Google identity tokens, checks the administrator list or approved viewers, and issues signed HttpOnly session cookies lasting up to seven days. Media requests recheck authorization and gallery membership. A revoked account loses access on the next authenticated check. Logs, visit records and database exports can include email addresses, filenames and activity history.

Online playback streams originals with byte-range support. If a photo cannot be displayed, the viewer tries a larger Drive preview and then a thumbnail. For unsupported MOV or MP4 playback, the online viewer tries a self-hosted browser decoder. Offline videos depend on native device support. Viewing, rotating and saving locally do not create Drive files.

### Troubleshooting

| Symptom | What to check |
| --- | --- |
| Empty or stale timeline | Run **Menu → Refresh album**. Check the root folder ID, service-account sharing, active migrations and Worker logs. A failed refresh can leave the saved catalog visible. |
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
