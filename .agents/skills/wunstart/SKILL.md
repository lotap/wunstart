---
name: wunstart
description: |
  Example implementation wiring wunshot database modules into a TanStack Start + Cloudflare Workers app. Use when working with server functions, _auth-* route layouts, auth/anon middleware, cookie identity, runOp layer wiring, AuthHasher Durable Object, email transport, page styling/theme, in-repo `/docs` panels and policy prose (`src/routes/_dev/docs/**`), or Workers deployment in this repo. For portable table/query/op definitions, use the wunshot skill instead. Do not trust the vendored tanstack-start skill — it documents the Vinxi-era API, but this repo uses modern Start via `@tanstack/react-start/plugin/vite`; this skill is source of truth.
---

# Wunstart

Full-stack TypeScript starter: TanStack Start (React) + Router + Query, Effect-wrapped Drizzle on Postgres, Cloudflare Workers deployment. Ships self-rolled auth core (sessions + JWT, anon identity, email verification) + weight-based ban/rate-limit. Server functions compose `wunshot` ops; this skill owns everything around the ops (cookies, routing, middleware, runtime). The vendored `tanstack-start` skill documents the Vinxi-era API, but this repo uses modern Start via `@tanstack/react-start/plugin/vite` — treat this skill as source of truth.

## Ownership boundary

- `wunshot` owns: `src/db/models/`, `src/db/helpers/`, `src/db/ops/` (pure Effect; external capabilities `EmailService`/`HashingStub` consumed as tags, layers passed per run).
- `wunstart` owns: `src/server-fns/` (compose ops via `runOp`), `src/routes/` (+ `_auth-*` placement), `src/middleware/`, `src/server.ts`, `src/start.ts`, `src/router.tsx`, `src/email/` transport wiring, `src/durable-objects/`, `alchemy.run.ts`, `src/infra/`, `.env.schema`, `tools/pkg-scripts/alchemy.sh`, `src/env.d.ts`, `drizzle.config.ts` path.
- Principle: `wunshot` modules state the data layer's guarantees; your app satisfies them through this wiring. Extend data logic in `db/` per the wunshot contracts, build product in routes/server fns, and heed the lints — they guard the seams.

Client never sends or receives internal db ids; server fns unwrap cookie identity. The one capability-handle exception is owned by `references/middleware.md` § Server-fn shape.

Host verification runs `bun run check` (format check, oxlint, Tailwind lint, `tsc`, `check:cookies`, `check:tokens`, and `db:check`); the auth/anon references own what the cookie-budget and token gates protect.

## Branch chooser

- Auth wiring (sudo gate, sessions UI; strategy/invariants owned by `wunshot/references/auth.md`): `references/auth.md`
- Product-action USER bans (app-facing `getBanStates` / `assertNotBanned` state checks and `getBanScopeWeights` raw active-ledger weight with an explicit `scopes` list, `countTowardUserBan: true`; portable scope-attribution contract owned by `wunshot/references/bans.md`): `references/app.md` § Product-action bans
- Anon token lifecycle + conversion cascade: `references/anon.md`
- Argon2 DO + wasm kernel: `references/hashing.md`
- Email verification, transports, deliverable vs notification: `references/email.md`
- Middleware chain, identity table, dynamic-import landmine, server-fn shape: `references/middleware.md`
- Deployment — Alchemy stack, stages/state, Varlock deploy schema, PlanetScale + Hyperdrive, email slots, secrets, domain, migrations, dev forwarder: `references/alchemy.md`
- Routes, `_auth-*` guards, component placement, forms, shadcn, compiler, styling (including page-specific CSS modules), runtime layers: `references/app.md`
- Static images — co-located `-images/`, `?responsive` imports, AVIF ladder, overrides, sharp build caveat: `references/static-images.md`
- Docs page — content rules, reader checklist, diagrams, extend prompts: `references/docs.md`; surface ownership and panel wiring: `references/app.md` § In-repo docs
- Comments and docs prose — `AGENTS.md` § Hard rules → House voice; policy prose: `references/docs.md`
- Visual contract — every visual decision bends to it; load for any visual work: `references/design/contract.md`
- Page-craft process — scope ladder (page / section / cosmetic), repo discovery, missing-facts protocol: `references/design/process.md`
- Design depth by concern — copy: `references/design/copy.md`; layout, type, color, depth: `references/design/visual.md`; motion and interaction: `references/design/motion.md`; final gate (page/section): `references/design/verify.md`
- Comparing design options — for page-scale work with a genuinely open direction (overkill for a card or footer): same brief, one agent per run, each in its own working copy (worktree when available); each states its concept per the `references/design/process.md` §2 checkpoint; the user drops duds early and picks from the finished designs, never the agent; inspect the winning diff, then merge per repo git rules after explicit confirmation; discard the losers.
