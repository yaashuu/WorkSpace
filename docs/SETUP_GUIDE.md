# WorkSpace — Local Setup, Configuration & Deployment Guide

This guide covers configuring, running, seeding, building, and troubleshooting **WorkSpace**.

---

## 1. Prerequisites

| Dependency | Version | Verification Command |
|---|---|---|
| **Node.js** | 18.x LTS (20.x / 22.x recommended) | `node -v` |
| **npm** | 9.x / 10.x+ | `npm -v` |
| **MongoDB** | 6.0+ / 7.0+ (local or Atlas URI) | `mongod --version` |

---

## 2. Installation

From the repository root:

```bash
npm run install:all
```

Or install modules individually:
```bash
cd server && npm install
cd ../client && npm install
```

---

## 3. Environment Configuration

Copy the environment templates (never commit `.env` files with real secrets):

**Windows PowerShell:**
```powershell
Copy-Item server\.env.example server\.env
Copy-Item client\.env.example client\.env
```

**macOS / Linux Bash:**
```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

### 3.1 Backend Variables (`server/.env`)

| Variable | Required | Default / Example | Notes |
|---|---|---|---|
| `PORT` | Optional | `5000` | Express HTTP & Socket.IO server port. |
| `NODE_ENV` | Optional | `development` | `development` \| `production` \| `test`. |
| `MONGODB_URI` | **Yes** | `mongodb://localhost:27017/workspace` | Application runtime database URI. |
| `MONGODB_TEST_URI` | For Tests | `mongodb://localhost:27017/workspace_test` | Isolated test database. **Must** end with `_test`. |
| `JWT_SECRET` | **Yes** | `your_jwt_secret_key_minimum_32_characters_long_for_security` | Minimum **16 chars** in development; strictly **>= 32 chars** when `NODE_ENV=production`. |
| `JWT_EXPIRES_IN` | Optional | `7d` | JWT lifetime string. |
| `CORS_ORIGIN` | Recommended | `http://localhost:5173,http://localhost:5000` | Comma-separated origins. Wildcard `*` is forbidden in `NODE_ENV=production`. |
| `BODY_LIMIT` | Optional | `1mb` | Max JSON request payload size. |
| `RATE_LIMIT_LOGIN_MAX` | Optional | `10` | Max login requests per 15 minutes per IP. |
| `RATE_LIMIT_CHANGE_PASSWORD_MAX` | Optional | `10` | Max password change requests per 15 minutes per IP. |
| `RATE_LIMIT_REGISTER_MAX` | Optional | `10` | Max requests to disabled register endpoint per 15 minutes per IP. |
| `RATE_LIMIT_API_MAX` | Optional | `300` | General API requests per 15 minutes per IP. |
| `ADMIN_EMAIL` | For `seed:admin` | `admin0@gmail.com` | Initial admin email for CLI bootstrap. |
| `ADMIN_PASSWORD` | For `seed:admin` | `Pass123!` | Admin password (>= 8 chars, letter, number, symbol). |
| `ADMIN_NAME` | For `seed:admin` | `Workspace Admin0` | Initial Admin display name. |

### 3.2 Frontend Variables (`client/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_URL` | `http://localhost:5000` | Backend HTTP + Socket.IO origin (Vite dev server also proxies `/api` -> `localhost:5000`). |

---

## 4. Database Setup: Standalone vs Replica Set

1. **Standalone MongoDB (Local Development Default):**
   WorkSpace runs cleanly on standard local standalone MongoDB (`mongodb://localhost:27017`). Multi-document workflows automatically use application-level compensating rollbacks when replica-set sessions are unavailable.
2. **MongoDB Replica Set / Atlas (Production Recommended):**
   `withTransaction()` automatically detects replica-set support and runs native ACID multi-document transactions.

---

## 5. Bootstrapping & Seeding

```bash
# Bootstrap single initial Organization Administrator from server/.env
npm run seed:admin

# Or update existing Admin credentials from server/.env
npm --prefix server run admin:sync-credentials

# Populate idempotent local demo dataset (refuses NODE_ENV=production)
npm run seed:demo
npm run verify:demo

# Upgrade a legacy v1 (ADMIN | USER) database non-destructively (see PHASE1_MIGRATION_GUIDE.md)
npm run migrate:phase1
```

---

## 6. Running & Building

### Development Mode
```bash
# Terminal 1: Backend API + Attendance Auto-Absent Scheduler
npm run dev:server

# Terminal 2: React Vite SPA
npm run dev:client
```

### Typecheck & Production Build
```bash
npm run typecheck
npm run build
```

Production server entry after build:
```bash
cd server
NODE_ENV=production npm start
```
*(In production, serve `client/dist/` via a static web server / CDN and point `CORS_ORIGIN` to the exact production origin.)*

---

## 7. Common Troubleshooting

- **Missing `.env` / Env Validation Failure:** Check error messages printed by `server/src/config/env.ts` (most commonly `JWT_SECRET` length < 32 in production or missing `MONGODB_URI`).
- **Tests Failing with Isolation Error:** Confirm `MONGODB_TEST_URI` ends with `_test` (e.g., `mongodb://localhost:27017/workspace_test`) and differs from `MONGODB_URI`.
- **Conflict Reported During `seed:demo`:** If an existing database already contains an email with a different `globalRole` (e.g. legacy `USER`), `seed:demo` preserves it untouched and prints a `[CONFLICT]` report cleanly. Run `npm run migrate:phase1` first if upgrading an old v1 database.
