# CS425 – Live Chat System

A multi-room live chat with a live statistics dashboard.

| Part | Technology |
|------|------------|
| Frontend (chat page + admin dashboard) | **Next.js 14** (App Router), `socket.io-client`, browser `EventSource` |
| Backend | **NestJS 10** – one server that serves **Socket.IO (WebSocket)**, **SSE** and REST on the same port |
| Database | **MongoDB** (Atlas) via Mongoose |

```
live-chat/
├── backend/            NestJS server  (port 4000)
│   └── src/
│       ├── main.ts                 bootstrap, CORS, one HTTP server
│       ├── app.module.ts           Config + MongoDB connection
│       ├── health.controller.ts    GET /health
│       ├── chat/
│       │   ├── chat.gateway.ts         WebSocket gateway (all chat events)
│       │   ├── chat-state.service.ts   in-memory rooms / presence / rate limit / typing / activity
│       │   ├── messages.service.ts     MongoDB access for messages (history + recovery)
│       │   ├── moderation.service.ts   kick-bans and mutes (memory + MongoDB)
│       │   ├── rooms.controller.ts     REST: GET /rooms, GET /rooms/:room/messages
│       │   └── schemas/                messages + moderations collections
│       └── stats/
│           ├── stats.controller.ts     GET /stats, SSE GET /stats/stream
│           └── stats.service.ts        builds the statistics snapshot + the SSE Observable
└── frontend/           Next.js app (port 3000)
    ├── app/page.tsx         join page
    ├── app/chat/page.tsx    chat client (WebSocket)
    ├── app/admin/page.tsx   admin statistics dashboard (SSE / EventSource)
    └── lib/                 config + shared types
```

---

## 1. Requirements

* Node.js 18.18+ (Node 20 or 22 recommended) and npm
* A MongoDB database – a MongoDB Atlas cluster works. In Atlas → **Network Access**, allow your IP address
  (or `0.0.0.0/0` while testing), and in **Database Access** make sure the database user and password are correct.

## 2. Setup

### Backend

```bash
cd backend
npm install
cp .env.example .env        # Windows: copy .env.example .env
```

Edit `backend/.env`:

```env
PORT=4000
MONGODB_URI=mongodb+srv://<db_user>:<db_password>@<cluster-host>.mongodb.net/?retryWrites=true&w=majority
MONGODB_DB=livechat
CLIENT_ORIGIN=http://localhost:3000
ADMIN_KEY=choose-a-secret-admin-key
RATE_LIMIT_MAX=2
RATE_LIMIT_WINDOW_MS=1000
HISTORY_LIMIT=50
```

> If the password contains special characters (`@ : / ? # %`), URL-encode them (e.g. `@` → `%40`).

Run it:

```bash
npm run start:dev
```

You should see:

```
Loaded 0 moderation record(s) from MongoDB
Seeded statistics: 0 user(s), 0 room(s)
Server running on http://localhost:4000
```

Check: open <http://localhost:4000/health> → `{"status":"ok","mongo":"connected",...}`

### Frontend

```bash
cd frontend
npm install
cp .env.example .env.local   # Windows: copy .env.example .env.local
npm run dev
```

Open <http://localhost:3000>.

## 3. How the admin role works

The admin role is given by a **secret key**, `ADMIN_KEY` in `backend/.env`.

* On the join page click **“I am an admin”** and type the key. That user is shown with an **admin** tag and gets
  **Mute / Unmute / Kick** buttons next to every member of the room, plus an **Unban** list.
* The statistics dashboard at <http://localhost:3000/admin> asks for the same key.
* A wrong key is rejected. Users without a key are normal users. Admins cannot kick or mute other admins.

**Kick design:** a kick removes the user from the room **and bans them from rejoining that room** (they can still
join other rooms). The ban is stored in MongoDB, so it survives a restart, until an admin presses **Unban**.
**Mute:** the user stays in the room but every message they send is rejected by the server; their input is disabled
and everybody sees a “muted” tag next to them plus a system message in the chat.

## 4. Running more than one client (testing rooms and presence)

Each **browser tab** keeps its own login (sessionStorage), so:

1. Tab 1 → <http://localhost:3000> → username `reham`, room `general`, admin key → **Enter chat**.
2. Tab 2 → <http://localhost:3000> → username `ali`, room `general`.
3. Tab 3 → <http://localhost:3000> → username `omar`, room `study`.
4. Tab 4 → <http://localhost:3000/admin> → admin key → live dashboard.

Tip: put the tabs in separate windows side by side (or use one normal + one incognito window).

## 5. Test script for every feature (use it for the demo video)

| # | Feature | How to test | Expected |
|---|---------|-------------|----------|
| 2.1 | Rooms | reham and ali in `#general`, omar in `#study`. Send from reham. | ali sees it, omar does not. |
| 2.2 | Typing | Type in ali's tab without sending. | reham sees “ali is typing…”; it disappears on send or after 2 s of no typing. omar sees nothing. |
| 2.3 | State recovery | In ali's tab press **Disconnect**. Send 3 messages from reham. Press **Reconnect** in ali's tab. | ali gets exactly the 3 missed messages + “recovered 3 missed messages”, no duplicates. |
| 2.4 | Rate limit | Press **Burst test** (sends 5 messages at once). | 2 accepted, 3 rejected, a warning toast is shown. |
| 2.5 | Presence | Close / disconnect a tab, open a new one. | Presence list (green/grey) updates in every tab immediately. |
| 2.6 | Persistence | Stop the backend (Ctrl+C) and start it again. Re-enter the room. | Old messages are still there (loaded from MongoDB). Clients auto-reconnect. |
| 2.7 | Admin | As reham (admin) press **Mute** on ali, then **Kick** on ali. | ali can't send while muted; after the kick ali is removed and cannot rejoin `#general`. Everyone sees tags + system messages. |
| SSE | Dashboard | Chat in several rooms while the dashboard is open. | Messages/min, largest room, most active user and connected users change live without refresh. |

You can also watch the raw SSE stream: `curl -N "http://localhost:4000/stats/stream?key=YOUR_ADMIN_KEY"`.

## 6. Endpoints summary

**REST** – `GET /health`, `GET /rooms`, `GET /rooms/:room/messages?after=<id>&limit=50`, `GET /stats?key=`
**SSE** – `GET /stats/stream?key=` (`text/event-stream`, one JSON snapshot per event)
**Socket.IO (WebSocket)** – client → server: `joinRoom`, `sendMessage`, `typing`, `leaveRoom`, `admin:mute`,
`admin:kick`, `admin:unban`; server → client: `message`, `typing`, `notice`, `roomUsers`, `presence`,
`rateLimited`, `muteStatus`, `kicked`.

Full payloads are in the documentation file.

## 7. Troubleshooting

* `MongooseServerSelectionError` / timeout → your IP is not allowed in Atlas Network Access, or the URI/password is wrong.
* `bad auth` → wrong database user or password in `MONGODB_URI`.
* Chat shows “Disconnected…” → the backend is not running, or `NEXT_PUBLIC_SERVER_URL` is wrong (restart `npm run dev` after editing `.env.local`).
* Dashboard says “Wrong admin key” → the key must equal `ADMIN_KEY` in `backend/.env` (restart the backend after changing it).
