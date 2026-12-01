# PixGram

Full-stack Instagram-style mobile social PWA powered by **Node.js** and **SQLite** (`node:sqlite`), with zero external npm dependencies and cloud-ready deployment configs.

## Features
- **24h Stories & Profile Highlights**: Stories ring tray, fullscreen segmented progress-bar Story Viewer, Story Replies to DM, Viewers list, and persistent Profile Highlights.
- **Multi-Photo Carousels, Posts & Reels**: Upload up to 10 photos/videos per Carousel post, edit captions/locations, bake photo filters, double-tap to like, save collections, and watch vertical Reels with progress scrubbing.
- **DM Chat, 24h Notes & Reactions**: 1-on-1 Direct Messages with photo/video attachments, shared posts, Story reply cards, double-tap ❤️ message reactions, and 24h Inbox Notes.
- **Search, Explore & Notifications**: Instant search for accounts and posts, 3-column Explore grid, and activity notifications.
- **Public Cloud Deployment Ready**: Includes `GET /api/health`, `render.yaml`, `Dockerfile`, `.env.example`, and `COOKIE_SECURE=auto` proxy support.

## Demo Accounts
All pre-seeded creators share the password `vibegram123`:
- `@aarav_clicks`
- `@priya_vibes`
- `@rohan_travels`
- `@neha_artstudio`
- `@dev_codes`

## Run Locally
```bash
pnpm start
```
Then open `http://localhost:3000` in Chrome.

## Run Tests
```bash
pnpm test
```

## Deploy Publicly (Render / Docker / Railway)
- **Render**: Push this repo to GitHub and deploy with [render.yaml](render.yaml) (uses persistent `/var/data/pixgram` disk for SQLite & uploads).
- **Docker**: `docker build -t pixgram . && docker run -p 3000:3000 -v pixgram_data:/app/data -v pixgram_uploads:/app/uploads pixgram`
