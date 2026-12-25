# Little Moments

Little Moments is a private photo and video gallery backed by Google Drive. Approved viewers sign in with Google and browse a shared timeline. Each account has its own favorites and email preferences.

## Using the gallery

| To do this | How |
| --- | --- |
| Find a photo or video | In **Memory lane**, filter by media type, month or year. The timeline groups items by month and day in India Standard Time. |
| Revisit memories | Use the story-style cards for **On this day**, 1–12 months ago or 1–10 years ago. Matching items can play as an automatic slideshow. |
| View or save a file | Open a thumbnail to view, rotate or download the item. Use the arrows to move between items. Rotation only affects the viewer. |
| Save a favorite | Select **Favorite** in the viewer. Choose **Favorites** on the timeline to see your private list. Select **Favorited** to remove an item from that list. |
| Upload media | Choose **Upload** and select photos or videos. Photos may be up to 10 MB and videos up to 500 MB each. SVG and empty files are rejected. |
| Change email settings | Open **Menu** and toggle **Email me about new photos and videos**. Alerts default to on. A saved choice stays in effect across sign-ins. |
| Check the current account | Open **Menu** to see your email and Google display name when available. Older sessions may require signing in again to show the name. |
| Find help | Open **Menu → About Little Moments** for a quick guide. |

The same controls appear on phones, laptops and TVs. Grid columns, spacing and text size adapt to the available screen width. Keyboard users can press Escape to close the menu or viewer.

### Access and administration

Sign-in requires a verified Gmail account that is either listed as an administrator or approved as a viewer. A person without access can request approval. An approved viewer can also request access for someone else.

Administrators use **Menu → Manage access** to review requests, add or revoke viewers, refetch Drive metadata and purge metadata for deleted items. Purging metadata does not delete files from Drive.

## How it works

- **Cloudflare Workers** serves the website and handles Google sign-in, access checks, streaming, uploads and scheduled synchronization.
- **Google Drive** stores the original media. A service account reads the gallery folder. A separate owner-authorized OAuth token allows uploads.
- **Cloudflare D1** stores access records, media metadata, favorites, preferences, pending alerts, upload sessions and administrator upload notices. Media files are streamed through the Worker.
- **Gmail** sends access requests to administrators and new-media alerts to eligible accounts.

### Sync and notifications

The Worker checks Drive and processes email alerts at every even hour in India Standard Time (00:00, 02:00, 04:00 through 22:00). The UTC cron expression is `30 */2 * * *`. Open tabs refresh the cached gallery one minute after each scheduled start. **Refresh** requests an immediate sync without shifting the schedule. Unchanged metadata is skipped. Removed files are marked as deleted and hidden from the timeline.

Capture dates use embedded photo or video metadata when available, then supported WhatsApp filename dates, then Drive timestamps.

Newly discovered files queue one pending email per eligible account. Multiple files can be grouped into a single message. Scheduled runs process up to 20 recipients at a time, so delivery can take more than one cycle. Turning alerts off cancels pending new-media email for that account. Access-request emails are handled separately.

Newly approved accounts receive an automatic welcome email with sign-in and feature guidance. The sender and recipient identities remain private configuration values. Welcome email delivery only occurs when the account is granted new access.

Admins see one notice per uploader below the gallery header when the gallery loads or refreshes. Successful uploads accumulate across batches until each admin selects **Dismiss**. A later upload starts a new count. Admin upload summaries are no longer emailed. Personal new-media alerts are independent.

### Uploads

The website checks the combined size before starting a batch. Files transfer sequentially in 4 MB chunks. If a transfer fails, **Retry** in the same upload window skips completed files and restarts the interrupted file.

The upload folder defaults to the gallery folder. If you configure a separate destination, make sure the gallery scan includes it and the service account can read it. Otherwise, uploads may succeed without appearing in the timeline.

## Set up a development environment

Use a current Node.js LTS release with built-in SQLite support, npm, a Cloudflare account with Workers and D1, and a Google Cloud project. The examples use PowerShell. All configuration values below are placeholders.

### 1. Install dependencies

```powershell
npm.cmd ci
```

### 2. Configure Google services

1. Enable the Google Drive API and Gmail API.
2. Create a service account. Give it Viewer access to the private gallery folder.
3. Create a web OAuth client. Register the exact callback URLs for the environments you use, such as `http://localhost:8787/auth/callback` and `https://gallery.example.com/auth/callback`.
4. The sign-in flow requests `openid email profile`. The display name is optional. Access checks use the verified email.
5. Obtain an owner-authorized refresh token with permission to create files in the destination folder. Use the narrowest Drive scope that supports your folder setup.
6. Obtain a refresh token for the sending account with the `https://www.googleapis.com/auth/gmail.send` scope. Use the same OAuth client configured for the Worker.

If using Google OAuth Playground to obtain tokens, configure it with your own OAuth client and register its redirect URI for that setup.

### 3. Configure D1

```powershell
npx.cmd wrangler login
npx.cmd wrangler d1 create YOUR_DATABASE_NAME
```

In `wrangler.jsonc`, set your Worker name, database name and returned database ID. Keep the D1 binding named `DB`. The active migration directory is `migrations/`.

| Database state | Migration path |
| --- | --- |
| Empty | Start with `0013_gallery_baseline.sql` and apply subsequent migrations in order. |
| Already migrated through 0012 | Apply the active migrations normally. The baseline skips existing objects and preserves historical data. |
| Partially migrated through 0001–0011 | Back up the database. In a temporary copy of the Wrangler config at the project root, set `migrations_dir` to `archive/migrations-0001-0012`. Use that config with Wrangler’s `--config` option to list and apply only the outstanding historical migrations through 0012. Return to the regular config before applying the baseline. |

The archive preserves the original SQL for upgrades. Fresh installations omit retired features such as albums, comments and activity history. Existing databases retain those tables. The baseline does not drop data or fill missing columns in partially upgraded tables.

Apply **all** active migrations in filename order. Migration `0015_upload_notices.sql` replaces the historical email summary trigger with website notices and carries over queued upload counts. The two-hour schedule still controls Drive sync and personal email updates.

Apply the active migrations locally.

```powershell
npx.cmd wrangler d1 migrations apply YOUR_DATABASE_NAME --local
```

### 4. Add local settings

Create `.dev.vars` in the project root. Replace each placeholder locally. Keep credentials out of documentation, screenshots and version control.

| Setting | Value |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Web OAuth client credentials |
| `ADMIN_EMAILS` | Comma-separated administrator Gmail addresses |
| `SESSION_SECRET` | A long, randomly generated signing secret |
| `SERVICE_ACCOUNT_JSON` | Complete service-account JSON on one line, enclosed in single quotes |
| `DRIVE_FOLDER_ID` | Gallery root folder ID |
| `UPLOAD_FOLDER_ID` | Optional destination folder ID |
| `UPLOAD_REFRESH_TOKEN` | Drive refresh token for the upload owner |
| `GMAIL_SENDER_EMAIL` | Authorized sending account |
| `GMAIL_REFRESH_TOKEN` | Gmail refresh token for the sender |

For Google Workspace deployments configured for domain-wide delegation, the Worker also supports `GMAIL_SERVICE_ACCOUNT_JSON` and `GMAIL_DELEGATED_USER` as an alternative Gmail configuration.

Generate a session secret locally with the following command. Treat the output as a credential.

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

### 5. Run and test

```powershell
npm.cmd run dev
```

Open the local URL shown by Wrangler. The host and port must match the registered OAuth callback. Local development can still access real Google services, so use a dedicated test folder and accounts.

Run these checks in a separate terminal.

```powershell
npm.cmd test
npm.cmd audit
```

The suite covers authentication, access controls, favorites privacy, media dates, batch validation and notification preferences. Email tests simulate delivery. Check real sign-in, uploads, email delivery and device layouts separately in a test environment.

## Deploy to Cloudflare

1. Verify the Worker and D1 targets in `wrangler.jsonc`. Check the production callback URL and the gallery link in `deliverMediaAlerts` in `src/worker.js` before deploying under a different domain.
2. Store each required setting as a Worker secret. Run `npx.cmd wrangler secret put SETTING_NAME` for each setting and enter its value at the prompt. Local `.dev.vars` values are not automatically deployed.
3. Review pending migrations, apply them to the intended database and deploy.

```powershell
npx.cmd wrangler d1 migrations list YOUR_DATABASE_NAME --remote
npx.cmd wrangler d1 migrations apply YOUR_DATABASE_NAME --remote
npm.cmd run deploy
```

After deployment, verify sign-in, gallery loading and the scheduled sync. Test email preferences with a controlled account before adding viewers.

## Privacy and maintenance

- Keep the Drive folder private and limit administrative access. Enable multifactor authentication for infrastructure accounts.
- Keep OAuth tokens, session secrets, service-account keys and local environment files out of Git. Rotate exposed credentials.
- Sessions use signed, HttpOnly cookies. Gallery access is checked against the current administrator and viewer lists.
- Treat database exports and logs as private. They may contain account identifiers, filenames and historical activity records. The Worker configuration enables persistent invocation logs and disables traces.
- Review dependency advisories and run tests before releasing changes.
