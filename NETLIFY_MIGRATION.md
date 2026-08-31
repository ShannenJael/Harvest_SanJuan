# Netlify Migration

This project now builds into `dist` for Netlify and serves dynamic behavior through Netlify Functions in `netlify/functions`.

## Required Netlify Environment Variables

Set these in Netlify project settings for the Functions scope:

- `MEDIA_USERS_JSON`: JSON object of media-library users, for example `{"admin@example.com":"password"}`
- `MISSIONS_USERS_JSON`: JSON object of missions-admin users
- `VISITATION_USERS_JSON`: JSON object of visitation-volunteer admin users
- `MEDIA_SESSION_SECRET`: long random string
- `MISSIONS_SESSION_SECRET`: long random string
- `VISITATION_SESSION_SECRET`: long random string
- `YOUTUBE_API_KEY`: YouTube Data API key for the watch page. The legacy PHP files in `php/` read the same variable from the environment; no API key is stored in the repository.
- `CONTACT_WEBHOOK_URL`: optional webhook for contact/prayer/heaven form notifications
- `VOLUNTEER_WEBHOOK_URL`: optional webhook for New Movers volunteer notifications

For the migration script only, set these locally:

- `NETLIFY_SITE_ID`
- `NETLIFY_AUTH_TOKEN`

## Build

```bash
npm ci
npm run build
npx netlify build --offline
```

## Seed Bluehost Media/Data Into Netlify Blobs

The Bluehost media snapshot should live at `data/media-library`. It is ignored by Git.

```bash
npm run seed:blobs
```

This seeds:

- media files into the `hbc-media-library` Blob store
- visitation cards into the `hbc-visitation` Blob store
- missionary letter data into the `hbc-missions` Blob store
- New Movers volunteer data into the `hbc-visitation-volunteers` Blob store if present

## Local Netlify Dev

```bash
npm run dev
```

The local server runs at `http://localhost:8888`.

## Docker

```bash
docker build -t hbcsanjuan-netlify .
docker run --rm -p 8888:8888 --env-file .env hbcsanjuan-netlify
```
