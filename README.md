# Personal Drive Gallery

A private photo and video gallery that streams media from Google Drive. Access is limited to verified accounts approved by an administrator.

## Features

- Displays photos and videos in chronological order in India Standard Time.
- Groups media by month and day.
- Filters media with All, Photos, or Video controls.
- Filters media by month or year.
- Shows file size and date details.
- Opens photos and videos in a full-screen viewer.
- Opens videos in a centered, aspect-aware hover preview with native playback controls.
- Provides a preview button at the bottom-left of video thumbnails.
- Supports playback, seeking, volume, download, 90-degree rotation, and resolution controls.
- Uses a Close icon on opened media and closes the viewer when tapping outside media controls.
- Resolves photo EXIF dates, video metadata, WhatsApp filenames, and Drive dates.
- Stores media metadata in Cloudflare D1.
- Automatically synchronizes Drive media metadata every 5 hours.
- Marks removed Drive files as deleted while retaining media identity.
- Provides administrator controls for viewer access, Drive refetching, and deleted metadata cleanup.

## Technology

- Cloudflare Workers
- Cloudflare D1
- Cloudflare Workers Assets
- Google Drive API
- Google OAuth
- Node.js and Wrangler

## Requirements

- Node.js LTS
- A Cloudflare account with Workers and D1
- A Google Cloud project with the Google Drive API enabled
- A Google OAuth web application
- A Drive service account with Viewer access to the gallery folder

## Getting started

### 1. Install dependencies

```powershell
npm.cmd install
```

### 2. Configure Google services

1. Create a Google Cloud project and enable the Google Drive API.
2. Create a service account and share the gallery folder with the service-account email as Viewer.
3. Create an OAuth web application.
4. Add local and production callback URLs to the OAuth client:
   - Local: `http://localhost:8787/auth/callback`
   - Production: `https://YOUR-WORKER-DOMAIN/auth/callback`

### 3. Configure Cloudflare D1

```powershell
npx.cmd wrangler login
npx.cmd wrangler d1 create YOUR_DATABASE_NAME
npx.cmd wrangler d1 migrations apply YOUR_DATABASE_NAME --local
npx.cmd wrangler d1 migrations apply YOUR_DATABASE_NAME --remote
```

Set the correct database ID and migration directory in `wrangler.jsonc`.

### 4. Configure local credentials

Create `.dev.vars` in the project root:

```dotenv
GOOGLE_CLIENT_ID="your-oauth-client-id"
GOOGLE_CLIENT_SECRET="your-oauth-client-secret"
ADMIN_EMAILS="administrator@example.com"
SESSION_SECRET="a-long-random-secret"
DRIVE_FOLDER_ID="your-drive-gallery-folder-id"
SERVICE_ACCOUNT_JSON='{"type":"service_account","project_id":"...","private_key":"...","client_email":"...","token_uri":"https://oauth2.googleapis.com/token"}'
```

Keep `.dev.vars` private. It is ignored by Git.

Generate a session secret with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

### 5. Start the local server

```powershell
npm.cmd run dev
```

Open `http://localhost:8787` or the Wrangler URL shown in the terminal.

Google OAuth redirects should use:

- Local: `http://localhost:8787/auth/callback`
- Production: `https://YOUR-WORKER-DOMAIN/auth/callback`

## Tests

Run the test suite with:

```powershell
npm.cmd test
```

## Deployment

Apply remote migrations:

```powershell
npx.cmd wrangler d1 migrations apply YOUR_DATABASE_NAME --remote
```

Configure the production secrets:

```powershell
npx.cmd wrangler secret put GOOGLE_CLIENT_ID
npx.cmd wrangler secret put GOOGLE_CLIENT_SECRET
npx.cmd wrangler secret put ADMIN_EMAILS
npx.cmd wrangler secret put SESSION_SECRET
npx.cmd wrangler secret put DRIVE_FOLDER_ID
npx.cmd wrangler secret put SERVICE_ACCOUNT_JSON
```

Deploy:

```powershell
npm.cmd run deploy
```

## Media synchronization

The Worker synchronizes Drive media into D1 every 5 hours. Syncs skip unchanged metadata. Any user can trigger a refresh, and administrators can also refetch Drive media from the Manage Access panel.

Deleted Drive files are marked with `deleted_at`; they are not shown in the gallery. An administrator can purge deleted metadata from the Manage Access panel.

Capture dates follow this priority:

1. Embedded EXIF/metadata dates.
2. WhatsApp `IMG-YYYYMMDD-WA` or `VID-YYYYMMDD-WA` filename dates.
3. Drive upload and modification dates.

## Observability

The Worker configuration enables persistent invocation logs with full sampling. Traces and issue detection remain disabled.

## Security

- Never commit `.dev.vars`, OAuth secrets, or service-account credentials.
- Keep the Drive gallery folder private.
- Share the folder only with the service account.
- Use MFA for the Cloudflare and Google Cloud accounts.
- Sessions use signed, HttpOnly cookies.
- Media, thumbnail, and gallery endpoints require authentication.
- Verify OAuth callback domains before deployment.
- Only upload trusted image and video files; SVG media is rejected.
- The gallery administrator is responsible for Drive file content and folder permissions.
