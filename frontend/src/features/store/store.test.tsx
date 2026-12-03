import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { expectNoViolations, mockApi, ok, type Reply } from "@/features/controlplane/testSupport";
import { PortalsProvider } from "@/lib/portalContext";
import { storeNavigation } from "./StoreAuth";
import { checkoutNavigation } from "@/features/console/BillingScreen";
import { StoreShell } from "./StoreShell";
import { StoreHomeScreen } from "./StoreHome";
import { ProductDetailsScreen } from "./ProductDetails";
import { CheckoutScreen } from "./Checkout";
import { RechargeScreen } from "./Recharge";
import { PolicyScreen } from "./Policy";
import { HelpScreen } from "./Help";
import { PartnersScreen } from "./Partners";
import { CardIcon, MAX_CARD_LOGO_RATIO, ProductCard, ProductTile } from "./ProductCard";
import { ConsoleStoreSurface, consoleSurface } from "./surface";

/**
 * The Digital Store's pages (ADR-065), as a buyer meets them: the four menus and
 * no cart; product cards that never sell what is Coming Soon; a product page with
 * its plans, renewal, setup and apps; a checkout that prices nothing itself and
 * pays part from the Platform Wallet only through the server; three separate
 * recharges; policies only as published.
 */

let search = new URLSearchParams();
const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push, refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  useSearchParams: () => search,
  usePathname: () => "/store",
}));

const PLAN_PRO = "11111111-1111-1111-1111-111111111111";
const PLAN_FREE = "22222222-2222-2222-2222-222222222222";
const INVOICE = "33333333-3333-3333-3333-333333333333";
const ORDER = "44444444-4444-4444-4444-444444444444";
const ATTEMPT = "55555555-5555-5555-5555-555555555555";

const plan = (id: string, code: string, name: string, amount: number, model = "per_seat") => ({
  plan_version_id: id,
  plan_code: code,
  name,
  caption: "",
  description: "",
  billing_type: "paid",
  kind: "standard",
  addon_for: null,
  included_seats: 1,
  max_seats: 50,
  trial_days: 0,
  trial_available: false,
  recommended: code === "crm_pro",
  renewal_rule: "auto_renew",
  included_usage: code === "crm_pro" ? { ai_tokens: 10000, whatsapp: 5000 } : {},
  prices: [{ interval: "annual", currency: "INR", model, amount_minor: amount, from_tiers: false }],
});

const CRM = {
  code: "easy_crm",
  slug: "easy-crm",
  name: "Easy CRM",
  title: "WorkEasy CRM",
  tagline: "Sales & Lead Management",
  summary: "Manage leads, deals and customer relationships.",
  description: "",
  marketing_url: "",
  availability: "available",
  status: "available",
  category: "Sales",
  icon: "",
  features: [],
  highlights: ["Lead Management", "Sales Pipeline", "Follow-ups & Tasks", "Reports"],
  plans: [plan(PLAN_PRO, "crm_pro", "Advanced", 2400000), plan(PLAN_FREE, "crm_free", "Free", 0, "flat")],
  starting_price: null,
  trial: { available: true, duration_days: 7, seat_limit: null, payment_method_required: false, plan_codes: ["crm_pro"] },
  ribbon: null,
  price: { amount_minor: 2400000, currency: "INR", interval: "annual", plan_name: "Advanced" },
  yearly_deal: null,
  badges: ["popular"],
  plan_types: [],
  trial_days: 7,
  logo_url: null,
  banner_url: null,
};

const SOON = {
  ...CRM,
  code: "easy_hr",
  slug: "easy-hr",
  title: "WorkEasy HR",
  name: "Easy HR",
  status: "coming_soon",
  availability: "coming_soon",
  category: "HR",
  plans: [],
  price: null,
  badges: [],
  trial: { available: false, duration_days: null, seat_limit: null, payment_method_required: false, plan_codes: [] },
};

const CATALOG = {
  currency: "INR",
  currencies: ["INR"],
  count: 2,
  total: 2,
  products: [CRM, SOON],
  facets: {
    categories: [
      { value: "Sales", label: "Sales", count: 1 },
      { value: "HR", label: "HR", count: 1 },
      { value: "Empty", label: "Empty", count: 0 },
    ],
    statuses: [
      { value: "available", label: "Available", count: 1 },
      { value: "coming_soon", label: "Coming soon", count: 1 },
    ],
    plan_types: [],
    best_for: [],
    price: { min_minor: 0, max_minor: 2400000 },
  },
  sorts: [{ value: "recommended", label: "Recommended" }],
};

const SITE = { signup_enabled: true, support_email: "support@workeasy360.com", sales_email: "sales@workeasy360.com", catalog_currency: "INR" };
const SIGNED_OUT: Reply = { status: 200, body: { authenticated: false } };
const SIGNED_IN: Reply = { status: 200, body: { authenticated: true, user_id: "u1", email: "mk@acme.example", name: "Mohan Kumar" } };
const ONE_ORG = ok({ organizations: [{ organization_id: "o1", slug: "acme", display_name: "Acme Enterprises Pvt. Ltd.", status: "active", membership_id: "m1", is_owner: true }], next_cursor: null, has_more: false });
const OWNER = ok({
  organization: { organization_id: "o1", slug: "acme", display_name: "Acme Enterprises Pvt. Ltd.", status: "active", write_allowed: true },
  membership: { membership_id: "m1", is_owner: true, roles: ["owner"] },
  permissions: ["commercial.subscription.manage", "platform.billing.manage", "platform.billing.view"],
  console: "admin",
});
const PROFILE = ok({
  billing_account: {
    id: "b1",
    currency: "INR",
    collection_mode: "automatic",
    billing_email: "billing@acmeenterprise.com",
    billing_region: "",
    tax_reference: "07AAACA1234F1Z5",
    legal_name: "Acme Enterprises Pvt. Ltd.",
    address_line1: "",
    address_line2: "",
    city: "",
    state: "",
    postal_code: "",
    country: "",
    updated_at: null,
  },
});
const wallets = (platform: number) =>
  ok({
    currency: "INR",
    can_spend: true,
    platform: { exists: true, currency: "INR", balance_minor: platform, low_balance_threshold: null, is_low: false, recent: [], other_currencies: [] },
    ai_credits: { exists: true, balance: 250, low_balance_threshold: null, is_low: false, included_per_month: null, used_this_month: 0, purchased_total: 250, resets_at: null, recent: [] },
    consumption: { exists: true, currency: "INR", balance_minor: 0, low_balance_threshold: null, is_low: false, recent: [], this_month: [] },
    credit_packs: [{ code: "starter", name: "Starter", credits: 1000, price_minor: 49900, currency: "INR" }],
  });
const QUOTE = ok({
  kind: "plan",
  description: "Easy CRM Advanced",
  product_codes: ["easy_crm"],
  currency: "INR",
  billing_interval: "annual",
  quantity: 1,
  recurring_amount_minor: 2400000,
  amount_due_minor: 2832000,
  prorated: false,
  is_trial: false,
  trial_days: 0,
  requires_payment: true,
  setup_fee_minor: 0,
  subtotal_minor: 2400000,
  coupon: null,
  discount_minor: 0,
  tax: { label: "GST", rate_bp: 1800, amount_minor: 432000, description: "GST (18%)" },
  tax_minor: 432000,
  lines: [],
});
const SCHEDULED_QUOTE = {
  kind: "plan",
  description: "Easy CRM Advanced",
  product_codes: ["easy_crm"],
  currency: "INR",
  billing_interval: "annual",
  quantity: 1,
  recurring_amount_minor: 2400000,
  amount_due_minor: 2832000,
  prorated: false,
  is_trial: false,
  trial_days: 0,
  requires_payment: true,
  setup_fee_minor: 0,
  subtotal_minor: 2400000,
  coupon: null,
  discount_minor: 0,
  tax: { label: "GST", rate_bp: 1800, amount_minor: 432000, description: "GST (18%)" },
  tax_minor: 432000,
  lines: [],
};
const RAZORPAY = ok({ available: true, provider: "razorpay", label: "Razorpay", methods: ["UPI", "Cards", "Net Banking", "Wallets"], test_mode: false });

function shellRoutes(signedIn: boolean): Record<string, Reply[]> {
  return {
    "GET /api/v1/public/store": [ok(CATALOG)],
    "GET /api/v1/public/site": [ok(SITE)],
    "GET /api/v1/auth/session": [signedIn ? SIGNED_IN : SIGNED_OUT],
    "GET /api/v1/organizations": [ONE_ORG],
    "GET /api/v1/orgs/acme/notifications": [ok({ items: [], count: 0 })],
  };
}

beforeEach(() => {
  search = new URLSearchParams();
  push.mockReset();
  replace.mockReset();
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe("the Store's frame", () => {
  it("has the four menus, Sign In and Get Started - and no cart", async () => {
    mockApi(shellRoutes(false));
    const { container } = render(
      <StoreShell>
        <p>page</p>
      </StoreShell>,
    );
    const nav = screen.getByRole("navigation", { name: "Store" });
    expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual(["Products", "Recharge", "Partners", "Help"]);
    expect(await screen.findByRole("link", { name: "Sign In" })).toHaveAttribute("href", "/login?next=%2Fstore");
    expect(screen.getByRole("link", { name: "Get Started" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /cart/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /checkout/i })).toBeNull();
    fireEvent.click(within(nav).getByRole("button", { name: "Products" }));
    // Only departments with products are offered.
    expect(await screen.findByRole("link", { name: /Sales/ })).toHaveAttribute("href", "/store/products?category=Sales");
    expect(screen.queryByRole("link", { name: /Empty/ })).toBeNull();
    // The footer's policies.
    const legal = screen.getByRole("navigation", { name: "Legal" });
    expect(within(legal).getAllByRole("link")).toHaveLength(8);
    await expectNoViolations(container);
  });

  it("signed in: My Account, the organization, and Sign out", async () => {
    mockApi(shellRoutes(true));
    render(
      <StoreShell>
        <p>page</p>
      </StoreShell>,
    );
    const header = screen.getByRole("banner");
    expect(await within(header).findByRole("button", { name: "My Account" })).toBeInTheDocument();
    fireEvent.click(within(header).getByRole("button", { name: /Account menu for Mohan Kumar/ }));
    expect(screen.getByText("Acme Enterprises Pvt. Ltd.")).toBeInTheDocument();
    for (const label of ["My Products", "Billing & Subscriptions", "Wallets & Credits", "Organization & Team", "Support", "Account & Security", "Sign out"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
  });
});

describe("the Store's frame, 2026-12-03 polish", () => {
  it("Products is a compact two-column panel: the categories (no All products tile, no counts), Browse all - arrow keys move, Esc closes", async () => {
    const many = {
      ...CATALOG,
      facets: {
        ...CATALOG.facets,
        categories: ["Sales & CRM", "Finance & Accounting", "Projects & Operations", "HR & People"].map((c) => ({ value: c, label: c, count: 1 })),
      },
    };
    mockApi({ ...shellRoutes(false), "GET /api/v1/public/store": [ok(many)] });
    render(
      <StoreShell>
        <p>page</p>
      </StoreShell>,
    );
    const nav = screen.getByRole("navigation", { name: "Store" });
    const products = within(nav).getByRole("button", { name: "Products" });
    // The catalog has loaded once the footer lists its product.
    await within(screen.getByRole("contentinfo")).findByRole("link", { name: "WorkEasy CRM" });
    fireEvent.click(products);
    const panel = document.getElementById(products.getAttribute("aria-controls") as string) as HTMLElement;
    expect(within(panel).queryByRole("link", { name: /^All products/ })).toBeNull();
    expect(within(panel).queryByText("1 product")).toBeNull();
    expect(within(panel).getByRole("link", { name: "Browse all products" })).toHaveAttribute("href", "/store/products");
    // The four categories, and Coming soon (the catalog has a product coming).
    const tiles = within(panel).getAllByRole("listitem");
    expect(tiles).toHaveLength(5);
    expect(tiles[4]).toHaveTextContent("Coming soon");
    expect(panel.className).toMatch(/menuGrid/);
    expect(panel.className).toMatch(/menuCompact/);
    // Arrow keys walk the tiles.
    const first = within(panel).getByRole("link", { name: /Sales & CRM/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(panel).getByRole("link", { name: /Finance & Accounting/ }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(products).toHaveAttribute("aria-expanded", "false");
    // A short menu stays one column.
    fireEvent.click(within(nav).getByRole("button", { name: "Help" }));
    const help = document.getElementById(within(nav).getByRole("button", { name: "Help" }).getAttribute("aria-controls") as string) as HTMLElement;
    expect(help.className).not.toMatch(/menuGrid/);
  });

  it("the header search keeps its whole placeholder, and Ctrl K jumps to it", async () => {
    mockApi(shellRoutes(false));
    render(
      <StoreShell>
        <p>page</p>
      </StoreShell>,
    );
    const header = screen.getByRole("banner");
    const box = within(header).getByRole("searchbox", { name: "Search products and features" });
    expect(box).toHaveAttribute("placeholder", "Search products, features…");
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(document.activeElement).toBe(box);
  });

  it("the footer lists every product on sale; company details appear only once set", async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ ...CRM, code: `p${i}`, slug: `p-${i}`, title: `Product ${i}`, badges: [] }));
    mockApi({ ...shellRoutes(false), "GET /api/v1/public/store": [ok({ ...CATALOG, products: many })] });
    const { unmount } = render(
      <StoreShell>
        <p>page</p>
      </StoreShell>,
    );
    const footer = screen.getByRole("contentinfo");
    const list = within(footer).getByRole("navigation", { name: "Products" });
    expect(await within(list).findByRole("link", { name: "Product 6" })).toHaveAttribute("href", "/store/product/p-6");
    expect(within(footer).queryByText(/GSTIN/)).toBeNull();
    expect(within(footer).queryByRole("list", { name: /social media/ })).toBeNull();
    unmount();

    const company = {
      legal_name: "WorkEasy360 Technologies Pvt. Ltd.",
      cin: "U72900DL2020PTC123456",
      gstin: "07AAACW1234F1Z5",
      address: ["Plot 1, Sector 2", "New Delhi"].join(String.fromCharCode(10)),
      support_phone: "+91 98765 43210",
      social_links: { linkedin: "https://www.linkedin.com/company/workeasy360", x: "javascript:alert(1)" },
    };
    mockApi({
      ...shellRoutes(false),
      "GET /api/v1/public/site": [ok({ ...SITE, company })],
      "GET /api/v1/public/store/payment-option": [ok({ available: true, provider: "razorpay", label: "Razorpay", methods: ["UPI", "Cards"] })],
    });
    render(
      <StoreShell>
        <p>page</p>
      </StoreShell>,
    );
    const footer2 = screen.getByRole("contentinfo");
    expect(await within(footer2).findByText(/GSTIN: 07AAACW1234F1Z5/)).toHaveTextContent("WorkEasy360 Technologies Pvt. Ltd. · CIN: U72900DL2020PTC123456 · GSTIN: 07AAACW1234F1Z5");
    expect(within(footer2).getByRole("link", { name: "+91 98765 43210" })).toHaveAttribute("href", "tel:+919876543210");
    const socials = within(footer2).getByRole("list", { name: "WorkEasy360 on social media" });
    expect(within(socials).getAllByRole("link")).toHaveLength(1); // the javascript: link is never drawn
    expect(await within(footer2).findByRole("list", { name: "Payment methods accepted" })).toHaveTextContent("UPICards");
  });
});

describe("a card for a product the organization owns", () => {
  it("says Owned, opens it, and manages it - never Sign In or Buy", async () => {
    mockApi({
      ...shellRoutes(true),
      "GET /api/v1/orgs/acme": [OWNER],
      "GET /api/v1/orgs/acme/product-access": [
        ok({
          products: {
            easy_crm: { action: "open", reason: null, holding: "subscription", launch_state: "active", upgrade_available: false, trial_ends_at: null, trial_days_left: null },
          },
        }),
      ],
    });
    render(
      <StoreShell>
        <StoreHomeScreen />
      </StoreShell>,
    );
    const open = await screen.findByRole("button", { name: "Open WorkEasy CRM" });
    expect(open).toHaveTextContent("Open");
    const crm = open.closest("li[data-held]") as HTMLElement;
    expect(crm).toHaveAttribute("data-held", "owned");
    expect(within(crm).getByText("Owned")).toBeInTheDocument();
    expect(within(crm).getByRole("link", { name: "Manage: WorkEasy CRM" })).toBeInTheDocument();
    expect(within(crm).queryByRole("link", { name: /Free Trial|Buy Now/ })).toBeNull();
    expect(within(crm).queryByText("Sign In")).toBeNull();
  });
});

describe("the marketplace", () => {
  it("cards: three highlights, the price with its period and GST, two buttons side by side - and never sells Coming Soon", async () => {
    mockApi(shellRoutes(false));
    const { container } = render(
      <StoreShell>
        <StoreHomeScreen />
      </StoreShell>,
    );
    // A visitor: a product with a trial offers it on the card (the checkout signs
    // them in or creates the account, then starts it).
    const trialLink = await screen.findByRole("link", { name: "Free Trial: WorkEasy CRM" });
    expect(trialLink).toHaveTextContent("Free Trial");
    expect(trialLink.getAttribute("href")).toMatch(/^\/store\/checkout\?trial=easy_crm&trial_plan=/);
    const crm = trialLink.closest("li") as HTMLElement;
    expect(within(crm).getByText("/user/year")).toBeInTheDocument();
    expect(within(crm).getByText("+ GST")).toBeInTheDocument();
    expect(within(crm).getByText("Popular")).toBeInTheDocument(); // the Super Admin's flag
    expect(within(crm).getByText("Starts from")).toBeInTheDocument();
    // The first three key highlights, never the whole list.
    const highlights = within(crm).getByRole("list", { name: "WorkEasy CRM highlights" });
    expect(within(highlights).getAllByRole("listitem").map((li) => li.textContent?.trim())).toEqual(["Lead Management", "Sales Pipeline", "Follow-ups & Tasks"]);
    expect(within(crm).getByRole("link", { name: "View details: WorkEasy CRM" })).toHaveAttribute("href", "/store/product/easy-crm");
    // Coming Soon: details only, nothing to buy.
    expect(screen.queryByRole("link", { name: /Buy Now: WorkEasy HR|Free Trial: WorkEasy HR|Start Free: WorkEasy HR/ })).toBeNull();
    expect(screen.getByRole("link", { name: "View details: WorkEasy HR" })).toBeInTheDocument();
    // A category filters without leaving the page; an empty category is not offered.
    const categories = screen.getByRole("navigation", { name: "Product categories" });
    expect(within(categories).queryByRole("button", { name: "Empty" })).toBeNull();
    fireEvent.click(within(categories).getByRole("button", { name: "HR" }));
    expect(within(categories).getByRole("button", { name: "HR" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("link", { name: "View details: WorkEasy CRM" })).toBeNull();
    expect(screen.getByRole("link", { name: "View All Products" })).toHaveAttribute("href", "/store/products?category=HR");
    // A benefit is named only when the catalog bears it out; four steps and the guide.
    expect(screen.getByText("Start Free")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "How It Works" })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "How It Works" })).getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByRole("link", { name: "View Detailed Guide" })).toHaveAttribute("href", "/store/help#purchase");
    // The hero's two buttons and the two promotional cards.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One Marketplace for All Your Business Software Needs");
    // The hero names, and links, only the products on sale.
    expect(screen.getByText(/Discover and run CRM - all in one place/)).toBeInTheDocument();
    const chips = screen.getByRole("list", { name: "Products on the Store" });
    expect(within(chips).getByRole("link", { name: "WorkEasy CRM" })).toHaveAttribute("href", "/store/product/easy-crm");
    expect(within(chips).queryByRole("link", { name: "WorkEasy HR" })).toBeNull();
    expect(screen.getByRole("link", { name: "Explore Products" })).toHaveAttribute("href", "#products");
    expect(screen.getByRole("link", { name: "How It Works" })).toHaveAttribute("href", "#how-it-works");
    expect(screen.getByRole("link", { name: "Recharge Now" })).toHaveAttribute("href", "/store/recharge");
    expect(screen.getByRole("link", { name: "Join Partner Program" })).toHaveAttribute("href", "/store/partners");
    expect(screen.getByRole("link", { name: "View FAQs" })).toHaveAttribute("href", "/store/help");
    expect(screen.getByRole("heading", { name: "Why Choose WorkEasy360" })).toBeInTheDocument();
    await expectNoViolations(container);
  });

  it("a visitor sees Start Free for a free plan, and Buy Now when only paid plans are sold", async () => {
    const free = { ...CRM, code: "easy_free", slug: "easy-free", title: "Free Thing", trial: SOON.trial, badges: [] };
    const paid = { ...CRM, code: "easy_paid", slug: "easy-paid", title: "Paid Thing", trial: SOON.trial, badges: [], plans: [CRM.plans[0]] };
    mockApi({ ...shellRoutes(false), "GET /api/v1/public/store": [ok({ ...CATALOG, products: [free, paid] })] });
    render(
      <StoreShell>
        <StoreHomeScreen />
      </StoreShell>,
    );
    expect(await screen.findByRole("link", { name: "Start Free: Free Thing" })).toHaveAttribute("href", `/store/checkout?plan=${PLAN_FREE}&interval=annual`);
    expect(screen.getByRole("link", { name: "Buy Now: Paid Thing" })).toHaveAttribute("href", "/store/product/easy-paid#plans");
  });

  it("shows every product (2026-12-03: never six of seven), says how many, and links to all of them", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ ...CRM, code: `p${i}`, slug: `p-${i}`, title: `Product ${i}`, badges: [] }));
    mockApi({ ...shellRoutes(false), "GET /api/v1/public/store": [ok({ ...CATALOG, products: many })] });
    render(
      <StoreShell>
        <StoreHomeScreen />
      </StoreShell>,
    );
    expect(await screen.findByText("8 products")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /^View details: / })).toHaveLength(8);
    expect(screen.getByRole("link", { name: "View All Products" })).toHaveAttribute("href", "/store/products");
  });

  it("searches name, description, category and features, counts the results and clears", async () => {
    const hr = { ...SOON, summary: "People, leave and payroll.", tagline: "", highlights: ["Payroll runs"] };
    mockApi({ ...shellRoutes(false), "GET /api/v1/public/store": [ok({ ...CATALOG, products: [CRM, hr] })] });
    render(
      <StoreShell>
        <StoreHomeScreen />
      </StoreShell>,
    );
    await screen.findByRole("link", { name: "View details: WorkEasy CRM" });
    const box = screen.getByRole("searchbox", { name: /Search products by name/ });
    fireEvent.change(box, { target: { value: "pipeline" } }); // one of CRM's key features
    expect(screen.getByText("1 product for “pipeline”")).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "payroll" } }); // HR's description and feature
    expect(screen.getByRole("link", { name: "View details: WorkEasy HR" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "View details: WorkEasy CRM" })).toBeNull();
    fireEvent.change(box, { target: { value: "pipeline" } });
    expect(screen.queryByRole("link", { name: "View details: WorkEasy HR" })).toBeNull();
    fireEvent.change(box, { target: { value: "nothing like this" } });
    expect(screen.getByText(/No product matches that/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /Clear filters/ })[0]);
    expect(box).toHaveValue("");
    expect(screen.getByRole("link", { name: "View details: WorkEasy HR" })).toBeInTheDocument();
  });

  it("Featured, Popular and Best for Teams are the Super Admin's flags - shown only when a product has one", async () => {
    const collections = [
      { value: "all", label: "All products", count: 2 },
      { value: "featured", label: "Featured", count: 0 },
      { value: "popular", label: "Popular", count: 1 },
      { value: "teams", label: "Best for Teams", count: 0 },
    ];
    mockApi({ ...shellRoutes(false), "GET /api/v1/public/store": [ok({ ...CATALOG, facets: { ...CATALOG.facets, collections } })] });
    render(
      <StoreShell>
        <StoreHomeScreen />
      </StoreShell>,
    );
    const views = await screen.findByRole("group", { name: "Show" });
    expect(within(views).getAllByRole("button").map((b) => b.textContent)).toEqual(["Popular", "All Products"]);
    fireEvent.click(within(views).getByRole("button", { name: "Popular" }));
    expect(screen.getByRole("link", { name: "View details: WorkEasy CRM" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "View details: WorkEasy HR" })).toBeNull();
    // A category looks across every product - never an empty Popular-and-HR page.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Product categories" })).getByRole("button", { name: "HR" }));
    expect(screen.getByRole("link", { name: "View details: WorkEasy HR" })).toBeInTheDocument();
    expect(within(views).getByRole("button", { name: "All Products" })).toHaveAttribute("aria-pressed", "true");
    // Picking a view again clears the category.
    fireEvent.click(within(views).getByRole("button", { name: "Popular" }));
    expect(within(screen.getByRole("navigation", { name: "Product categories" })).getByRole("button", { name: "All Products" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("link", { name: "View details: WorkEasy HR" })).toBeNull();
  });

  it("a catalog that did not load says so, and Try again loads it", async () => {
    const calls = mockApi({ ...shellRoutes(false), "GET /api/v1/public/store": [{ status: 503, body: { code: "unavailable" } }, ok(CATALOG)] });
    render(
      <StoreShell>
        <StoreHomeScreen />
      </StoreShell>,
    );
    expect(await screen.findByText("We could not load the products just now.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "View details: WorkEasy CRM" })).toBeInTheDocument();
    expect(calls.filter((c) => c.key === "GET /api/v1/public/store")).toHaveLength(2);
  });
});

const PAGE = {
  currency: "INR",
  currencies: ["INR"],
  tax: { label: "GST", rate_bp: 1800, description: "GST (18%)" },
  product: {
    ...CRM,
    subcategory: "",
    tags: [],
    benefits: [],
    use_cases: [],
    setup_requirements: ["A WhatsApp Business number"],
    access: { web: true, apps: { android: "https://play.google.com/store/apps/details?id=x" } },
    documentation_url: "",
    support_url: "",
    logo: null,
    banner: null,
    screenshots: [],
    video: null,
    refund_days: 30,
  },
  plans: CRM.plans,
  comparison: [{ key: "pipelines", label: "Sales pipelines", kind: "boolean", unit: "", values: { [PLAN_PRO]: true } }],
  related: [],
};

describe("a product's logo (2026-12-02)", () => {
  /** Plays the browser loading an image of this natural size. */
  function loaded(img: HTMLImageElement, width: number, height: number) {
    Object.defineProperty(img, "naturalWidth", { configurable: true, value: width });
    Object.defineProperty(img, "naturalHeight", { configurable: true, value: height });
    fireEvent.load(img);
  }

  it("a wide wordmark is shown in a wider box - never replaced by a category icon", () => {
    const { container } = render(<CardIcon item={{ ...SOON, logo_url: "/api/v1/public/products/easy-hr/media/m1" }} accent="green" />);
    const img = container.querySelector("img") as HTMLImageElement;
    expect(img).toHaveAttribute("src", "/api/v1/public/products/easy-hr/media/m1");
    loaded(img, 300, 100);
    expect(container.querySelector("img")).not.toBeNull();
    // 3:1, capped for a card, where the name and a badge share the row.
    expect((container.firstChild as HTMLElement).style.width).toBe(`${Math.round(44 * MAX_CARD_LOGO_RATIO)}px`);
  });

  it("a square logo keeps a square box; a logo that fails to load falls back to the icon", () => {
    const { container } = render(<ProductTile code="easy_hr" logo="/api/v1/public/products/easy-hr/media/m1" icon="users" size={60} />);
    loaded(container.querySelector("img") as HTMLImageElement, 256, 256);
    expect((container.firstChild as HTMLElement).style.width).toBe("60px");
    fireEvent.error(container.querySelector("img") as HTMLImageElement);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });
});

describe("a product's page", () => {
  it("sells the chosen plan through the checkout, by identifiers only", async () => {
    mockApi({
      ...shellRoutes(false),
      "GET /api/v1/public/store/products/easy-crm": [ok(PAGE)],
      "GET /api/v1/public/store/recharge": [
        ok({
          currency: "INR",
          rates: [{ meter: "whatsapp", label: "WhatsApp messages", wallet: "consumption", currency: "INR", unit_amount: 80, per_units: 1, included_units: 0, effective_from: "" }],
          credit_packs: [],
          payment: { available: true, provider: "razorpay", label: "Razorpay", methods: [] },
        }),
      ],
    });
    render(
      <StoreShell>
        <ProductDetailsScreen slug="easy-crm" />
      </StoreShell>,
    );
    // ADR-080: the panel opens on the recommended paid plan at its own period.
    expect(await screen.findByRole("link", { name: /Continue to checkout/ })).toHaveAttribute("href", `/store/checkout?plan=${PLAN_PRO}&interval=annual`);
    // The trial is an option of the same panel; it goes to the trial checkout.
    fireEvent.click(screen.getByRole("radio", { name: /Free trial/ }));
    expect(screen.getByRole("link", { name: /Start free trial/ })).toHaveAttribute("href", "/store/checkout?trial=easy_crm&trial_plan=crm_pro");
    fireEvent.click(screen.getByRole("radio", { name: /Advanced/ }));
    // Compare plans: the included usage; the usage rates beyond it.
    expect(screen.getByRole("row", { name: /AI tokens/ })).toHaveTextContent("10,000");
    expect(await screen.findByRole("table", { name: "Additional usage rates" })).toBeInTheDocument();
    // Before you start: setup requirements; Platform availability: the official link only.
    expect(screen.getByText("A WhatsApp Business number")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Get the official app/ })).toHaveAttribute("href", "https://play.google.com/store/apps/details?id=x");
    // More seats: the estimate follows, GST added on top.
    fireEvent.click(screen.getByRole("button", { name: "More seats" }));
    expect(screen.getByRole("link", { name: /Continue to checkout/ })).toHaveAttribute("href", `/store/checkout?plan=${PLAN_PRO}&interval=annual&quantity=2`);
  });

  it("a Coming Soon product shows everything and sells nothing", async () => {
    mockApi({
      ...shellRoutes(false),
      "GET /api/v1/public/store/products/easy-hr": [ok({ ...PAGE, product: { ...PAGE.product, ...SOON, setup_requirements: [], access: { web: false, apps: {} } }, plans: [] })],
    });
    render(
      <StoreShell>
        <ProductDetailsScreen slug="easy-hr" />
      </StoreShell>,
    );
    expect(await screen.findByText("Not on sale yet")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Continue to checkout/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /free trial/i })).toBeNull();
  });
});

describe("the checkout", () => {
  it("signed out, asks for an account first - sign in or create one", async () => {
    search = new URLSearchParams(`plan=${PLAN_PRO}&interval=annual`);
    mockApi(shellRoutes(false));
    render(
      <StoreShell>
        <CheckoutScreen />
      </StoreShell>,
    );
    expect(await screen.findByRole("radio", { name: "I have an account" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Create an account" })).toBeInTheDocument();
    expect(screen.getByRole("form", { name: "Sign in" })).toBeInTheDocument();
    expect(await screen.findByText(/WorkEasy CRM · Advanced/)).toBeInTheDocument(); // the order summary
    expect(screen.getByText("Sign in to see how to pay.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sign in to continue/ })).toBeDisabled();
  });

  it("with WorkEasy360 Accounts hosting identity, signs in and up there and comes back to this checkout (ADR-073)", async () => {
    search = new URLSearchParams(`plan=${PLAN_PRO}&interval=annual`);
    mockApi(shellRoutes(false));
    const assign = vi.spyOn(storeNavigation, "assign").mockImplementation(() => undefined);
    window.history.replaceState(null, "", `/store/checkout?plan=${PLAN_PRO}&interval=annual`);
    const origins = {
      admin: "https://admin.workeasy360.com",
      partner: "https://partner.workeasy360.com",
      app: "https://app.workeasy360.com",
      auth: "https://accounts.workeasy360.com",
      store: "https://store.workeasy360.com",
      accountsIdentity: true,
    };
    const { container } = render(
      <PortalsProvider origins={origins}>
        <StoreShell>
          <CheckoutScreen />
        </StoreShell>
      </PortalsProvider>,
    );
    // No password field on the Store: one button, to the Store's own /login (the hand-off).
    fireEvent.click(await screen.findByRole("button", { name: /Sign in with WorkEasy360 Accounts/ }));
    expect(screen.queryByRole("form", { name: "Sign in" })).not.toBeInTheDocument();
    expect(assign).toHaveBeenLastCalledWith(`/login?next=${encodeURIComponent(`/store/checkout?plan=${PLAN_PRO}&interval=annual`)}`);
    await expectNoViolations(container);

    fireEvent.click(screen.getByRole("radio", { name: "Create an account" }));
    fireEvent.click(screen.getByRole("button", { name: /Create an account on WorkEasy360 Accounts/ }));
    expect(assign.mock.calls.at(-1)?.[0]).toMatch(/^\/signup\?next=%2Fstore%2Fcheckout/);
    window.history.replaceState(null, "", "/");
  });

  it("pays part from the Platform Wallet and the rest online - the server's amounts", async () => {
    search = new URLSearchParams(`plan=${PLAN_PRO}&interval=annual`);
    const assign = vi.spyOn(checkoutNavigation, "assign").mockImplementation(() => undefined);
    const calls = mockApi({
      ...shellRoutes(true),
      "GET /api/v1/orgs/acme/access": [OWNER],
      "GET /api/v1/orgs/acme/billing-account": [PROFILE],
      "GET /api/v1/orgs/acme/wallets": [wallets(1_000_000)],
      "POST /api/v1/orgs/acme/orders/quote": [QUOTE],
      "GET /api/v1/public/store/payment-option": [RAZORPAY],
      "POST /api/v1/referrals/convert": [ok({ converted: false })],
      "POST /api/v1/orgs/acme/orders": [{ status: 201, body: { order_id: ORDER, number: "ORD-000123", requires_payment: true, invoice_id: INVOICE, kind: "plan", status: "pending_payment" } }],
      [`POST /api/v1/orgs/acme/billing/invoices/${INVOICE}/pay`]: [
        {
          status: 202,
          body: { attempt_id: ATTEMPT, invoice_id: INVOICE, status: "awaiting_payment", amount_minor: 1832000, currency: "INR", provider: "razorpay", checkout_url: "https://rzp.io/l/abc", failure_code: null, expires_at: "", wallet_amount_minor: 1000000, wallet_status: "held" },
        },
      ],
    });
    const { container } = render(
      <StoreShell>
        <CheckoutScreen />
      </StoreShell>,
    );
    // One organization: chosen by itself, its details filled in.
    expect(await screen.findByDisplayValue("Acme Enterprises Pvt. Ltd.")).toBeInTheDocument();
    expect(screen.getByDisplayValue("mk@acme.example")).toBeInTheDocument();
    expect(await screen.findByText("GST (18%)")).toBeInTheDocument();
    expect(screen.getAllByText("₹28,320").length).toBeGreaterThan(0);
    expect(screen.getByRole("radio", { name: /Razorpay/ })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /Platform Wallet/ }));
    expect(screen.getByLabelText("Wallet amount to use")).toHaveValue("10000");
    expect(screen.getByText("₹18,320")).toBeInTheDocument(); // Total today
    await expectNoViolations(container);
    fireEvent.click(screen.getByRole("button", { name: /Pay ₹18,320 with Razorpay/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://rzp.io/l/abc"));
    const order = calls.find((c) => c.key === "POST /api/v1/orgs/acme/orders");
    expect(order?.body).toEqual({ plan_version_id: PLAN_PRO, billing_interval: "annual" }); // identifiers, never a price
    const pay = calls.find((c) => c.key.endsWith("/pay"));
    expect(pay?.body).toEqual({ wallet_amount_minor: 1000000 });
    expect(pay?.headers["idempotency-key"]).toBeTruthy();
  });

  it("without online payment, only the wallet may pay the whole amount", async () => {
    search = new URLSearchParams(`plan=${PLAN_PRO}&interval=annual`);
    mockApi({
      ...shellRoutes(true),
      "GET /api/v1/orgs/acme/access": [OWNER],
      "GET /api/v1/orgs/acme/billing-account": [PROFILE],
      "GET /api/v1/orgs/acme/wallets": [wallets(100)],
      "POST /api/v1/orgs/acme/orders/quote": [QUOTE],
      "GET /api/v1/public/store/payment-option": [ok({ available: false, provider: null, label: null, methods: [] })],
    });
    render(
      <StoreShell>
        <CheckoutScreen />
      </StoreShell>,
    );
    expect(await screen.findByText(/Online payment in INR is not available yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Pay ₹28,320/ })).toBeDisabled();
  });

  it("a plan with no price for the chosen period is explained, not a catalog error", async () => {
    const { quoteProblem } = await import("./Checkout");
    const { ApiError } = await import("@/lib/api/client");
    const err = new ApiError(409, { code: "price_not_available", interval: "monthly", detail: "This is a catalog defect" });
    // ADR-080: each product has its own subscription - no "join the organization's period".
    expect(quoteProblem(err)).toBe("This plan has no price for the chosen billing period. Choose another plan or period, or contact us.");
  });

  it("a plan bought during a trial says when it starts, and is placed only once accepted (ADR-080)", async () => {
    search = new URLSearchParams(`plan=${PLAN_PRO}&interval=annual`);
    vi.spyOn(checkoutNavigation, "assign").mockImplementation(() => undefined);
    const schedule = {
      starts_at: "2027-01-02T10:00:00+00:00",
      ends_at: "2028-01-02T10:00:00+00:00",
      replaces: "product_trial",
      current_plan_code: "crm_pro",
      current_kind: "product_trial",
    };
    const calls = mockApi({
      ...shellRoutes(true),
      "GET /api/v1/orgs/acme/access": [OWNER],
      "GET /api/v1/orgs/acme/billing-account": [PROFILE],
      "GET /api/v1/orgs/acme/wallets": [wallets(0)],
      "POST /api/v1/orgs/acme/orders/quote": [ok({ ...SCHEDULED_QUOTE, schedule })],
      "GET /api/v1/public/store/payment-option": [RAZORPAY],
      "POST /api/v1/referrals/convert": [ok({ converted: false })],
      "POST /api/v1/orgs/acme/orders": [{ status: 201, body: { order_id: ORDER, number: "ORD-000124", requires_payment: true, invoice_id: INVOICE, kind: "plan", status: "pending_payment" } }],
      [`POST /api/v1/orgs/acme/billing/invoices/${INVOICE}/pay`]: [
        { status: 202, body: { attempt_id: ATTEMPT, invoice_id: INVOICE, status: "awaiting_payment", amount_minor: 2832000, currency: "INR", provider: "razorpay", checkout_url: "https://rzp.io/l/def", failure_code: null, expires_at: "" } },
      ],
    });
    render(
      <StoreShell>
        <CheckoutScreen />
      </StoreShell>,
    );
    expect(await screen.findByRole("heading", { name: /Your free trial keeps running/ })).toBeInTheDocument();
    expect(screen.getAllByText("2 Jan 2027").length).toBeGreaterThan(0);
    const pay = screen.getByRole("button", { name: /Pay ₹28,320/ });
    expect(pay).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /I understand my paid plan starts on 2 Jan 2027/ }));
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/v1/orgs/acme/orders")).toBe(true));
    const order = calls.find((c) => c.key === "POST /api/v1/orgs/acme/orders");
    expect(order?.body).toEqual({ plan_version_id: PLAN_PRO, billing_interval: "annual", accept_schedule: true });
  });

  it("nothing chosen is said plainly", async () => {
    mockApi(shellRoutes(false));
    render(
      <StoreShell>
        <CheckoutScreen />
      </StoreShell>,
    );
    expect(screen.getByText("Nothing was chosen to buy.")).toBeInTheDocument();
  });
});

describe("one Store in two places (ADR-080)", () => {
  it("the User Admin Store links stay in User Admin, for its organization", () => {
    const paths = consoleSurface("acme").paths;
    expect(paths.product("easy-crm", "easy_crm")).toBe("/o/acme/store/easy_crm");
    expect(paths.checkout({ plan: PLAN_PRO, interval: "annual", quantity: 2 })).toBe(`/o/acme/checkout?plan=${PLAN_PRO}&interval=annual&quantity=2`);
    expect(paths.trial("easy_crm", "crm_pro")).toBe("/o/acme/checkout?trial=easy_crm&trial_plan=crm_pro");
    expect(paths.products("category=Sales")).toBe("/o/acme/store?category=Sales");
  });

  it("draws the public Store's own card in User Admin, its links in User Admin", async () => {
    mockApi({
      "GET /api/v1/auth/session": [SIGNED_IN],
      "GET /api/v1/organizations": [ONE_ORG],
      "GET /api/v1/orgs/acme/product-access": [ok({ products: {} })],
    });
    render(
      <ConsoleStoreSurface orgSlug="acme">
        <ul>
          <ProductCard card={{ ...CRM, price: { amount_minor: 999900, currency: "INR", interval: "annual", plan_name: "Advanced" } } as never} />
        </ul>
      </ConsoleStoreSurface>,
    );
    expect(screen.getByRole("link", { name: /View details: / })).toHaveAttribute("href", "/o/acme/store/easy_crm");
    // The server's "from" price, at its real period - never "/month" for a yearly plan.
    expect(screen.getByText("₹9,999")).toBeInTheDocument();
    expect(screen.getByText(/\/year/)).toBeInTheDocument();
  });
});

describe("Recharge", () => {
  it("keeps the three balances apart and pays a top-up online only", async () => {
    vi.spyOn(checkoutNavigation, "assign").mockImplementation(() => undefined);
    const calls = mockApi({
      ...shellRoutes(true),
      "GET /api/v1/orgs/acme/wallets": [wallets(500000)],
      "GET /api/v1/public/store/recharge": [ok({ currency: "INR", rates: [], credit_packs: [], payment: { available: true, provider: "razorpay", label: "Razorpay", methods: ["UPI"] } })],
      "POST /api/v1/orgs/acme/wallets/top-up": [{ status: 201, body: { order_id: ORDER, number: "ORD-000124", invoice_id: INVOICE, amount_due_minor: 200000, currency: "INR", requires_payment: true, kind: "wallet", status: "pending_payment" } }],
      [`POST /api/v1/orgs/acme/billing/invoices/${INVOICE}/pay`]: [
        { status: 202, body: { attempt_id: ATTEMPT, invoice_id: INVOICE, status: "awaiting_payment", amount_minor: 200000, currency: "INR", provider: "razorpay", checkout_url: "https://rzp.io/l/top", failure_code: null, expires_at: "" } },
      ],
    });
    render(
      <StoreShell>
        <RechargeScreen />
      </StoreShell>,
    );
    expect(await screen.findByText("₹5,000")).toBeInTheDocument(); // Platform Wallet
    expect(screen.getByText("250")).toBeInTheDocument(); // AI credits, never money
    const platform = screen.getByRole("region", { name: "Platform Wallet" });
    fireEvent.change(within(platform).getByLabelText("Recharge amount"), { target: { value: "2000" } });
    fireEvent.click(within(platform).getByRole("button", { name: /Recharge Platform Wallet/ }));
    expect(screen.getByText(/₹2,000 into your Platform Wallet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Pay/ }));
    await waitFor(() => expect(calls.some((c) => c.key.endsWith("/pay"))).toBe(true));
    expect(calls.find((c) => c.key.endsWith("/top-up"))?.body).toEqual({ wallet_kind: "platform", amount_minor: 200000, currency: "INR" });
    expect(calls.find((c) => c.key.endsWith("/pay"))?.body).toEqual({ wallet_amount_minor: 0 });
  });

  it("signed out, shows the terms and asks to sign in", async () => {
    mockApi({
      ...shellRoutes(false),
      "GET /api/v1/public/store/recharge": [ok({ currency: "INR", rates: [], credit_packs: [{ code: "starter", name: "Starter", credits: 1000, price_minor: 49900, currency: "INR" }], payment: { available: true, provider: "razorpay", label: "Razorpay", methods: [] } })],
    });
    render(
      <StoreShell>
        <RechargeScreen />
      </StoreShell>,
    );
    expect(await screen.findByRole("button", { name: "Buy Credits" })).toBeDisabled();
    expect(screen.getAllByRole("link", { name: "Sign in" }).some((a) => a.getAttribute("href") === "/login?next=%2Fstore%2Frecharge")).toBe(true);
    expect(screen.getByText(/No usage rates are set in INR yet/)).toBeInTheDocument();
  });
});

describe("policies, help and partners", () => {
  it("a policy shows only what was published", async () => {
    mockApi({ ...shellRoutes(false), "GET /api/v1/public/help": [ok({ results: [] })] });
    const first = render(
      <StoreShell>
        <PolicyScreen policyKey="refund-cancellation" />
      </StoreShell>,
    );
    expect(await screen.findByText(/has not been published yet/)).toBeInTheDocument();
    first.unmount();
    mockApi({
      ...shellRoutes(false),
      "GET /api/v1/public/help": [ok({ results: [{ slug: "refund-cancellation", kind: "policy", title: "Refunds", body: "Approved text.", product_code: "" }] })],
    });
    render(
      <StoreShell>
        <PolicyScreen policyKey="refund-cancellation" />
      </StoreShell>,
    );
    expect(await screen.findByText("Approved text.")).toBeInTheDocument();
  });

  it("help answers by topic and names the support address", async () => {
    mockApi({ ...shellRoutes(false), "GET /api/v1/public/help": [ok({ results: [] })] });
    render(
      <StoreShell>
        <HelpScreen />
      </StoreShell>,
    );
    for (const topic of ["Buying a product", "Subscriptions", "Payments & GST", "Refunds", "After you buy", "Renewals", "Recharge"]) {
      expect(screen.getByRole("heading", { name: topic })).toBeInTheDocument();
    }
    expect((await screen.findAllByRole("link", { name: "support@workeasy360.com" })).length).toBeGreaterThan(0);
  });

  it("partners apply on the Partner portal, to the two public programmes", async () => {
    mockApi({
      ...shellRoutes(false),
      "GET /api/v1/public/store/partner-programme": [
        ok({
          applications_open: true,
          programmes: [
            { key: "affiliate", label: "Affiliate", description: "Promote Workeasy360 products and earn commission from referrals." },
            { key: "reseller", label: "Reseller", description: "Sell Workeasy360 products to customers." },
          ],
          kyc_requirements: [{ label: "PAN card", help_text: "", is_required: true }],
          kyc_required: true,
          stages: [{ key: "draft", label: "Draft" }, { key: "approved", label: "Approved" }],
        }),
      ],
    });
    render(
      <StoreShell>
        <PartnersScreen />
      </StoreShell>,
    );
    expect(await screen.findByRole("link", { name: "Apply as Affiliate" })).toHaveAttribute("href", "/partner/apply?type=affiliate");
    expect(screen.getByRole("link", { name: "Apply as Reseller" })).toHaveAttribute("href", "/partner/apply?type=reseller");
    expect(screen.queryByText(/White[- ]label/i)).toBeNull();
    expect(screen.getByText("PAN card")).toBeInTheDocument();
  });
});
