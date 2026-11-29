# Quick Start Guide - Spikey Coins Express Backend

## 1. Install Dependencies

Requires Node.js 24 LTS (`nvm use` reads the repo-root `.nvmrc`) and pnpm.

```bash
cd web-server
pnpm install
```

## 2. Configure Environment

```bash
cp .env.example .env
```

Edit `.env` and set at minimum:

```env
PORT=8000
NODE_ENV=development
MONGODB_URI=mongodb://localhost:27017/spikey-coins
ALLOWED_ORIGINS=http://localhost:3020
BASE_URL=http://localhost:8000
FRONTEND_URL=http://localhost:3020
# Long random values, e.g. `openssl rand -hex 32`.
# Required in production: the server refuses to start without them.
JWT_SECRET=
SESSION_SECRET=
# Encrypts broker credentials at rest
ENCRYPTION_KEY=
```

In development, a missing `JWT_SECRET`/`SESSION_SECRET` falls back to an insecure default with a warning.

## 3. Ensure MongoDB is Running

```bash
# Ubuntu/Debian
sudo systemctl start mongod

# macOS (with Homebrew)
brew services start mongodb-community

# Or use Docker
docker run -d -p 27017:27017 --name mongodb mongo:latest
```

## 4. Start the Development Server

```bash
pnpm dev
```

The server starts on `http://localhost:8000`.

## 5. Test the API

### Health Check

```bash
curl http://localhost:8000/health
```

```json
{ "status": "ok", "timestamp": "2026-11-29T00:00:00.000Z", "uptime": 123.456 }
```

### Log In

Registration is invite-only (`POST /api/auth/register` with `inviteCode`). With an existing user:

```bash
curl -X POST http://localhost:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email": "you@example.com", "password": "…"}'
```

The response contains `accessToken` (valid 30 minutes) and `refreshToken`. Send the access token as a Bearer header:

```bash
TOKEN=…   # accessToken from the login response
curl http://localhost:8000/api/accounts -H "Authorization: Bearer $TOKEN"
```

### Create an Account

```bash
curl -X POST http://localhost:8000/api/accounts \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "accountType": "binance",
    "accountName": "My Binance",
    "apiKey": "your_api_key",
    "apiSecret": "your_api_secret"
  }'
```

`accountType` is `binance` or `upstox`. Credentials are encrypted before they are stored.

## 6. Common Issues

### MongoDB Connection Error

If you see `Failed to connect to MongoDB`, check that:

- MongoDB is running
- The connection string in `.env` is correct
- MongoDB is reachable on the configured port

### Port Already in Use

- Change `PORT` in `.env`, or find and stop the process: `lsof -i :8000`, then `kill <PID>`

### CORS Errors

- Add the frontend URL to `ALLOWED_ORIGINS` in `.env`, and restart the server

### 401 on Every Request

- Send `Authorization: Bearer <accessToken>`. A `?token=` query parameter is only accepted on Server-Sent Events requests.

## 7. Development Workflow

1. Edit files in `src/`; `pnpm dev` reloads automatically (ts-node-dev)
2. Add or update a Vitest test next to the code you change (`*.test.ts`)
3. Run the checks below before committing

## 8. Project Structure Overview

```
web-server/
├── scripts/               # Operational scripts (dry run by default)
├── src/
│   ├── server.ts          # Express app
│   ├── lib/               # Services, middlewares, utilities
│   ├── models/            # Mongoose models
│   └── routes/            # API endpoints
├── eslint.config.mjs
├── package.json
├── tsconfig.json
└── .env                   # Local config (not in git)
```

## 9. Next Steps

- See the [Backend README](README.md) for the endpoint list
- See the [Architecture guide](../docs/ARCHITECTURE.md) and the [agent handbook](../AGENTS.md) for design and conventions

## 10. Useful Commands

```bash
pnpm type-check     # Type check without emitting
pnpm test           # Run tests
pnpm lint           # Lint (lint:fix to auto-fix)
pnpm build          # Build for production
pnpm start          # Run the production build
pnpm start:debug    # Run with the Node inspector
```
