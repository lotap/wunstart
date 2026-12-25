# wunstart

A full-stack TypeScript starter kit for building web apps.

- Auth (sessions and JWT, anon identity, email verification)
- Weight-based bans and rate limiting
- Effect-wrapped Drizzle on Postgres
- No deployment platform lock-in[*](#deployment)

Clone it, rename it, and start building.

## Stack

- **Framework.** [TanStack Start](https://tanstack.com/start/latest) ([React](https://react.dev/)), [TanStack Router](https://tanstack.com/router), and [TanStack Query](https://tanstack.com/query)
- **Styling.** [Tailwind CSS](https://tailwindcss.com/) and [shadcn/ui](https://ui.shadcn.com/)
- **Database.** [PostgreSQL](https://www.postgresql.org/) with [Drizzle ORM](https://orm.drizzle.team/), wrapped with [Effect](https://effect.website/)
- **Validation.** [Effect Schema](https://effect.website/docs/schema/introduction/) (through `drizzle-orm/effect-schema`)
- **Linting.** [oxlint](https://oxlint.io/) with project plugins (`wunstart`, `wunshot`) and [`anti-slop`](https://github.com/dmmulroy/anti-slop) (vendored), and [React Doctor](https://www.react.doctor) audits

## Get started

<details>
<summary>For agents:</summary>

- Check the prerequisites below first: a JavaScript runtime, a package manager, and Docker running. If something is missing, stop and tell the user what it is. Do not push through failures.
- Ask for the target directory, app name, and one-line description if the user hasn’t provided them. If they don’t specify a directory or accept the default, use `./<slug>` (a new subdirectory). The target directory must not exist yet, or it must be empty. If it exists and is not empty, stop and ask. Never delete its contents. Use `.` only when the current directory is empty. Turn the name into a lowercase slug of at most 63 characters that starts and ends with a letter or digit. Replace spaces and underscores with hyphens, and drop any other character that is not a letter, digit, or hyphen. Re-ask if the result is empty or still invalid.
- Use the user’s preferred manager. If they have no preference, use Bun when it is installed; otherwise use another installed manager. npm is the only manager that needs `--` to forward script args (`npm run branch-env -- --yes`); Bun, Nub, pnpm, yarn, and aube take them directly (for example, `nub run branch-env --yes`). To switch managers, pass `--pm` to `install-deps`. The target manager must already be installed (for example, `bun run install-deps --pm pnpm --yes`). If Bun is missing, run `npm run install-deps -- --pm pnpm --yes` instead. Then use that manager for the remaining commands.
- Ask whether they plan to work on more than one thing at a time. Mention the worktree option. Default to the Clone and Setup steps for a single project, and use the worktree layout only for parallel work.
- Create the project with flags so it never prompts. Pass `--yes` to each setup command. Non-interactive runs fail instead of prompting without it:

  ```sh
  git clone https://github.com/lotap/wunstart <project-dir>  # use `.` when the target is `./`
  cd <project-dir>  # skip when the target is `./`, you are already there
  rm -rf .git && git init -b trunk
  bun run app-identity --name <slug> [--description "<one line>"] --yes
  bun run install-deps --yes
  bun run branch-env --yes
  ```

  To verify, run `bun run agent-dev start`, use `<pm> run` for another manager. It reuses a dev server already running in this worktree when its `DATABASE_URL` matches the current one. Otherwise it reuses or starts the branch’s shared agent server. It waits for the forwarder to listen and prints the URL. Do not start `dev` in the background and do not stop servers afterward. Agent servers exit on their own after 15 minutes idle.

  ```sh
  bun run agent-dev start
  # open the printed http://localhost:<port>
  ```

  Under npm, use `npm run agent-dev -- start`. The fresh variant is `npm run agent-dev -- start --fresh`.

  `start` reuses the dev server in this worktree when its `DATABASE_URL` matches. Otherwise it reuses the branch’s shared agent server for the branch database, or starts one. When it starts a server, it provisions dependencies, waits for the forwarder to listen, and prints the URL first. Use that printed URL.

  `status` is read-only and does not reset idle timers. It shows port, pid, worktree ownership, role, and log. Agent logs live at `.tmp/agent-dev/<port>.log`; the human server logs to the terminal that runs it. If the server fails to start, run `status` and read the listed log.

  Never stop the dev server or a shared server. `stop-all` is manual cleanup. Stop only a fresh server you started, with `stop --port <port>`.

  `start --fresh` starts an additional instance with its own port, per-port Alchemy stage, local state, log, and idle timer. It still shares files, HMR, git, and the database. Both exit after 15 minutes idle. Set `AGENT_DEV_IDLE_MS` to change the window. `AGENT_DEV_MAX_SERVERS` caps shared and fresh servers per worktree at 4 by default.

  `branch-env` runs per branch. Run it again after a branch switch, when `validate-setup` reports `DEV_PORT`/`AGENT_DEV_PORT` missing, or when the branch database was dropped or Postgres is unreachable. `branch-env` keeps a stored agent port only when the listener is this worktree’s shared dev server for the branch database and connection URL. Otherwise it shifts to the next free port.

  If the command exits nonzero, run `bun run agent-dev status`, report the log path it lists and the `<pm> run validate-setup` output instead of committing. If it passes, run `<pm> run check`, then make the setup commit named `Initial project setup` as described in Setup step 3. That commit is part of creating the project. For a failed check, report the output.

  For parallel work, finish this setup and commit first, then follow [Git worktrees](#git-worktrees-for-parallel-work). Do not commit later changes or push until asked.

- If `git commit` fails because no identity is configured, ask before setting repo-local `user.name`/`user.email` (`git config user.name "..."` / `git config user.email "..."`, no `--global`).
- Read `AGENTS.md` after setup, before building. `CONTEXT.md` is the product glossary.

</details>

### Prerequisites

- A JavaScript runtime and package manager: [Bun](https://bun.sh) 1.x, the default runtime and package manager, [Nub](https://nubjs.com/docs), a runtime and package manager, or [Node](https://nodejs.org/en) 22.22.3+ (24.11.1+, 25.1+) with one of [npm](https://www.npmjs.com/), [yarn](https://yarnpkg.com/), [pnpm](https://pnpm.io/) 12.7+ (needed for build approvals), or [aube](https://aube.sh). The setup-only scripts run from Node 22.18; `dev` and `alchemy` use Alchemy’s higher floor.
  > If you have a Bun-only setup, you will need to manually update the `opencode.json` file to use `bunx` instead of `npx` for MCP servers.
- [Docker Engine](https://docs.docker.com/engine/install/) with [Compose](https://docs.docker.com/compose/install/) installed and running. Docker Desktop, OrbStack, or another Docker-compatible runtime works. It starts Postgres and Mailpit through `docker compose`.
- Rust and the `wasm32-unknown-unknown` target are optional. You need them only if you edit `crates/` for the auth hasher. The compiled wasm kernel is committed, so no other build needs Rust.

### Clone

```sh
git clone https://github.com/lotap/wunstart <project-dir> && cd <project-dir> && rm -rf .git && git init -b trunk
```

Cloning and removing `.git` leaves a fresh repo with no link back to the starter. The repo has no commits or tracked files until you make the first commit.

Or

If you have a package manager already, use `degit` through its one-off runner — `bunx` (Bun), `npx` (npm), `pnpm dlx` (pnpm), `yarn dlx` (yarn), `aubx` (aube), or `nubx` (Nub):

```sh
<one-off runner> degit github:lotap/wunstart <project-dir> && cd <project-dir> && git init -b trunk
```

Or

Click “Use this template” on [the project’s GitHub repository](https://github.com/lotap/wunstart). A template copy creates a fresh repo with a single `Initial commit`, no fork relationship, and no shared history with the starter.

### Setup

1. **Set app identity.**

   The examples below use Bun, the default runtime and package manager.

   <details>
   <summary>For other runtimes and package managers:</summary>

   Only npm needs `--` before script flags (`npm run branch-env -- --yes`); Bun, Nub, pnpm, yarn, and aube take the args directly (`pnpm run branch-env --yes`, `nub run branch-env --yes`). Bare flags go to the manager, not the script. For one-off packages, use `npx` (npm), `pnpm dlx` (pnpm), `yarn dlx` (yarn), `aubx` (aube), or `nubx` (Nub) instead of `bunx`.
   </details>

   Interactive terminal:

   ```sh
   bun run app-identity   # set the project name and description
   ```

   Non-interactive:

   ```sh
   bun run app-identity --name <slug> [--description "<one line>"] --yes
   ```

   Run `bun run app-identity --help` to see all options.

   `--name` must be a lowercase slug of at most 63 characters. It can contain letters, digits, and hyphens, and must start and end with a letter or digit. `--description` is optional. Omit it to keep the current description, but a new app should set its own.

2. **Set up the dev environment.**

   `.env.development` holds secrets for local development, like JWT keys and the database password. Use them only in development and replace them before you deploy.

   ```sh
   bun run install-deps     # one-time per checkout: dependencies, git hooks
   ```

   > To switch package managers, use the `--pm` flag.
   >
   > ```sh
   > bun run install-deps --pm pnpm       # from Bun
   > npm run install-deps -- --pm pnpm    # from npm
   > ```
   >
   > Switching to pnpm (12.7+) may create `pnpm-workspace.yaml` to record build approvals. The switch generates it; it is not part of the Bun checkout. Older pnpm rejects the build-approval flags, so `install-deps` stops before changing anything.

   ```sh
    bun run branch-env       # per branch database and agent port, plus migrations
   ```

   Then serve it. The dev server blocks, so keep it running in its own terminal:

   ```sh
   bun run dev              # dev server on :3000 in every worktree
   ```

   > Agents use `bun run agent-dev start` instead. See “For agents” above.

   `branch-env` runs per branch. Run it again after a branch switch. It sets up that branch’s database and ports.

   Feature branches get their own database, for example `wunstart_feat_login_a1b2c3`. Trunk uses the `postgres` database from `.env.development`.

3. **Verify and commit.**

   To verify, open `http://localhost:3000` and confirm the root home renders. The marketing page is separate, at `/landing-page`.

   ```sh
   git add -A && git commit -m "Initial project setup"
   ```

4. **(Optional) Create a feature branch.**

   ```sh
   git checkout -b <branch>
   bun run branch-env
   ```

   `branch-env` sets up the new branch’s database and agent port. `DEV_PORT` stays `3000` unless you pinned it; `branch-env --dev-port <port>` stores the pin in `.env.local`, and later runs keep it. Restart `dev` whenever `DATABASE_URL` changes, like a branch switch or Postgres move, regardless of the port.

   > Agents run `bun run agent-dev start` after `branch-env`. It starts a new server for the new database instead of reusing a server on the old one.

---

If setup fails, run `bun run validate-setup`. It reports what is wrong and how to fix it.

### What runs on its own

The repo has some automated processes designed to make development easier. But they can result in some brittleness and unexpected behavior.

**On install.** Setting up dependencies runs the [`prepare` script](https://docs.npmjs.com/cli/v11/using-npm/scripts). It tells git to use the repo's own commit hook, described below, and it modifies the installed TypeScript and Oxlint copies, inside `node_modules` only, to add Effect checks. `install-deps` triggers it through a normal install, and so does any later `bun install`, `add`, or `remove`.

**The commit hook.** The hook blocks Rust changes that reach a commit without the rebuilt Wasm file alongside them. The kernel binary is committed so daily work never needs the Rust toolchain.

**The patched compiler.** The modified compiler is why `bunx tsc --version` shows an `+effect-tsgo` suffix and why the `@effect/language-service` block in `tsconfig.json` does anything at all. If Effect checks ever stop appearing, reinstall and look for the suffix.

**On a server start.** Starting the dev server or starting a new agent server reinstalls dependencies first, so switching branches or pulling never leaves the checkout broken. Reusing a running server skips that check.

**On a build.** A production build runs `vite-imagetools` and `sharp` over every `?responsive` image import and emits AVIF variants as static assets. Native `sharp` must be able to run where the build runs; it never ships to the Worker. There is no standalone build script: `bun run alchemy deploy --stage prod` is the first production build, so build-only failures surface there; `bun run check` does not build.

**Config files beat exports.** The dev server and the database scripts load `.env.development` then `.env.local`, and the files win over anything exported in the shell, with `.env.local` winning between the two. `branch-env` owns the per-worktree values there, like `DATABASE_URL`, ports, and mail URLs. Anything else you add survives beside them. So a `DATABASE_URL` exported from another checkout never leaks across, and overrides belong in `.env.local`, never in exports. The exception is the VPS cron scripts (`archive-old-activities`, `purge-auth-attempts`, `purge-restore-grants`, `scrub-expired-recovery-anchors`, `archive-expired-email-verifications`), which read an exported `DATABASE_URL` first (then `.env.local`, then `.env`) because production has no files.

**Double Effect reports are on purpose.** The typecheck `bunx tsc --noEmit` and the linter `bun run lint:check` share most of their Effect checks, so some findings appear in both. That overlap is on purpose. The typecheck runs 43 checks the linter cannot. Only errors fail the typecheck. Warnings and suggestions do not fail it.

### Customize

After setup, wunstart works like any other [TanStack Start](https://tanstack.com/start/latest) project.

**Read the in-repo docs.** With the dev server running, open `/docs`. It covers the stack, the local services (Mailpit, Drizzle Studio), and the app’s features. The page is dev-only — production builds omit the route and tree-shake the page implementation — so extend it freely: add a feature or reference panel under `src/routes/_dev/docs/-components/feature-explorer/` and list it in `feature-explorer.tsx`. Keep getting-the-checkout-running steps in this README and agent rules in `.agents/skills`; `/docs` describes the app you are building.

Example prompts for agents:

- Add my logo to the navbar
- Add an admin dashboard
- Add a mailing-list signup to the footer
- Setup this project to use worktrees
- Optimize the images on my landing page

### Static images

Committed images are optimized during the production build by `vite-imagetools` and `sharp`. AVIF is the only output format; quality defaults to 55 and can be set per image. JPEG, PNG, and WebP work as sources; animated GIFs are flattened to a still frame.

Put shared images in `src/assets/images/<domain>/` and page- or component-private images in a `-images/` folder beside the owner. Import with the `?responsive` marker:

```tsx
import {StaticImage} from '#/components/global/static-image.tsx'
import hero from './-images/hero.jpg?responsive'
import logo from '#/assets/images/brand/logo.png?responsive'

<StaticImage image={hero} alt="…" sizes="(width < 64rem) 100vw, 50vw" />
```

`StaticImage` sets the intrinsic width and height and renders the `srcset`. Pass a `sizes` value that matches the layout; it is required. `loading` defaults to lazy; use `loading="eager"` and `fetchPriority="high"` for the LCP image.

Each import also carries a build-time placeholder: a flat color or a two-stop gradient sampled from the image’s top and bottom rows. `StaticImage` paints it in the reserved box, so the space is never blank. It is tens of bytes per import, makes no request, and is skipped for images with alpha or under 200 px. Override it with `style`, or remove it with `style={{background: 'none'}}`.

The default ladder is 400, 640, 960, 1280, 1536, 1920, and 2560. Widths above the source are never generated. From 1080 px up a native width is kept even when it sits within 5% of a rung, so a full-width 1600 px source gets its own variant next to 1536; below 1080 a native width only earns a variant when it adds more than 5% over the previous rung. `?maxWidth=` caps the ladder; `?w=` replaces it; use one or the other:

```tsx
import banner from './-images/banner.jpg?maxWidth=3840&responsive'
import avatar from './-images/avatar.jpg?w=48;96&responsive'
import screenshot from './-images/screenshot.png?avifQuality=70&responsive'
```

`?maxWidth=3840` opts a full-bleed 4K image into a 3840 variant. A named `?w=` width above the source collapses to the source, so nothing upscales. `?avifQuality=` sets AVIF quality from 1 to 100; 55 is the default. Raise it for screenshots, diagrams, or fine text. The marker must be the last query parameter. `?quality` and `?format` are rejected, along with other imagetools directives.

`sharp` is native and runs during the build. In dev, the full variant set is generated the first time an image module loads, not one variant per request. Build and deploy where it can execute — locally or on CI with a compatible platform binary. `vite-imagetools` is a dev dependency, so the Worker serves prebuilt files and never runs image processing.

Images without `?responsive` remain normal Vite URL imports. Files in `public/` are not optimized: they are served as-is at the root path, and `?responsive` has no effect. Keep `public/` for stable-URL or unprocessed files.

### Testing

There is no product test suite yet.

Run `bun run check` for the full compliance gate: `fmt:check`, `lint:check`, `lint:tailwind`, `bunx tsc --noEmit`, `check:cookies`, `check:tokens`, and `db:check`, in that order and fail-fast. Run `check:cookies` or `check:tokens` alone to run that check by itself. Run `bun run fmt` first to apply formatting.

Linter rule tests run with `bun run test:lint`. Run them when you edit linter rules.

### Updating dependencies

Three things update three ways:

- **npm packages.** Update `package.json` and `bun.lock` with `bun update -i`, then `bun run install-deps`.
  - Caveats:
    - Keep `ua-parser-js` on v1. Version 2 relicensed from MIT to AGPL.
    - Keep TanStack Form on the v2 prerelease line, since the interactive updater lists the older v1 stable as an update. Don't take it.
    - Keep Drizzle ORM and Drizzle Kit on the v1 release-candidate line (currently rc.5). The updater lists the older 0.x stable as an update. Don't take it. After a kit bump, run `db:up` then `db:generate` and expect no schema changes.
    - Keep the `solid-js` override at 1.9.17. The TanStack devtools are Solid-based, and without the override Bun installs nested copies that warn in the browser console about duplicate Solid instances and undisposed computations. The app itself is React. Remove the override only when a clean install resolves one copy.
- **Skills.** `.agents/skills` holds repo-owned skills (`wunstart`, `wunshot`) plus managed skills listed in `skills-lock.json`. `npx skills check` shows what has drifted. `npx skills update` refreshes the managed entries only.
- **Lint rules:**
  - _Anti-slop_ in `tools/linters/anti-slop/`. Paste this to an agent:
    ```
    Update anti-slop to latest while preserving local customizations.
    ```
    The agent identifies the revision and records it in `UPSTREAM.md`. Name a specific commit only to port selected fixes instead of everything.
  - _React Doctor_. `bun update oxlint-plugin-react-doctor` is the whole update. The merge loop at the top of `oxlint.config.ts` applies the new rules on the next lint, with nothing else to run. You only step in for two edge cases. Both are visible in `bun run lint:check` output: a brand-new upstream set worth merging, or a renamed rule ID referenced in `doctor.config.json`. The `improve-react` scanner runs at `@latest`, so it needs no update.

### Deployment

Before deploying:

- **Rotate token secret key rings when this release changes token derivation.** Each `*_SECRETS` binding is a versioned JSON ring: `current` signs new tokens, `previous` entries verify, and keys have no runtime TTL. A deploy that changes a token’s HKDF `info` string, payload shape, or a secret value under an existing key id must rotate affected rings to a new `current` key id and remove the old key id in the same deploy. Keeping the old key id charges stale access, refresh-entry, and Anon tokens as invalid credentials (an unreadable grace token is not charged), which can ban a shared NAT and block sign-in. Verify a pre-deploy token lands in the `unknown-key-id` rotation path. Key ids are unique across each ring and capped at `MAX_TOKEN_KEY_ID_BYTES` serialized JWT `kid` header bytes; rings must be distinct per token purpose, environment, and database. `HASHER_SHARD_SECRET` is a single independent HMAC-SHA-256 key for pre-auth AuthHasher DO shard names (not a ring, and never shared with a token ring). `bun run generate-secrets --out .env.production.local` writes fresh rings plus `HASHER_SHARD_SECRET` encrypted with Varlock local encryption (`--encrypt` converts schema-declared sensitive plaintext values in place); `--push-provider` copies the local values into the active provider through `.secrets-adapter.json`; `--rotate` moves each token current into `previous` and adds a fresh current; `--rotate-hasher` replaces `HASHER_SHARD_SECRET`; use `--retire <kid>` to remove an old token key id once its tokens have expired. Once `.env.provider` is active and a `.secrets-adapter.json` command adapter is configured, the rotation commands read current values through Varlock and write changed values through that adapter. Rotating `HASHER_SHARD_SECRET` remaps pre-auth shards, which is harmless because AuthHasher is stateless. `bun run check:tokens` checks ring parsing, pair binding, per-purpose config, and grace-token round-trip with fixed in-process test secrets rather than deployment env values, and `bun run check:cookies` exercises the maximum key id against the cookie budget.
- **Keep auth and Anon cookies host-only.** Production sets `__Host-Http-` cookies: `Secure`, `HttpOnly`, `Path=/`, and no `Domain`, so the browser sends them only to the exact host. A production build rejects `VITE_COOKIE_DOMAIN`: Vite loads `.env.local` in the build too, and the value would inline into the Worker and switch cookies to `__Http-` subdomain sharing. Production stays host-only until the access JWE binds the session; development does not need the setting.
- **Trust the client IP.** The request boundary reads `cf-connecting-ip`, which Cloudflare overwrites, then the runtime socket address. The socket fallback assumes a directly exposed Node process: behind a local proxy it is the proxy’s address, so a proxied deployment must supply `cf-connecting-ip` until the per-platform source setting lands. Production rejects the request with 503 when neither yields a valid client IP rather than inventing one; development falls back to loopback so the app stays usable.

Email needs two values in the deployed Worker environment:

- `APP_URL` — the public origin, for example `https://your-domain.com`. It builds the wordmark, footer URL text, sign-up address, and account recovery and reactivation addresses in email, and the email boundary rejects any rendered `href`/`src` outside that origin. Trailing slashes are trimmed from the built account addresses. The stack derives it from the deployed Worker URL; in development the forwarder passes the public port.
- `EMAIL_FROM` — a sender address verified for that domain. Production reads it from the deploy env layers (`.env.production`, a provider layer, or exported shell env) and rejects the template sender; development defaults to `noreply@wunstart.com` and can be overridden in `.env.local`.

The email transport slots (`EMAIL_TRANSPORT_PRIMARY`, `_SECONDARY`, `_TERTIARY`) select the fallback chain; the default is `sendemail` on production and Mailpit in development. See the deploy guide.

_By default, the auth module deploys a hashing method ([Argon2](https://en.wikipedia.org/wiki/Argon2)) using [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/). To use a different architecture, use a different hashing algorithm._

Alchemy owns deployment from code: `alchemy.run.ts` and `src/infra/` declare the Worker, managed Postgres, secrets, bindings, the custom domain, cron, and migrations. The deployed entry is `bun run alchemy deploy --stage prod`; the package script is the isolated CLI wrapper. For `plan` and `deploy`, the wrapper resolves and validates the deploy environment through Varlock: the committed `.env.schema` declares names, presence, simple types, and sensitivity, and layers optional production files in precedence order — `.env.production` (tracked non-secrets), `.env.production.local` (gitignored Varlock-encrypted values, device-bound), and `.env.provider` (tracked Varlock provider references). The Varlock wrapper never loads `.env.local` or `.env.development` for deploy values; shell exports still win for CI, and token-ring validation, hasher-secret checks, email-selection, and secret-distinctness checks stay in the app. `plan`/`deploy` and `generate-secrets` reject plaintext assignments to `@sensitive` items in `.env.production`, `.env.production.local`, and `.env.provider`; use encrypted `varlock("local:…")` values, provider resolvers, or references. No `set -a`/sourcing step is needed: `bun run alchemy plan --stage prod` works in fish, zsh, or bash. Upgrade from the encrypted local file to a shared/CI provider by adding `.env.provider` (it overrides matching local values), installing the matching Varlock plugin, and adding any bootstrap credential declaration to `.env.schema` (its encrypted value stays in `.env.production.local` or the runner environment). Deploy still resolves all active layers; to make `generate-secrets` push or rotate provider-backed values, add a tracked `.secrets-adapter.json` command adapter (JSON write request on stdin; see [/docs?panel=guide.deployment](/docs?panel=guide.deployment)). Provider-mode generator mutations require that adapter; without one, update provider values through its own tooling. Wrangler is not part of the deploy path.

The production path — profiles, the account state store, PlanetScale and Hyperdrive, read-only production Studio access (`db:studio:prod`), secrets, the domain, email slots, and the guarded migration fallback — is documented end to end in [/docs?panel=guide.deployment](/docs?panel=guide.deployment).

## Git worktrees (for parallel work)

Use additional worktrees only when you need to work on more than one thing at a time, such as two branches or two agents in parallel. For a single new project, the Clone and Setup steps are enough.

<details>
<summary>Worktree layout setup</summary>

The main checkout owns the repository in `.git`; in this project that is `trunk/`. Each additional branch lives in its own sibling folder as a linked worktree; all of them share the same Git storage. Use `git worktree remove`, never `rm -rf`, to remove one.

Creating a worktree includes provisioning it — it is not usable until these commands finish, so run them in the same step:

```sh
git worktree add -b <branch> ../<branch> trunk   # new branch
git worktree add ../<branch> <branch>            # existing branch
cd ../<branch>
bun run install-deps --yes
bun run branch-env --yes
bun run validate-setup
```

A branch name always maps to the same database and preferred agent port. `branch-env` keeps that port only for this worktree’s live shared agent server on the same branch database. If it is busy or belongs to a stale or foreign server, it picks the next free one. Warnings from `validate-setup` are not failures; a failing check means the checkout is not ready.

OpenCode can create a worktree for you. `opencode.json` sets `worktree.directory` to `..`, so a worktree created from OpenCode appears beside `trunk` like the manual ones. OpenCode then runs the project’s startup script; set it once in the project’s settings to `bun run install-deps --yes && bun run branch-env --yes` (finish with `bun run validate-setup`), so a worktree created from OpenCode is provisioned automatically. The startup script is stored in OpenCode, not in `opencode.json`, so it does not travel with the repository. Start OpenCode from `trunk`; it is the main checkout.

You can also keep shared caches and scratch files in the parent folder. The layout works without them:

- `.shared-wasm-cache/` is an optional place to keep a rebuilt wasm kernel when you edit `crates/`. Run `bun run build:wasm` once, copy `src/durable-objects/argon2-do-hasher.wasm` into this directory, then copy it into each worktree that needs it and commit it. Builds still use the committed kernel.
- `.shared-cargo-target/` is a directory for `CARGO_TARGET_DIR`. Point the variable there from your shell to share Rust dependencies across worktrees. Everything works without it.
- `.tmp/` is for cross-worktree scratch files, such as screenshots to compare across branches. Branch-local scratch stays in each checkout’s own `.tmp/`.

A branch’s environment comes from its git branch, not its folder. Renaming the folder changes nothing. If you repurpose a worktree for another branch, re-run `branch-env`.

Each worktree has its own setup. Run `install-deps` and `branch-env` inside it. Run `app-identity` once on `trunk` before creating worktrees so all worktrees use the same identity. Never re-run it per worktree.

Feature branches get their own database, for example `wunstart_<branch>_<6hex>`, which `branch-env` generates from the sanitized branch name. Trunk uses the `postgres` database from `.env.development`. Two agents in two worktrees usually get separate databases and agent ports. Dev servers all default to `:3000`, so run one at a time. `--dev-port` is the rare override.

If a worktree already has its own Postgres container, `branch-env` reuses or restarts it. Otherwise it uses a reachable Postgres at the `DATABASE_URL` from `.env.development`, normally `localhost:5432`, with no new container, or starts its own stack on a free port. `branch-env --dry-run` prints the plan and ports without changing anything, but it does not check the credentials of the shared Postgres, so it cannot tell you in advance whether it will use the shared database or start its own.

`branch-env` writes per-worktree overrides to the gitignored `.env.local`. The dev server, `db:*` scripts, and `validate-setup` read that file.

`branch-env` manages `DATABASE_URL`, `DEV_PORT`, `AGENT_DEV_PORT`, `MAILPIT_URL`, `VITE_COOKIE_SUFFIX`, and `ALCHEMY_STAGE`. Other keys you add — including `EMAIL_FROM` — survive re-runs. Delete `.env.local` and re-run `branch-env` to regenerate the managed keys. The dev server uses `DEV_PORT`, `3000` by default. Agents use `AGENT_DEV_PORT`. A worktree created before agent-dev existed needs one `bun run branch-env` run to add `AGENT_DEV_PORT` and keep a valid `DEV_PORT` (invalid or agent-range values are repaired to `3000`); one created before dev cookie namespacing gets `VITE_COOKIE_SUFFIX` on the next run. `validate-setup` reports the missing key.

When you finish the branch, follow Teardown below: stop this worktree’s agent servers, drop the database, then run `docker compose down`. Never pass `-v` when storage is shared. Then from `trunk`, remove the worktree with `git worktree remove <path>`. Find the path with `git worktree list`.

</details>

## Teardown

1. **Stop the dev servers.** Press Ctrl-C in the terminal where `dev` runs. Then run `bun run agent-dev stop-all`. It stops this worktree’s agent servers and reaps orphaned workerd processes. Agents skip this step. Servers exit on their own after 15 minutes idle, so agents leave them running.

2. **Drop the branch database.** The name is `wunstart_<branch>_<6hex>`, where `<branch>` is the sanitized branch name. The exact name is in `branch-env`’s plan output or in the `DATABASE_URL` value in `.env.local`. Skip this on trunk. Trunk uses the `postgres` database from `.env.development`, and you must not drop it.

   From the worktree that runs the container:

   ```sh
   docker compose exec postgres psql -U postgres -c 'DROP DATABASE "wunstart_<branch>_<6hex>"'
   ```

   Or run the command against any running Postgres container. Find the container name with `docker ps`:

   ```sh
   docker exec <postgres-container> psql -U postgres -c 'DROP DATABASE "wunstart_<branch>_<6hex>"'
   ```

3. **Stop this worktree’s stack.** This leaves the data volumes in place:

   ```sh
   docker compose down
   ```

   `docker compose down -v` also deletes this worktree’s data volume. Only run it on a stack that belongs to this worktree, never when the Postgres container is shared.

## Project structure

<!-- Directories first, then files, both alphabetical. List a file only when it is a stable landmark: an entry point, a shared utility, or a name that carries a rule. Do not list per-feature files or skill contents. -->

```
.agents/skills/                # Agent guidance (contents never listed)
crates/
└── argon2-do-hasher/          # Rust/Wasm Argon2id kernel for AuthHasher DO
public/
├── email/                     # Served email wordmark asset
├── fonts/                     # Committed webfonts
├── _headers                   # Static-asset security headers
├── favicon.svg                # Site icon
├── llms.txt                   # Stable public agent-facing summary
└── theme-init.js              # Pre-paint theme initializer
src/
├── assets/
│   └── images/                # Shared committed images, optimized to AVIF at build time
├── components/
│   ├── architecture/          # Framework/route diagrams shared by docs + landing preview
│   ├── auth/                  # Auth forms, recovery/resend UI, drawers, identity cache
│   ├── form-fields/           # Shared form field components
│   ├── global/                # App shell + domain-agnostic components (incl. static-image.tsx)
│   └── ui/                    # shadcn components
├── contexts/                  # React context providers (theme, etc.)
├── db/
│   ├── helpers/               # Table factories, query/archive helpers, validators
│   ├── migrations/            # Drizzle-generated SQL migrations
│   ├── models/                # Per-domain schemas, queries, validations, cascades
│   ├── ops/                   # Effect-based business operations (auto activity logging)
│   └── index.ts               # Effect-wrapped Drizzle client
├── durable-objects/           # AuthHasher DO: class + committed wasm kernel
│   ├── argon2-do-hasher.wasm  # committed kernel, rebuild via `bun run build:wasm`, never hand-edit
│   └── auth-hasher.ts         # DO class (password hashing via Wasm)
├── email/
│   ├── templates/             # React Email templates
│   ├── transports/            # Mailpit (dev) + prod transports
│   ├── layer.ts               # Dev/prod email layer wiring
│   └── service.ts             # EmailService Effect service
├── hooks/                     # Shared client hooks (forms, localStorage query)
├── infra/                     # Alchemy deployment: Website, DB, Hyperdrive, email bindings, secrets
├── integrations/
│   └── tanstack-query/        # Query client setup + devtools
├── isomorphic/                # Shared validation schemas (server + client)
├── lib/                       # Shared utilities
│   └── static-images.ts       # ?responsive ladder, overrides, placeholder, import type
├── middleware/                # Request/function middleware (auth, rate-limit, CSRF)
├── routes/                    # File-based routing; <segment>/route.tsx, (<page>)/index.tsx, private -components/ -hooks/ -utils/ -content/ -images/
├── scripts/                   # Runnable task scripts (retention crons, cookie/token checks)
├── server-fns/                # TanStack Start server functions
├── app-info.ts                # Committed app identity (name/description; managed by app-identity)
├── routeTree.gen.ts           # Generated dev route tree (don’t hand-edit); production tree in .tanstack/
├── router.tsx                 # Router factory (wired to TanStack Query)
├── server.ts                  # Cloudflare Workers entry point
├── start.ts                   # createStart app factory + middleware
└── styles.css                 # Tailwind v4 theme tokens
tools/
├── git-hooks/
│   └── pre-commit             # Staged-wasm guard for crates/ edits
├── helpers/                   # Neutral TS libraries shared by phases and checks
├── linters/
│   ├── anti-slop/             # Type-assertion + slop-pattern rules
│   ├── shared/                # Shared ESTree/source helpers for custom rules
│   ├── tailwind/              # Tailwind IntelliSense diagnostics
│   ├── wunshot/               # DB conformity rules
│   └── wunstart/              # App-wiring conformity rules
├── pkg-scripts/               # Executable entries, run via package scripts
├── secrets/                   # Production secret rotation, local encryption, deploy plaintext policy, generic provider adapter
└── setup/
    ├── app-identity/          # Project identity phase (stateless, dependency-free)
    ├── branch-env/            # Branch environment phase
    └── install-deps/          # Checkout dependency phase
.env.schema                    # Varlock deploy-time env contract (local encrypted or provider layers)
AGENTS.md                      # agent instructions, read first
CONTEXT.md                     # product glossary for agents
alchemy.run.ts                 # Alchemy stack entry point
compose.yaml                   # Postgres 16 + Mailpit for local dev
drizzle.config.ts              # drizzle-kit config (db:* scripts use the default path)
package.json                   # scripts (run everything through these) + managed identity fields
```

## License

MIT. See [LICENSE](./LICENSE). Third-party code, including shadcn/ui components and fonts, keeps its own license.

## Liability and security

All code is provided as-is. It comes with no claim or guarantee of legal compliance for personally identifiable information (PII), data handling, or any other regulations. You are responsible for complying with the laws that apply where you operate your application.

We make no promises about security. The authors are not responsible if a vulnerability, exploit, or any form of data processing leaks or exposes data. You are responsible for reviewing all code used to serve your users.

## Contributing

Wunstart has a benevolent dictator for life (BDFL) for now.

The maintainer does not accept external PRs while the project is in early development.

You can [file an issue](https://github.com/lotap/wunstart/issues) or fork the project.
