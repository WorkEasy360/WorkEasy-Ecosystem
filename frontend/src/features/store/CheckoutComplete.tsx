"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Icon } from "@/components/sidebar/icons";
import { consoleApi, type InvoiceDetail, type Order, type ProductTrial } from "@/lib/api/console";
import { orgAccountApi, type OrgNotification } from "@/lib/api/orgAccount";
import { storeHostApi, type StorePaymentAttempt } from "@/lib/api/storeHost";
import { describeError } from "@/features/controlplane/ui";
import { PAYMENT_POLL } from "@/features/console/BillingScreen";
import { shelfPrice } from "@/features/storefront/StoreBrowser";
import { useMyAccount, useStoreAccount } from "./account";
import { CheckoutBand, TrustStrip, useCheckoutCatalog } from "./Checkout";
import { PERIOD_MONTHS, addMonths, dayLabel, termLabel, trialLength } from "./format";
import { useStoreSurface } from "./surface";
import { StoreSignInForm } from "./StoreAuth";
import { takeReturnTo } from "./returnTo";
import { AccessActions, useProductAccess } from "./productAccess";
import { myAccountLinks, storePaths } from "./links";
import styles from "./Checkout.module.css";
import shell from "./Store.module.css";

/**
 * Order confirmation (ADR-065): what the **server** says happened - never the
 * provider's return itself, which proves nothing. The page follows the payment
 * until the provider's verified confirmation settles it (or says it is still on
 * its way), then shows the order and payment references, the invoice, the
 * product, whether the subscription is active and whether set-up is waiting -
 * with Open Product, Open User Admin and, for a purchase a product started, the
 * way back to it. A Recharge order says which balance it credits.
 */

type Outcome = "success" | "pending" | "failed";

const ATTEMPT_ENDED = new Set(["failed", "expired", "cancelled"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

const WALLET_NAME: Record<string, string> = { platform: "Platform Wallet", ai_credits: "AI Credits", consumption: "Consumption Wallet" };

type Found = {
  outcome: Outcome;
  attempt?: StorePaymentAttempt;
  invoice?: InvoiceDetail | null;
  order?: Order | null;
  trial?: ProductTrial | null;
  setup: OrgNotification[];
  note?: string;
};

async function settle(slug: string, attemptId: string): Promise<StorePaymentAttempt> {
  const started = Date.now();
  let attempt = await storeHostApi.payment(slug, attemptId);
  // The provider's confirmation (its webhook) can arrive a little after the payer.
  while (!["succeeded", ...ATTEMPT_ENDED].includes(attempt.status) && Date.now() - started < PAYMENT_POLL.timeoutMs) {
    await new Promise((r) => setTimeout(r, PAYMENT_POLL.intervalMs));
    attempt = await storeHostApi.payment(slug, attemptId);
  }
  return attempt;
}

async function orderAndInvoice(slug: string, invoiceId: string | null, orderId: string | null) {
  const invoice = invoiceId ? await consoleApi.invoice(slug, invoiceId).catch(() => null) : null;
  const id = orderId ?? invoice?.order_id ?? null;
  const order = id ? await consoleApi.order(slug, id).catch(() => null) : null;
  return { invoice, order };
}

async function find(slug: string, params: URLSearchParams): Promise<Found> {
  const payment = params.get("payment");
  const orderId = params.get("order");
  const trialId = params.get("trial");
  const setup = await orgAccountApi.notifications(slug).then(
    (r) => r.items.filter((n) => n.category === "setup"),
    () => [] as OrgNotification[],
  );
  if (trialId && UUID.test(trialId)) {
    const trials = await consoleApi.trials(slug);
    const trial = trials.results.find((t) => t.id === trialId) ?? null;
    return { outcome: trial ? "success" : "pending", trial, setup };
  }
  if (payment && UUID.test(payment)) {
    const attempt = await settle(slug, payment);
    const { invoice, order } = await orderAndInvoice(slug, attempt.invoice_id, null);
    const outcome: Outcome = attempt.status === "succeeded" ? "success" : ATTEMPT_ENDED.has(attempt.status) ? "failed" : "pending";
    return { outcome, attempt, invoice, order, setup };
  }
  if (orderId && UUID.test(orderId)) {
    const { invoice, order } = await orderAndInvoice(slug, null, orderId);
    const done = order && ["paid", "fulfilled"].includes(order.status);
    return { outcome: done ? "success" : order?.status === "pending_payment" ? "pending" : "failed", invoice, order, setup };
  }
  return { outcome: "failed", setup, note: "This confirmation link is incomplete." };
}

function subscriptionState(order: Order | null | undefined, trial: ProductTrial | null | undefined, now: number): { label: string; tone: "ok" | "wait" | "bad" } {
  if (trial) return trial.status === "active" ? { label: "Trial active", tone: "ok" } : { label: trial.status.replace(/_/g, " "), tone: "wait" };
  if (!order) return { label: "Checking…", tone: "wait" };
  if (order.status === "fulfilled" && order.starts_at && new Date(order.starts_at).getTime() > now)
    return { label: `Scheduled - starts ${dayLabel(order.starts_at)}`, tone: "ok" };
  if (order.status === "fulfilled") return { label: order.kind === "wallet" ? "Credited" : "Active", tone: "ok" };
  if (order.status === "paid") return { label: order.kind === "wallet" ? "Crediting" : "Activating", tone: "wait" };
  if (order.status === "pending_payment") return { label: "Waiting for payment", tone: "wait" };
  if (order.status === "failed") return { label: "Not activated - refunded", tone: "bad" };
  return { label: order.status === "expired" ? "Expired" : "Cancelled", tone: "bad" };
}

export function CheckoutCompleteScreen() {
  const params = useSearchParams();
  const account = useStoreAccount();
  const myAccount = useMyAccount();
  const rawSlug = params.get("org") ?? "";
  const slug = SLUG.test(rawSlug) ? rawSlug : null;
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [back] = useState(() => (typeof window === "undefined" ? null : takeReturnTo()));
  const key = params.toString();

  useEffect(() => {
    if (account.status !== "signed_in" || !slug) return;
    let live = true;
    find(slug, new URLSearchParams(key)).then(
      (f) => live && setFound(f),
      (err: unknown) => live && setError(describeError(err)),
    );
    return () => {
      live = false;
    };
  }, [account.status, slug, key]);

  const step = found?.outcome === "success" ? "confirmation" : "payment";
  return (
    <div className={shell.container}>
      <CheckoutBand step={step} />
      {account.status === "loading" ? (
        <p aria-live="polite">Checking your sign-in…</p>
      ) : account.status === "signed_out" ? (
        <section className={`${shell.card} ${styles.card}`} aria-labelledby="complete-sign-in">
          <h2 id="complete-sign-in" className={styles.cardTitle}>
            Sign in to see your order
          </h2>
          <p className={styles.muted}>Your payment is safe either way: it is confirmed with the provider, not by this page.</p>
          <StoreSignInForm compact onSignedIn={account.refresh} />
        </section>
      ) : !slug ? (
        <p role="alert" className={`${shell.card} ${shell.empty}`}>
          This confirmation link is incomplete. Your orders are in My Account.
        </p>
      ) : error ? (
        <p role="alert" className={`${shell.card} ${shell.empty}`}>
          {error}
        </p>
      ) : !found ? (
        <section className={`${shell.card} ${styles.card} ${styles.confirm}`} aria-busy="true">
          <p className={styles.confirmTitle} aria-live="polite">
            Confirming your payment with the provider…
          </p>
          <p className={styles.muted}>This usually takes a few seconds. Please keep this page open.</p>
        </section>
      ) : (
        <Confirmation found={found} slug={slug} back={back} open={(path) => void myAccount.open(path)} />
      )}
      <TrustStrip />
    </div>
  );
}

function Confirmation({ found, slug, back, open }: { found: Found; slug: string; back: { url: string; label: string } | null; open: (path: string) => void }) {
  const { outcome, attempt, invoice, order, trial, setup } = found;
  const [now] = useState(() => Date.now());
  const state = subscriptionState(order, trial, now);
  const catalog = useCheckoutCatalog();
  const surface = useStoreSurface();
  const trialCard = trial ? catalog?.products.find((p) => p.code === trial.product_code) : undefined;
  const trialName = trialCard?.title ?? trial?.product_code ?? "";
  // Store redesign (2026-11-30): a plan bought for one product (paid, or a
  // no-cost plan) shows the same server-decided action as a trial - Setting Up
  // until provisioning is done, then Sign In - for the organization the Store
  // is reading access for. Any other case keeps My Products.
  const access = useProductAccess();
  const boughtCode =
    outcome === "success" && !trial && order && order.kind !== "wallet" && order.product_codes?.length === 1 ? order.product_codes[0] : null;
  const boughtCard = boughtCode ? catalog?.products.find((p) => p.code === boughtCode) : undefined;
  const showAccess = Boolean(boughtCode && access.slug === slug);
  const refreshAccess = access.refresh;
  useEffect(() => {
    // The order just changed what this organization holds: read access afresh.
    if (showAccess) refreshAccess();
  }, [showAccess, refreshAccess]);
  const links = myAccountLinks(slug);
  const wallet = order?.kind === "wallet" ? (order.lines?.[0] as { wallet_kind?: string } | undefined)?.wallet_kind : undefined;
  const currency = order?.currency ?? attempt?.currency ?? "INR";
  // ADR-080: a plan bought while the product was still held starts later.
  const scheduled = Boolean(order?.starts_at && new Date(order.starts_at).getTime() > now);
  const boughtPlan = boughtCard?.plans.find((p) => p.name && order?.description?.startsWith(p.name));
  const starts = trial ? new Date(trial.started_at) : order?.starts_at ? new Date(order.starts_at) : order?.fulfilled_at ? new Date(order.fulfilled_at) : null;
  const ends = trial ? new Date(trial.ends_at) : starts && order ? addMonths(starts, PERIOD_MONTHS[order.billing_interval] ?? 1) : null;
  const seats = trial ? trial.seats : boughtPlan ? boughtPlan.included_seats * (order?.quantity ?? 1) : null;
  const headline =
    outcome === "success"
      ? trial
        ? "Free trial activated"
        : order?.kind === "wallet"
          ? "Recharge successful"
          : scheduled
            ? `Purchase successful - your plan starts ${dayLabel(order?.starts_at)}`
            : order?.requires_payment === false && (order?.amount_due_minor ?? 0) === 0
              ? "Your plan is active"
              : "Purchase successful"
      : outcome === "pending"
        ? "Your payment is being confirmed"
        : "The payment did not go through";
  return (
    <section className={`${shell.card} ${styles.card} ${styles.confirm}`} aria-labelledby="confirm-title">
      <p className={`${styles.confirmIcon} ${outcome === "success" ? styles.ok : outcome === "pending" ? styles.wait : styles.bad}`} aria-hidden="true">
        <Icon name={outcome === "success" ? "checkCircle" : outcome === "pending" ? "clock" : "xCircle"} size={44} />
      </p>
      <h2 id="confirm-title" className={styles.confirmTitle}>
        {headline}
      </h2>
      <p className={styles.muted} role="status">
        {outcome === "success"
          ? trial
            ? "Nothing was charged. Your access is set up automatically - open the product straight from here."
            : order?.kind === "wallet"
              ? `The payment is confirmed${wallet ? ` and your ${WALLET_NAME[wallet] ?? "wallet"} is credited once the order completes` : ""}.`
              : scheduled
                ? "The payment is confirmed. Your current access keeps running until then, and the new plan starts by itself - nothing more to pay or do."
                : "Your subscription is active and your seat is ready. Open the product now; invite your team whenever you like."
          : outcome === "pending"
            ? "We have not received the provider's confirmation yet. Nothing activates until it arrives; this page and My Account update when it does."
            : found.note ?? "Nothing was charged, and any Platform Wallet amount that was reserved has been released. You can try again."}
      </p>
      <dl className={styles.confirmFacts}>
        {order && (
          <div>
            <dt>Order reference</dt>
            <dd>{order.number}</dd>
          </div>
        )}
        {attempt && (
          <div>
            <dt>Payment reference</dt>
            <dd className={styles.mono}>{attempt.attempt_id.slice(0, 8).toUpperCase()}</dd>
          </div>
        )}
        {invoice && (
          <div>
            <dt>Invoice</dt>
            <dd>
              {invoice.number}{" "}
              <button type="button" className={styles.linkButton} onClick={() => open(`/o/${encodeURIComponent(slug)}/orders`)}>
                View in My Account
              </button>
            </dd>
          </div>
        )}
        {(order || trial) && (
          <div>
            <dt>{order?.kind === "wallet" ? "Recharge" : "Purchased product"}</dt>
            <dd>{order?.description ?? trialName}</dd>
          </div>
        )}
        {attempt && (attempt.wallet_amount_minor ?? 0) > 0 && (
          <div>
            <dt>Paid from Platform Wallet</dt>
            <dd>
              {shelfPrice(attempt.wallet_amount_minor ?? 0, currency)}
              {attempt.wallet_status === "held" ? " (reserved)" : attempt.wallet_status === "released" ? " (released)" : ""}
            </dd>
          </div>
        )}
        {attempt && attempt.provider !== "wallet" && (
          <div>
            <dt>Paid online</dt>
            <dd>{shelfPrice(attempt.amount_minor, currency)}</dd>
          </div>
        )}
        {order && order.kind !== "wallet" && (
          <div>
            <dt>Plan</dt>
            <dd>
              {order.description}
              {order.billing_interval ? ` · ${termLabel(order.billing_interval)}` : ""}
            </dd>
          </div>
        )}
        {trial && (
          <div>
            <dt>Trial</dt>
            <dd>{trialLength(trial.duration_days) ?? `${trial.duration_days} days`}</dd>
          </div>
        )}
        {outcome === "success" && order?.kind !== "wallet" && starts && (
          <div>
            <dt>{trial ? "Trial starts" : "Starts"}</dt>
            <dd>{dayLabel(starts.toISOString())}</dd>
          </div>
        )}
        {outcome === "success" && order?.kind !== "wallet" && ends && (
          <div>
            <dt>{trial ? "Trial ends" : "Renews or ends"}</dt>
            <dd>{dayLabel(ends.toISOString())}</dd>
          </div>
        )}
        {outcome === "success" && seats !== null && (
          <div>
            <dt>Seats included</dt>
            <dd>{seats} (yours is assigned)</dd>
          </div>
        )}
        {(order || trial) && (
          <div>
            <dt>{order?.kind === "wallet" ? "Status" : "Subscription status"}</dt>
            <dd>
              <span className={`${styles.stateChip} ${styles[state.tone]}`}>{state.label}</span>
            </dd>
          </div>
        )}
        {order?.kind !== "wallet" && (
          <div>
            <dt>Setup status</dt>
            <dd>{setup.length > 0 ? `${setup[0].title}${setup.length > 1 ? ` (+${setup.length - 1} more)` : ""}` : "Nothing waiting"}</dd>
          </div>
        )}
      </dl>
      <div className={styles.confirmActions}>
        {trial && outcome === "success" ? (
          // 2026-11-28: the product itself, once the server says it opens.
          <AccessActions code={trial.product_code} title={trialName} productSlug={trialCard?.slug ?? trial.product_code} showBuy={false} />
        ) : showAccess && boughtCode ? (
          <AccessActions code={boughtCode} title={boughtCard?.title ?? order?.description ?? boughtCode} productSlug={boughtCard?.slug ?? boughtCode} showBuy={false} />
        ) : order?.kind === "wallet" ? (
          <button type="button" className={shell.primary} onClick={() => open(links[2].path)}>
            <Icon name="wallet" size={18} /> View Transaction
          </button>
        ) : (
          <button type="button" className={shell.primary} onClick={() => open(setup.length > 0 ? `/o/${encodeURIComponent(slug)}/apps?filter=setup` : links[0].path)}>
            <Icon name="apps" size={18} /> {setup.length > 0 ? "Finish Setup in My Products" : "Open Product"}
          </button>
        )}
        {outcome === "success" && order?.kind !== "wallet" && (
          <>
            <button type="button" className={shell.secondary} onClick={() => open(links[0].path)}>
              <Icon name="apps" size={18} /> View My Products
            </button>
            <button type="button" className={shell.secondary} onClick={() => open(links[1].path)}>
              <Icon name="receipt" size={18} /> Manage Subscription
            </button>
            <button type="button" className={shell.secondary} onClick={() => open(links[3].path)}>
              <Icon name="userPlus" size={18} /> Invite Team Members
            </button>
          </>
        )}
        {(outcome !== "success" || order?.kind === "wallet") && (
          <button type="button" className={shell.secondary} onClick={() => open(`/o/${encodeURIComponent(slug)}/dashboard`)}>
            <Icon name="dashboard" size={18} /> Open User Admin
          </button>
        )}
        {back && (
          <a href={back.url} className={shell.secondary}>
            <Icon name="chevronLeft" size={18} /> Back to {back.label}
          </a>
        )}
        {outcome !== "success" && (
          <Link href={order?.kind === "wallet" ? storePaths.recharge : surface.paths.products()} className={shell.secondary}>
            Try again
          </Link>
        )}
      </div>
    </section>
  );
}
