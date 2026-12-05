# `@hyperttp/auth`

[English](https://github.com/IT-IF-OR/hyperttp-auth) · [Русский](https://github.com/IT-IF-OR/hyperttp-auth/blob/main/lang/ru/README.md)

Protocol-agnostic authentication plugin for **outgoing** Hyperttp requests.

It attaches dynamic credentials without requiring applications to copy tokens into every request. The plugin runs in the blocking `START` phase, so authentication can run before later crypto, cache, or inflight plugins.

> This package attaches outgoing credentials only. It does **not** authenticate inbound `core.listen()` requests or reject TCP connections; enforce inbound authentication in your server/protocol receiver.

## Install

```sh
bun add @hyperttp/auth @hyperttp/types
```

The current peer dependency is `@hyperttp/types ^0.5.8`. Examples assume an already configured Hyperttp `client`; `session`, `secretStore`, and `env` are application-owned credential providers. Do not register the plugin twice if your client already installs it.

## REST credentials

### Bearer token

```ts
import { withAuth } from "@hyperttp/auth";

client.use(
  withAuth({
    allowedOrigins: ["https://api.example.com"],
    rest: {
      type: "bearer",
      getToken: () => session.accessToken,
      // Optional: a non-secret cache/inflight scope.
      getCacheKey: () => `tenant:${session.tenantId}:user:${session.userId}`,
    },
  }),
);
```

### Basic authentication

```ts
client.use(
  withAuth({
    allowedOrigins: ["https://api.example.com"],
    rest: {
      type: "basic",
      username: "service",
      getPassword: () => secretStore.get("service-password"),
    },
  }),
);
```

### API key

```ts
client.use(
  withAuth({
    allowedOrigins: ["https://api.example.com"],
    rest: {
      type: "api-key",
      location: "header", // or "query"
      name: "x-api-key",
      getValue: () => env.API_KEY,
    },
  }),
);
```

`rest` expects an object input; existing `headers` are optional, while query API keys require a string `url`. Built-in credentials copy the request/input and replace the matching header case-insensitively or the named query parameter. They do not mutate the original request; custom `apply` callbacks are responsible for their own mutation policy.

## Custom protocol adapter

The core auth plugin does not assume a request has HTTP headers. Use `apply` for gRPC metadata, signed protocols, or another transport-specific shape:

```ts
client.use(
  withAuth({
    protocol: "grpc",
    apply: async (request) => {
      const input = request.input as { metadata?: Record<string, string> };
      return {
        ...request,
        input: {
          ...input,
          metadata: {
            ...input.metadata,
            authorization: `Bearer ${await session.getAccessToken()}`,
          },
        },
      };
    },
  }),
);
```

Use `shouldAuthenticate(request, requestContext)` to selectively opt out of authentication. The adapter example assumes your protocol accepts string metadata. Without `protocol`, a custom adapter can run for any protocol; without `allowedOrigins`, it has no origin restriction. Set those restrictions or enforce equivalent checks in the adapter. Returning `void` keeps the current request.

### Callback timing and promises

`shouldAuthenticate`, `getCacheKey`, credential providers, and `apply` may return either a direct value or a promise/thenable. Direct-return hooks stay synchronous through `onRequest`: the hook returns the authenticated request directly when every participating callback is synchronous. If any callback is async, `onRequest` returns a promise and preserves the same callback order: predicate, identity, built-in credentials, then custom `apply`.

Credential providers are invoked fresh for each eligible request; identity providers run only when a request context is available. Values are never cached. Exceptions thrown while `onRequest` evaluates a callback are surfaced as a rejected promise rather than thrown synchronously.

## Origin and cache safety

- Built-in credentials require a non-empty HTTP(S) `allowedOrigins` list and apply only to REST. Only matching absolute URLs receive credentials; relative URLs are skipped. Origins cannot contain userinfo, paths, queries or fragments. Redirect safety must be enforced by the sender/transport, not this plugin.
- `getCacheKey()` is saved to `RequestContext.state` under `AUTH_IDENTITY_STATE_KEY`. Cache/inflight integrations must explicitly include this scope in their keys and exclude credentials. Never serialize the entire authenticated input into a cache key. Without a safe identity scope, skip caching/deduplication of authenticated requests. This package cannot change another plugin’s default keys.
- Never return access tokens, passwords, or API keys from `getCacheKey()`: `RequestContext.state` is intended for cross-plugin coordination and may be observed by logging or metrics integrations.
- The plugin does not log credential values.

## Core configuration

`withAuth()` loads `context.config.auth` during `setup()`. Explicit options passed to `withAuth(options)` take precedence as a whole, rather than merging. Without either source the plugin is inactive. A configured object must supply built-in credentials or `apply`; invalid configuration throws `TypeError`.

Credential selection is `rest` → `credentials` → `bearer` (first defined). `bearer` is shorthand for `{ getToken }`; API keys supplied via `credentials` use a header, while `rest` supports `location: "header" | "query"`. Top-level `getCacheKey` takes precedence over a credential-level `getCacheKey`. Missing/empty Bearer tokens and API keys leave the request unchanged; Basic requires a non-empty username and a non-null password (an empty password is allowed).

Register auth before crypto/cache/inflight plugins in the same phase: `START` alone does not guarantee ordering within that phase.

## Scope

The initial version provides credential attachment and identity propagation. Token refresh, single-flight refresh coordination, and protocol-specific server authentication are intentionally outside the current API.

### Conservative authentication defaults

`@hyperttp/auth` marks participating requests with the non-secret
`RequestContext.state["@hyperttp/auth.applied"]` boolean, including custom adapters.
Register auth before cache/inflight. Authenticated requests bypass default cache
and inflight keys. To opt in, supply a credential-free key and a stable non-secret
identity; cache and inflight refuse requests marked by auth without identity
even with a custom key. Do not return credentials from key callbacks. Manually supplied query
or nonstandard header credentials cannot be detected universally: disable these
plugins or configure safe scoped keys explicitly.

## Public API

Runtime exports: `withAuth`, `AUTH_IDENTITY_STATE_KEY`. Types: `AuthPluginOptions`, `AuthApply`, `AuthApplyContext`, `AuthCredentials`, `RestCredentials`, `BearerCredentials`, `BasicCredentials`, `ApiKeyCredentials`, `ValueProvider`, and `MaybePromise`. Internal credential helpers are not exported from the package entry point.

## Testing

Install development dependencies with `bun install`. The existing `bun run test` command is unchanged.

```sh
bun run test:node
bun run test:bun
bun run test:deno
bun run test:browser
bun run test:all
```

All four commands run the full shared `tests/**/*.test.ts` suite. The browser command uses Vitest Browser Mode with Playwright in real headless Chromium, not a DOM emulator or Node API polyfills. `test:all` runs Node.js, Bun, Deno, then Chromium sequentially and stops on the first failure. The browser runner itself uses Node.js.

Prerequisites: Node.js, Bun, Deno, and Playwright Chromium with its system dependencies. After `bun install`, provision Chromium if it is not already cached:

```sh
bunx playwright install chromium
```

Vitest and `@vitest/browser-playwright` are matched at `5.1.2`. Deno runs Vitest with Node compatibility, full permissions (`-A`), and the existing manually installed `node_modules`. No tests are skipped for a runtime.

## License

[MIT](./LICENSE)
