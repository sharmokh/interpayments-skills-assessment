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

### ⚖️ Approaches Considered & Trade-offs

| Decision | Chosen | Alternatives Considered & Trade-offs |
| --- | --- | --- |
| **Terminal preview source** | **Live quote from `surcharge-service` via BFF** (debounced, stale-safe) | • *Fix client-side `previewSurcharge`*: zero extra requests when amount changes, but duplicates business rules in JS and will drift again.<br>• *Pass `expectedTotal` / signed quote token into `POST /api/payments`*: closes the TOCTOU window if rates or availability change mid-checkout, but requires a cross-service contract change (tracked in Task 7!). |
| **Monetary wire representation** | **Exact decimal (`BigDecimal` / `decimal`) keeping existing major-unit JSON contract** | • *Integer minor units (`amountMinor`, `totalMinor`) end-to-end*: gold standard for greenfield payment APIs, but a breaking change across all 4 services, seed data, and tests (tracked in Task 7!). |

### 🔧 What I changed (Scala + TypeScript track)

- **🖥️ `web/`** (`NewPaymentPage.tsx`, `money.ts`, `money.test.ts`):
  Deleted client-side `previewSurcharge`. The terminal now fetches a live quote for `(amount, bin)` (debounced, ignoring stale responses, re-quoting on merchant switch) and renders its surcharge, rate, and total directly. Submit stays disabled while quoting or on quote error (with a **Retry** button), and input precision adapts to currency (`0` for `JPY`, `2` for `USD`).
- **⚙️ `surcharge-service/`** (`Surcharging.scala`, `QuoteService.scala`, `Quote.scala`, `MerchantConfig.scala`, `SurchargeCalculatorSpec.scala`):
  Switched money fields to `BigDecimal`, changed rounding to `HALF_UP` using `java.util.Currency.getDefaultFractionDigits` (`JPY` = `0`, `USD` = `2`), and locked surcharging down to `CardType.Credit` only.

### 🏦 Required `.NET` Fix (`payments-api/` — described per Scala track)

To resolve `INC-4478` end-to-end in `payments-api/`:

1. **`Data/Payment.cs`, `Contracts/Payments.cs`, `Services/SurchargeClient.cs`:**
   Change monetary fields (`Amount`, `Surcharge`, `Total`, `RefundedAmount`, `Rate`) from `double` to `decimal` (with `[Range(typeof(decimal), "0.01", "1000000")]`) so binary floating-point drift never enters the service.
2. **`Services/PaymentService.cs` (line 17):**
   Replace `AmountMinor: (long)(quote.Total * 100)` with a currency-aware `ToMinorUnits(decimal amount, string currency)` helper using currency exponents (`JPY` → `0`, `USD`/`CAD`/`EUR`/`GBP`/`MXN` → `2`) and `(long)Math.Round(amount * factor, 0, MidpointRounding.AwayFromZero)`.
   *Why:* Eliminates both IEEE 754 truncation (the 1¢ shortfalls on `Blue Ridge Outfitters` and `Harbor Dental`) and the 100× overcharge on zero-decimal currencies like `JPY`.
