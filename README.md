# Spikey Coins - Unified Trading Platform

Spikey Coins is a comprehensive trading platform that unifies multiple brokerage accounts into a single, modern interface. It supports trading on **Upstox** and **Binance**, allowing users to manage positions, orders, and watchlists across different brokers from one dashboard.

## 🚀 Project Structure

The project is organized as a monorepo with two main components:

- **`ui/`**: The Frontend application built with Next.js (App Router), React, TypeScript, and Tailwind CSS.
- **`web-server/`**: The Backend REST API built with Express, Node.js, TypeScript, and MongoDB.
- **`docs/`**: Architecture notes, product roadmap, and engineering backlog.

## ✨ Features

- **Multi-Broker Support**: Connect and trade with Upstox and Binance accounts simultaneously.
- **Unified Dashboard**: View total portfolio value, combined positions, and active orders in one place.
- **Real-time Trading**: Fast order execution and real-time price updates.
- **Advanced Charting**: Integrated TradingView Lightweight Charts for technical analysis.
- **Risk Management**: Built-in tools for position sizing and risk calculation.
- **Secure**: API keys are encrypted and stored securely.

## 🛠️ Tech Stack

### Frontend
- **Framework**: Next.js 16 (App Router) with React 19
- **Language**: TypeScript 6
- **Styling**: Tailwind CSS 4, Radix UI, Lucide icons
- **State Management**: React Context API
- **Charts**: Lightweight Charts 5
- **Testing**: Vitest + Testing Library + MSW; Playwright for e2e
- **PWA**: Installable with offline IndexedDB candle cache

### Backend
- **Runtime**: Node.js 24 LTS
- **Framework**: Express 5
- **Language**: TypeScript 6
- **Database**: MongoDB (Mongoose 9)
- **Broker SDKs**: Upstox JS SDK, Binance API
- **Testing / Lint**: Vitest; ESLint 9 (flat config) + typescript-eslint

## 📋 Prerequisites

Before running the project, ensure you have the following installed:
- [Node.js](https://nodejs.org/) 24 LTS (see `.nvmrc`; `nvm use` picks it up)
- [pnpm](https://pnpm.io/) (both packages use `pnpm-lock.yaml`)
- [MongoDB](https://www.mongodb.com/) (Local instance or Atlas URI)

## 🚀 Getting Started

### 1. Backend Setup

Navigate to the backend directory and install dependencies:

```bash
cd web-server
pnpm install
```

Create a `.env` file based on the example:

```bash
cp .env.example .env
```

Update the `.env` file with your MongoDB connection string and secrets. `JWT_SECRET` and `SESSION_SECRET` are required in production (the server refuses to start without them); set `ENCRYPTION_KEY` too.

Start the backend server:

```bash
pnpm dev
```
The server will start on `http://localhost:8000` (default).

### 2. Frontend Setup

Open a new terminal, navigate to the frontend directory, and install dependencies:

```bash
cd ui
pnpm install
```

Create a `.env` file:

```bash
cp .env.example .env
```

Ensure `NEXT_PUBLIC_API_URL` points to your backend (e.g., `http://localhost:8000`). Set it only when the backend is non-local; for local dev the app proxies `/api` to the same host.

Start the frontend development server:

```bash
pnpm dev
```
The application will be available at `http://localhost:3020` (default; configurable via `PORT`). The dev server is launched through a custom `scripts/dev.mjs` wrapper.

### 3. Checks

Run these in each package before submitting changes:

```bash
pnpm type-check
pnpm test
pnpm lint
pnpm build
```

## 📚 Further Documentation

- [Agent handbook](AGENTS.md): conventions and coding standards (also for human contributors)
- [Architecture](docs/ARCHITECTURE.md): system design, broker layer, WebSocket services, data model
- [Backend README](web-server/README.md) / [Quickstart](web-server/QUICKSTART.md): API reference and onboarding
- [Frontend README](ui/README.md)
- [Terminal audit](docs/TERMINAL_AUDIT.md): findings, fixes and dependency upgrade log
- [Roadmap](docs/ROADMAP.md) · [Backlog](docs/BACKLOG.md)

## 📄 License

This project is licensed under the ISC License.
