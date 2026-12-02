# Code Review — PR #231: Daily Settlement Report

## Overall Verdict: **Request Changes**

The feature addresses a real merchant need and the vertical slice (API → BFF → UI) is clean to follow. However, there are **two critical cross-merchant data leaks**, a **full-table database scan**, **timezone/reconciliation bugs**, and **no automated tests**. Please address the blocking items below before merging.

---

## Inline Comments

### `payments-api/src/InterPayments.Payments.Web.Api/Controllers/ReportsController.cs`

#### 1. Lines 31–36 (`byNetwork`) — **Critical · Security / Data Leak & Wrong Totals**
- **Issue:** `byNetwork` filters `payments` instead of `settled`, completely omitting `x.MerchantId == merchant.Id`. This leaks **every merchant's platform-wide volume** into the caller's breakdown (even mixing `USD` and `JPY`!) and causes `ByNetwork` totals to disagree with `Gross`.
- **Suggestion:** Compute `byNetwork` from `settled` (which is already scoped to `merchant.Id`), or better yet, run the `GroupBy` directly against the merchant-scoped SQL query.

#### 2. Line 23 (`await dbContext.Payments.AsNoTracking().ToListAsync()`) — **Critical · Performance / OOM**
- **Issue:** Loads the **entire `Payments` table** (all merchants, all dates) into memory on every request, then filters in C#. This will OOM as the table grows and is the only reason the endpoint feels slow.
- **Suggestion:** Push the filter into SQL to leverage the existing composite index `IX_Payment_MerchantId_CreatedAtUtc`, and forward `CancellationToken`:
  ```csharp
  var startUtc = day.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
  var endUtc = startUtc.AddDays(1);

  var settled = await dbContext.Payments
      .AsNoTracking()
      .Where(x => x.MerchantId == merchant.Id
               && x.Status != PaymentStatus.Declined
               && x.CreatedAtUtc >= startUtc
               && x.CreatedAtUtc < endUtc)
      .ToListAsync(cancellationToken);
  ```

#### 3. Lines 28 & 32 (`CreatedAtUtc.ToLocalTime().Date == day.Date`) — **High · Timezone Bug**
- **Issue:** `ToLocalTime()` depends on the host server's OS timezone (UTC in containers, local TZ on dev laptops), which won't match the merchant's timezone or the gateway's UTC settlement cutoff—and prevents SQL index usage.
- **Suggestion:** Query an explicit UTC range `[startUtc, endUtc)` (as shown above) so behavior is deterministic across environments and matches UTC gateway settlement cutoffs. If per-merchant timezone cutoffs are needed later, store an IANA timezone on `Merchant` and convert `day` to UTC bounds explicitly.

#### 4. Line 19 (`DateTime.TryParse(date, out var day)`) — **Medium · Loose Input Parsing**
- **Issue:** `DateTime.TryParse` is locale-dependent and accepts timestamps or ambiguous dates (`10/21/2026`).
- **Suggestion:** Parse strictly with `DateOnly.TryParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)` and return `Problem("date must be in YYYY-MM-DD format", statusCode: StatusCodes.Status400BadRequest)`.

#### 5. Lines 34 & 38–42 (Rounding, Currency Scale & Refund Attribution) — **High · Financial Accuracy**
- **Issue:**
  1. `Math.Round(..., 2)` uses banker's rounding (`MidpointRounding.ToEven`) on `double`s and hardcodes 2 decimal places—breaking zero-decimal currencies like `JPY` (`mer_003`).
  2. `settled.Sum(x => x.RefundedAmount)` attributes refunds to the **original payment's `CreatedAtUtc` date** rather than the date the refund occurred. If an Oct 10 payment is refunded on Oct 21, the gateway's Oct 21 settlement file deducts it on Oct 21, so this report won't reconcile—and historical days silently change after the fact.
  3. Because `Total` is currently `double` while the gateway settles `GatewayAmountMinor`, summing `Total` can drift from actual bank deposits.
- **Suggestion:**
  1. Switch report math to `decimal` (or sum `GatewayAmountMinor` and convert using currency exponent) with `MidpointRounding.AwayFromZero` and currency-aware scale (`JPY` = `0`, `USD` = `2`).
  2. Either track a `RefundedAtUtc` / separate `Refunds` table so refunds settle on the day they occur, or explicitly label the field as "Refunds against payments from this date" and warn that it won't match cross-day gateway settlement files until timestamped refunds exist.

---

### `bff/src/controllers/reports.controller.ts`

#### 6. Lines 12 & 22 (`settlementCache.get/set(req.originalUrl)`) — **Critical · Security / Cross-Merchant Cache Leak**
- **Issue:** Keying the cache solely on `req.originalUrl` serves Merchant A's settlement totals to Merchant B for 5 minutes (same root cause as `INC-4486`). Worse, because `requireApiKey` only checks that `X-Api-Key` is non-empty, **any bogus API key** gets a `200 OK` cache hit and bypasses `payments-api` authentication completely. Also, caching **today's** in-progress report for 5 minutes serves stale numbers whenever new payments/refunds happen.
- **Suggestion:**
  1. Scope cache keys by a SHA-256 hash of `req.apiKey` plus the validated `YYYY-MM-DD` date (`${sha256(req.apiKey)}:${date}`).
  2. Validate `date` matches `/^\d{4}-\d{2}-\d{2}$/` (return `400` otherwise) so extra query params can't pollute the cache.
  3. Skip caching (or use a very short TTL / invalidate on payment & refund) when `date` is today UTC; only apply the 5-minute TTL to completed past dates. *(Note: once the SQL query in `ReportsController.cs` is indexed, you may not even need a 5-minute BFF cache.)*

---

### `web/src/pages/SettlementPage.tsx`

#### 7. Lines 10 & 29 (`toISOString().slice(0, 10)`) — **High · Timezone Off-by-One**
- **Issue:**
  1. `new Date().toISOString().slice(0, 10)` uses UTC, so in US evenings (e.g., 8 PM PDT) the picker defaults to **tomorrow**.
  2. `value.toISOString().slice(0, 10)` converts local midnight to UTC—in UTC+ timezones (like Sakura Imports in `Asia/Tokyo`), picking `2026-10-21` requests **`2026-10-20`**!
- **Suggestion:** Use `dayjs().format('YYYY-MM-DD')` for the initial state and `onChange={value => { if (value) setDate(value.format('YYYY-MM-DD')) }}`.

#### 8. Lines 14–18 (`useEffect`) — **Medium · Stale Error, Race Condition & Missing Loading State**
- **Issue:** `error` is never cleared when `date` changes (so an error banner sticks forever even after picking a valid date), fast date changes have no cancellation guard (an older slow response can overwrite the current date), and there is no loading indicator.
- **Suggestion:** Clear `error`, track `loading` (`<Spin />`), and guard stale responses with an `active` cleanup flag:
  ```tsx
  useEffect(() => {
    let active = true
    setLoading(true)
    setError(undefined)
    getSettlementReport(date)
      .then(r => { if (active) setReport(r) })
      .catch(e => { if (active) { setReport(undefined); setError(errorMessage(e)) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [date])
  ```

---

### Missing Automated Tests

#### 9. All layers (`payments-api`, `bff`) — **High · Verification Gap**
- **Issue:** Manual spot-checking against seed data won't catch multi-tenant leaks, timezone boundary regressions, or currency rounding bugs.
- **Suggestion:** Add automated tests before merging:
  - **`payments-api`:** Assert `MerchantId` isolation on both summary totals and `ByNetwork`, UTC boundary cutoffs (`23:59:59Z` vs `00:00:00Z`), declined payment exclusion, `JPY` zero-decimal rounding, and `400` on invalid dates.
  - **`bff`:** Assert two merchants requesting the same `date` never share cached reports, and an invalid `X-Api-Key` receives `401` even when the cache is warm.
