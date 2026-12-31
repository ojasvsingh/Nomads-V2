# Nomads

A full-stack travel scrapbook app where users log memories from trips, track countries visited on an interactive world map, and get AI-generated trip plans personalized to where they've already been.

---

## Features

**Travel Map** — Click any country on an SVG world map to mark it visited, view linked memories, or jump straight to creating a new one. A live counter tracks how many of the world's 195 countries you've explored.

**Memories** — Create, edit, and delete richly detailed travel entries with a title, description, visit date, country, and uploaded photos. Memories are linked to both a user account and a specific country code so they surface correctly on the map.

**AI Trip Planner (Explore)** — Chat with Claude to plan a trip: describe what you have in mind, then refine it over several messages. Replies are markdown-formatted, take into account where you've already been, and every chat is saved so you can pick it up again or delete it.

**Dashboard** — Personal home screen showing total memories logged, countries visited, and your most recent trip, with quick-action links to every section of the app.

**Authentication** — JWT-based auth with bcrypt password hashing. Tokens are stored client-side via Zustand and sent as Bearer headers on all protected routes.

---

## Tech Stack

### Frontend

| Tool                          | Purpose                          |
| ----------------------------- | -------------------------------- |
| React 18                      | UI framework                     |
| Vite                          | Build tool and dev server        |
| React Router v6               | Client-side routing              |
| Zustand                       | Lightweight global auth state    |
| react-simple-maps             | Interactive SVG world map        |
| Axios                         | HTTP client                      |
| react-markdown + remark-gfm   | Render AI-generated markdown     |

### Backend

| Tool              | Purpose                   |
| ----------------- | ------------------------- |
| Node.js + Express | REST API server           |
| Prisma ORM        | Type-safe database access |
| PostgreSQL        | Relational database       |
| JSON Web Tokens   | Stateless auth            |
| bcryptjs          | Password hashing          |
| AWS S3            | Private photo storage; browsers upload straight to S3 with short-lived permissions |
| OpenStreetMap Nominatim | Place names and place search |

### AI

| Tool                         | Purpose                    |
| ---------------------------- | -------------------------- |
| Anthropic Claude SDK         | AI-powered trip planning   |

---

## Project Structure

```text
Nomads-V2/
├── client/               # React + Vite frontend
│   └── src/
│       ├── api/          # Axios API modules (auth, memories, map, explore)
│       ├── components/   # Navbar, MemoryCard, MemoryForm, ProtectedRoute
│       ├── pages/        # Dashboard, Map, Memories, Explore, Auth pages
│       ├── store/        # Zustand auth store
│       └── utils/        # Country code helpers
└── server/               # Express backend
    └── src/
        ├── controllers/  # Request handlers (auth, memory, map, explore)
        ├── middleware/    # JWT auth middleware
        └── routes/       # Route definitions
```

---

## Database Schema

Four Prisma models backed by PostgreSQL:

- **User** — account credentials, display name, bio, avatar, privacy flag
- **Memory** — travel entry with title, description, country (ISO A3 code), visit date, and photo array
- **VisitedCountry** — join table tracking which countries a user has marked visited
- **ExploreConversation** / **ExploreMessage** — Explore chats per user; each message stores its Anthropic content blocks
- **ExploreSession** — the old one-shot plans, kept only so `scripts/migrate-explore-sessions.js` can copy them into chats

---

## Getting Started

### Prerequisites

- Node.js 20+ (22 recommended; the AWS SDK will require it from 2027)
- PostgreSQL database
- Anthropic API key
- A private S3 bucket, with CORS allowing `POST` from your site's address

### Installation

```bash
# Install dependencies for both client and server
cd client && npm install
cd ../server && npm install
```

### Environment Variables

Copy `server/.env.example` to `server/.env` and fill it in. Every setting is listed there with a short explanation.

- **Required:** `DATABASE_URL`, `JWT_SECRET`, `ANTHROPIC_API_KEY`, `AWS_REGION` and `S3_BUCKET`. The server stops at startup with a clear message if one is missing. Locally, also set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` for S3; on AWS Lambda the function's role is used instead.
- `PORT` defaults to `5001`. (5000 is taken by AirPlay on macOS.)
- `CLIENT_ORIGIN` lists the website addresses allowed to call the API, comma separated. Default `http://localhost:5173`.
- `TRUST_PROXY`: set only behind a proxy or load balancer. Otherwise `X-Forwarded-For` is ignored.
- `LIMIT_*`: optional overrides for the usage limits below.

### Database Setup

```bash
cd server
npx prisma migrate deploy   # applies any new migrations; never resets data
```

If you used Explore before it became a chat, copy the old plans into chats once (a dry run first; it's safe to run again):

```bash
node scripts/migrate-explore-sessions.js           # shows what would be copied
node scripts/migrate-explore-sessions.js --apply   # copies them
```

For a brand-new local database you can use `npx prisma migrate dev` instead. Avoid it on a database with data you care about: it can offer to reset the database.

### Running Locally

```bash
# Terminal 1 — start the API server
cd server && npm run dev

# Terminal 2 — start the frontend
cd client && npm run dev
```

The client runs at `http://localhost:5173` and the server at `http://localhost:5001`.

### Usage Limits

Counted in Postgres (the `UsageCounter` table), so they hold across server instances. Each limit counts in fixed time windows: a UTC day, an hour, or 15 minutes. Going over returns `429` with a friendly message and a `Retry-After` header. IPs and emails are stored only as keyed hashes.

| What | Default | Setting |
| --- | --- | --- |
| Explore messages | 30 a day per user, 150 a day for the app | `LIMIT_EXPLORE_PER_USER_PER_DAY`, `LIMIT_EXPLORE_TOTAL_PER_DAY` |
| Failed sign-ins | 10 per 15 min per email + IP, 50 per 15 min per IP | `LIMIT_FAILED_LOGINS_PER_EMAIL_IP_PER_15_MIN`, `LIMIT_FAILED_LOGINS_PER_IP_PER_15_MIN` |
| New accounts | 5 an hour per IP, 50 a day for the app | `LIMIT_SIGNUPS_PER_IP_PER_HOUR`, `LIMIT_SIGNUPS_TOTAL_PER_DAY` |
| Photo upload permissions | 200 photos a day per user | `LIMIT_PHOTO_UPLOADS_PER_USER_PER_DAY` |
| Place lookups and searches | 300 a day per user | `LIMIT_PLACE_LOOKUPS_PER_USER_PER_DAY` |
| Opening shared trip links | 300 an hour per IP | `LIMIT_SHARED_TRIP_VIEWS_PER_IP_PER_HOUR` |
| Confirmation emails | 3 an hour per user, 80 a day for the app | `LIMIT_VERIFY_EMAILS_PER_USER_PER_HOUR`, `LIMIT_VERIFY_EMAILS_TOTAL_PER_DAY` |

### Going Live

- Apply migrations with `npx prisma migrate deploy`.
- Set `CLIENT_ORIGIN` to your site's address, and add the same address to the S3 bucket's CORS rules.
- Behind API Gateway, CloudFront or a load balancer, set `TRUST_PROXY`. Without it, every visitor appears to come from the proxy's IP.
- **AWS Lambda:** `npm run build:lambda` (in `server/`) builds `server/lambda.zip`. See [docs/DEPLOY-LAMBDA.md](docs/DEPLOY-LAMBDA.md) for the exact console settings: runtime, layer, environment variables and function URL.
