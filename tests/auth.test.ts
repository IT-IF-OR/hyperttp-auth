import type { HyperProtocolName, IHyperCore, RequestContext, SendRequest } from "@hyperttp/types";
import { applyCredentials, isAllowedOrigin, normalizeOrigins } from "../src/auth.js";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { AUTH_IDENTITY_STATE_KEY, withAuth } from "../src/index.js";
import type { AuthPluginOptions, MaybePromise } from "../src/types.js";

function thenable<T>(value: T): PromiseLike<T> {
  return { then: (resolve, reject) => Promise.resolve(value).then(resolve, reject) };
}

function request(input: Record<string, unknown>, protocol = "rest"): SendRequest {
  return { protocol, input };
}

function context(): RequestContext {
  return {
    requestId: "request-1",
    startTime: Date.now(),
    meta: {},
    state: {},
  };
}

describe("withAuth", () => {
  it("accepts canonical custom protocol names and restricts the adapter to that protocol", async () => {
    expectTypeOf<AuthPluginOptions["protocol"]>().toEqualTypeOf<HyperProtocolName | undefined>();
    const protocol: HyperProtocolName = "custom-rpc";
    const plugin = withAuth({
      protocol,
      apply: (current) => ({ ...current, input: { authenticated: true } }),
    });

    expect(await plugin.onRequest?.(request({}, protocol))).toMatchObject({
      protocol,
      input: { authenticated: true },
    });
    expect(await plugin.onRequest?.(request({}, "other-rpc"))).toBeUndefined();
  });

  it("requires a trusted origin for built-in credentials", () => {
    expect(() => withAuth({ bearer: { getToken: () => "secret" } })).toThrow("allowedOrigins");
  });

  it("rejects built-in credentials on non-REST protocols", () => {
    expect(() =>
      withAuth({
        protocol: "grpc",
        allowedOrigins: ["https://api.example.com"],
        bearer: { getToken: () => "secret" },
      }),
    ).toThrow("REST only");
  });

  it("does not attach shorthand Bearer credentials to gRPC", async () => {
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      bearer: { getToken: () => "secret" },
    });
    expect(
      await plugin.onRequest?.(request({ url: "https://api.example.com" }, "grpc")),
    ).toBeUndefined();
  });

  it("loads config.auth during setup and prefers explicit options", async () => {
    const configured = {
      allowedOrigins: ["https://api.example.com"],
      bearer: { getToken: () => "config" },
    };
    const plugin = withAuth();
    plugin.setup?.({ config: { auth: configured }, core: {} as IHyperCore });
    expect(await plugin.onRequest?.(request({ url: "https://api.example.com" }))).toMatchObject({
      input: { headers: { authorization: "Bearer config" } },
    });
    const explicit = withAuth({ ...configured, bearer: { getToken: () => "explicit" } });
    explicit.setup?.({ config: { auth: configured }, core: {} as IHyperCore });
    expect(await explicit.onRequest?.(request({ url: "https://api.example.com" }))).toMatchObject({
      input: { headers: { authorization: "Bearer explicit" } },
    });
  });

  it("is inactive without explicit options or config.auth", async () => {
    const plugin = withAuth();
    plugin.setup?.({ config: {}, core: {} as IHyperCore });
    expect(await plugin.onRequest?.(request({ url: "https://api.example.com" }))).toBeUndefined();
  });

  it.each(["users", "./users", "../users", "/users"])(
    "preserves query API key path %s",
    async (path) => {
      const result = await applyCredentials(request({ url: `${path}?page=1#section` }), {
        type: "api-key",
        name: "key",
        getValue: () => "a b",
        location: "query",
      } as import("../src/types.js").RestCredentials);
      expect(result.input).toEqual({ url: `${path}?page=1&key=a+b#section` });
    },
  );
  it("adds a Bearer token without mutating the original request", async () => {
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      rest: { type: "bearer", getToken: () => "access-token" },
    });
    const original = request({
      url: "https://api.example.com/me",
      headers: { accept: "application/json" },
    });

    const result = await plugin.onRequest?.(original, undefined, context());

    expect(result).toMatchObject({
      input: {
        headers: {
          accept: "application/json",
          authorization: "Bearer access-token",
        },
      },
    });
    expect(original.input).toEqual({
      url: "https://api.example.com/me",
      headers: { accept: "application/json" },
    });
  });

  it.each([
    ["Headers", new Headers({ accept: "application/json" })],
    ["header tuples", [["accept", "application/json"]]],
  ] as const)("preserves %s when adding credentials", async (_kind, headers) => {
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      rest: { type: "bearer", getToken: () => "access-token" },
    });

    const result = await plugin.onRequest?.(
      request({ url: "https://api.example.com/me", headers }),
    );

    expect(result).toMatchObject({
      input: {
        headers: {
          accept: "application/json",
          authorization: "Bearer access-token",
        },
      },
    });
  });

  it.each(
    [
      { Authorization: "old", AUTHORIZATION: "older", accept: "application/json" },
      [
        ["Authorization", "old"],
        ["AUTHORIZATION", "older"],
        ["accept", "application/json"],
      ],
      new Headers({ Authorization: "old", accept: "application/json" }),
    ].map((headers) => [headers] as const),
  )("replaces authorization case-insensitively without mutating headers", async (headers) => {
    const original = request({ url: "https://api.example.com", headers });
    const before = headers instanceof Headers ? Array.from(headers) : structuredClone(headers);
    const result = await applyCredentials(original, {
      type: "bearer",
      getToken: () => "fresh",
    });
    expect(result.input).toEqual({
      url: "https://api.example.com",
      headers: { accept: "application/json", authorization: "Bearer fresh" },
    });
    expect(headers instanceof Headers ? Array.from(headers) : headers).toEqual(before);
  });

  it("copies only own enumerable headers and preserves value conversion", async () => {
    const headers = Object.create({ inherited: "ignored" });
    Object.assign(headers, { accept: "application/json", count: 42, absent: null });
    Object.defineProperty(headers, "hidden", { value: "ignored", enumerable: false });
    let conversions = 0;
    headers.Authorization = {
      toString() {
        conversions++;
        return "old";
      },
    };
    const result = await applyCredentials(request({ headers }), {
      type: "bearer",
      getToken: () => "fresh",
    });
    expect(result.input).toEqual({
      headers: { accept: "application/json", count: "42", authorization: "Bearer fresh" },
    });
    expect(conversions).toBe(1);
  });

  it("uses direct returns for synchronous callbacks while applyCredentials remains promise-based", async () => {
    const events: string[] = [];
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      bearer: {
        getToken: () => {
          events.push("token");
          return "fresh";
        },
        getCacheKey: () => {
          events.push("identity");
          return "tenant:7";
        },
      },
      shouldAuthenticate: () => {
        events.push("should");
        return true;
      },
      apply: (current, { requestContext }) => {
        events.push(`apply:${requestContext?.state[AUTH_IDENTITY_STATE_KEY]}`);
        return current;
      },
    });
    const requestContext = context();
    const direct = plugin.onRequest?.(
      request({ url: "https://api.example.com/me" }),
      undefined,
      requestContext,
    );

    expect(direct).not.toBeInstanceOf(Promise);
    expect(direct).toMatchObject({ input: { headers: { authorization: "Bearer fresh" } } });
    expect(events).toEqual(["should", "identity", "token", "apply:tenant:7"]);
    expect(requestContext.state).toEqual({
      [AUTH_IDENTITY_STATE_KEY]: "tenant:7",
      "@hyperttp/auth.applied": true,
    });
    await expect(
      applyCredentials(request({}), { type: "bearer", getToken: () => "fresh" }),
    ).resolves.toMatchObject({ input: { headers: { authorization: "Bearer fresh" } } });
  });

  it("preserves callback ordering and identity state with async providers and thenables", async () => {
    const events: string[] = [];
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      bearer: {
        getToken: () => {
          events.push("token");
          return Promise.resolve("fresh").then((value) => {
            events.push("token:resolved");
            return value;
          });
        },
        getCacheKey: () => {
          events.push("identity");
          return Promise.resolve("tenant:7").then((value) => {
            events.push("identity:resolved");
            return value;
          });
        },
      },
      shouldAuthenticate: () => {
        events.push("should");
        return Promise.resolve(true).then((value) => {
          events.push("should:resolved");
          return value;
        });
      },
      apply: (current, { requestContext }) => {
        events.push(
          `apply:${requestContext?.state[AUTH_IDENTITY_STATE_KEY]}:${requestContext?.state["@hyperttp/auth.applied"]}`,
        );
        return Promise.resolve(current).then((value) => {
          events.push("apply:resolved");
          return value;
        });
      },
    });
    const requestContext = context();

    await expect(
      plugin.onRequest?.(request({ url: "https://api.example.com/me" }), undefined, requestContext),
    ).resolves.toMatchObject({ input: { headers: { authorization: "Bearer fresh" } } });
    expect(events).toEqual([
      "should",
      "should:resolved",
      "identity",
      "identity:resolved",
      "token",
      "token:resolved",
      "apply:tenant:7:true",
      "apply:resolved",
    ]);
  });

  it("rejects asynchronous hook results for synchronous callback exceptions", async () => {
    const plugin = withAuth({
      protocol: "grpc",
      shouldAuthenticate: () => {
        throw new Error("predicate failed");
      },
      apply: () => undefined,
    });

    const result = plugin.onRequest?.(request({}, "grpc"));
    expect(result).toBeInstanceOf(Promise);
    await expect(result).rejects.toThrow("predicate failed");
  });

  it("rejects identity-provider errors without marking the request as authenticated", async () => {
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      bearer: {
        getToken: () => "secret",
        getCacheKey: () => {
          throw new Error("identity failed");
        },
      },
    });
    const requestContext = context();

    const result = plugin.onRequest?.(
      request({ url: "https://api.example.com/me" }),
      undefined,
      requestContext,
    );
    expect(result).toBeInstanceOf(Promise);
    await expect(result).rejects.toThrow("identity failed");
    expect(requestContext.state).toEqual({});
  });

  it("matches WHATWG origin checks across canonical and noncanonical URLs", async () => {
    const allowed = normalizeOrigins([
      "https://api.example.com",
      "http://localhost:8080",
      "https://[::1]",
    ])!;
    const urls = [
      "https://api.example.com",
      "https://api.example.com/path?token=x#fragment",
      "https://api.example.com?query",
      "https://api.example.com#fragment",
      "https://api.example.com.evil",
      "https://api.example.com:443/path",
      "HTTPS://API.EXAMPLE.COM/path",
      "https://api.example.com./path",
      "https://api.example.com@evil.example/path",
      "https://user:password@api.example.com/path",
      "https://api.example.com\\\\@evil.example/path",
      "https://api.example.com\t.evil/path",
      "https://api.example.com\n.evil/path",
      " https://api.example.com/path ",
      "https://api.example.com:invalid",
      "https://api.example.com%2eevil/path",
      "https://api.example.com\u0000/path",
      "https:///api.example.com/path",
      "https://api.example.com:443@evil.example",
      "//api.example.com/path",
      "/relative",
      "http://localhost:8080/path",
      "https://[::1]/path",
      "https://[::1]:443/path",
      "blob:https://api.example.com/id",
      "data:text/plain,test",
      "not a URL",
    ];
    const getToken = vi.fn(() => "secret");
    const plugin = withAuth({ allowedOrigins: [...allowed], bearer: { getToken } });
    for (const url of urls) {
      let expected = false;
      try {
        expected = allowed.has(new URL(url).origin);
      } catch {
        /* Invalid URLs are denied. */
      }
      expect(isAllowedOrigin(request({ url }), allowed), url).toBe(expected);
      getToken.mockClear();
      await plugin.onRequest!(request({ url }), {} as never);
      expect(getToken.mock.calls.length, url).toBe(expected ? 1 : 0);
    }
  });

  it("preserves origin semantics for generated authority mutations", () => {
    const allowed = normalizeOrigins([
      "https://api.example.com",
      "http://localhost:8080",
      "https://[::1]",
    ])!;
    const mutations = [
      "/",
      "?",
      "#",
      "\\",
      "\t",
      "\n",
      "\r",
      " ",
      "\0",
      "@",
      ":443",
      ".evil",
      "%2f",
      "%40",
      "é",
    ];
    for (const base of allowed) {
      for (let position = 0; position <= base.length; position++) {
        for (const first of mutations) {
          for (const second of mutations) {
            const url = `${base.slice(0, position)}${first}${second}${base.slice(position)}/path`;
            let expected = false;
            try {
              expected = allowed.has(new URL(url).origin);
            } catch {
              /* Invalid URLs are denied. */
            }
            expect(isAllowedOrigin(request({ url }), allowed), JSON.stringify(url)).toBe(expected);
          }
        }
      }
    }
  });

  it("validates the origin before invoking credential providers", async () => {
    let calls = 0;
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      bearer: {
        getToken: () => {
          calls++;
          return "secret";
        },
      },
    });

    expect(plugin.onRequest?.(request({ url: "https://other.example.com/me" }))).toBeUndefined();
    expect(calls).toBe(0);
  });

  it("accepts structural thenables at every callback boundary", async () => {
    expectTypeOf<PromiseLike<string>>().toExtend<MaybePromise<string>>();
    const events: string[] = [];
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      shouldAuthenticate: () => {
        events.push("should");
        return thenable(true);
      },
      getCacheKey: () => {
        events.push("identity");
        return thenable("tenant");
      },
      rest: {
        type: "basic",
        username: () => {
          events.push("username");
          return thenable("service");
        },
        getPassword: () => {
          events.push("password");
          return thenable("secret");
        },
      },
      apply: (current) => {
        events.push("apply");
        expect(current).toMatchObject({
          input: { headers: { authorization: "Basic c2VydmljZTpzZWNyZXQ=" } },
        });
        return thenable(undefined);
      },
    });
    const result = plugin.onRequest!(
      request({ url: "https://api.example.com" }),
      undefined,
      context(),
    );
    expect(events).toEqual(["should"]);
    await expect(result).resolves.toMatchObject({
      input: { headers: { authorization: "Basic c2VydmljZTpzZWNyZXQ=" } },
    });
    expect(events).toEqual(["should", "identity", "username", "password", "apply"]);
  });

  it.each(["https://other.example.com", "/relative", "not a URL"])(
    "clears stale auth state and skips all callbacks for untrusted URL %s",
    async (url) => {
      const events: string[] = [];
      const plugin = withAuth({
        allowedOrigins: ["https://api.example.com"],
        shouldAuthenticate: () => {
          events.push("should");
          return true;
        },
        getCacheKey: () => {
          events.push("identity");
          return "tenant";
        },
        bearer: {
          getToken: () => {
            events.push("token");
            return "secret";
          },
        },
        apply: () => {
          events.push("apply");
        },
      });
      const state = context();
      Object.assign(state.state, {
        [AUTH_IDENTITY_STATE_KEY]: "stale",
        "@hyperttp/auth.applied": true,
        unrelated: 1,
      });
      expect(await plugin.onRequest!(request({ url }), undefined, state)).toBeUndefined();
      expect(events).toEqual([]);
      expect(state.state).toEqual({ unrelated: 1 });
    },
  );

  it.each([false, thenable(false)])(
    "clears state before a declining predicate",
    async (allowed) => {
      const state = context();
      Object.assign(state.state, {
        [AUTH_IDENTITY_STATE_KEY]: "stale",
        "@hyperttp/auth.applied": true,
      });
      const plugin = withAuth({
        allowedOrigins: ["https://api.example.com"],
        shouldAuthenticate: () => {
          expect(state.state).toEqual({});
          return allowed;
        },
        getCacheKey: () => {
          throw new Error("identity must not run");
        },
        bearer: {
          getToken: () => {
            throw new Error("credentials must not run");
          },
        },
      });
      expect(
        await plugin.onRequest!(request({ url: "https://api.example.com" }), undefined, state),
      ).toBeUndefined();
      expect(state.state).toEqual({});
    },
  );

  it("marks applied only after identity resolves and before credentials start", async () => {
    const state = context();
    let resolveIdentity!: (value: string) => void;
    const identity = new Promise<string>((resolve) => {
      resolveIdentity = resolve;
    });
    const failure = new Error("credential failed");
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      getCacheKey: () => identity,
      bearer: {
        getToken: () => {
          expect(state.state).toEqual({
            [AUTH_IDENTITY_STATE_KEY]: "tenant",
            "@hyperttp/auth.applied": true,
          });
          throw failure;
        },
      },
      apply: () => {
        throw new Error("apply must not run");
      },
    });
    const result = plugin.onRequest!(request({ url: "https://api.example.com" }), undefined, state);
    expect(state.state).toEqual({});
    resolveIdentity("tenant");
    await expect(result).rejects.toBe(failure);
    expect(state.state["@hyperttp/auth.applied"]).toBe(true);
  });

  it("awaits username before password, including empty usernames, without caching", async () => {
    const events: string[] = [];
    let resolveUsername!: (value: string) => void;
    const username = new Promise<string>((resolve) => {
      resolveUsername = resolve;
    });
    const credentials = {
      type: "basic" as const,
      username: () => {
        events.push("username");
        return username;
      },
      getPassword: () => {
        events.push("password");
        return thenable("secret");
      },
    };
    const original = request({});
    const result = applyCredentials(original, credentials);
    expect(result).toBeInstanceOf(Promise);
    expect(events).toEqual(["username"]);
    resolveUsername("");
    expect(await result).toBe(original);
    expect(await applyCredentials(original, credentials)).toBe(original);
    expect(events).toEqual(["username", "password", "username", "password"]);
  });

  it.each(["username", "password", "token", "api-key", "then-getter"])(
    "keeps public applyCredentials failures promise-based: %s",
    async (stage) => {
      const failure = new Error(stage);
      const fail = (): never => {
        throw failure;
      };
      const credentials =
        stage === "token"
          ? { type: "bearer" as const, getToken: fail }
          : stage === "api-key"
            ? { type: "api-key" as const, name: "key", getValue: fail }
            : stage === "then-getter"
              ? {
                  getToken: () =>
                    Object.defineProperty({}, "then", { get: fail }) as PromiseLike<string>,
                }
              : {
                  type: "basic" as const,
                  username: stage === "username" ? fail : () => thenable("service"),
                  getPassword: fail,
                };
      let result!: Promise<SendRequest>;
      expect(() => {
        result = applyCredentials(request({}), credentials);
      }).not.toThrow();
      expect(result).toBeInstanceOf(Promise);
      await expect(result).rejects.toBe(failure);
    },
  );

  it("does not request a password after username rejection", async () => {
    const failure = new Error("username failed");
    await expect(
      applyCredentials(request({}), {
        type: "basic",
        username: () => Promise.reject(failure),
        getPassword: () => {
          throw new Error("password must not run");
        },
      }),
    ).rejects.toBe(failure);
  });

  it.each(["native", "web"])(
    "encodes UTF-8 Basic credentials using the %s backend",
    async (backend) => {
      const cases = [
        ["user", "password"],
        ["пользователь", "пароль🔐"],
        ["用户", ""],
        ["user\ud800", "pass\udfff"],
      ];
      const expected = [
        "Basic dXNlcjpwYXNzd29yZA==",
        "Basic 0L/QvtC70YzQt9C+0LLQsNGC0LXQu9GMOtC/0LDRgNC+0LvRjPCflJA=",
        "Basic 55So5oi3Og==",
        "Basic dXNlcu+/vTpwYXNz77+9",
      ];
      const original = request({
        url: "https://api.example.com",
        headers: { accept: "text/plain" },
      });

      try {
        if (backend === "web") vi.stubGlobal("Buffer", undefined);
        else if (typeof Buffer !== "undefined")
          vi.stubGlobal("btoa", () => {
            throw new Error("Unexpected Web encoder call");
          });

        for (let i = 0; i < cases.length; i++) {
          const [username, password] = cases[i]!;
          const result = await applyCredentials(original, {
            type: "basic",
            username: username!,
            getPassword: () => password!,
          });
          expect(result.input).toEqual({
            url: "https://api.example.com",
            headers: { accept: "text/plain", authorization: expected[i] },
          });
        }
        expect(original.input).toEqual({
          url: "https://api.example.com",
          headers: { accept: "text/plain" },
        });
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("rejects Basic credentials when neither base64 backend is available", async () => {
    try {
      vi.stubGlobal("Buffer", undefined);
      vi.stubGlobal("btoa", undefined);
      await expect(
        applyCredentials(request({}), {
          type: "basic",
          username: "user",
          getPassword: () => "password",
        }),
      ).rejects.toThrow("Basic authentication requires a base64 encoder in this runtime");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the latest Basic-auth password from its provider", async () => {
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      rest: {
        type: "basic",
        username: "service",
        getPassword: () => "secret",
      },
    });

    const result = await plugin.onRequest?.(request({ url: "https://api.example.com" }));

    expect(result).toMatchObject({
      input: { headers: { authorization: "Basic c2VydmljZTpzZWNyZXQ=" } },
    });
  });

  it("places a REST API key in the query string", async () => {
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      rest: {
        type: "api-key",
        location: "query",
        name: "api_key",
        getValue: () => "key value",
      },
    });

    const result = await plugin.onRequest?.(
      request({ url: "https://api.example.com/users?page=1" }),
    );

    expect(result).toMatchObject({
      input: { url: "https://api.example.com/users?page=1&api_key=key+value" },
    });
  });

  it("does not expose credentials to origins outside the allow-list", async () => {
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      rest: { type: "bearer", getToken: () => "access-token" },
    });

    const result = await plugin.onRequest?.(request({ url: "https://other.example.com/me" }));

    expect(result).toBeUndefined();
  });

  it("does not expose credentials for a relative URL when an allow-list is configured", async () => {
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      rest: { type: "bearer", getToken: () => "access-token" },
    });

    expect(await plugin.onRequest?.(request({ url: "/me" }))).toBeUndefined();
  });

  it("shares only the non-secret auth identity through request state", async () => {
    const plugin = withAuth({
      allowedOrigins: ["https://api.example.com"],
      bearer: {
        getToken: () => "do-not-store-me",
        getCacheKey: () => "tenant:7:user:42",
      },
    });
    const requestContext = context();

    const result = await plugin.onRequest?.(
      request({ url: "https://api.example.com/me" }),
      undefined,
      requestContext,
    );

    expect(requestContext.state).toEqual({
      "@hyperttp/auth.applied": true,
      [AUTH_IDENTITY_STATE_KEY]: "tenant:7:user:42",
    });
    expect(JSON.stringify(requestContext.state)).not.toContain("do-not-store-me");
    expect(result).toMatchObject({
      input: { headers: { authorization: "Bearer do-not-store-me" } },
    });
  });

  it("delegates non-REST protocols to a custom adapter", async () => {
    const plugin = withAuth({
      protocol: "grpc",
      apply: (current) => ({
        ...current,
        input: {
          ...(current.input as Record<string, unknown>),
          metadata: { authorization: "Bearer grpc-token" },
        },
      }),
    });

    const result = await plugin.onRequest?.(request({ method: "GetUser" }, "grpc"));

    expect(result).toMatchObject({
      input: { metadata: { authorization: "Bearer grpc-token" } },
    });
  });
});
