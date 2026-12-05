import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  applyCredentialsMaybe,
  applyCredentials,
  isAllowedOrigin,
  normalizeOrigins,
  AUTH_IDENTITY_STATE_KEY,
} from "../src/auth.ts";
import { withAuth } from "../src/plugin.ts";
import { measureAllocations } from "./allocations.mjs";

function positiveInt(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
const iterations = positiveInt("BENCH_ALLOCATION_ITERATIONS", 50000);
const rounds = positiveInt("BENCH_ROUNDS", 3);
const warmupMs = positiveInt("BENCH_WARMUP_MS", 300);
const durationMs = positiveInt("BENCH_DURATION_MS", 500);
const token = "benchmark-only-token";
const credentials = { getToken: () => token };
const origins = ["https://bench.test"];
const allowed = normalizeOrigins(origins);
const request = Object.freeze({
  protocol: "rest",
  input: Object.freeze({
    method: "POST",
    url: "https://bench.test/items",
    headers: Object.freeze({}),
  }),
});
const cases = [
  "control/value",
  "control/promise",
  "control/request-copy",
  "control/context",
  "origin/allowed",
  "origin/denied",
  "origin/invalid",
  "origin/changing-url",
  "origin/unrestricted",
  "credentials/bearer-sync",
  "credentials/bearer-promise-api",
  "credentials/bearer-async",
  "credentials/empty-token",
  "credentials/record-headers",
  "credentials/tuple-headers",
  "credentials/native-headers",
  "credentials/basic",
  "credentials/api-key-header",
  "credentials/api-key-query",
  "plugin/bearer",
  "plugin/context",
  "plugin/identity",
  "plugin/async-token",
  "plugin/predicate-sync",
  "plugin/predicate-async",
  "plugin/denied",
  "plugin/invalid",
  "plugin/protocol-skip",
  "plugin/changing-url",
  "plugin/custom-adapter",
];

function newContext() {
  return { requestId: "bench", startTime: 0, state: {}, meta: {} };
}
function fixture(name) {
  let run;
  let verify = (value) => assert.equal(value, request);
  let sequence = 0;
  if (name === "control/value") run = () => request;
  else if (name === "control/promise") run = () => Promise.resolve(request);
  else if (name === "control/request-copy") {
    run = () => ({ ...request, input: { ...request.input, headers: {} } });
    verify = (value) => {
      assert.deepEqual(value, request);
      assert.notEqual(value, request);
    };
  } else if (name === "control/context") {
    run = newContext;
    verify = (value) => assert.deepEqual(value.state, {});
  } else if (name.startsWith("origin/")) {
    const req =
      name === "origin/denied"
        ? { ...request, input: { ...request.input, url: "https://evil.test/items" } }
        : name === "origin/invalid"
          ? { ...request, input: { ...request.input, url: "/relative" } }
          : request;
    run =
      name === "origin/changing-url"
        ? () =>
            isAllowedOrigin(
              {
                ...request,
                input: { ...request.input, url: `https://bench.test/items/${sequence++}` },
              },
              allowed,
            )
        : () => isAllowedOrigin(req, name === "origin/unrestricted" ? undefined : allowed);
    verify = (value) => assert.equal(value, !["origin/denied", "origin/invalid"].includes(name));
  } else if (name.startsWith("credentials/")) {
    let req = request;
    let creds = credentials;
    let expectedName = "authorization";
    let expectedValue = `Bearer ${token}`;
    if (name === "credentials/bearer-async") creds = { getToken: async () => token };
    if (name === "credentials/empty-token") creds = { getToken: () => null };
    const entries = [
      ["Accept", "application/json"],
      ["Authorization", "old"],
      ["x-bench", "1"],
    ];
    if (name.endsWith("record-headers"))
      req = { ...request, input: { ...request.input, headers: Object.fromEntries(entries) } };
    if (name.endsWith("tuple-headers"))
      req = { ...request, input: { ...request.input, headers: entries } };
    if (name.endsWith("native-headers"))
      req = { ...request, input: { ...request.input, headers: new Headers(entries) } };
    if (name === "credentials/basic") {
      creds = { type: "basic", username: "bench", getPassword: () => "test-only" };
      expectedValue = `Basic ${Buffer.from("bench:test-only").toString("base64")}`;
    }
    if (name.startsWith("credentials/api-key")) {
      creds = {
        type: "api-key",
        name: "x-api-key",
        getValue: () => token,
        ...(name.endsWith("query") ? { location: "query" } : {}),
      };
      expectedName = "x-api-key";
      expectedValue = token;
    }
    const originalHeaders = new Headers(req.input.headers);
    run =
      name === "credentials/bearer-promise-api"
        ? () => applyCredentials(req, creds)
        : () => applyCredentialsMaybe(req, creds);
    verify = (value) => {
      if (name === "credentials/empty-token") assert.equal(value, req);
      else {
        assert.notEqual(value, req);
        assert.notEqual(value.input, req.input);
        if (name === "credentials/api-key-query")
          assert.equal(new URL(value.input.url).searchParams.get("x-api-key"), token);
        else {
          const headers = new Headers(value.input.headers);
          assert.equal(headers.get(expectedName), expectedValue);
          if (name.endsWith("headers")) assert.equal(headers.get("accept"), "application/json");
        }
      }
      assert.deepEqual([...new Headers(req.input.headers)], [...originalHeaders]);
      assert.equal(req.input.url, request.input.url);
    };
  } else {
    let calls = 0;
    let lastContext;
    let req = request;
    const options = {
      allowedOrigins: origins,
      bearer: {
        getToken: () => {
          calls++;
          return token;
        },
      },
    };
    if (name === "plugin/async-token")
      options.bearer.getToken = async () => {
        calls++;
        return token;
      };
    if (name === "plugin/identity") options.getCacheKey = () => "public-identity";
    if (name === "plugin/predicate-sync") options.shouldAuthenticate = () => true;
    if (name === "plugin/predicate-async") options.shouldAuthenticate = async () => true;
    if (name === "plugin/denied")
      req = { ...request, input: { ...request.input, url: "https://evil.test/items" } };
    if (name === "plugin/invalid")
      req = { ...request, input: { ...request.input, url: "/relative" } };
    if (name === "plugin/protocol-skip") req = { ...request, protocol: "other" };
    if (name === "plugin/custom-adapter") {
      delete options.bearer;
      options.apply = (current) => {
        calls++;
        return current;
      };
    }
    const plugin = withAuth(options);
    plugin.setup({ config: {}, core: {} });
    run = () => {
      if (name === "plugin/changing-url")
        req = {
          ...request,
          input: { ...request.input, url: `https://bench.test/items/${sequence++}` },
        };
      lastContext = ["plugin/context", "plugin/identity"].includes(name) ? newContext() : undefined;
      return plugin.onRequest(req, undefined, lastContext);
    };
    verify = (value) => {
      if (["plugin/denied", "plugin/invalid", "plugin/protocol-skip"].includes(name)) {
        assert.equal(value, undefined);
        assert.equal(calls, 0);
      } else if (name === "plugin/custom-adapter") assert.equal(value, req);
      else {
        assert.equal(new Headers(value.input.headers).get("authorization"), `Bearer ${token}`);
        assert.equal(new Headers(req.input.headers).has("authorization"), false);
        if (lastContext) assert.equal(lastContext.state["@hyperttp/auth.applied"], true);
        if (name === "plugin/identity")
          assert.equal(lastContext.state[AUTH_IDENTITY_STATE_KEY], "public-identity");
        assert.ok(calls > 0);
      }
    };
  }
  assert.equal(typeof run, "function", `Missing scenario: ${name}`);
  return { run, verify };
}

async function child(name) {
  const test = fixture(name);
  test.verify(await test.run());
  const deadline = performance.now() + warmupMs;
  do {
    for (let i = 0; i < 32; i++) await test.run();
  } while (performance.now() < deadline);
  let count = 0;
  const start = performance.now();
  do {
    for (let i = 0; i < 32; i++) {
      await test.run();
      count++;
    }
  } while (performance.now() - start < durationMs);
  const opsPerSecond = (count * 1000) / (performance.now() - start);
  test.verify(await test.run());
  const allocations = await measureAllocations(test.run, iterations, {
    profilePath: process.env.BENCH_HEAP_PROFILE,
  });
  test.verify(await test.run());
  console.log(JSON.stringify({ name, opsPerSecond, ...allocations }));
}

if (process.argv[2] === "--case") {
  const name = process.argv[3];
  assert.ok(cases.includes(name), "Unknown scenario");
  await child(name);
} else {
  assert.ok(!process.env.BENCH_HEAP_PROFILE, "Use --case for heap profile output");
  const selected = cases.filter(
    (name) => !process.env.BENCH_FILTER || new RegExp(process.env.BENCH_FILTER).test(name),
  );
  assert.ok(selected.length, "No matching scenarios");
  console.log(
    `Node ${process.version}; ${iterations} operations; ${rounds} rounds; await per operation; no HyperCore or transport`,
  );
  const results = new Map(selected.map((name) => [name, []]));
  for (let round = 0; round < rounds; round++) {
    const offset = round % selected.length;
    for (const name of selected.slice(offset).concat(selected.slice(0, offset))) {
      const result = spawnSync(
        process.execPath,
        [...process.execArgv, fileURLToPath(import.meta.url), "--case", name],
        { encoding: "utf8", env: process.env, timeout: 60000 },
      );
      assert.ok(!result.error && result.status === 0, `${name}: ${result.error ?? result.stderr}`);
      const row = JSON.parse(result.stdout.trim());
      results.get(name).push(row);
      console.log(JSON.stringify({ round: round + 1, ...row }));
    }
  }
  const median = (values) => {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  };
  const summary = [...results].map(([name, rows]) => ({
    scenario: name,
    "median ops/s": Math.round(median(rows.map((r) => r.opsPerSecond))),
    "median sampled B/op": median(rows.map((r) => r.bytesPerOperation)).toFixed(2),
    "min sampled B/op": Math.min(...rows.map((r) => r.bytesPerOperation)).toFixed(2),
    "max sampled B/op": Math.max(...rows.map((r) => r.bytesPerOperation)).toFixed(2),
  }));
  console.table(summary);
  if (process.env.BENCH_JSON_PATH)
    await writeFile(
      process.env.BENCH_JSON_PATH,
      JSON.stringify(
        {
          runtime: process.version,
          iterations,
          rounds,
          warmupMs,
          durationMs,
          summary,
          results: Object.fromEntries(results),
        },
        null,
        2,
      ),
    );
}
