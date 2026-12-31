# Nomads

**A travel scrapbook that turns your photos into trips you can replay on a map, with an AI agent that plans the next one from where you've already been.**

**[Live demo →](https://nomads-v2.amplify.app)**

<p align="center">
  <img src="docs/media/replay.gif" alt="A trip replaying on the map, stop by stop" width="760">
  <br>
  <em>Trip replay: the route animates from stop to stop, with each memory's photos along the way.</em>
</p>

---

## Features

### Trips and memories

- Memories with photos, dates, a city and a journal entry, grouped into trips spanning one or more countries.
- Photos open in a full-screen lightbox; a trip's photos also appear together in its Media tab.

### Import a trip from your photos

- Pick a batch of photos and Nomads reads their EXIF dates and GPS **in the browser**, groups them by day and by place, and names each place with reverse geocoding.
- You edit the draft, then save the whole trip at once. Photos are resized and stripped of metadata before upload.

### Maps

- Each trip has a map of its route and an animated **replay** that travels stop to stop.
- A world map of the countries you've visited (click to mark them), with a running count and dashboard stats.

### Sharing

- Trips and memories are private by default. Make a trip public and share a read-only link that works without an account; links can be replaced or turned off.

### Planning

- Trips are split into **happening now**, **upcoming** and **past**, on My Trips and the dashboard.
- **Explore**, an agent built on Claude, chats about where to go next and can draft a trip you save with one click ([how it works](#how-the-explore-agent-works)).

### Accounts and limits

- Email verification and a welcome email; Explore and sharing unlock once your email is confirmed.
- Usage limits on sign-ins, signups, uploads, place lookups, shared links, emails and Explore messages.

<table>
  <tr>
    <td width="50%"><img src="docs/media/dashboard.png" alt="Dashboard with recent trips, memories and upcoming trips"><br><sub>Dashboard</sub></td>
    <td width="50%"><img src="docs/media/trip.png" alt="A trip page with its memories"><br><sub>Trip page</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/import.png" alt="Importing a trip from photos"><br><sub>Import from photos</sub></td>
    <td width="50%"><img src="docs/media/explore.png" alt="Explore chat with a proposed trip plan"><br><sub>Explore</sub></td>
  </tr>
</table>

---

## How the Explore agent works

Explore is a tool-use loop built with the Anthropic SDK:

1. Your message and the recent conversation go to Claude along with a set of tools.
2. While Claude asks for tools, the server runs them (in parallel when there are several) and sends the results back.
3. The whole exchange, tool calls included, is saved with the chat. The website hides the tool turns and shows small chips such as "Checked your trips" above the reply.

### Tools

- **Your own data, read-only:** `list_my_trips`, `get_trip_details`, `search_my_memories`, `get_travel_stats`. The user id comes from the server's login check, never from Claude's input, so a tool can only read the signed-in user's data. Results contain no user ids, emails, photo links or share tokens.
- **Outside data:**
  - `get_weather` uses Open-Meteo: a daily forecast for the next 16 days, or "typical for these dates" from the last 3 years.
  - `search_places` uses OpenStreetMap's Nominatim, through the app's throttled, cached geocoder.
- **`propose_trip`:** Claude can only *draft* a trip. The server validates it and shows a card under the reply. Nothing is saved until the user clicks **Save as trip**; saving again from the same chat updates that trip instead of making a copy.

**Guardrails:** at most 5 tool rounds and about 45 seconds of tool use, then one final answer without tools. Each message counts once toward the daily limits, and a failed request is refunded.

---

## Architecture

```mermaid
flowchart LR
  user([Browser])

  subgraph aws [AWS]
    amplify[React app<br/>AWS Amplify Hosting]
    lambda[Express API<br/>AWS Lambda<br/>Function URL + Lambda Web Adapter]
    s3[(Private S3 bucket<br/>photos)]
  end

  neon[(Neon Postgres<br/>via Prisma)]

  subgraph outside [Outside services]
    anthropic[Anthropic API]
    meteo[Open-Meteo]
    osm[Nominatim /<br/>OpenStreetMap]
    gmail[Gmail SMTP]
  end

  user --> amplify
  user -- "API calls (JWT)" --> lambda
  user -- "presigned upload / download" --> s3
  lambda -- "presigns URLs" --> s3
  lambda --> neon
  lambda --> anthropic
  lambda --> meteo
  lambda --> osm
  lambda --> gmail
```

### Key decisions

- **Photos go straight from the browser to a private S3 bucket.** The API hands out short-lived presigned POST uploads (JPEG only, up to 10 MB) and presigned GET links, so photo bytes never pass through Lambda.
- **The database stores only filenames.** Viewing links are signed per request; there's no permanent public photo URL.
- **Serverless:** a Lambda function, static hosting and serverless Postgres cost almost nothing when idle.
- **Usage limits live in Postgres.** Each count is one atomic upsert, so limits hold across Lambda instances with no extra service. IPs and emails are stored only as keyed hashes.

---

## Tech stack

### Frontend


| | |
| --- | --- |
| UI | React 18, React Router 6, Zustand |
| Build | Vite 5 |
| Maps | MapLibre GL (OpenFreeMap tiles), react-simple-maps |
| Photos | exifr (EXIF and GPS in the browser), canvas resizing |
| Content | react-markdown + remark-gfm, i18n-iso-countries |
| HTTP | Axios |

### Backend and cloud


| | |
| --- | --- |
| API | Node.js, Express 5 |
| Database | PostgreSQL (Neon), Prisma 7 with `@prisma/adapter-pg` |
| Auth | JSON Web Tokens, bcryptjs |
| AI | Anthropic SDK (Claude, tool use) |
| Storage | Amazon S3 (`@aws-sdk/client-s3`, presigned POST and GET) |
| Email | Nodemailer over Gmail SMTP |
| Hosting | AWS Lambda (Node.js 24, Lambda Web Adapter), AWS Amplify Hosting |

---

## Running locally

**Prerequisites:** Node.js 24, PostgreSQL, an Anthropic API key, and a private S3 bucket whose CORS allows `POST` from `http://localhost:5173`.

```bash
git clone https://github.com/ojasvsingh/Nomads-V2.git
cd Nomads-V2

cd server && npm install
cp .env.example .env        # then fill it in
npx prisma migrate deploy   # creates the tables; never resets data
npm run dev                 # API on http://localhost:5001

# in a second terminal
cd client && npm install
npm run dev                 # website on http://localhost:5173
```

`server/.env.example` explains every setting:

- **Required:** `DATABASE_URL`, `JWT_SECRET`, `ANTHROPIC_API_KEY`, `AWS_REGION`, `S3_BUCKET`, plus `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` locally.
- **Server:** `PORT`, `CLIENT_ORIGIN`, `TRUST_PROXY`, `DB_POOL_MAX`, `LIMITS_HASH_SECRET`.
- **Email:** `EMAIL_USER`, `EMAIL_APP_PASSWORD`, `EMAIL_FROM_NAME`, `APP_URL`. Leave the first two empty locally and emails, including verification links, are printed in the server terminal instead.
- **Limits (optional):** `LIMIT_*`, with their defaults listed in the file.

To deploy, see [docs/DEPLOY-LAMBDA.md](docs/DEPLOY-LAMBDA.md).

---

## Possible future work

- Profile photos
- A custom domain
- Searching memories by meaning, not just keywords
- A full trip-planning workspace: day-by-day editing, bookings, packing lists
- Social features: following friends and their public trips

---

## Credits

- Weather data by [Open-Meteo.com](https://open-meteo.com/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))
- Maps and geocoding © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), map tiles by [OpenFreeMap](https://openfreemap.org/)
