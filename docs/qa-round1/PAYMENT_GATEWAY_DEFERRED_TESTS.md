# Tests deferred until a payment gateway is integrated

The owner's brief excludes the payment gateway: real online payments (UPI, card, net banking), gateway webhooks, gateway verification, bank settlement, and gateway-based refunds and reconciliation. Nothing in QA round 1 touches them. **No test here was run, simulated against production, or marked as passed.**

Locally, the checkout runs against the development payment provider (`W360_PAYMENTS_FAKE_PROVIDER=true`, scratch databases only). That proves the platform's side of an order (quote, order, invoice, activation once payment is confirmed). It does not prove any gateway.

| Area | Test to run once a gateway exists | Related QA item |
|---|---|---|
| Payment states | Pending → successful / failed / cancelled, driven by the gateway's real responses; safe retry after a failure | BL-004, TC-045 |
| Webhooks | Signature verification; replayed and out-of-order events applied once; unknown events refused | BL-003, BL-007 |
| Verification | No subscription becomes paid-active without a verified capture | Brief §03 |
| Duplicate submission | Two clicks or two tabs: one charge, one order (the platform already enforces `Idempotency-Key` on its side) | BL-003 |
| Amount integrity | The gateway charge equals the server quote, including GST; a tampered client amount is refused | BL-001, BL-002 |
| Refunds | Gateway refund ↔ platform refund record ↔ invoice credit note; partial refunds | Refund policy (ADR-058) |
| Reconciliation | Settlement report ↔ orders ↔ invoices, per day | BL-005 |
| Wallet top-ups by gateway | Platform and Consumption Wallet credited only after a verified capture, exactly once | BL-005, BL-006, OBS-02 |
| Trial to paid with a real card | Card collected during a trial; the first charge at trial end; failure → past_due / grace per dunning | BL-009 |
| Renewals | An automatic renewal charge on `current_period_end`; a failed renewal follows the state machine | BL-008, [SUBSCRIPTION_STATE_MACHINE.md](SUBSCRIPTION_STATE_MACHINE.md) |

Already covered without a gateway, and run this round where listed in [REGRESSION_TEST_REPORT.md](REGRESSION_TEST_REPORT.md):

- server-side quotes and GST;
- `Idempotency-Key` replay;
- zero-value checkout;
- wallet-paid orders;
- refunds recorded by staff;
- scheduled paid terms after a trial.
