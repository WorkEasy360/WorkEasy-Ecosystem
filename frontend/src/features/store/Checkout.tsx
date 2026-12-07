"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/sidebar/icons";
import { ApiError } from "@/lib/api/client";
import { consoleApi, type ConsoleAccess, type Order, type OrderQuote, type OrderRequest } from "@/lib/api/console";
import { orgAccountApi, type BillingProfile, type OrgWallets } from "@/lib/api/orgAccount";
import { publicApi, type PublicStoreCard, type PublicStorePage } from "@/lib/api/public";
import { storeHostApi, type PaymentOption, type StorePaymentAttempt } from "@/lib/api/storeHost";
import { productAccessApi } from "@/lib/api/productAccess";
import { describeError } from "@/features/controlplane/ui";
import { toMinor } from "@/features/controlplane/amounts";
import { REFERRAL_TOKEN } from "@/features/auth/SelfService";
import { PAYMENT_POLL, checkoutNavigation, safeCheckoutUrl } from "@/features/console/BillingScreen";
import { shelfPrice } from "@/features/storefront/StoreBrowser";
import { useMyAccount, useStoreAccount } from "./account";
import { checkoutFrom, type CheckoutContext } from "./checkoutLinks";
import { PERIOD_MONTHS, addMonths, dayLabel, perLabel, periodLabel, termLabel, trialLength } from "./format";
import { rememberReturnTo } from "./returnTo";
import { ProductTile, cardLines, tileIcon } from "./ProductCard";
import { StoreSignInForm, StoreSignUpForm } from "./StoreAuth";
import { useShellCatalog } from "./StoreShell";
import { trialProblem } from "./productAccess";
import { myAccountLinks, storePaths } from "./links";
import { useStoreSurface } from "./surface";
import styles from "./CheckoutPage.module.css";
import band from "./Checkout.module.css";
import shell from "./Store.module.css";

/**
 * The checkout (ADR-080, the owner's "Easy CRM - Product Page & Checkout
 * Redesign", page 3) - the same in the public Store and the User Admin Store:
 *
 *   Plan ✓ - Details & payment - Done
 *
 * Left (about two thirds): 1. Account (name, work email, mobile, organization -
 * filled in for a signed-in customer), 2. Billing (state or place of supply, PIN,
 * address, an optional GSTIN), 3. Payment method (only what is really
 * connected: the payment provider's own methods, and the Platform Wallet where
 * allowed). Right (sticky): the order summary - product, plan, validity, seats,
 * Change, coupon, subtotal, discount, GST, wallet, total today, when it starts
 * and renews - and the one button.
 *
 * A free trial is a short page: what it is, how long, the seats, its dates,
 * ₹0, Start Free Trial - no billing form, no payment method.
 *
 * Bought while the product is still held (a trial, a free plan, a paid plan),
 * the server answers with a `schedule`: the plan is paid for today and starts
 * when the current one ends. The page says so in plain words and the customer
 * ticks that they understand before paying (the server refuses otherwise).
 *
 * Nothing here decides a price, an eligibility or an outcome: the quote is the
 * server's, the wallet amount is checked again on the server, the order and the
 * payment are idempotent (one key per visit), and only the server's verified
 * payment activates anything - the confirmation page asks the server.
 */

const BUY = "commercial.subscription.manage";
const PAY = "platform.billing.manage";
const VIEW_BILLING = "platform.billing.view";

/** India's states and union territories - the GST place of supply. */
const INDIAN_STATES = [
  "Andaman and Nicobar Islands",
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chandigarh",
  "Chhattisgarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jammu and Kashmir",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Ladakh",
  "Lakshadweep",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Puducherry",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
];

const COUNTRIES: { code: string; name: string }[] = [
  { code: "IN", name: "India" },
  { code: "AE", name: "United Arab Emirates" },
  { code: "GB", name: "United Kingdom" },
  { code: "US", name: "United States" },
  { code: "SG", name: "Singapore" },
  { code: "AU", name: "Australia" },
  { code: "CA", name: "Canada" },
];

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** The checkout's progress: Plan ✓ - Details & payment - Done. */
export function CheckoutSteps({ step }: { step: "details" | "done" }) {
  const at = step === "details" ? 1 : 2;
  const labels = ["Plan", "Details & payment", "Done"];
  return (
    <div className={styles.stepsBar}>
      <ol className={styles.steps} aria-label="Checkout steps">
        {labels.map((label, i) => (
          <li key={label} className={`${styles.step} ${i < at ? styles.stepDone : ""} ${i === at ? styles.stepNow : ""}`} aria-current={i === at ? "step" : undefined}>
            <span className={styles.stepMark}>{i < at ? <Icon name="check" size={14} /> : i + 1}</span>
            <span>{label}</span>
          </li>
        ))}
      </ol>
      <span className={styles.secure}>
        <Icon name="lock" size={15} /> Secure checkout
      </span>
    </div>
  );
}

/** Kept for the confirmation page's older callers. */
export function CheckoutBand({ step }: { step: "order" | "payment" | "confirmation" }) {
  return <CheckoutSteps step={step === "confirmation" ? "done" : "details"} />;
}

function Card({ n, title, aside, children }: { n?: number; title: string; aside?: ReactNode; children: ReactNode }) {
  const headingId = useId();
  return (
    <section className={`${shell.card} ${styles.card}`} aria-labelledby={headingId}>
      <div className={styles.cardHead}>
        <h2 id={headingId} className={styles.cardTitle}>
          {n ? `${n}. ` : ""}
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

// --- 1. account ----------------------------------------------------------------------

function SignedOut({ returnPath }: { returnPath: string }) {
  const account = useStoreAccount();
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [sent, setSent] = useState(false);
  return (
    <>
      <div className={styles.segmented} role="radiogroup" aria-label="Your account">
        <button type="button" role="radio" aria-checked={mode === "existing"} onClick={() => setMode("existing")}>
          I have an account
        </button>
        <button type="button" role="radio" aria-checked={mode === "new"} onClick={() => setMode("new")}>
          Create an account
        </button>
      </div>
      {mode === "existing" ? (
        <StoreSignInForm compact onSignedIn={account.refresh} />
      ) : sent ? (
        <p role="status" className={shell.notice}>
          <Icon name="mail" size={18} /> Check your email. The link signs you in and brings you back to this checkout with your plan still chosen.
        </p>
      ) : (
        <StoreSignUpForm returnPath={returnPath} onSent={() => setSent(true)} />
      )}
    </>
  );
}

function OrganizationField({ trial, fixed }: { trial: boolean; fixed: boolean }) {
  const account = useStoreAccount();
  const selectId = useId();
  const orgs = account.organizations;
  if (orgs.length === 0) return <NoOrganization trial={trial} />;
  return (
    <div className={styles.field}>
      <label htmlFor={selectId}>Organization name</label>
      {orgs.length === 1 || fixed ? (
        <input id={selectId} className="w360-input" value={account.organization?.display_name ?? orgs[0].display_name} readOnly />
      ) : (
        <select id={selectId} className="w360-input" value={account.organization?.slug ?? ""} onChange={(e) => account.chooseOrganization(e.target.value)}>
          {orgs.map((o) => (
            <option key={o.slug} value={o.slug}>
              {o.display_name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function NoOrganization({ trial }: { trial: boolean }) {
  const account = useStoreAccount();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const key = useRef(newKey());
  if (trial) {
    return (
      <p className={shell.notice} role="status">
        <Icon name="building" size={18} />
        <span>Your workspace is created automatically when you start the trial. You will be its owner.</span>
      </p>
    );
  }
  return (
    <div className={`${shell.notice} ${shell.warningNotice}`} role="status">
      <Icon name="info" size={18} />
      <span>
        Buying is for an organization, and your account has none yet.{" "}
        <button
          type="button"
          className={styles.linkButton}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setProblem(null);
            try {
              const made = await productAccessApi.ensureWorkspace(key.current);
              account.chooseOrganization(made.slug);
              account.refresh();
            } catch (err) {
              setProblem(err instanceof ApiError ? describeError(err) : "The workspace could not be created. Try again.");
              setBusy(false);
            }
          }}
        >
          {busy ? "Creating your workspace…" : "Create my workspace"}
        </button>{" "}
        (you will be its owner).
        {problem && (
          <span role="alert" className="w360-error-text">
            {" "}
            {problem}
          </span>
        )}
      </span>
    </div>
  );
}

// --- 2. billing ----------------------------------------------------------------------

type Billing = {
  name: string;
  email: string;
  phone: string;
  country: string;
  state: string;
  postal: string;
  address: string;
  city: string;
  hasGst: boolean;
  gst: string;
};

const GSTIN = /^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/;

function billingProblems(b: Billing): string[] {
  const found: string[] = [];
  if (!b.name.trim()) found.push("Enter the name the invoice is made out to (your business, or your full name).");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email.trim())) found.push("Enter a valid billing email.");
  if (b.phone.trim() && !/^[0-9 +-]{7,20}$/.test(b.phone.trim())) found.push("Enter the full mobile number (digits only).");
  if (b.country === "IN" && !b.state) found.push("Choose the state - it is the place of supply for GST.");
  if (b.country === "IN" && b.postal.trim() && !/^[1-9][0-9]{5}$/.test(b.postal.trim())) found.push("A PIN code is six digits.");
  if (b.hasGst && !GSTIN.test(b.gst.trim().toUpperCase())) found.push("That GSTIN does not look right (15 characters, e.g. 09ABCDE1234F1Z5).");
  return found;
}

function billingFrom(profile: BillingProfile | null, fallbackName: string, fallbackEmail: string): Billing {
  return {
    name: profile?.legal_name || fallbackName,
    email: profile?.billing_email || fallbackEmail,
    phone: profile?.billing_phone ?? "",
    country: profile?.country || "IN",
    state: profile?.state ?? "",
    postal: profile?.postal_code ?? "",
    address: profile?.address_line1 ?? "",
    city: profile?.city ?? "",
    hasGst: Boolean(profile?.tax_reference),
    gst: profile?.tax_reference ?? "",
  };
}

function BillingFields({ billing, set, problems, locked }: { billing: Billing; set: (patch: Partial<Billing>) => void; problems: string[]; locked: boolean }) {
  const ids = { name: useId(), email: useId(), country: useId(), state: useId(), postal: useId(), address: useId(), city: useId(), gst: useId(), hasGst: useId() };
  const india = billing.country === "IN";
  return (
    <fieldset className={styles.fields} disabled={locked}>
      <legend className="w360-visually-hidden">Billing details</legend>
      <div className={styles.field}>
        <label htmlFor={ids.name}>Invoice name</label>
        <input id={ids.name} className="w360-input" value={billing.name} maxLength={200} autoComplete="organization" onChange={(e) => set({ name: e.target.value })} />
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.email}>Billing email</label>
        <input id={ids.email} className="w360-input" type="email" value={billing.email} maxLength={254} autoComplete="email" onChange={(e) => set({ email: e.target.value })} />
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.country}>Country</label>
        <select id={ids.country} className="w360-input" value={billing.country} onChange={(e) => set({ country: e.target.value, state: "" })}>
          {COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.state}>{india ? "State (place of supply)" : "State or region"}</label>
        {india ? (
          <select id={ids.state} className="w360-input" value={billing.state} onChange={(e) => set({ state: e.target.value })}>
            <option value="">Choose a state</option>
            {INDIAN_STATES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        ) : (
          <input id={ids.state} className="w360-input" value={billing.state} maxLength={100} autoComplete="address-level1" onChange={(e) => set({ state: e.target.value })} />
        )}
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.postal}>{india ? "PIN code" : "Postal code"}</label>
        <input id={ids.postal} className="w360-input" value={billing.postal} maxLength={india ? 6 : 20} inputMode={india ? "numeric" : "text"} autoComplete="postal-code" onChange={(e) => set({ postal: e.target.value })} />
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.city}>City</label>
        <input id={ids.city} className="w360-input" value={billing.city} maxLength={100} autoComplete="address-level2" onChange={(e) => set({ city: e.target.value })} />
      </div>
      <div className={`${styles.field} ${styles.fieldWide}`}>
        <label htmlFor={ids.address}>Billing address</label>
        <input id={ids.address} className="w360-input" value={billing.address} maxLength={200} placeholder="Street, area" autoComplete="street-address" onChange={(e) => set({ address: e.target.value })} />
      </div>
      <label className={`${styles.check} ${styles.fieldWide}`} htmlFor={ids.hasGst}>
        <input id={ids.hasGst} type="checkbox" checked={billing.hasGst} onChange={(e) => set({ hasGst: e.target.checked })} />
        <span>I have a GSTIN - claim input tax credit</span>
      </label>
      {billing.hasGst && (
        <div className={styles.field}>
          <label htmlFor={ids.gst}>GSTIN</label>
          <input id={ids.gst} className="w360-input" value={billing.gst} maxLength={15} autoComplete="off" placeholder="09ABCDE1234F1Z5" onChange={(e) => set({ gst: e.target.value.toUpperCase() })} />
        </div>
      )}
      {problems.length > 0 && (
        <ul role="alert" className={`${styles.problems} ${styles.fieldWide}`}>
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

// --- what is being bought ------------------------------------------------------------

type Picked = {
  card: PublicStoreCard & { highlights?: string[]; card_highlights?: string[] };
  plan: PublicStoreCard["plans"][number] & { included_usage?: Record<string, number>; renewal_rule?: string };
};

function findPicked(products: PublicStoreCard[], ctx: CheckoutContext): Picked | null {
  for (const card of products) {
    const plan =
      ctx.target.kind === "plan"
        ? card.plans.find((p) => p.plan_version_id === (ctx.target as { plan: string }).plan)
        : card.code === ctx.target.product
          ? card.plans.find((p) => p.plan_code === (ctx.target as { plan: string }).plan)
          : undefined;
    if (plan) return { card, plan };
  }
  return null;
}

/** The catalog the checkout reads its product from: the public Store's (already
 * loaded by its frame), or the organization's own listing in User Admin. */
export function useCheckoutCatalog(): PublicStorePage | null {
  const shellCatalog = useShellCatalog();
  const surface = useStoreSurface();
  const [own, setOwn] = useState<PublicStorePage | null>(null);
  useEffect(() => {
    if (shellCatalog || surface.kind === "public") return;
    let live = true;
    surface.loadStore({}).then(
      (page) => live && setOwn(page),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [shellCatalog, surface]);
  return shellCatalog ?? own;
}

// --- the server's quote --------------------------------------------------------------

function useQuote(slug: string | null, request: OrderRequest | null, ready: boolean) {
  const [state, setState] = useState<{ key: string; quote?: OrderQuote; error?: string; couponProblem?: string; reason?: string }>({ key: "" });
  const key = slug && request && ready ? `${slug}:${JSON.stringify(request)}` : "";
  useEffect(() => {
    if (!key || !slug || !request) return;
    let live = true;
    consoleApi.quoteOrder(slug, request).then(
      (quote) => live && setState({ key, quote }),
      async (err: unknown) => {
        // A refused coupon prices the order without it, saying why.
        if (request.coupon_code && err instanceof ApiError && (err.body as { reason?: string } | undefined)?.reason === "coupon_invalid") {
          const { coupon_code: _drop, ...rest } = request;
          void _drop;
          try {
            const quote = await consoleApi.quoteOrder(slug, rest);
            if (live) setState({ key, quote, couponProblem: describeError(err) });
            return;
          } catch (again) {
            if (live) setState({ key, error: describeError(again) });
            return;
          }
        }
        const reason = err instanceof ApiError ? (err.body as { reason?: string } | undefined)?.reason : undefined;
        if (live) setState({ key, error: quoteProblem(err), reason });
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names slug and request
  }, [key]);
  return state.key === key ? state : { key };
}

/** Why an order cannot be quoted, in the buyer's words. */
export function quoteProblem(err: unknown): string {
  if (err instanceof ApiError && err.code === "price_not_available") {
    return "This plan has no price for the chosen billing period. Choose another plan or period, or contact us.";
  }
  return describeError(err);
}

/** The words for a holding a scheduled plan follows. */
function currentWords(kind: string): string {
  switch (kind) {
    case "product_trial":
    case "trial":
      return "free trial";
    case "free_plan":
      return "free plan";
    default:
      return "current plan";
  }
}

/** The browser's view of a payment until there is somewhere to go: the
 * confirmation (paid from the wallet alone), or the provider's secure page. */
async function followPayment(
  attempt: StorePaymentAttempt,
  { slug, onStatus, onSucceeded, onEnded }: { slug: string; onStatus: (s: string) => void; onSucceeded: (attemptId: string) => void; onEnded: () => void },
): Promise<void> {
  const started = Date.now();
  let current = attempt;
  while (true) {
    if (current.status === "succeeded") {
      onSucceeded(current.attempt_id);
      return;
    }
    if (current.status === "awaiting_payment" && current.checkout_url) {
      const url = safeCheckoutUrl(current.checkout_url);
      if (!url) throw new Error("The payment page's address could not be verified, so it was not opened.");
      onStatus("Opening the secure payment page…");
      checkoutNavigation.assign(url);
      return;
    }
    if (["failed", "expired", "cancelled"].includes(current.status)) {
      onEnded();
      throw new Error(
        current.status === "failed"
          ? "The payment could not be started. Nothing was charged; any wallet amount was released. Try again."
          : "The payment ended before it was completed. Nothing was charged. Try again.",
      );
    }
    if (Date.now() - started > PAYMENT_POLL.timeoutMs) {
      throw new Error("The payment page is taking longer than usual. Choose Pay again in a minute - it continues the same payment.");
    }
    await new Promise((r) => setTimeout(r, PAYMENT_POLL.intervalMs));
    current = await storeHostApi.payment(slug, current.attempt_id);
  }
}

export function CheckoutScreen() {
  const params = useSearchParams();
  const surface = useStoreSurface();
  const ctx = useMemo(() => checkoutFrom(params), [params]);
  if (!ctx) {
    return (
      <div className={shell.container}>
        <CheckoutSteps step="details" />
        <div className={`${shell.card} ${shell.empty}`} role="alert">
          <p>Nothing was chosen to buy.</p>
          <p>
            <Link href={surface.paths.products()} className={shell.primary}>
              Browse products
            </Link>
          </p>
        </div>
      </div>
    );
  }
  return <Checkout ctx={ctx} returnPath={`${surface.paths.checkoutBase}?${params.toString()}`} />;
}

function Checkout({ ctx, returnPath }: { ctx: CheckoutContext; returnPath: string }) {
  const router = useRouter();
  const surface = useStoreSurface();
  const account = useStoreAccount();
  const myAccount = useMyAccount();
  const catalog = useCheckoutCatalog();
  const slug = account.organization?.slug ?? null;
  const picked = catalog ? findPicked(catalog.products, ctx) : null;
  const trial = ctx.target.kind === "trial";
  const interval = ctx.target.kind === "plan" ? ctx.target.interval : "";
  const seats = ctx.target.kind === "plan" ? ctx.target.quantity : 1;
  const ids = { phone: useId(), name: useId(), email: useId(), accept: useId(), coupon: useId(), wallet: useId() };

  const [access, setAccess] = useState<{ slug: string; data?: ConsoleAccess; error?: string } | null>(null);
  const [profile, setProfile] = useState<{ slug: string; account: BillingProfile | null } | null>(null);
  const [wallets, setWallets] = useState<{ slug: string; data: OrgWallets | null } | null>(null);
  const [billing, setBillingState] = useState<Billing>(billingFrom(null, "", ""));
  const [billingDirty, setBillingDirty] = useState(false);
  const [billingProblemsShown, setBillingProblemsShown] = useState<string[]>([]);
  const [coupon, setCoupon] = useState(ctx.target.kind === "plan" ? (ctx.target.coupon ?? "") : "");
  const [couponText, setCouponText] = useState("");
  const [useWallet, setUseWallet] = useState(false);
  const [walletText, setWalletText] = useState("");
  const [option, setOption] = useState<PaymentOption | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [returnOk, setReturnOk] = useState(false);
  const orderKey = useRef(newKey());
  const workspaceKey = useRef(newKey());
  const payKey = useRef(newKey());
  const placed = useRef<Order | null>(null);
  const setBilling = (patch: Partial<Billing>) => {
    setBillingState((b) => ({ ...b, ...patch }));
    setBillingDirty(true);
  };

  // Who may do what in the chosen organization - read again from the server.
  useEffect(() => {
    if (!slug) return;
    let live = true;
    consoleApi.access(slug).then(
      (data) => live && setAccess({ slug, data }),
      (err: unknown) => live && setAccess({ slug, error: describeError(err) }),
    );
    return () => {
      live = false;
    };
  }, [slug]);
  const perms = access?.slug === slug ? (access.data?.permissions ?? []) : [];
  const canBuy = perms.includes(BUY);
  const canPay = perms.includes(PAY);
  const canSeeBilling = perms.includes(VIEW_BILLING);

  // The billing profile and the wallets, when this person may read them: what
  // the organization already gave is filled in, never asked for again.
  useEffect(() => {
    if (!slug || !canSeeBilling) return;
    let live = true;
    consoleApi.billingAccount(slug).then(
      ({ billing_account }) => {
        if (!live) return;
        const b = billing_account as BillingProfile | null;
        setProfile({ slug, account: b });
        setBillingState(billingFrom(b, account.organization?.display_name ?? account.session?.name ?? "", account.session?.email ?? ""));
        setBillingDirty(!b);
      },
      () => live && setProfile({ slug, account: null }),
    );
    orgAccountApi.wallets(slug).then(
      (data) => live && setWallets({ slug, data }),
      () => live && setWallets({ slug, data: null }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload per organization
  }, [slug, canSeeBilling]);
  const billingAccount = profile?.slug === slug ? profile.account : undefined;

  // The return address a product sent the buyer with - shown only once approved.
  useEffect(() => {
    if (!ctx.returnTo) return;
    let live = true;
    const back = ctx.returnTo;
    storeHostApi.returnCheck(back.product, back.url).then(
      (r) => {
        if (!live) return;
        setReturnOk(r.allowed);
        if (r.allowed) rememberReturnTo({ url: back.url, label: "the product" });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [ctx.returnTo]);

  const request: OrderRequest | null =
    ctx.target.kind === "plan"
      ? {
          plan_version_id: ctx.target.plan,
          billing_interval: ctx.target.interval,
          ...(ctx.target.quantity > 1 ? { quantity: ctx.target.quantity } : {}),
          ...(coupon ? { coupon_code: coupon } : {}),
        }
      : null;
  const quoteState = useQuote(slug, request, Boolean(canBuy && billingAccount));
  const quote = quoteState.quote ?? null;
  const schedule = quote?.schedule ?? null;

  const row = picked?.plan.prices.find((x) => x.interval === interval && x.amount_minor !== null) ?? null;
  const currency = quote?.currency ?? row?.currency ?? billingAccount?.currency ?? catalog?.currency ?? "INR";
  useEffect(() => {
    if (!currency) return;
    let live = true;
    storeHostApi.paymentOption(currency).then(
      (o) => live && setOption(o),
      () => live && setOption({ available: false, provider: null, label: null, methods: [] }),
    );
    return () => {
      live = false;
    };
  }, [currency]);

  const walletData = wallets?.slug === slug ? wallets.data : null;
  const walletBalance = walletData?.platform.exists && walletData.platform.currency === quote?.currency ? walletData.platform.balance_minor : 0;
  const total = quote?.requires_payment ? quote.amount_due_minor : 0;
  const walletMax = Math.min(walletBalance, total);
  const walletWanted = useWallet ? (toMinor(walletText || "0", quote?.currency ?? "INR") ?? -1) : 0;
  const fromWallet = useWallet && walletWanted > 0 ? Math.min(walletMax, walletWanted) : 0;
  const payNow = total - fromWallet;
  const walletAllowed = Boolean(quote?.requires_payment && walletBalance > 0 && canPay);

  const signedIn = account.status === "signed_in";
  const gatewayNeeded = Boolean(quote?.requires_payment && payNow > 0);
  const gatewayMissing = gatewayNeeded && option !== null && !option.available;
  const fixedOrganization = surface.kind === "console";

  async function saveBilling(): Promise<boolean> {
    if (!slug) return false;
    const found = billingProblems(billing);
    setBillingProblemsShown(found);
    if (found.length) return false;
    const changes = {
      legal_name: billing.name.trim(),
      billing_email: billing.email.trim(),
      billing_phone: billing.phone.trim(),
      country: billing.country,
      state: billing.state,
      postal_code: billing.postal.trim(),
      city: billing.city.trim(),
      address_line1: billing.address.trim(),
      tax_reference: billing.hasGst ? billing.gst.trim().toUpperCase() : "",
    };
    if (!billingAccount) {
      const code = row?.currency ?? catalog?.currency ?? "INR";
      await consoleApi.openBillingAccount(slug, { currency: code, billing_email: changes.billing_email });
    }
    await orgAccountApi.updateBillingProfile(slug, changes);
    const fresh = await consoleApi.billingAccount(slug);
    setProfile({ slug, account: fresh.billing_account as BillingProfile | null });
    setBillingDirty(false);
    return true;
  }

  async function follow(attempt: StorePaymentAttempt): Promise<void> {
    await followPayment(attempt, {
      slug: slug ?? "",
      onStatus: setStatus,
      onSucceeded: (attemptId) => router.push(`${surface.paths.complete}?payment=${attemptId}&org=${encodeURIComponent(slug ?? "")}`),
      onEnded: () => {
        payKey.current = newKey();
      },
    });
  }

  async function referralFirst(organizationId: string): Promise<void> {
    // Attribution the buyer followed here survives sign-in and checkout: the server
    // converts it only for a new organization's owner (and never twice).
    let token = "";
    try {
      token = sessionStorage.getItem(REFERRAL_TOKEN) ?? "";
    } catch {
      token = "";
    }
    await publicApi.convertReferral(token, organizationId).catch(() => undefined);
  }

  // A signed-in customer with no organization can still start a trial: the
  // trial creates their workspace (2026-11-28).
  const noOrganization = signedIn && account.organizations.length === 0;
  const trialWithoutOrganization = trial && noOrganization;

  async function startTrialHere(target: { product: string; plan: string }) {
    let orgSlug = slug;
    if (!orgSlug) {
      const made = await productAccessApi.ensureWorkspace(workspaceKey.current);
      orgSlug = made.slug;
      account.chooseOrganization(made.slug);
      account.refresh();
    }
    const { trial: started } = await productAccessApi.startTrial(orgSlug, target.product, orderKey.current, target.plan);
    router.push(
      started ? `${surface.paths.complete}?trial=${started.id}&org=${encodeURIComponent(orgSlug)}` : surface.paths.product(picked?.card.slug ?? target.product, target.product),
    );
  }

  async function submit() {
    if ((!slug && !trialWithoutOrganization) || busy) return;
    setProblem(null);
    setStatus(null);
    setBusy(true);
    try {
      if (ctx.target.kind === "trial") {
        if (account.organization) await referralFirst(account.organization.organization_id);
        try {
          await startTrialHere(ctx.target);
        } catch (err) {
          setProblem(trialProblem(err));
        }
        return;
      }
      // A purchase is quoted on the saved billing account.
      if (!billingAccount || billingDirty) {
        if (await saveBilling()) setStatus("Billing details saved. Check the total, then pay.");
        return;
      }
      if (account.organization) await referralFirst(account.organization.organization_id);
      if (!slug || !request || !quote) return;
      if (schedule && !accepted) {
        setProblem("Tick the box to confirm when your new plan starts.");
        return;
      }
      if (useWallet && (walletWanted < 0 || walletWanted > walletMax)) {
        setProblem(`Enter a wallet amount of at most ${shelfPrice(walletMax, quote.currency)}.`);
        return;
      }
      if (gatewayMissing) {
        setProblem("Online payment is not available right now. Pay the full amount from the Platform Wallet, or contact support.");
        return;
      }
      const body: OrderRequest = {
        ...(quoteState.couponProblem ? { ...request, coupon_code: undefined } : request),
        ...(schedule ? { accept_schedule: true } : {}),
      };
      const order = placed.current ?? (await consoleApi.placeOrder(slug, body, orderKey.current));
      placed.current = order;
      if (!order.requires_payment || !order.invoice_id) {
        router.push(`${surface.paths.complete}?order=${order.order_id}&org=${encodeURIComponent(slug)}`);
        return;
      }
      if (!canPay) {
        setProblem("Your order is placed. Paying it needs the owner or a Billing Manager of this organization.");
        return;
      }
      setStatus(fromWallet > 0 && payNow > 0 ? "Reserving the wallet amount and opening the payment page…" : "Processing your payment…");
      const attempt = await storeHostApi.payInvoice(slug, order.invoice_id, payKey.current, fromWallet);
      await follow(attempt);
    } catch (err) {
      setStatus(null);
      if (err instanceof ApiError && (err.body as { reason?: string } | undefined)?.reason === "order_pending") {
        setProblem("Another order of this organization is waiting for payment. Pay or cancel it in Billing & Subscriptions first.");
      } else {
        setProblem(err instanceof ApiError ? describeError(err) : err instanceof Error ? err.message : "Something went wrong. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  const blockers: string[] = [];
  if (signedIn && slug && access?.slug === slug && access.data && !canBuy) blockers.push("Only the organization's owner can buy for it. Ask them to complete this purchase.");
  if (signedIn && slug && access?.slug === slug && access.error) blockers.push(access.error);

  // --- the summary's figures: the server's quote, else an estimate from the catalog.
  const card = picked?.card;
  const plan = picked?.plan;
  const estimate = !quote && row && row.amount_minor !== null ? row.amount_minor * seats : null;
  const subtotal = quote ? (quote.requires_payment ? (quote.subtotal_minor ?? quote.amount_due_minor) - (quote.setup_fee_minor ?? 0) : 0) : (estimate ?? 0);
  const today = new Date();
  // ADR-084: a plan's own trial length overrides the product's (trials.py).
  const trialDays = plan?.trial_days ? plan.trial_days : (card?.trial?.duration_days ?? 0);
  const ends = trial
    ? new Date(today.getTime() + trialDays * 86_400_000)
    : schedule
      ? new Date(schedule.ends_at)
      : addMonths(today, PERIOD_MONTHS[interval] ?? 1);
  const renews = !trial && plan?.renewal_rule !== "none";
  // ADR-084: the plan's own trial seats, else the trial's seat limit, else the
  // product's default trial seats - the order trials.py starts a trial with.
  const trialSeats =
    plan?.trial_seat_origin === "plan" && plan.trial_seats ? plan.trial_seats : (card?.trial?.seat_limit ?? plan?.trial_seats ?? plan?.included_seats ?? null);

  const payWord = option?.available && option.label ? ` with ${option.label}` : "";
  const label = trial
    ? busy
      ? "Setting Up…"
      : "Start free trial"
    : !signedIn
      ? "Sign in to continue"
      : !billingAccount || billingDirty
        ? "Continue to payment"
        : !quote
          ? "Continue"
          : !quote.requires_payment
            ? schedule
              ? "Confirm plan"
              : "Activate free plan"
            : payNow === 0 && fromWallet > 0
              ? "Pay from Platform Wallet"
              : `Pay ${shelfPrice(payNow, quote.currency)}${payWord}`;
  const disabled = trial
    ? busy || !picked || !signedIn || (!slug && !trialWithoutOrganization)
    : busy || !signedIn || !slug || !canBuy || !picked || (Boolean(billingAccount) && !billingDirty && !quote) || (gatewayMissing && payNow > 0) || (Boolean(schedule) && !accepted && Boolean(billingAccount) && !billingDirty);

  const productHref = card ? `${surface.paths.product(card.slug, card.code)}#plans` : surface.paths.products();

  return (
    <div className={`${shell.container} ${styles.page}`}>
      <CheckoutSteps step="details" />
      <p className={styles.back}>
        {ctx.returnTo && returnOk ? (
          <a href={ctx.returnTo.url}>← Back to {card?.title ?? "the product"}</a>
        ) : (
          <Link href={productHref}>← Back to {card?.title ?? "the Store"}</Link>
        )}
      </p>
      <h1 className={styles.title}>{trial ? "Start your free trial" : "Complete your purchase"}</h1>
      {catalog && !picked && (
        <p role="alert" className={`${shell.notice} ${shell.warningNotice}`}>
          <Icon name="alert" size={18} /> This plan is not on sale any more. <Link href={surface.paths.products()}>Choose another</Link>.
        </p>
      )}
      <div className={styles.layout}>
        <div className={styles.main}>
          {schedule && (
            <section className={`${shell.card} ${styles.schedule}`} aria-labelledby={`${ids.accept}-title`}>
              <h2 id={`${ids.accept}-title`} className={styles.cardTitle}>
                <Icon name="calendar" size={18} /> Your {currentWords(schedule.current_kind)} keeps running
              </h2>
              <ul className={styles.scheduleFacts}>
                <li>
                  Your {currentWords(schedule.current_kind)} is active until <strong>{dayLabel(schedule.starts_at)}</strong>.
                </li>
                <li>
                  You pay <strong>{quote?.requires_payment ? shelfPrice(quote.amount_due_minor, quote.currency) : "nothing"}</strong> today.
                </li>
                <li>
                  Your {plan?.name ?? "new"} plan starts on <strong>{dayLabel(schedule.starts_at)}</strong> and runs {termLabel(interval)}, to {dayLabel(schedule.ends_at)}.
                </li>
                {renews && <li>It then renews every {perLabel(interval)} unless you cancel. You are never charged without paying an invoice yourself.</li>}
                {plan && trialSeats !== null && plan.included_seats < trialSeats && (
                  <li>
                    The new plan includes {plan.included_seats} seat{plan.included_seats === 1 ? "" : "s"}. If more people have a seat now, free the extra seats in Organization &amp; Team before it starts - nothing is deleted.
                  </li>
                )}
              </ul>
              <label className={styles.check} htmlFor={ids.accept}>
                <input id={ids.accept} type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
                <span>
                  I understand my paid plan starts on {dayLabel(schedule.starts_at)}, when my {currentWords(schedule.current_kind)} ends.
                </span>
              </label>
            </section>
          )}

          <Card n={1} title="Account" aside={!signedIn ? null : fixedOrganization ? null : <span className={styles.muted}>Signed in</span>}>
            {account.status === "loading" ? (
              <p aria-live="polite">Checking your sign-in…</p>
            ) : !signedIn ? (
              <SignedOut returnPath={returnPath} />
            ) : (
              <div className={styles.fields}>
                <div className={styles.field}>
                  <label htmlFor={ids.name}>Full name</label>
                  <input id={ids.name} className="w360-input" value={account.session?.name ?? ""} readOnly />
                </div>
                <div className={styles.field}>
                  <label htmlFor={ids.email}>Work email</label>
                  <input id={ids.email} className="w360-input" value={account.session?.email ?? ""} readOnly />
                </div>
                {!trial && canSeeBilling && billingAccount !== undefined && (
                  <div className={styles.field}>
                    <label htmlFor={ids.phone}>Mobile number</label>
                    <span className={styles.phone}>
                      <span aria-hidden="true">{billing.country === "IN" ? "+91" : "+"}</span>
                      <input id={ids.phone} className="w360-input" inputMode="tel" autoComplete="tel-national" value={billing.phone} maxLength={20} onChange={(e) => setBilling({ phone: e.target.value })} />
                    </span>
                  </div>
                )}
                <OrganizationField trial={trial} fixed={fixedOrganization} />
                {!fixedOrganization && (
                  <p className={`${styles.muted} ${styles.fieldWide}`}>
                    Not you?{" "}
                    <button type="button" className={styles.linkButton} onClick={() => void account.signOut()}>
                      Sign out
                    </button>
                  </p>
                )}
              </div>
            )}
          </Card>

          {trial ? (
            <Card title="Your free trial">
              <dl className={styles.trialFacts}>
                <div>
                  <dt>Product</dt>
                  <dd>{card?.title ?? "…"}</dd>
                </div>
                <div>
                  <dt>Trial length</dt>
                  <dd>{trialLength(trialDays) ?? "—"}</dd>
                </div>
                {trialSeats !== null && (
                  <div>
                    <dt>Seats included</dt>
                    <dd>{trialSeats}</dd>
                  </div>
                )}
                <div>
                  <dt>Starts</dt>
                  <dd>{dayLabel(today.toISOString())} (today)</dd>
                </div>
                <div>
                  <dt>Ends</dt>
                  <dd>{dayLabel(ends.toISOString())}</dd>
                </div>
              </dl>
              {card && cardLines(card).length > 0 && (
                <ul className={styles.ticks}>
                  {cardLines(card).map((f) => (
                    <li key={f}>
                      <Icon name="check" size={15} /> {f}
                    </li>
                  ))}
                </ul>
              )}
              <p className={styles.muted}>No payment and no card. You become the product&apos;s first user right away; invite your team whenever you like.</p>
            </Card>
          ) : (
            <>
              <Card n={2} title="Billing">
                {!signedIn || !slug ? (
                  <p className={styles.muted}>Sign in and choose your organization first.</p>
                ) : !canSeeBilling ? (
                  <p className={styles.muted}>Billing details are kept by the owner and Billing Managers of this organization.</p>
                ) : billingAccount === undefined ? (
                  <p aria-live="polite">Loading billing details…</p>
                ) : (
                  <BillingFields billing={billing} set={setBilling} problems={billingProblemsShown} locked={busy || !canPay} />
                )}
              </Card>
              <Card n={3} title="Payment method">
                {!quote ? (
                  <p className={styles.muted}>{signedIn ? "Save your billing details to see the final amount and how to pay." : "Sign in to see how to pay."}</p>
                ) : !quote.requires_payment ? (
                  <p className={styles.muted}>Nothing to pay today.</p>
                ) : (
                  <div className={styles.methods}>
                    {gatewayNeeded &&
                      (option === null ? (
                        <p aria-live="polite">Checking payment methods…</p>
                      ) : option.available ? (
                        <label className={`${styles.method} ${styles.methodOn}`}>
                          <input type="radio" name="pay-via" checked readOnly />
                          <span className={styles.methodText}>
                            <strong>{option.methods.length > 0 ? option.methods.join(" · ") : "Online payment"}</strong>
                            <span>
                              On {option.label}&apos;s secure page - you choose there.{option.test_mode ? " (Test mode)" : ""}
                            </span>
                          </span>
                          <Icon name="lock" size={18} />
                        </label>
                      ) : (
                        <p role="alert" className={`${shell.notice} ${shell.warningNotice}`}>
                          Online payment in {quote.currency} is not available yet. Pay the full amount from the Platform Wallet, or contact support.
                        </p>
                      ))}
                    {walletAllowed && (
                      <div className={`${styles.method} ${useWallet ? styles.methodOn : ""}`}>
                        <input
                          id={ids.wallet}
                          type="checkbox"
                          checked={useWallet}
                          onChange={(e) => {
                            const on = e.target.checked;
                            setUseWallet(on);
                            setWalletText(on && walletMax > 0 ? (walletMax / 100).toFixed(walletMax % 100 ? 2 : 0) : "");
                          }}
                        />
                        <label htmlFor={ids.wallet} className={styles.methodText}>
                          <strong>Platform Wallet</strong>
                          <span>Balance {shelfPrice(walletBalance, quote.currency)} · reserved, not taken, until the payment is confirmed</span>
                        </label>
                        {useWallet && (
                          <span className={styles.walletInput}>
                            <span aria-hidden="true">{quote.currency === "INR" ? "₹" : quote.currency}</span>
                            <input aria-label="Wallet amount to use" inputMode="decimal" value={walletText} onChange={(e) => setWalletText(e.target.value.replace(/[^0-9.]/g, ""))} />
                          </span>
                        )}
                      </div>
                    )}
                    {!canPay && <p className={`${shell.notice} ${shell.warningNotice}`}>Paying needs the owner or a Billing Manager of this organization.</p>}
                  </div>
                )}
              </Card>
            </>
          )}
        </div>

        <aside className={styles.side} aria-label="Order summary">
          <div className={`${shell.card} ${styles.summary}`}>
            <h2 className={styles.cardTitle}>Order summary</h2>
            <div className={styles.item}>
              {card && <ProductTile code={card.code} logo={card.logo_url} icon={tileIcon(card)} size={44} />}
              <div className={styles.itemText}>
                <strong>
                  {card?.title ?? "…"} · {trial ? "Free trial" : (plan?.name ?? "")}
                </strong>
                <span>
                  {trial
                    ? [trialLength(trialDays), trialSeats ? `${trialSeats} seats` : null].filter(Boolean).join(" · ")
                    : [termLabel(interval), plan ? `${seats > 1 ? seats : plan.included_seats} seat${(seats > 1 ? seats : plan.included_seats) === 1 ? "" : "s"}` : null, renews ? "auto-renews" : null]
                        .filter(Boolean)
                        .join(" · ")}
                </span>
              </div>
              <Link href={productHref} className={styles.change}>
                Change
              </Link>
            </div>

            {!trial && quote?.requires_payment && (
              <form
                className={styles.coupon}
                onSubmit={(e) => {
                  e.preventDefault();
                  const code = couponText.trim().toUpperCase();
                  if (/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code)) {
                    placed.current = null;
                    orderKey.current = newKey();
                    setCoupon(code);
                    setCouponText("");
                  }
                }}
              >
                {quote.coupon ? (
                  <p className={styles.couponOn}>
                    Coupon <strong>{quote.coupon.code}</strong> applied.{" "}
                    <button
                      type="button"
                      className={styles.linkButton}
                      onClick={() => {
                        placed.current = null;
                        orderKey.current = newKey();
                        setCoupon("");
                      }}
                    >
                      Remove
                    </button>
                  </p>
                ) : (
                  <>
                    <label className="w360-visually-hidden" htmlFor={ids.coupon}>
                      Coupon code
                    </label>
                    <input id={ids.coupon} className="w360-input" placeholder="COUPON CODE" value={couponText} maxLength={32} autoComplete="off" onChange={(e) => setCouponText(e.target.value)} />
                    <button type="submit" className={shell.secondary} disabled={!couponText.trim()}>
                      Apply
                    </button>
                  </>
                )}
              </form>
            )}
            {quoteState.couponProblem && (
              <p role="alert" className="w360-error-text">
                {quoteState.couponProblem} The order is priced without it.
              </p>
            )}

            <dl className={styles.amounts}>
              {trial ? (
                <>
                  <div>
                    <dt>Trial · {trialLength(trialDays) ?? "free"}</dt>
                    <dd>{shelfPrice(0, currency)}</dd>
                  </div>
                  <div className={styles.total}>
                    <dt>Total today</dt>
                    <dd>{shelfPrice(0, currency)}</dd>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <dt>Subtotal</dt>
                    <dd>{shelfPrice(subtotal, currency)}</dd>
                  </div>
                  {(quote?.setup_fee_minor ?? 0) > 0 && (
                    <div>
                      <dt>One-time set-up fee</dt>
                      <dd>{shelfPrice(quote?.setup_fee_minor ?? 0, currency)}</dd>
                    </div>
                  )}
                  {quote?.coupon && (
                    <div className={styles.discount}>
                      <dt>Discount ({quote.coupon.code})</dt>
                      <dd>−{shelfPrice(quote.coupon.discount_minor, currency)}</dd>
                    </div>
                  )}
                  {quote?.tax ? (
                    <div>
                      <dt>{quote.tax.description}</dt>
                      <dd>{shelfPrice(quote.tax.amount_minor, currency)}</dd>
                    </div>
                  ) : !quote && currency === "INR" ? (
                    <div>
                      <dt>GST</dt>
                      <dd className={styles.muted}>added at payment</dd>
                    </div>
                  ) : null}
                  {fromWallet > 0 && (
                    <div className={styles.discount}>
                      <dt>Platform Wallet</dt>
                      <dd>−{shelfPrice(fromWallet, currency)}</dd>
                    </div>
                  )}
                  <div className={styles.total}>
                    <dt>{quote ? "Total today" : "Estimated total"}</dt>
                    <dd>{quote ? (quote.requires_payment ? shelfPrice(payNow, currency) : shelfPrice(0, currency)) : shelfPrice(subtotal, currency)}</dd>
                  </div>
                </>
              )}
            </dl>

            <dl className={styles.dates}>
              <div>
                <dt>{trial ? "Trial starts" : "Plan starts"}</dt>
                <dd>{schedule ? dayLabel(schedule.starts_at) : "Today"}</dd>
              </div>
              <div>
                <dt>{trial ? "Trial ends" : renews ? "Renews on" : "Ends on"}</dt>
                <dd>{dayLabel(ends.toISOString())}</dd>
              </div>
            </dl>

            {problem && (
              <p role="alert" className="w360-error-text">
                {problem}
              </p>
            )}
            {status && (
              <p role="status" className={styles.muted}>
                {status}
              </p>
            )}
            {quoteState.error && (
              <p role="alert" className="w360-error-text">
                {quoteState.error}
              </p>
            )}
            {blockers.length > 0 && (
              <p role="alert" className={`${shell.notice} ${shell.warningNotice}`}>
                {blockers[0]}
              </p>
            )}

            <button type="button" className={`${shell.primary} ${styles.pay}`} disabled={disabled} aria-busy={busy || undefined} onClick={() => void submit()}>
              <Icon name="lock" size={17} /> {label}
            </button>

            {!trial && (
              <p className={styles.terms}>
                By paying you agree to the <Link href={storePaths.policy("subscription-terms")}>Subscription Terms</Link> and{" "}
                <Link href={storePaths.policy("refund-cancellation")}>Refund Policy</Link>.
                {renews && quote && quote.requires_payment
                  ? ` Renews on ${dayLabel(ends.toISOString())} at ${shelfPrice(quote.recurring_amount_minor, quote.currency)}${quote.tax ? " + GST" : ""} unless cancelled. Nothing is ever charged automatically - you pay each renewal invoice yourself.`
                  : ""}
              </p>
            )}
            {trial && <p className={styles.terms}>Nothing is charged. When the trial ends you can choose a plan, or let it end.</p>}
          </div>
          <ul className={`${shell.card} ${styles.assurances}`}>
            <li>
              <Icon name="check" size={15} /> {trial ? "Opens in My Products right away" : "Instant access in My Products"}
            </li>
            {!trial && currency === "INR" && (
              <li>
                <Icon name="check" size={15} /> GST invoice emailed after payment
              </li>
            )}
            <li>
              <Icon name="check" size={15} /> Need help?{" "}
              <Link href={`${storePaths.help}#contact`} className={styles.supportLink}>
                Contact support
              </Link>
            </li>
            {signedIn && slug && (
              <li>
                <Icon name="receipt" size={15} />{" "}
                <button type="button" className={styles.linkButton} onClick={() => void myAccount.open(myAccountLinks(slug)[1].path)}>
                  Orders and invoices
                </button>
              </li>
            )}
          </ul>
        </aside>
      </div>
    </div>
  );
}

/** What is true of every purchase - kept for the confirmation page. */
export function TrustStrip() {
  const items = [
    { icon: "shield", title: "Secure Payment", text: "Paid on the provider's secure page" },
    { icon: "bolt", title: "Instant Activation", text: "Starts once payment is confirmed" },
    { icon: "receipt", title: "Invoices & Renewals", text: "Kept in Billing & Subscriptions" },
    { icon: "headset", title: "Support", text: "Help from our team" },
  ];
  return (
    <ul className={`${shell.card} ${band.trust}`} aria-label="Buying with WorkEasy360">
      {items.map((i) => (
        <li key={i.title}>
          <Icon name={i.icon} size={28} />
          <span>
            <strong>{i.title}</strong>
            <span>{i.text}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export { periodLabel };
