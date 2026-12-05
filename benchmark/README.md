# Auth stage benchmark

Run from `hyperttp-auth`:

```sh
bun run benchmark
BENCH_FILTER='^(origin/|plugin/)' bun run benchmark
BENCH_JSON_PATH=/tmp/auth-stages.json bun run benchmark
BENCH_HEAP_PROFILE=/tmp/auth-bearer.heapprofile node --import tsx benchmark/stages.bench.mjs --case plugin/bearer
```

Node/V8 only: the package script starts Node even when invoked with Bun. Uses local TypeScript sources via tsx. Defaults: 3 rounds, 50,000 allocation operations per round, 300 ms warmup and 500 ms throughput per scenario. Override with `BENCH_ROUNDS`, `BENCH_ALLOCATION_ITERATIONS`, `BENCH_WARMUP_MS`, `BENCH_DURATION_MS`.

Each scenario/round runs in a fresh child process, with rotated ordering. Every operation is awaited, even synchronous controls. Throughput and allocation sampling never overlap. Result/immutability checks execute before warmup, after throughput and after allocation sampling, outside measured regions. Optional JSON contains settings, medians, ranges and all per-round top allocation sites. Heap profile output requires a single `--case` to avoid overwrites.

## Coverage and boundaries

30 scenarios cover:

- Controls: value, resolved Promise, request/input/header copy, fresh RequestContext.
- Origin checks: allowed, denied, invalid relative URL, changing same-origin URL, unrestricted configuration.
- Credentials: sync/async bearer, public Promise API, absent token, record/tuple/native Headers, Basic, header/query API key.
- Full plugin hook: bearer, fresh context, public identity, async token, sync/async predicate, denied/invalid origin, protocol skip, changing URL, custom adapter.

The stages call existing auth helpers and public plugin hooks; no private method or copied implementation is used. Origin normalization and plugin setup are outside measurement. Origin scenarios do not retrieve credentials; credential scenarios intentionally omit origin checking. Full plugin scenarios include it. Basic expected output and header correctness checks are outside measurement.

Changing-URL cases include request/input copies and URL-string allocation. Context/identity cases create a fresh context per operation. Other full plugin cases omit context to isolate hook work. Header input containers are constructed outside measurement and reused; conversion/copying is measured. Record/tuple/native header variants use the same three entries, including an old Authorization value to replace. Header absence, contents and request URL are checked for input mutation. Denied/invalid/protocol-skip cases assert that the token provider is never called.

Credentials are synthetic constants. No real secrets, token refresh, network, HyperCore, transport, redirect handling or application callbacks doing real work are measured. Full hook results are not directly comparable with core integration B/op.

## Interpretation

V8 sampling uses a 1024-byte interval and includes collected objects. B/op estimates allocations, not retained memory or exact allocation counts. Await-loop and scenario wrapper overhead are included; controls show its scale. Differences are not additive: JIT, object shapes, inlining and escape analysis affect results. Transformed TypeScript line attribution can be imprecise. Production optimizations need security/regression tests and a core integration benchmark.

`allocations.mjs` is a local copy of the core sampling helper for independent package execution.

## Initial results — Node v26.13.1

3 rounds, 50,000 allocation operations per scenario/round, medians:

| Scenario                       | Sampled B/op |      ops/s |
| ------------------------------ | -----------: | ---------: |
| control/value                  |        97.61 | 13,077,688 |
| control/promise                |        95.27 | 18,524,835 |
| control/request-copy           |       238.45 |  9,255,753 |
| control/context                |       265.93 | 10,378,467 |
| origin/allowed                 |       419.41 |  2,211,148 |
| origin/denied                  |       418.33 |  2,240,031 |
| origin/invalid                 |       760.02 |    268,667 |
| origin/changing-url            |       607.83 |  1,814,452 |
| origin/unrestricted            |        48.21 | 20,884,810 |
| credentials/bearer-sync        |       273.37 |  5,912,021 |
| credentials/bearer-promise-api |       272.62 |  5,764,830 |
| credentials/bearer-async       |       505.68 |  4,708,320 |
| credentials/empty-token        |        97.39 | 13,312,392 |
| credentials/record-headers     |       402.57 |  3,017,523 |
| credentials/tuple-headers      |       402.93 |  3,702,773 |
| credentials/native-headers     |       861.98 |  2,445,693 |
| credentials/basic              |      1875.24 |    381,028 |
| credentials/api-key-header     |       271.36 |  5,970,815 |
| credentials/api-key-query      |       608.31 |  2,374,923 |
| plugin/bearer                  |       682.43 |  1,472,113 |
| plugin/context                 |       894.08 |  1,247,267 |
| plugin/identity                |       896.72 |  1,277,171 |
| plugin/async-token             |      1106.57 |  1,303,995 |
| plugin/predicate-sync          |       678.97 |  1,482,430 |
| plugin/predicate-async         |       883.08 |  1,409,961 |
| plugin/denied                  |       415.30 |  2,128,022 |
| plugin/invalid                 |       761.89 |    234,373 |
| plugin/protocol-skip           |        49.16 | 17,156,410 |
| plugin/changing-url            |       870.19 |  1,154,783 |
| plugin/custom-adapter          |       594.84 |  1,836,550 |

## Basic encoding optimization

After preferring the available global Buffer UTF-8/base64 encoder, with the Web fallback preserved:

| Scenario          | Before sampled B/op | After sampled B/op | Before ops/s | After ops/s |
| ----------------- | ------------------: | -----------------: | -----------: | ----------: |
| credentials/basic |             1875.24 |             534.91 |      381,028 |   1,632,459 |
| plugin/bearer     |              682.43 |             679.25 |    1,472,113 |   1,630,377 |

Node v26.13.1, three rounds of 50,000 allocation operations. Basic sampled allocations decreased by about 71.5%, with about 4.3x throughput. Bearer does not use this encoder; its throughput variation is not evidence of a Basic-related improvement. The default core plugin chain also uses Bearer, so this optimization does not target its allocation budget.

Regression tests cover native and Web encoders, ASCII, Unicode/emoji, empty passwords, unpaired surrogates, input immutability and unavailable encoders. No credential values are cached.

## Canonical origin fast path

Exact canonical lowercase HTTP(S) authorities already present in the normalized allow-list can be accepted without constructing a URL. The scan checks authority boundaries and falls back to WHATWG URL parsing for nonmatching or noncanonical forms, including backslashes and ASCII whitespace/control characters. No URL or credential cache is introduced.

Node v26.13.1, three rounds of 50,000 allocation operations:

| Scenario            | Before sampled B/op | After sampled B/op | Before ops/s | After ops/s |
| ------------------- | ------------------: | -----------------: | -----------: | ----------: |
| origin/allowed      |              419.41 |              80.06 |    2,211,148 |   4,830,582 |
| origin/denied       |              418.33 |             447.06 |    2,240,031 |   1,637,242 |
| origin/changing-url |              607.83 |             274.37 |    1,814,452 |   2,793,328 |
| plugin/bearer       |              682.43 |             342.89 |    1,472,113 |   2,481,026 |
| plugin/changing-url |              870.19 |             537.69 |    1,154,783 |   1,759,593 |

Tradeoff: denied URLs incur the scan plus fallback parsing, making that workload slower. Noncanonical allowed URLs retain the parser path. Regression coverage compares helper results and provider invocation against URL.origin semantics, with another 13,500 generated authority mutations checked in the test suite on Node/Bun/Deno.

Core integration compared with the immediately preceding Basic-only run:

| Scenario    | Before sampled B/op | After sampled B/op | Before ops/s | After ops/s |
| ----------- | ------------------: | -----------------: | -----------: | ----------: |
| single/auth |             1631.75 |            1290.09 |      939,740 |   1,340,400 |
| prefix/11   |             8382.72 |            8047.60 |       74,851 |      78,825 |

### Findings / optimization candidates

1. URL parsing/origin extraction is prominent in the bearer hook profile. Allowed and denied URLs cost about the same; invalid relative URLs add exception costs. Any fast path must preserve WHATWG URL semantics, host/port normalization and rejection of disallowed origins. Never replace this with an unchecked prefix comparison or retain sensitive full URLs without a privacy assessment.
2. Basic encoding allocates a TextEncoder, byte array, per-byte strings, Array.from output and joined binary string before base64. Its profile includes from/next/join. This is a separate candidate, not a cost of the default bearer workload.
3. Native Headers copying costs more than equivalent record/tuple inputs in this fixture. It must still replace authorization case-insensitively and preserve other values without mutating caller input.
4. Async credentials/predicates introduce Promise/continuation work. Their callbacks and rejection semantics cannot simply be made synchronous.
5. Context identity adds little over a context alone here; fresh context allocation itself is included. This does not establish the cost of Core's real request lifecycle.
