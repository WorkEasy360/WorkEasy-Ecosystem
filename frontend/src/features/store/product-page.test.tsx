import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

import type { PublicStoreProductPage } from "@/lib/api/public";
import type { ProductAccess } from "@/lib/api/productAccess";
import { expectNoViolations, mockApi, ok, type Call } from "@/features/controlplane/testSupport";
import { StoreProductPage } from "./ProductDetails";
import { storePaths } from "./links";

/**
 * The product page (ADR-080, the owner's Easy CRM page reference): breadcrumb,
 * the head, one media area (video first, screenshots as thumbnails under it -
 * no separate Screenshots section), a sticky panel offering every plan in every
 * period it is sold for plus the trial, What you get, Compare plans with a
 * column per plan, Questions before you buy, only the configured ways to reach
 * the product, and the Super Admin's preview - the same page with nothing to buy.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/store/product/easy-crm",
}));

// What the signed-in organization holds of each product - empty (a visitor)
// unless a test says otherwise.
let held: Record<string, ProductAccess> = {};
vi.mock("./productAccess", async (original) => ({
  ...(await original<typeof import("./productAccess")>()),
  useProductAccess: () => ({ status: "ready", slug: "acme", products: held, refresh: () => undefined, put: () => undefined }),
}));

const PRO = "11111111-1111-1111-1111-111111111111";
const FREE = "22222222-2222-2222-2222-222222222222";
const STARTER = "33333333-3333-3333-3333-333333333333";

const plan = (id: string, code: string, name: string, amount: number, extra: Record<string, unknown> = {}) => ({
  plan_version_id: id,
  plan_code: code,
  name,
  caption: "",
  description: "",
  billing_type: "paid" as const,
  kind: "standard" as const,
  addon_for: null,
  included_seats: 1,
  max_seats: 50,
  trial_days: 0,
  trial_available: false,
  recommended: code === "crm_pro",
  renewal_rule: "auto_renew" as const,
  included_usage: {},
  prices: [{ interval: "annual", currency: "INR", model: "flat", amount_minor: amount, from_tiers: false }],
  ...extra,
});

const img = (name: string, caption: string) => ({ url: `/api/v1/public/products/easy-crm/media/${name}`, caption, width: 1600, height: 900 });

function page(over: { product?: Record<string, unknown>; [key: string]: unknown } = {}): PublicStoreProductPage {
  const { product, ...rest } = over;
  return {
    currency: "INR",
    currencies: ["INR"],
    tax: { label: "GST", rate_bp: 1800, description: "GST (18%)" },
    product: {
      code: "easy_crm",
      slug: "easy-crm",
      name: "Easy CRM",
      title: "WorkEasy CRM",
      tagline: "Sales & Lead Management",
      summary: "Manage leads, deals and customer relationships.",
      description: "## Why teams pick it\n\nEvery lead in **one place**.",
      availability: "available",
      status: "available",
      category: "Sales",
      subcategory: "",
      icon: "",
      highlights: ["Lead Management", "Sales Pipeline", "Follow-ups & Tasks"],
      benefits: [],
      use_cases: [],
      setup_requirements: [],
      access: { web: false, apps: { ios: "https://apps.apple.com/app/id1", windows: "https://example.com/windows" } },
      tags: [],
      badges: [],
      documentation_url: "",
      support_url: "",
      logo: null,
      banner: img("banner", "Dashboard"),
      screenshots: [img("s1", "Pipeline board"), img("s2", "Lead list")],
      video: {
        provider: "youtube",
        id: "abc",
        embed_url: "https://www.youtube-nocookie.com/embed/abc",
        watch_url: "https://www.youtube.com/watch?v=abc",
        title: "See it in two minutes",
        description: "A short tour of the pipeline.",
        poster: "/api/v1/public/products/easy-crm/media/poster",
      },
      price: { amount_minor: 99900, currency: "INR", interval: "monthly", plan_name: "Starter" },
      yearly_deal: null,
      trial: { available: true, duration_days: 7, seat_limit: null, payment_method_required: false, plan_codes: ["crm_pro"] },
      refund_days: null,
      ...product,
    },
    plans: [
      plan(PRO, "crm_pro", "Advanced", 2400000, { description: "- Unlimited pipelines\n- Priority support", included_seats: 3, included_usage: { whatsapp: 5000 } }),
      plan(FREE, "crm_free", "Free", 0),
      plan(STARTER, "crm_starter", "Starter", 0, {
        included_seats: 2,
        prices: [
          { interval: "monthly", currency: "INR", model: "flat", amount_minor: 99900, from_tiers: false },
          { interval: "quarterly", currency: "INR", model: "flat", amount_minor: 269900, from_tiers: false },
        ],
      }),
    ],
    comparison: [],
    related: [{ code: "easy_helpdesk", slug: "easy-helpdesk", name: "Easy Help Desk", title: "WorkEasy Help Desk", summary: "Tickets.", icon: "", category: "Support", price: null }],
    ...rest,
  } as PublicStoreProductPage;
}

let calls: Call[] = [];
beforeEach(() => {
  calls = mockApi({
    "GET /api/v1/public/store/recharge": [ok({ currency: "INR", rates: [], credit_packs: [], payment: { available: false, provider: null, label: null, methods: [] } })],
    "GET /api/v1/public/store/payment-option": [ok({ available: true, provider: "razorpay", label: "Razorpay", methods: ["UPI", "Cards", "Netbanking"] })],
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  held = {};
  document.body.style.overflow = "";
});

const gallery = () => screen.getByRole("group", { name: "WorkEasy CRM video and screenshots" });
const panel = () => screen.getByRole("complementary", { name: "Buy WorkEasy CRM" });

describe("the product page", () => {
  it("has the breadcrumb Store / category / product, the head and its plain facts", () => {
    render(<StoreProductPage data={page()} />);
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(crumbs).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Store", "Sales", "WorkEasy CRM"]);
    expect(within(crumbs).getByRole("link", { name: "Store" })).toHaveAttribute("href", storePaths.home);
    expect(within(crumbs).getByRole("link", { name: "Sales" })).toHaveAttribute("href", `${storePaths.products}?category=Sales`);
    expect(screen.getByRole("heading", { level: 1, name: "WorkEasy CRM" })).toBeInTheDocument();
    expect(screen.getByText("Free 7-day trial")).toBeInTheDocument();
    expect(screen.getByText("No card needed for trial")).toBeInTheDocument();
    expect(screen.getByText("GST invoice included")).toBeInTheDocument();
    // No "On this page" tabs and no separate Screenshots section any more.
    expect(screen.queryByRole("navigation", { name: "On this page" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Screenshots" })).toBeNull();
  });

  it("leads with the video; the screenshots are thumbnails under it", () => {
    render(<StoreProductPage data={page()} />);
    const media = gallery();
    // The player loads only on Play: nothing contacts YouTube by itself.
    expect(media.querySelector("iframe")).toBeNull();
    const thumbs = within(media).getByRole("list", { name: "Video and screenshots" });
    const buttons = within(thumbs).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Show the video: See it in two minutes", "Show Pipeline board", "Show Lead list"]);
    expect(buttons[0]).toHaveAttribute("aria-current", "true");
    expect(buttons[1]).not.toHaveAttribute("aria-current");
    // The strip's own arrows walk every item, the video too.
    fireEvent.click(within(media).getByRole("button", { name: "Show next" }));
    expect(buttons[1]).toHaveAttribute("aria-current", "true");
    fireEvent.click(within(media).getByRole("button", { name: "Show previous" }));
    expect(buttons[0]).toHaveAttribute("aria-current", "true");

    fireEvent.click(buttons[2]);
    expect(buttons[2]).toHaveAttribute("aria-current", "true");
    const zoom = within(media).getByRole("button", { name: "Zoom: Lead list" });
    expect(zoom.querySelector("img")).toHaveAttribute("src", "/api/v1/public/products/easy-crm/media/s2");
    fireEvent.click(within(media).getByRole("button", { name: "Previous" }));
    expect(within(media).getByRole("button", { name: "Zoom: Pipeline board" })).toBeInTheDocument();
    fireEvent.keyDown(media, { key: "ArrowRight" });
    expect(within(media).getByRole("button", { name: "Zoom: Lead list" })).toBeInTheDocument();

    // Zoom opens the full-screen view at that screenshot; Escape closes it.
    fireEvent.click(within(media).getByRole("button", { name: "Zoom: Lead list" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("2 / 2")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    // Back to the video; Play loads the player.
    fireEvent.click(buttons[0]);
    fireEvent.click(within(media).getByRole("button", { name: "Play video: See it in two minutes" }));
    expect(media.querySelector("iframe")).toHaveAttribute("src", expect.stringContaining("youtube-nocookie.com/embed/abc"));
  });

  it("without a video the first screenshot leads; without any picture the product's mark stands in", () => {
    const first = render(<StoreProductPage data={page({ product: { video: null } })} />);
    expect(within(gallery()).getByRole("button", { name: "Zoom: Pipeline board" })).toBeInTheDocument();
    first.unmount();
    render(<StoreProductPage data={page({ product: { video: null, screenshots: [], banner: null } })} />);
    expect(screen.queryByRole("group", { name: /video and screenshots/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Zoom/ })).toBeNull();
  });

  it("offers every plan in every period it is sold for, and the trial - and prices the choice", () => {
    render(<StoreProductPage data={page()} />);
    const box = panel();
    const options = within(box).getAllByRole("radio");
    expect(options.map((r) => r.closest("label")?.querySelector("strong")?.textContent)).toEqual([
      "Free trial",
      "AdvancedMost popular",
      "Free",
      "Starter · Monthly",
      "Starter · Quarterly",
    ]);
    // Opens on the recommended paid plan, at its real period, with GST on top.
    expect(options[1]).toBeChecked();
    expect(within(box).getByText("Advanced · 12 months")).toBeInTheDocument();
    expect(within(box).getByText("GST (18%)")).toBeInTheDocument();
    expect(within(box).getByText("₹28,320")).toBeInTheDocument();
    expect(within(box).getByRole("link", { name: /Continue to checkout/ })).toHaveAttribute("href", `/store/checkout?plan=${PRO}&interval=annual`);

    fireEvent.click(options[4]);
    expect(within(box).getByText("Starter · 3 months")).toBeInTheDocument();
    expect(within(box).getByRole("link", { name: /Continue to checkout/ })).toHaveAttribute("href", `/store/checkout?plan=${STARTER}&interval=quarterly`);

    fireEvent.click(options[0]);
    expect(within(box).getByText("Trial · 7 days")).toBeInTheDocument();
    expect(within(box).getByRole("link", { name: /Start free trial/ })).toHaveAttribute("href", "/store/checkout?trial=easy_crm&trial_plan=crm_pro");
  });

  it("compares every plan side by side, and shows nothing it was not told", () => {
    render(<StoreProductPage data={page()} />);
    const table = screen.getByRole("table");
    const heads = within(table).getAllByRole("columnheader").map((th) => th.textContent ?? "");
    // The trial is its own column (its own length), then one column per plan.
    expect(heads).toHaveLength(5);
    expect(heads[1]).toContain("Free trial");
    expect(heads[2]).toContain("Advanced");
    expect(heads[2]).toContain("₹24,000/year");
    expect(heads[4]).toContain("₹999/month");
    const validity = within(table).getByRole("row", { name: /Validity/ });
    expect(within(validity).getAllByRole("cell").map((c) => c.textContent)).toEqual(["7 days", "12 months, auto-renews", "12 months", "1 month, auto-renews"]);
    // Included usage: the trial's allowance says so; a paid plan without one is
    // pay as you use, never a bare "—" beside a free column that has one.
    const whatsapp = within(table).getByRole("row", { name: /WhatsApp messages/ });
    expect(within(whatsapp).getAllByRole("cell").map((c) => c.textContent)).toEqual(["5,000during the trial", "5,000", "—", "Pay as you use"]);
    expect(heads[2]).toContain("Most popular");
    expect(table.textContent).not.toContain("CONFIRM");
  });

  it("a free plan's allowance is marked as the free plan's, and paid plans without one are pay as you use", () => {
    const data = page({ product: { trial: { available: false, duration_days: null, seat_limit: null, payment_method_required: false, plan_codes: [] } } });
    data.plans = data.plans.map((x) => (x.plan_code === "crm_free" ? { ...x, included_usage: { ai_tokens: 1000 } } : x));
    render(<StoreProductPage data={data} />);
    const row = within(screen.getByRole("table")).getByRole("row", { name: /AI tokens/ });
    expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Pay as you use", "1,000free plan", "Pay as you use"]);
    expect(screen.getByText(/usage beyond a plan's allowance is charged from your Consumption Wallet/)).toBeInTheDocument();
  });

  it("a yes/no feature is a tick or a cross, with the words for a screen reader", () => {
    render(<StoreProductPage data={page({ comparison: [{ key: "api", label: "API access", kind: "boolean", unit: "", values: { [PRO]: true, [FREE]: false, [STARTER]: null } }] })} />);
    const row = within(screen.getByRole("table")).getByRole("row", { name: /API access/ });
    const cells = within(row).getAllByRole("cell");
    expect(cells.map((c) => c.textContent)).toEqual(["Included", "Included", "Not included", "Not included"]);
    expect(cells.every((c) => c.querySelector("svg"))).toBe(true);
    expect(row.textContent).not.toContain("—");
  });

  it("plans sold in several periods: the period switch picks the price the headers show", () => {
    render(<StoreProductPage data={page()} />);
    const periods = screen.getByRole("group", { name: "Billing period shown" });
    expect(within(periods).getAllByRole("button").map((b) => b.textContent)).toEqual(["Monthly", "Quarterly", "Yearly"]);
    expect(within(periods).getByRole("button", { name: "Monthly" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(periods).getByRole("button", { name: "Quarterly" }));
    const heads = within(screen.getByRole("table")).getAllByRole("columnheader").map((th) => th.textContent ?? "");
    expect(heads[4]).toContain("₹2,699/quarter");
    // A plan not sold in that period keeps its own price and period.
    expect(heads[2]).toContain("₹24,000/year");
  });

  it("shows the Super Admin's feature cards and questions; without them, only what follows from the product", () => {
    const first = render(
      <StoreProductPage
        data={page({
          product: {
            feature_cards: [{ title: "Sales pipeline", description: "Drag deals across stages.", icon: "board" }],
            faqs: [{ question: "Can I import contacts?", answer: "Yes, from a CSV file." }],
          },
        })}
      />,
    );
    const features = screen.getByRole("region", { name: "What you get" });
    expect(within(features).getByText("Sales pipeline")).toBeInTheDocument();
    expect(within(features).getByText("Drag deals across stages.")).toBeInTheDocument();
    const faq = screen.getByRole("region", { name: "Questions before you buy" });
    expect(within(faq).getByText("Can I import contacts?")).toBeInTheDocument();
    expect(within(faq).queryByText("Do I need a card for the trial?")).toBeNull();
    first.unmount();

    render(<StoreProductPage data={page()} />);
    expect(within(screen.getByRole("region", { name: "What you get" })).getByText("Lead Management")).toBeInTheDocument();
    const derived = screen.getByRole("region", { name: "Questions before you buy" });
    expect(within(derived).getByText("Do I need a card for the trial?")).toBeInTheDocument();
    expect(within(derived).getByText("Will I get a GST invoice?")).toBeInTheDocument();
  });

  it("every card has an icon - its own, else one from its words", () => {
    render(<StoreProductPage data={page({ product: { feature_cards: [{ title: "Sales pipeline", description: "", icon: "" }, { title: "Anything else", description: "", icon: "board" }] } })} />);
    const cards = within(screen.getByRole("region", { name: "What you get" })).getAllByRole("listitem");
    expect(cards.every((c) => c.querySelector("svg"))).toBe(true);
  });

  it("Overview lists the integrations; testimonials appear only when the server sends some", () => {
    const first = render(<StoreProductPage data={page()} />);
    expect(screen.queryByRole("region", { name: "What customers say" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Integrations" })).toBeNull();
    first.unmount();

    render(
      <StoreProductPage
        data={page({
          product: {
            integrations: ["WhatsApp", "Gmail"],
            testimonials: [{ quote: "Our follow-ups never slip now.", name: "A. Customer", role: "Sales head", company: "Example Co" }],
            rating: { average: 4.6, count: 120 },
          },
        })}
      />,
    );
    expect(within(screen.getByRole("list", { name: "Integrations" })).getAllByRole("listitem").map((li) => li.textContent?.trim())).toEqual(["WhatsApp", "Gmail"]);
    const reviews = screen.getByRole("region", { name: "What customers say" });
    expect(within(reviews).getByText("Our follow-ups never slip now.")).toBeInTheDocument();
    expect(within(reviews).getByText("Sales head, Example Co")).toBeInTheDocument();
    expect(within(reviews).getByText("4.6")).toBeInTheDocument();
  });

  it("Documentation and Product support are buttons that open in a new tab", () => {
    render(<StoreProductPage data={page({ product: { documentation_url: "https://docs.example.com", support_url: "https://help.example.com" } })} />);
    expect(screen.getByRole("link", { name: /Documentation/ })).toHaveAttribute("href", "https://docs.example.com");
    expect(screen.getByRole("link", { name: /Product support/ })).toHaveAttribute("target", "_blank");
  });

  it("every question is a full-width row with a chevron", () => {
    render(<StoreProductPage data={page()} />);
    const faq = screen.getByRole("region", { name: "Questions before you buy" });
    const summaries = faq.querySelectorAll("summary");
    expect(summaries.length).toBeGreaterThan(0);
    summaries.forEach((s) => expect(s.querySelector("svg")).not.toBeNull());
  });

  it("Platform availability shows only what was configured", () => {
    const first = render(<StoreProductPage data={page()} />);
    const apps = screen.getByRole("region", { name: "Platform availability" });
    expect(within(apps).queryByText("Web application")).toBeNull();
    expect(within(apps).getAllByRole("link", { name: /Get the official app/ }).map((a) => a.getAttribute("href"))).toEqual(["https://apps.apple.com/app/id1", "https://example.com/windows"]);
    first.unmount();
    render(<StoreProductPage data={page({ product: { access: { web: false, apps: { android: "http://insecure.example" } } } })} />);
    expect(screen.queryByRole("region", { name: "Platform availability" })).toBeNull();
  });

  it("a coming-soon product sells nothing", () => {
    render(<StoreProductPage data={page({ product: { status: "coming_soon", availability: "coming_soon" } })} />);
    expect(within(panel()).getByText("Not on sale yet")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /checkout|trial/i })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("the buyer's page passes axe", async () => {
    const { container } = render(<StoreProductPage data={page({ related: [] })} />);
    expect(within(panel()).getByText(/Secure payment/)).toBeInTheDocument();
    await expectNoViolations(container);
  });
});

describe("a product the organization holds", () => {
  const holding = (extra: Partial<ProductAccess> = {}): ProductAccess => ({
    action: "open",
    reason: null,
    holding: "subscription",
    launch_state: "active",
    upgrade_available: false,
    change_plan_available: true,
    trial_ends_at: null,
    trial_days_left: null,
    current_plan_code: "crm_starter",
    current_plan_name: "Starter",
    current_interval: "monthly",
    renews_at: "2027-01-02T12:00:00Z",
    ...extra,
  });

  it("says which plan is held, opens on it, and offers no checkout for it", () => {
    held = { easy_crm: holding() };
    render(<StoreProductPage data={page()} />);
    const box = panel();
    expect(within(box).getByText(/Current plan:/)).toHaveTextContent("Current plan: Starter · renews 2 Jan 2027");
    const options = within(box).getAllByRole("radio");
    // No trial for a product already held.
    expect(options.map((r) => r.closest("label")?.querySelector("strong")?.textContent)).toEqual(["AdvancedMost popular", "Free", "Starter · MonthlyCurrent", "Starter · Quarterly"]);
    expect(options[2]).toBeChecked();
    expect(within(box).queryByRole("link", { name: /Upgrade - continue to checkout/ })).toBeNull();
    expect(within(box).queryByRole("link", { name: /checkout|Upgrade|Change plan/i })).toBeNull();
    expect(within(box).getByText("This is your current plan. Choose another plan or period to change it.")).toBeInTheDocument();
    // Its column in Compare plans says so too.
    const heads = within(screen.getByRole("table")).getAllByRole("columnheader").map((th) => th.textContent ?? "");
    expect(heads[4]).toContain("Current");
    expect(heads.filter((h) => h.includes("Current"))).toHaveLength(1);

    // Another period of the same plan costs less a month: Change plan, the same checkout.
    fireEvent.click(options[3]);
    expect(within(box).getByRole("link", { name: "Change plan: WorkEasy CRM" })).toHaveAttribute("href", `/store/checkout?plan=${STARTER}&interval=quarterly`);
  });

  it("Upgrade only for an option that costs more a month, when the server offers an upgrade", () => {
    held = { easy_crm: holding({ upgrade_available: true }) };
    render(<StoreProductPage data={page()} />);
    const box = panel();
    const options = within(box).getAllByRole("radio");
    fireEvent.click(options[0]);
    expect(within(box).getByRole("link", { name: "Upgrade: WorkEasy CRM" })).toHaveAttribute("href", `/store/checkout?plan=${PRO}&interval=annual`);
    fireEvent.click(options[1]);
    expect(within(box).getByRole("link", { name: "Change plan: WorkEasy CRM" })).toHaveAttribute("href", `/store/checkout?plan=${FREE}&interval=annual`);
  });

  it("a trial is not shown as a plan held", () => {
    held = { easy_crm: holding({ holding: "trial", current_plan_code: "crm_pro", current_interval: null, upgrade_available: true }) };
    render(<StoreProductPage data={page()} />);
    expect(within(panel()).queryByText(/Current plan:/)).toBeNull();
    expect(within(panel()).getByRole("link", { name: "Upgrade: WorkEasy CRM" })).toHaveAttribute("href", `/store/checkout?plan=${PRO}&interval=annual`);
  });
});

describe("the phone's buy bar", () => {
  const phone = (matches: boolean) =>
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: matches && query.includes("max-width"), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );

  it("keeps the chosen price and the panel's action at hand on a phone", () => {
    phone(true);
    const { container } = render(<StoreProductPage data={page()} />);
    const buy = screen.getByRole("link", { name: "Buy now: WorkEasy CRM" });
    expect(buy).toHaveAttribute("href", `/store/checkout?plan=${PRO}&interval=annual`);
    expect(buy.parentElement).toHaveTextContent("₹24,000/year");
    expect(container.firstElementChild).toHaveAttribute("data-bar", "true");
  });

  it("is not drawn on a wide screen or in a preview", () => {
    phone(false);
    const first = render(<StoreProductPage data={page()} />);
    expect(screen.queryByRole("link", { name: /Buy now/ })).toBeNull();
    first.unmount();
    phone(true);
    render(<StoreProductPage data={page()} preview />);
    expect(screen.queryByRole("link", { name: /Buy now/ })).toBeNull();
  });
});

describe("the Super Admin's preview", () => {
  it("draws the same page with nothing to buy, no related products, inert breadcrumbs and no request", async () => {
    document.title = "Product Publisher";
    const { container } = render(<StoreProductPage data={page()} preview />);
    expect(screen.queryAllByRole("link", { name: /checkout|trial/i })).toHaveLength(0);
    const action = within(panel()).getByRole("button", { name: /Continue to checkout/ });
    expect(action).toBeDisabled();
    expect(action).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Preview - purchasing opens once the product is published")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Related products" })).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).queryAllByRole("link")).toHaveLength(0);
    expect(document.title).toBe("Product Publisher");
    // Everything else is the live page's.
    expect(screen.getByRole("region", { name: "Compare plans" })).toBeInTheDocument();
    expect(calls.some((c) => c.key.includes("/store/recharge") || c.key.includes("/store/payment-option"))).toBe(false);
    await expectNoViolations(container);
  });

  it("is also asked for by the data's own preview flag", () => {
    render(<StoreProductPage data={{ ...page(), preview: true }} />);
    expect(screen.queryByRole("link", { name: /Continue to checkout/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Related products" })).toBeNull();
  });

  it("the live page lists related products and asks for the usage rates", async () => {
    render(<StoreProductPage data={page()} />);
    expect(screen.getByRole("heading", { name: "Related products" })).toBeInTheDocument();
    await vi.waitFor(() => expect(calls.some((c) => c.key === "GET /api/v1/public/store/recharge")).toBe(true));
  });
});
