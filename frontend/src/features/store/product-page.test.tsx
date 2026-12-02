import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

import type { PublicStoreProductPage } from "@/lib/api/public";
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
    expect(buttons[0]).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(buttons[2]);
    expect(buttons[2]).toHaveAttribute("aria-pressed", "true");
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
      "AdvancedPopular",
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
    const whatsapp = within(table).getByRole("row", { name: /WhatsApp messages/ });
    expect(within(whatsapp).getAllByRole("cell").map((c) => c.textContent)).toEqual(["5,000", "5,000", "—", "—"]);
    expect(table.textContent).not.toContain("CONFIRM");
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
