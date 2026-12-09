# onesovereign-engine-v2

Bun + Express 5 + Prisma 7 (Postgres) + Zod 4 + pino. Class-based modules wired with constructor injection.

## Run

```sh
cp .env.example .env        # fill DATABASE_URL and JWT_SECRET
bun install                 # also runs `prisma generate`
bun run db:migrate          # apply migrations to your local Postgres
bun run dev                 # http://localhost:3000/api/v1/health
```

| Script                               | What it does                  |
| ------------------------------------ | ----------------------------- |
| `bun run dev`                        | Watch mode, pretty logs       |
| `bun run start`                      | Production start, JSON logs   |
| `bun test`                           | Tests (no database needed)    |
| `bun run type-check`                 | `tsc --noEmit`                |
| `bun run lint`                       | ESLint + Prettier, with fixes |
| `bun run db:generate` / `db:migrate` | Prisma client / migrations    |

## Layout

```
src/
  index.ts            entry: config -> container -> app -> listen -> graceful shutdown
  config.ts           env vars, validated with zod (startup fails on a bad value)
  logger.ts           pino (pretty in development, JSON otherwise)
  container.ts        composition root: the only place that calls `new`
  app.ts              express app: request logs + id, helmet, cors, json, routes, errors
  errors/app-error.ts throw `new AppError(status, code, message)` from any layer
  http/parse-body.ts  zod body parsing -> 400 on bad input
  middleware/         error handler, AuthMiddleware
  db/prisma.ts        Prisma client with the pg adapter
  ai/openai-client.ts OpenAI structured-output wrapper (created only when OPENAI_API_KEY is set)
  modules/auth/       example module: repository -> service -> controller -> routes
  generated/          Prisma client output (gitignored)
```

## How a module works

Each layer is a class that gets its dependencies through its constructor. It never creates them itself:

```
Repository(prisma)  ->  Service(repository, ...)  ->  Controller(service)  ->  routes(controller)
```

- **Repository**: database access only. Export a type for it and a `Prisma...` class, so tests can pass an in-memory fake (see `test/helpers/in-memory-user-repository.ts`).
- **Service**: business rules. Throws `AppError` for expected failures.
- **Controller**: parses the request with `parseBody`, calls the service, and sends the response. Write handlers as arrow properties (`login = async (req, res) => {...}`) so `this` works when Express calls them.
- **Routes**: a function that takes the controller and returns a `Router`.

Express 5 passes errors from async handlers to the error handler, so you don't need try/catch in controllers.

### Add a module

1. Create `src/modules/<name>/` with `<name>.repository.ts`, `<name>.service.ts`, `<name>.controller.ts` and `<name>.routes.ts`.
2. In `src/container.ts`, create them in order and add the controller to the returned object.
3. In `src/app.ts`, mount the routes: `app.use('/api/v1/<name>', <name>Routes(container.<name>Controller))`.
4. For tests, add the repository to `RepositoryOverrides` in `src/container.ts` and write an in-memory fake in `test/helpers/`.

## Errors

Every error response has this shape: `{ "error": { "code": "...", "message": "..." } }`. An unknown error is logged with its details and returned as a generic 500.
