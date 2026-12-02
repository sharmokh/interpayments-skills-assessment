# 📝 Notes

## 🎯 Task 1: "The terminal said one thing, the receipt said another"

### 🕵️ What went wrong

- **💸 The Phantom Penny (`INC-4471` — Harbor Dental):**
  The terminal did its own quick math with `Math.round` (half-up: `$185.00 × 2.5% = $4.63`), while `surcharge-service` was quietly using banker's rounding (`HALF_EVEN`, giving `$4.62`). Same cleaning, two different totals. Bonus bugs in `surcharge-service`: it multiplied in `Double` before wrapping in `BigDecimal`, added `amount + surcharge` in `Double` (giving gems like `640.4599999999999`), and hardcoded 2 decimal places (sorry, Japanese Yen 🇯🇵).
- **💳 The Debit Card Plot Twist (`INC-4471`):**
  `NewPaymentPage` called `/api/surcharge/quote` with a fake `$1` amount just to grab the card label, then threw away the rest of the quote and ran `previewSurcharge` on *everything*—debit, prepaid, unknown, you name it. Meanwhile, `SurchargeRules.isSurchargeable` only blocked `Debit`, letting `Prepaid` and `Unknown` cards get surcharged too.
- **🪙 The Shrinking Deposits (`INC-4478` — Blue Ridge Outfitters):**
  `PaymentService.cs` converted dollars to cents with `(long)(quote.Total * 100)` on a `double`. Classic IEEE 754 betrayal: `637.55 * 100` is `63754.99999999999`, and `(long)` happily chopped off the penny to `63754`. Nineteen USD payments in `seed.json` fell into this trap, and `* 100` also turned `JPY` charges into 100× what the customer owed.

### 🧭 Where the number should come from

**`surcharge-service` should be the single source of truth.** Putting surcharge math in the frontend is like having two clocks in the same room—sooner or later they disagree, and Rule 4 (*"what the customer sees is what they pay"*) goes out the window. Both the terminal preview and `payments-api` should rely on `surcharge-service` quotes computed in exact decimal arithmetic.

### ⚖️ Approaches considered & trade-offs

| Decision | Chosen | Alternatives Considered & Trade-offs |
| --- | --- | --- |
| **Terminal preview source** | **Live quote from `surcharge-service` via BFF** (debounced, stale-safe) | • *Fix client-side `previewSurcharge`*: zero extra requests when amount changes, but duplicates business rules in JS and will drift again.<br>• *Pass `expectedTotal` / signed quote token into `POST /api/payments`*: closes the TOCTOU window if rates or availability change mid-checkout, but requires a cross-service contract change (tracked in Task 7!). |
| **Monetary wire representation** | **Exact decimal (`BigDecimal` / `decimal`) keeping existing major-unit JSON contract** | • *Integer minor units (`amountMinor`, `totalMinor`) end-to-end*: gold standard for greenfield payment APIs, but a breaking change across all 4 services, seed data, and tests (tracked in "What I'd Do With More Time" below!). |

### 🔧 What I changed (Scala + TypeScript track)

- **🖥️ `web/`** (`NewPaymentPage.tsx`, `money.ts`, `money.test.ts`):
  Deleted client-side `previewSurcharge`. The terminal now fetches a live quote for `(amount, bin)` (debounced, ignoring stale responses, re-quoting on merchant switch) and renders its surcharge, rate, and total directly. Submit stays disabled while quoting or on quote error (with a **Retry** button), and input precision adapts to currency (`0` for `JPY`, `2` for `USD`).
- **⚙️ `surcharge-service/`** (`Surcharging.scala`, `QuoteService.scala`, `Quote.scala`, `MerchantConfig.scala`, `SurchargeCalculatorSpec.scala`):
  Switched money fields to `BigDecimal`, changed rounding to `HALF_UP` using `java.util.Currency.getDefaultFractionDigits` (`JPY` = `0`, `USD` = `2`), and locked surcharging down to `CardType.Credit` only.

### 🏦 Required `.NET` fix (`payments-api/` — described per Scala track)

To resolve `INC-4478` end-to-end in `payments-api/`:

1. **`Data/Payment.cs`, `Contracts/Payments.cs`, `Services/SurchargeClient.cs`:**
   Change monetary fields (`Amount`, `Surcharge`, `Total`, `RefundedAmount`, `Rate`) from `double` to `decimal` (with `[Range(typeof(decimal), "0.01", "1000000")]`) so binary floating-point drift never enters the service.
2. **`Services/PaymentService.cs` (line 17):**
   Replace `AmountMinor: (long)(quote.Total * 100)` with a currency-aware `ToMinorUnits(decimal amount, string currency)` helper using currency exponents (`JPY` → `0`, `USD`/`CAD`/`EUR`/`GBP`/`MXN` → `2`) and `(long)Math.Round(amount * factor, 0, MidpointRounding.AwayFromZero)`.
   *Why:* Eliminates both IEEE 754 truncation (the 1¢ shortfalls on `Blue Ridge Outfitters` and `Harbor Dental`) and the 100× overcharge on zero-decimal currencies like `JPY`.

---

## ⚡ Scala Task 2: Latency Under Load

### 🕵️ What was slowing `surcharge-service` down

Two bottlenecks were teaming up to ruin peak-hour latency:

1. **🐌 The 221k-Row Scavenger Hunt (`BinTable.scala`):**
   Every single lookup linearly scanned all **221,542** BIN ranges with `String` comparisons (`ranges.filter(_.contains(b)).sortBy(_.width)`), allocating a filtered `Vector` and parsing `Long` widths on every call. Under 64 concurrent workers, the CPU was basically doing cardio.
2. **😴 Nap Time on the Main Thread Pool (`MerchantDirectory.scala`):**
   `OnboardingClient.fetchMerchant` blocks for 5–15ms (`Thread.sleep`), and `MerchantDirectory.find` ran it right on Play's default `ExecutionContext` with **zero caching**. Under load, all worker threads were busy napping while re-fetching the exact same 4 merchants over and over.

### ⚖️ Approaches considered & trade-offs

| Decision | Chosen | Alternatives Considered & Trade-offs |
| --- | --- | --- |
| **BIN lookup structure** | **Startup sweep-line flattening → disjoint primitive `Array[Int]` + `Arrays.binarySearch`** (`O(log M)`, zero allocs) | • *Sorted by `start` + `prefixMaxEnd` / Interval Tree*: preserves raw intervals, but backward scan degrades toward `O(N)` under broad issuer ranges and tree nodes add heap/cache overhead.<br>• *8-digit decimal prefix trie*: `O(8)` lookup, but arbitrary numeric ranges don't align to decimal prefixes and explode memory. |
| **Merchant lookups** | **TTL cache (`ConcurrentHashMap` + single-flight `Future` coalescing + failure eviction) + dedicated blocking pool** | • *Dedicated blocking pool only (no cache)*: always fresh configs, but still pays 5–15ms per quote and hammers onboarding at peak.<br>• *Caffeine with `refreshAfterWrite`*: avoids even TTL-expiry tail spikes via background refresh, at the cost of a new external dependency. |
| **Per-request INFO logging** | **Kept `logger.info` as-is** | • *Demote to `debug` or Logback `AsyncAppender`*: squeezes out extra throughput above 11k req/s, at the trade-off of losing synchronous per-quote INFO audit logs. |

### 🔧 What I changed

- **⚡ `BinTable.scala`:** Flattened overlapping BIN ranges once at startup (sweep-line + min-heap by `(width, index)`) into sorted, disjoint primitive `Array[Int]` segments + pre-allocated `Array[CardInfo]`, giving `O(log M)` lookups with zero per-request allocations while preserving exact narrowest-range-wins semantics.
- **🧠 `MerchantDirectory.scala` & `application.conf`:** Added a configurable TTL cache (`surcharge.merchants.cacheTtlSeconds = 60`) with single-flight `Future` coalescing (64 concurrent misses = 1 upstream call; failures evicted instead of cached) and moved blocking onboarding calls onto a dedicated daemon thread pool with an `ApplicationLifecycle` shutdown hook.
- **🧪 `BinTableSpec.scala`:** Added tests for empty tables and boundaries on both sides of nested overlapping ranges.

### 📊 Before vs. after (`node scripts/load-test.mjs` — 64 workers, 20s, prod mode)

| Metric | Before (`ff00ee2`) | After | Improvement |
| --- | ---: | ---: | ---: |
| **Throughput** | 1,097 req/s (21,974 total) | 11,000 req/s (219,965 total) | **10.0×** 🚀 |
| **p50 latency** | 55.8 ms | 5.3 ms | **10.5× faster** |
| **p95 latency** | 99.0 ms | 8.5 ms | **11.6× faster** |
| **p99 latency** | 121.7 ms | 10.6 ms | **11.5× faster** |
| **Max latency** | 597.0 ms | 64.3 ms | **9.3× faster** |
| **Errors** | 0 | 0 | — |

---

## 📏 Scala Task 3: Surcharge Rules

### 🕵️ Where the service bent the rules (`docs/surcharging.md`)

- **🚫 Rules 1 & 2 (Credit only / if in doubt, don't):** `SurchargeRules.isSurchargeable` only checked `!= Debit`, so `Prepaid` and `Unknown` cards snuck past the bouncer and got surcharged.
- **🔢 Rule 3 (Rounding & currency scale):** Used banker's rounding (`HALF_EVEN`) instead of `HALF_UP`, did math in `Double`, and hardcoded 2 decimal places (breaking `JPY` 🇯🇵).
- **🖥️ Rule 4 (Terminal matches the card):** `NewPaymentPage` used to guess its own surcharge locally, and even after switching to live quotes, didn't spell out *why* a debit/prepaid/unknown card had `$0.00` surcharge.

### ⚖️ Approaches considered & trade-offs

| Decision | Chosen | Alternatives Considered & Trade-offs |
| --- | --- | --- |
| **Terminal Summary copy** | **Contextual card-type labels** (`debit — none`, `prepaid — none`, `unknown card — none`, `Enter card number`) | • *Bare `Card surcharge: $0.00` / `—`*: simpler code, but less clear to cashiers and customers why no surcharge applies. |
| **Rule test coverage** | **End-to-end `QuoteControllerSpec` tests** against real `bins.csv.gz` and `merchants.json` (plus unit tests in `SurchargeCalculatorSpec`) | • *Unit tests only*: marginally faster, but wouldn't catch JSON/controller/fixture wiring bugs. |

### 🔧 What I changed

- **🧪 `surcharge-service/test/controllers/QuoteControllerSpec.scala`:** Added end-to-end HTTP tests for prepaid cards (`48471800`), unknown BINs (`63900000`), `USD` half-up rounding (`$185.00` @ `2.5%` → `$4.63` / `$189.63`), and `JPY` whole-yen half-up rounding (`¥17,415` → `¥522`; `¥150` → `¥5`), complementing the core `BigDecimal` / `HALF_UP` / `java.util.Currency` / credit-only fixes from Task 1.
- **🖥️ `web/src/pages/NewPaymentPage.tsx`:** Added `surchargeLabel` so the Summary clearly states why a surcharge is or isn't applied for the customer's card (and prompts `Enter card number` before a BIN is entered).

---

## 🔓 BFF Task 4: Someone Else's Payments (`INC-4486`)

### 🕵️ What happened

`paymentListCache` in `bff/src/controllers/payments.controller.ts` was keyed **solely on `req.originalUrl`** (e.g., `/api/payments?page=1&pageSize=25`), treating every merchant's payment list as public community property for 10 seconds!

When Merchant A opened Payments, their list sat in the shared BFF cache. When Harbor Dental opened the same URL a few seconds later, they got a cache hit with Merchant A's customers and charges. Refreshing after the 10-second TTL expired fetched Harbor Dental's own payments again.

### 🚨 Whose data could have been exposed, and to whom?

- **Whose data:** Any merchant whose payment list was cached in the BFF within the 10-second TTL window—exposing customer/patient names, amounts, surcharges, card network/type/last 4, status, timestamps, and payment IDs.
- **Exposed to whom:**
  1. **Other legitimate merchants** requesting the same URL/query string on the same BFF instance within 10 seconds.
  2. **Anyone with *any* bogus non-empty `X-Api-Key` header:** `requireApiKey` only checks that the header exists (leaving validation to `payments-api`), so a cache hit bypassed authentication completely!
  3. **Bonus blast radius:** `PaymentService.GetPayment` (`GET /api/payments/:id`) doesn't filter by `MerchantId`, so clicking a leaked payment ID from another merchant's list would open its full receipt too (tracked in Task 7!).

### 📋 What I'd need to know before replying to Harbor Dental

1. **Exposure window & scope:** When did this cache go live? From BFF + `payments-api` logs, which merchants received cached `GET /api/payments` responses immediately after a *different* merchant—and specifically, was **Harbor Dental's** own patient data served to anyone else? (Dental clinic = patient names = potential HIPAA/breach-notification obligations!)
2. **Detail-page follow-through:** Did any API key request `GET /api/payments/:id` for a payment owned by another merchant?
3. **External probing:** Did any invalid API key receive `200 OK` from the BFF cache?
4. **Fix verified & aligned:** Confirm the fix is deployed and verified in production, and coordinate wording with security/legal before replying.

### ⚖️ Approaches considered & trade-offs

| Decision | Chosen | Alternatives Considered & Trade-offs |
| --- | --- | --- |
| **Tenant cache key** | **SHA-256 hash of `req.apiKey` + sorted query params** | • *Key by `merchant.id` via `getMerchant(req)`*: shares cache across multiple keys per merchant, but `merchantCache` has no TTL (revoked keys live forever) and adds an extra `/api/merchants/me` hop.<br>• *Shared Redis cache*: scales across multiple BFF replicas, but adds infra overhead (overkill for single-instance BFF). |
| **Invalidation & hygiene** | **Per-tenant `deleteByPrefix` on `createPayment` & `refundPayment` + evict expired entries on `get()`** | • *Global `clear()` on write*: 1 line of code, but one busy merchant constantly wipes every other merchant's cache. |

### 🔧 What I changed

- **🔑 `bff/src/controllers/payments.controller.ts`:** Keyed `paymentListCache` by SHA-256 hash of `req.apiKey` + sorted query params so tenants (and invalid keys) never share cache entries, and raw API keys aren't stored as map keys. Scoped invalidation to the calling tenant on both `createPayment` and `refundPayment`.
- **🧹 `bff/src/services/responseCache.ts`:** Added `deleteByPrefix` for per-tenant invalidation and deleted expired entries on `get()` so stale keys don't leak memory.
- **🧪 `payments.controller.test.ts` & `responseCache.test.ts`:** Added tests for cross-merchant isolation, invalid API key rejection against a warm cache, per-tenant invalidation on create/refund, and prefix deletion.

---

## 💥 BFF Task 5: Everyone's Terminal Goes Down (`INC-4493`)

### 🕵️ Why one failed call took down every terminal

Classic **Express 4 + Node 20+** domino effect:

1. Express 4 (`^4.21.2`) does **not** catch rejected promises returned by `async` route handlers.
2. `quoteSurcharge` (`surcharge.controller.ts`) had **no `try/catch`**, so when `fetchQuote` threw `TypeError: fetch failed` (e.g., `ENOTFOUND surcharge-service` during a deploy, or a non-JSON 502 HTML page), the rejection escaped unhandled.
3. In Node 15+, an `unhandledRejection` **kills the entire Node process immediately**. One merchant's failed preview quote crashed the BFF container, dropping in-flight requests and showing errors on *every* merchant's terminal until the container restarted.
4. Neither `surchargeServiceClient` nor `paymentsApiProxy` had request timeouts or safe JSON parsing, so a hung dependency could stall connections indefinitely.

### 🧭 What the terminal should do when `surcharge-service` is slow or down (Rule 4)

**Absorb brief deploy blips with 1 fast retry (150ms), then fail fast and fail closed (`503 Service Unavailable` after 2s timeout).**

Silently degrading to `$0` surcharge (Rule 2) in the BFF alone creates a **Rule 4 trap**: if `surcharge-service` is down for 2 seconds during preview (customer sees `$0` surcharge) and comes back up right as the cashier hits **Charge**, `payments-api` would re-quote and charge a surcharge the customer never saw! With our fail-closed `503` + **Retry** button in `NewPaymentPage`, the customer is never charged a penny they didn't approve. *(Pair this with signed quotes in Task 7 if we later want safe `$0` degradation during prolonged outages.)*

### ⚖️ Approaches considered & trade-offs

| Decision | Chosen | Alternatives Considered & Trade-offs |
| --- | --- | --- |
| **Catching async route errors** | **Upgrade to Express 5 (`express@5`)** — native rejected-promise forwarding on every route | • *Express 4 + `asyncHandler` wrapper*: zero dep changes, but easy to forget on a future route.<br>• *Express 4 + `express-async-errors`*: patches Express 4 globally, but adds a monkey-patch dependency that Express 5 obsoletes. |
| **`surcharge-service` outage behavior** | **2s timeout + 1 fast retry (150ms) on transient 5xx/network errors → fail closed (`503`)** | • *No retry (immediate `503`)*: ~150ms faster on hard outages, but exposes users to every brief deploy blip.<br>• *Degrade to `$0` in BFF*: keeps checkout running, but violates Rule 4 unless `payments-api` locks in the previewed quote (tracked in Task 7!). |

### 📡 How I'd catch this in production before a merchant does

- **🔁 Container restart & exit-code alerts:** Page on-call immediately on any BFF container restart or non-zero exit (a crashing container should never go unnoticed for weeks).
- **📈 Route & dependency SLO alerts:** Alert on BFF `5xx` rate (especially `503` on `/api/surcharge/quote`), retry rate, upstream timeout rate, and `surcharge-service` p95 latency spikes.
- **🐤 Synthetic canary checks:** Hit `/health` and a test quote every 30s so DNS/deploy blips alert us before merchants notice.
- **🚀 Zero-downtime deploys:** Pair `surcharge-service` deploys with readiness probes + graceful connection draining so rolling deploys never produce `ENOTFOUND` blips in the first place.

### 🔧 What I changed

- **⬆️ `bff/package.json` & `payments.controller.ts`:** Upgraded `express` and `@types/express` to **v5** so every current and future `async` route/middleware forwards rejections to `errorHandler` automatically (updated `req.params.id` to `String(req.params.id)` for Express 5 types).
- **⏱️ `bff/src/services/surchargeServiceClient.ts`, `paymentsApiProxy.ts`, `config/index.ts`:** Added configurable timeouts (`SURCHARGE_TIMEOUT_MS=2000`, `PAYMENTS_API_TIMEOUT_MS=15000`), 1 fast retry (`SURCHARGE_RETRY_DELAY_MS=150`) on transient network/5xx errors for quotes, safe JSON parsing, and clean `503`/`502` `UpstreamError` mapping.
- **🧰 `bff/src/middleware/errorHandler.ts`:** Added `res.headersSent` guard and stack logging for unexpected 500s.
- **🧪 `bff/src/controllers/surcharge.controller.test.ts`:** Added tests for transient retry recovery (`200`), persistent `ENOTFOUND` (`503`), non-JSON error pages (`503`), and `payments-api` outage during merchant lookup (`502`).

---

## 🚨 Task 7: What I'd Fix First Before Going to Production

Ranked in priority order (beyond what's already fixed above):

### 1. 🔁 Duplicate Charges — No End-to-End Idempotency (`P0`)
- **What's wrong:** `SimulatedGateway` already supports `ChargeRequest.IdempotencyKey`, yet `PaymentService.CreatePayment` (`payments-api/.../Services/PaymentService.cs:16-22`) never passes one, and none of `web/`, `bff/`, or `payments-api/` enforce an `Idempotency-Key` header/constraint. When the gateway drags its feet (test card `4000 0000 0000 0259`) and a request times out, retrying double- or triple-charges the customer.
- **Why it matters:** Charging a customer twice for one visit is the fastest way to earn chargebacks, angry support tickets, and ex-merchants.
- **How I'd fix it:** Generate a UUID `Idempotency-Key` per checkout attempt in `NewPaymentPage`, forward it through BFF → `payments-api`, persist `(MerchantId, IdempotencyKey)` with a unique DB constraint (returning `409` if reused with a different payload), and pass the key to `paymentGateway.Charge(...)` so retries safely return the original payment.

### 2. 🔒 Quote-to-Charge TOCTOU Gap & Rule 4 Enforcement (`P0`)
- **What's wrong:** Previewing a quote and charging a card make two separate trips to `surcharge-service`. If a merchant's rate changes—or `surcharge-service` blips down/up between preview and **Charge** (`SurchargeClient.cs:15-19` silently falls back to `$0` on error)—the customer can be charged a different total than they approved.
- **Why it matters:** Directly violates Rule 4 (*"what the customer sees is what they pay"*) and card-network surcharge disclosure rules.
- **How I'd fix it:** Have `surcharge-service` return a short-lived HMAC-signed quote token (or pass `expectedTotal` from preview into `POST /api/payments`), and have `payments-api` verify the charged total matches—returning `409 Conflict` to refresh the quote if it drifted. Bonus: this also unlocks safe `$0` degradation during extended `surcharge-service` outages without ever breaking Rule 4.

### 3. 🕵️ IDOR: `GET /api/payments/:id` Has No Tenant Check (`P1`)
- **What's wrong:** `PaymentService.GetPayment` (`payments-api/.../Services/PaymentService.cs:53-54`) queries `SingleOrDefaultAsync(x => x.Id == paymentId)` without filtering by `MerchantId`.
- **Why it matters:** Any authenticated merchant who gets hold of another merchant's payment ID can pull up their full receipt—customer/patient name, amount, card last 4, and gateway reference.
- **How I'd fix it:** Pass `Merchant` into `GetPayment` and filter `x.Id == paymentId && x.MerchantId == merchant.Id` (matching `RefundPayment`), returning `404` otherwise.

### 4. 💳 PCI-DSS Violation: Raw PAN & CVV Logged in Plaintext (`P1`)
- **What's wrong:** `RequestLoggingMiddleware.cs` (`payments-api/.../Infrastructure/RequestLoggingMiddleware.cs:16-28`) reads and logs the entire unredacted HTTP request body on every call—dumping full credit card numbers, expiry dates, and CVVs straight into application logs on `POST /api/payments`. Raw card data also hops through `web` → `bff` → `payments-api`.
- **Why it matters:** Logging CVV/SAD or unmasked PANs is a textbook PCI-DSS violation (Requirements 3.3 / 3.4) and turns log aggregation into a breach waiting to happen.
- **How I'd fix it:** Immediately stop logging request bodies (or strictly allowlist/redact non-sensitive fields), purge existing logs, and move card capture to gateway-hosted fields/tokenization so raw PAN/CVV never touch the BFF or `payments-api`.

### 5. 🔑 Plaintext API Keys & Infinite-TTL `merchantCache` (`P2`)
- **What's wrong:** Merchant API keys sit in plaintext in the DB (`Merchant.cs` / `MerchantAuthenticationMiddleware.cs`), `bff/src/services/merchantService.ts` caches `apiKey → Merchant` **forever** with no TTL, and `surcharge-service` has no internal service-to-service auth.
- **Why it matters:** A DB dump exposes every merchant's credentials, revoking a compromised API key doesn't take effect until the BFF restarts, and anyone on the internal network can hit `surcharge-service` unauthenticated.
- **How I'd fix it:** Store API keys as `keyPrefix` + salted SHA-256/HMAC hash (constant-time compare), add a short TTL (e.g., 60s) or active invalidation to `merchantCache`, and lock down `surcharge-service` with mTLS or a shared service token.

---

## 🚀 What I'd Do With More Time

- **🪙 Integer minor units end-to-end:** Standardize all API contracts and DB columns on `long` minor units (`amountMinor`, `surchargeMinor`, `totalMinor`) + ISO 4217 currency code, formatting to major units only in the UI—eliminating decimal/rounding drift permanently across all 4 services.
- **⏱️ Hardening `payments-api` & `surcharge-service` defaults:** Set a 2s timeout + circuit breaker on `SurchargeClient`'s `HttpClient` in `payments-api/Program.cs:17` (currently uses the 100s default!), fail fast on boot if `APPLICATION_SECRET` isn't set in `surcharge-service`, and lock down `play.filters.hosts.allowed`.
- **💸 Partial refunds with proportional surcharge (.NET Task 3):** Add a `Refunds` table (with timestamps, fixing PR #231's settlement attribution too!) supporting multiple partial refunds up to the captured amount with proportional surcharge refunds (Rule 5).
- **📡 Distributed BFF caching:** Move `paymentListCache` from an in-memory `Map` to Redis once the BFF scales beyond a single replica.
