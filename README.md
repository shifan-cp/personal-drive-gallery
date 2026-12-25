# Little Moments

Little Moments is a private family photo and video gallery backed by Google Drive. Approved Gmail accounts can browse, favorite, rotate and download media. Authorization requests are emailed to configured administrators.

## Features

- Google OAuth sign-in with administrator and viewer allowlists
- Media timeline filtered by photos, videos, favorites, month or year
- Native video and image playback; previews are unavailable on touch devices
- Per-account favorites
- Google Drive uploads in sequential 4 MB chunks, with batch retry support
- Administrator review and approval of access requests
- Upload notices for administrators
- Security-reviewed media proxying and service-worker behavior

## Architecture

- **Cloudflare Worker:** Authentication, authorization, media proxy, uploads and D1 access
- **Cloudflare D1:** Approved accounts, access requests, favorites, media metadata and upload sessions
- **Google Drive:** Original media storage
- **Gmail API:** Authorization-request email delivery only

## Security model

- Google ID tokens are verified for audience and Gmail identity.
- Sessions use signed, HttpOnly cookies.
- Gallery and media routes recheck the current administrator and viewer lists.
- Media endpoints enforce range handling and validate media MIME types.
- Service-worker caches only static application assets. Media and thumbnail responses always pass through the authenticated Worker and are never cached by CacheStorage.
- Upload paths validate media types, destination folders and resumable upload state.
- Download filenames use encoded `Content-Disposition` values.
- Database queries use parameterized D1 statements.
- Secrets are read from Worker environment bindings and must not be committed.

Review logs and database exports as sensitive because they may contain account identifiers, filenames and activity data.

## Development

Requirements:

- Node.js LTS
- npm
- Cloudflare Wrangler
- Google Cloud OAuth client
- Google Drive service account
- Gmail sender credentials for authorization-request emails
- Cloudflare D1 database

Install dependencies:

```powershell
npm.cmd ci
```

Create `.dev.vars` from private values:

```text
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
ADMIN_EMAILS=
SESSION_SECRET=
SERVICE_ACCOUNT_JSON=
DRIVE_FOLDER_ID=
UPLOAD_FOLDER_ID=
UPLOAD_REFRESH_TOKEN=
GMAIL_SENDER_EMAIL=
GMAIL_REFRESH_TOKEN=
```

Generate a session secret:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

For a Gmail service-account setup, configure:

```text
GMAIL_SERVICE_ACCOUNT_JSON=
GMAIL_DELEGATED_USER=
```

Run locally:

```powershell
npm.cmd run dev
```

Run tests:

```powershell
npm.cmd test
npm.cmd audit
```

Apply D1 migrations:

```powershell
npx.cmd wrangler d1 migrations list YOUR_DATABASE_NAME --remote
npx.cmd wrangler d1 migrations apply YOUR_DATABASE_NAME --remote
```

## Deployment

Deploy only after reviewing secrets, migrations and tests:

```powershell
npm.cmd run deploy
```

Store credentials with:

```powershell
npx.cmd wrangler secret put SETTING_NAME
```

Never commit `.dev.vars`, OAuth credentials, service-account keys or refresh tokens.

## Media behavior

Media metadata uses embedded photo/video dates where available, supported WhatsApp filename dates and Drive timestamps as fallbacks. Original media is streamed through the Worker with byte-range support for smooth seeking and browser video buffering. Video previews and nearby lightbox media are preloaded for smoother playback. Upload batches are limited to 1 GB and 4 MB chunk transfers.

## Operations

- The scheduled Worker synchronizes Drive metadata every two hours.
- Refresh performs an immediate cached metadata sync.
- Deleted media is marked deleted and hidden.
- Access revocation takes effect on the next authenticated request.
- Signed-out and revoked users must not receive cached media responses.
- Authorization-request email delivery is separate from normal gallery browsing.

## Security review

The project should be reviewed with `npm audit` and application-level tests before each release. Cache-sensitive media routes must remain uncached. Browser, proxy and edge changes affecting `/api/media/*` or `/api/thumbnail/*` require re-review.
