# Changelog

## Phase 0 — Foundations

Monorepo scaffold (pnpm + Turborepo), shared tsconfig, ESLint/Prettier, `packages/shared` with
empty types, minimal Express + Socket.IO server, minimal Vite + React web app, socket echo
round-trip between them. Deployment target: Railway.

## Phase 1 — Order-matching engine

Pure, unit-tested matching engine with price-time priority, self-trade prevention and order
validation. Database moved to Supabase Postgres.

## Phase 2 — Entities and the ledger

Entity model (cash, holdings, debt) with all-or-nothing trade settlement, plus buying-power and
holdings checks. No margin or shorting yet.

## Phase 3 — Realtime and persistence

Prisma schema, repositories, Socket.IO rooms and resync on reconnect. Audit fixes: submits and
cancels run one at a time, resting orders reserve cash and shares, only the owner can cancel,
payloads are validated, and prices are whole paise. Socket identity is not yet authenticated.

## Phase 4 — Core participant frontend

Self-service registration and login with signed tokens, one trading screen for laptop and phone
(market and limit orders with a confirm step, cancelling, live offers and portfolio), the design
tokens and shared controls, and a one-way market opening switch. Each order is saved in one
database statement, and no order is refused for waiting: every order the server receives is
executed in turn, and the screen waits for its answer until the connection drops.
A limit order that would cross its sender's own resting order is refused.
