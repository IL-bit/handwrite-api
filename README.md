# HandWrite API

Backend for a service that turns Word documents into **real handwritten pages written by pen plotters**.
A customer uploads a `.docx` in Telegram, picks a handwriting style, pays, and the system compiles the document into pen toolpaths and dispatches them to physical plotters through a production queue.

**Stack:** NestJS · TypeScript · PostgreSQL · Prisma · Telegraf (Telegram bot) · S3-compatible storage · Pino · Jest · Docker/Railway · Python handwriting engine

---

## Highlights

- **Modular monolith on NestJS** — 15 domain modules with clear boundaries (orders, pricing, invoices, payments, compiler, production, plotter gateway, delivery, archive, storage, users, bot…), see [ADR-001](docs/decisions/ADR-001-modular-monolith.md)
- **DOCX → handwriting compiler** — deterministic pipeline: OOXML parsing → normalized document → page layout in millimeters → handwriting polylines → path optimization → toolpaths, SVG preview and NC output for plotters ([docs](docs/architecture/docx-to-nc.md))
- **PostgreSQL + Prisma** — 56 models covering the full order lifecycle, versioned tariffs and pricing configuration, invoices, payment attempts, compilations and production jobs
- **Payments** — invoices, manual review flows, card and USDT (TRC20) payment methods, idempotency keys
- **Production queue & plotter gateway** — capacity reservation, device credentials, a separate Windows plotter agent ([apps/plotter-agent](apps/plotter-agent)) talking to the backend over a versioned protocol
- **Telegram bot UX** — ordering, file upload, previews, payment, notifications and admin tools built with Telegraf
- **Quality** — 130 unit, integration and e2e test suites, ESLint + Prettier, GitHub Actions CI, secret scanning script, structured logging with Pino
- **Operations** — Railway deployment, release/rollback checklists, monitoring, incident response and backup runbooks in [docs/](docs)

## Architecture

```text
Telegram user ──► Bot (Telegraf) ──► Orders ──► Pricing ──► Invoices ──► Payments
                                        │
                                        ▼
                            Document processing (DOCX)
                                        │
                                        ▼
                    Compiler ──► Handwriting engine ──► Toolpaths / SVG / NC
                                        │
                                        ▼
                     Production queue ──► Plotter gateway ──► Plotter agent ──► Pen plotter
                                        │
                                        ▼
                               Delivery & archive (S3)
```

```text
src/
├── common/              shared errors, utils
├── config/              typed env validation
├── database/            Prisma client & transactions
├── health/              health checks
├── operations/          CLI jobs (catalog release, storage reconciliation…)
└── modules/
    ├── bot/             Telegram bot (Telegraf)
    ├── orders/          order lifecycle & state machine
    ├── pricing/         tariffs, quotes, add-ons
    ├── invoices/        invoices
    ├── payments/        payment methods & review
    ├── document-processing/  DOCX validation & analysis
    ├── compiler/        DOCX → layout → toolpaths
    ├── handwriting/     handwriting profiles & assets
    ├── production/      production queue
    ├── plotter-gateway/ device auth & job dispatch
    ├── delivery/        delivery proposals
    ├── archive/         order archives
    ├── storage/         S3-compatible storage
    ├── catalog/         catalog bootstrap & release
    └── users/           users & roles
```

## Getting started

Requirements: Node.js 24, npm 11, PostgreSQL 17.

```bash
npm install
cp .env.example .env        # fill in DATABASE_URL, TELEGRAM_BOT_TOKEN, storage settings
npm run prisma:generate
npm run prisma:migrate:dev
npm run start:dev
```

Tests:

```bash
npm test                    # unit tests
npm run test:integration    # needs TEST_DATABASE_URL
npm run test:e2e
npm run lint
```

## Documentation

Architecture, business rules, deployment and operations docs live in [`docs/`](docs/README.md) (in Russian).

## Author

**Ilia Vlasov** — Full Stack Developer (React, Next.js, TypeScript, NestJS, PostgreSQL)
GitHub: [@IL-bit](https://github.com/IL-bit) · Fiverr: [ilyafullstack](https://www.fiverr.com/ilyafullstack)
