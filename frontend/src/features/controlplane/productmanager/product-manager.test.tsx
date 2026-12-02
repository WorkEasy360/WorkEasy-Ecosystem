import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { ProductManager } from "./ProductManager";
import { ProductDetail } from "./ProductDetail";
import { imageSize } from "./model";
import { ScreenshotsField } from "./ImagePicker";
import { AdminContextForTest, expectNoViolations, mockApi, ok } from "../testSupport";

/**
 * The Super Admin Product Manager (ADR-051): one central catalog. The list,
 * the four-step Add Product wizard and a product's detail page send exactly
 * the requests they should, refuse what they must before a round trip (the
 * server refuses it again), and show what the server returned - never a
 * computed access decision.
 */

let query = "";
const push = vi.fn();
// The list keeps its filters in the address (admin-ux phase 3): `replace` writes it.
const replace = vi.fn((href: string) => {
  query = href.split("?")[1] ?? "";
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(query),
  usePathname: () => "/admin/products",
}));

const ADMIN = "/api/v1/admin";
const ROLE_POLICY = {
  custom: {},
  effective: { owner: "admin", admin: "admin", billing_manager: "member", member: "member", readonly: "viewer" },
  organization_roles: ["owner", "admin", "billing_manager", "member", "readonly"],
};
const MANAGE = ["platform.staff_catalog.manage", "platform.staff_integration.manage", "platform.staff_audit.view"];
const VIEW = ["platform.staff_catalog.view"];

function product(overrides: Record<string, unknown> = {}) {
  return {
    id: "p1",
    code: "easy_sample",
    name: "Easy Sample",
    slug: "easy-sample",
    tagline: "Sample things simply.",
    description: "A **sample** product.",
    category: "Sales",
    icon: "chart",
    status: "available",
    manager_status: "active",
    listing: "listed",
    availability: "available",
    licensing_mode: "per_seat",
    sort_order: 10,
    marketing_url: "https://www.workeasy360.com/sample",
    store_title: "",
    store_summary: "Sampling for teams.",
    application_url: "https://sample.workeasy360.com",
    documentation_url: "",
    support_url: "",
    customer_store_enabled: true,
    reseller_enabled: true,
    affiliate_enabled: true,
    white_label_enabled: true,
    created_at: "2026-10-01T10:00:00Z",
    updated_at: "2026-10-20T10:00:00Z",
    activated_at: "2026-10-02T10:00:00Z",
    logo_media_id: "m-logo",
    media: [{ id: "m-logo", kind: "logo", width: 256, height: 256, content_type: "image/png", size_bytes: 900, caption: "", sort_order: 0 }],
    launch_url: "https://sample.workeasy360.com/",
    plans: [{ code: "sample_team", name: "Sample Team", status: "available", is_public: true, kind: "standard", billing_type: "paid", priced: true }],
    channels: {
      direct: { listed: true, available: true, public_plans: 1, priced_plans: 1, ready: true },
      reseller: { partners: 0 },
      affiliate: { product_rules: 0, programme_default: false },
      trial: { enabled: true, duration_days: 14, seat_limit: null, payment_method_required: false, eligible_plan_codes: ["sample_team"] },
    },
    integration: null,
    ...overrides,
  };
}

const DRAFT = product({
  id: "p2",
  code: "draft_tool",
  name: "Draft Tool",
  slug: "draft-tool",
  category: "Finance",
  status: "draft",
  manager_status: "draft",
  listing: "hidden",
  availability: "private",
  logo_media_id: null,
  media: [],
  launch_url: "",
  activated_at: null,
  plans: [],
  channels: { ...product().channels, trial: null, direct: { listed: false, available: false, public_plans: 0, priced_plans: 0, ready: false } },
});

const CATALOG = { products: [product(), DRAFT], can_see_integrations: true, categories: ["Sales", "Finance", "Other"] };

/** A real 2-pixel-wide PNG header of the size asked (enough for the size check). */
function pngFile(width: number, height: number, name = "logo.png", type = "image/png"): File {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new File([bytes], name, { type });
}

/** Uploads go through XMLHttpRequest (for progress): a fake that records them. */
const uploads: { url: string; type: string | null; progress: boolean }[] = [];
class FakeXHR {
  url = "";
  status = 0;
  responseText = "";
  headers: Record<string, string> = {};
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  open(_m: string, url: string) {
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k.toLowerCase()] = v;
  }
  getResponseHeader() {
    return "application/json";
  }
  send() {
    setTimeout(() => {
      this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
      uploads.push({ url: this.url, type: this.headers["content-type"] ?? null, progress: true });
      this.status = 201;
      this.responseText = JSON.stringify({ id: `m${uploads.length}`, kind: "logo", width: 256, height: 256, content_type: "image/png", size_bytes: 33, caption: "", sort_order: 0 });
      this.onload?.();
    }, 0);
  }
}

beforeEach(() => {
  query = "";
  push.mockReset();
  replace.mockClear();
  uploads.length = 0;
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
});
afterEach(() => vi.unstubAllGlobals());

function renderAs(permissions: string[], ui: React.ReactNode) {
  return render(<AdminContextForTest permissions={permissions}>{ui}</AdminContextForTest>);
}

// --- the list ---------------------------------------------------------------------------

/** Opens a row's "⋯" menu and returns it. */
function rowMenu(name: string): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: `Actions for ${name}` }));
  return screen.getByRole("menu", { name: `Actions for ${name}` });
}

/** Chooses an option of one of the console's styled selects. */
function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  fireEvent.click(screen.getByRole("option", { name: option }));
}

describe("Product Manager list", () => {
  it("shows every product with its logo, status, visibility, trial, plans and launch URL, and passes axe", async () => {
    mockApi({ [`GET ${ADMIN}/products/console`]: [ok(CATALOG)] });
    const { container } = renderAs(MANAGE, <ProductManager />);
    expect(await screen.findByRole("heading", { level: 1, name: "Products" })).toBeInTheDocument();
    expect(screen.getByText("Manage WorkEasy360 products and their store availability.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add Product" })).toBeInTheDocument();
    const summary = screen.getByRole("group", { name: "Catalog summary" });
    expect(within(summary).getByText("Published").nextElementSibling).toBeTruthy();
    const row = screen.getByRole("link", { name: "Easy Sample" }).closest("tr") as HTMLElement;
    expect(within(row).getByText("easy-sample")).toBeInTheDocument();
    expect(within(row).getByText("Active")).toBeInTheDocument();
    expect(within(row).getByText("Published")).toBeInTheDocument();
    expect(within(row).getByText("14 days")).toBeInTheDocument();
    // The launch URL is cut to one line, with copy and open buttons.
    expect(within(row).getByText("sample.workeasy360.com/")).toHaveAttribute("title", "sample.workeasy360.com/");
    expect(within(row).getByRole("button", { name: "Copy URL" })).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Open in a new tab" })).toHaveAttribute("href", "https://sample.workeasy360.com/");
    expect(row.querySelector("img")?.getAttribute("src")).toBe(`${ADMIN}/products/p1/media/m-logo`);
    const draft = screen.getByRole("link", { name: "Draft Tool" }).closest("tr") as HTMLElement;
    expect(within(draft).getByText("Draft")).toBeInTheDocument();
    expect(within(draft).getByText("Hidden")).toBeInTheDocument();
    expect(within(draft).getByText("Not set")).toBeInTheDocument();
    // Sentence-case headings, never upper case.
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent?.trim()).filter(Boolean)).toEqual([
      "Product",
      "Category",
      "Status",
      "Store visibility",
      "Trial",
      "Plans",
      "Launch URL",
      "Last updated",
      "Actions",
    ]);
    await expectNoViolations(container);
  });

  it("searches as you type and filters by status, visibility and category", async () => {
    mockApi({ [`GET ${ADMIN}/products/console`]: [ok(CATALOG)] });
    renderAs(MANAGE, <ProductManager />);
    await screen.findByRole("link", { name: "Easy Sample" });
    fireEvent.change(screen.getByLabelText("Search products"), { target: { value: "draft-t" } });
    await waitFor(() => expect(screen.queryByRole("link", { name: "Easy Sample" })).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Draft Tool" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Search" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await screen.findByRole("link", { name: "Easy Sample" });
    choose("Status", "Active");
    expect(screen.queryByRole("link", { name: "Draft Tool" })).not.toBeInTheDocument();
    choose("Status", "All");
    choose("Store visibility", "Hidden");
    expect(screen.queryByRole("link", { name: "Easy Sample" })).not.toBeInTheDocument();
    choose("Store visibility", "All");
    choose("Category", "Other");
    expect(screen.getByText("No product matches these filters")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(screen.getByRole("link", { name: "Easy Sample" })).toBeInTheDocument();
  });

  it("keeps the filters in the address, so they come back after opening a product", async () => {
    mockApi({ [`GET ${ADMIN}/products/console`]: [ok(CATALOG)] });
    const first = renderAs(MANAGE, <ProductManager />);
    await screen.findByRole("link", { name: "Easy Sample" });
    choose("Status", "Draft");
    expect(replace).toHaveBeenLastCalledWith("/admin/products?status=draft", { scroll: false });
    choose("Category", "Finance");
    expect(replace).toHaveBeenLastCalledWith("/admin/products?status=draft&category=Finance", { scroll: false });
    first.unmount();

    // Back from a product: the address brings them back.
    mockApi({ [`GET ${ADMIN}/products/console`]: [ok(CATALOG)] });
    renderAs(MANAGE, <ProductManager />);
    expect(await screen.findByRole("link", { name: "Draft Tool" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Easy Sample" })).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent("Draft");
    expect(screen.getByRole("combobox", { name: "Category" })).toHaveTextContent("Finance");
  });

  it("lists the applied filters as tags; removing one shows the products it hid", async () => {
    query = "q=easy&visibility=published";
    mockApi({ [`GET ${ADMIN}/products/console`]: [ok(CATALOG)] });
    renderAs(MANAGE, <ProductManager />);
    await screen.findByRole("link", { name: "Easy Sample" });
    expect(screen.queryByRole("link", { name: "Draft Tool" })).not.toBeInTheDocument();
    const tags = screen.getByRole("list", { name: "Active filters" });
    expect(within(tags).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Search: “easy”", "Store visibility: Published"]);
    fireEvent.click(within(tags).getByRole("button", { name: "Remove filter Search: “easy”" }));
    expect(replace).toHaveBeenLastCalledWith("/admin/products?visibility=published", { scroll: false });
    fireEvent.click(screen.getByRole("button", { name: "Remove filter Store visibility: Published" }));
    expect(await screen.findByRole("link", { name: "Draft Tool" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Active filters" })).not.toBeInTheDocument();
  });

  it("leaves out a filter value the list does not offer, and says so", async () => {
    query = "status=bogus&visibility=everywhere";
    mockApi({ [`GET ${ADMIN}/products/console`]: [ok(CATALOG)] });
    renderAs(MANAGE, <ProductManager />);
    await screen.findByRole("link", { name: "Easy Sample" });
    expect(screen.getByRole("link", { name: "Draft Tool" })).toBeInTheDocument();
    expect(screen.getByText(/were not recognised and were left out/)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Active filters" })).not.toBeInTheDocument();
  });

  it("offers Try again when the catalog could not be loaded", async () => {
    const calls = mockApi({ [`GET ${ADMIN}/products/console`]: [{ status: 500, body: { detail: "The catalog is unavailable." } }, ok(CATALOG)] });
    renderAs(MANAGE, <ProductManager />);
    expect(await screen.findByRole("alert")).toHaveTextContent("The catalog is unavailable.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Easy Sample" })).toBeInTheDocument();
    expect(calls.filter((c) => c.key === `GET ${ADMIN}/products/console`)).toHaveLength(2);
  });

  it("asks before unpublishing, and sends nothing on Cancel", async () => {
    const calls = mockApi({ [`GET ${ADMIN}/products/console`]: [ok(CATALOG)], [`POST ${ADMIN}/products/p1/unpublish`]: [ok({})] });
    renderAs(MANAGE, <ProductManager />);
    await screen.findByRole("link", { name: "Easy Sample" });
    fireEvent.click(within(rowMenu("Easy Sample")).getByRole("menuitem", { name: "Unpublish" }));
    const confirm = screen.getByRole("dialog", { name: "Unpublish Easy Sample?" });
    expect(within(confirm).getByText(/hidden from the store at once/)).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls.some((c) => c.key === `POST ${ADMIN}/products/p1/unpublish`)).toBe(false);
  });

  it("publishes, unpublishes and archives (after a confirmation) through the server, and previews a listing", async () => {
    const calls = mockApi({
      [`GET ${ADMIN}/products/console`]: [ok(CATALOG)],
      [`POST ${ADMIN}/products/p2/publish`]: [ok({})],
      [`POST ${ADMIN}/products/p1/unpublish`]: [ok({})],
      [`POST ${ADMIN}/products/p2/archive`]: [ok({})],
    });
    renderAs(MANAGE, <ProductManager />);
    await screen.findByRole("link", { name: "Draft Tool" });
    fireEvent.click(within(rowMenu("Draft Tool")).getByRole("menuitem", { name: "Publish" }));
    await waitFor(() => expect(calls.some((c) => c.key === `POST ${ADMIN}/products/p2/publish`)).toBe(true));
    fireEvent.click(within(rowMenu("Easy Sample")).getByRole("menuitem", { name: "Unpublish" }));
    const unpublish = screen.getByRole("dialog", { name: "Unpublish Easy Sample?" });
    expect(calls.some((c) => c.key === `POST ${ADMIN}/products/p1/unpublish`)).toBe(false);
    fireEvent.click(within(unpublish).getByRole("button", { name: "Unpublish" }));
    await waitFor(() => expect(calls.some((c) => c.key === `POST ${ADMIN}/products/p1/unpublish`)).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(within(rowMenu("Draft Tool")).getByRole("menuitem", { name: "Archive" }));
    const confirm = screen.getByRole("dialog", { name: "Archive Draft Tool?" });
    expect(calls.some((c) => c.key === `POST ${ADMIN}/products/p2/archive`)).toBe(false);
    fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(calls.some((c) => c.key === `POST ${ADMIN}/products/p2/archive`)).toBe(true));

    fireEvent.click(within(rowMenu("Easy Sample")).getByRole("menuitem", { name: "Preview listing" }));
    const dialog = screen.getByRole("dialog", { name: "Store listing preview" });
    expect(within(dialog).getAllByText("Easy Sample").length).toBeGreaterThan(0);
    expect(within(dialog).getByText("Sampling for teams.")).toBeInTheDocument();
    expect(within(dialog).getByText("14-day free trial")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /buy|checkout|subscribe/i })).not.toBeInTheDocument();
  }, 20_000);

  it("deletes any product after DELETE is typed, saying what is kept, and reloads the list", async () => {
    const calls = mockApi({
      [`GET ${ADMIN}/products/console`]: [ok(CATALOG), ok({ ...CATALOG, products: [DRAFT], reserved: ["easy_sample", "easy-sample"] })],
      [`DELETE ${ADMIN}/products/p1`]: [ok({ deleted: true, code: "easy_sample", retired: true })],
    });
    renderAs(MANAGE, <ProductManager />);
    await screen.findByRole("link", { name: "Easy Sample" });
    fireEvent.click(within(rowMenu("Easy Sample")).getByRole("menuitem", { name: "Delete" }));
    const confirm = screen.getByRole("dialog", { name: "Delete Easy Sample?" });
    // A live product: it stops selling, and its customers' records are kept.
    expect(within(confirm).getByText(/stops selling at once/)).toBeInTheDocument();
    expect(within(confirm).getByText(/Customers who already have it/)).toBeInTheDocument();
    const go = within(confirm).getByRole("button", { name: "Delete" });
    expect(go).toBeDisabled();
    fireEvent.change(within(confirm).getByLabelText(/to confirm/), { target: { value: "DELETE" } });
    fireEvent.click(go);
    await waitFor(() => expect(calls.some((c) => c.key === `DELETE ${ADMIN}/products/p1`)).toBe(true));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Easy Sample" })).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Draft Tool" })).toBeInTheDocument();
  });

  it("the list says Waiting for sign-in, not Published, for a product the Store cannot sell yet", async () => {
    const hrms = product({ id: "p3", code: "hrms", name: "HRMS", slug: "hrms", sign_in_ready: false });
    mockApi({ [`GET ${ADMIN}/products/console`]: [ok({ ...CATALOG, products: [product({ sign_in_ready: true }), hrms] })] });
    renderAs(MANAGE, <ProductManager />);
    const row = (await screen.findByRole("link", { name: "HRMS" })).closest("tr") as HTMLElement;
    expect(within(row).getByText("Waiting for sign-in")).toBeInTheDocument();
    const live = screen.getByRole("link", { name: "Easy Sample" }).closest("tr") as HTMLElement;
    expect(within(live).getByText("Published")).toBeInTheDocument();
  });

  it("a viewer sees the catalog but no way to add, edit, publish or archive", async () => {
    mockApi({ [`GET ${ADMIN}/products/console`]: [ok(CATALOG)] });
    renderAs(VIEW, <ProductManager />);
    await screen.findByRole("link", { name: "Easy Sample" });
    expect(screen.queryByRole("button", { name: "Add Product" })).not.toBeInTheDocument();
    const menu = rowMenu("Draft Tool");
    expect(within(menu).queryByRole("menuitem", { name: "Publish" })).not.toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Archive" })).not.toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Delete" })).not.toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Edit in Publisher" })).not.toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Manage" })).toHaveAttribute("href", "/admin/products/p2");
  });
});

describe("Product images", () => {
  it("reads an image's size from its bytes, as the server does", async () => {
    expect(await imageSize(pngFile(640, 400))).toEqual({ width: 640, height: 400 });
    expect(await imageSize(new File(["GIF89a"], "x.gif"))).toBeNull();
  });

  it("the screenshot list follows the Super Admin's limit, not a fixed 24 (2026-12-02)", () => {
    const shot = (n: number) => ({ key: `s${n}`, url: `/shot${n}.png`, caption: "" });
    const noop = () => undefined;
    const { rerender } = render(<ScreenshotsField shots={[shot(1)]} max={2} onAdd={noop} onMove={noop} onRemove={noop} onCaption={noop} />);
    expect(screen.getByText(/Up to 2; shown in this order/)).toBeInTheDocument();
    rerender(<ScreenshotsField shots={[shot(1), shot(2)]} max={2} onAdd={noop} onMove={noop} onRemove={noop} onCaption={noop} />);
    expect(screen.getByText("The maximum of 2 screenshots is reached.")).toBeInTheDocument();
  });
});

// --- the detail page ----------------------------------------------------------------------

function managed(p = product(), extra: Record<string, unknown> = {}) {
  return {
    product: {
      ...p,
      readiness: [
        { key: "name", label: "Product name", ok: true },
        { key: "logo", label: "Logo", ok: !!p.logo_media_id },
        { key: "launch_url", label: "Launch URL", ok: !!p.launch_url },
      ],
    },
    categories: ["Sales", "Finance"],
    can_see_integrations: true,
    can_see_activity: true,
    ...extra,
  };
}

describe("Product detail", () => {
  it("shows the header, the eight tabs and the publish checklist, and passes axe", async () => {
    mockApi({ [`GET ${ADMIN}/products/p2`]: [ok(managed(DRAFT))] });
    const { container } = renderAs(MANAGE, <ProductDetail productId="p2" />);
    expect(await screen.findByRole("heading", { level: 1, name: "Draft Tool" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Overview",
      "Store listing",
      "Integration",
      "Availability",
      "Updates",
      "Plans & pricing",
      "Price books",
      "Activity",
    ]);
    expect(screen.getByText("Logo").closest("li")).toHaveTextContent("missing");
    expect(screen.getByText("Plans/Pricing required before final Store sale activation.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    await expectNoViolations(container);
  });

  it("a published product whose sign-in is not connected says it is not on sale yet (2026-12-02)", async () => {
    const waiting = product({ sign_in_ready: false });
    mockApi({ [`GET ${ADMIN}/products/p1`]: [ok(managed(waiting))] });
    const { container } = renderAs(MANAGE, <ProductDetail productId="p1" />);
    await screen.findByRole("heading", { level: 1, name: "Easy Sample" });
    // The header badge and the Overview's Store visibility row.
    expect(screen.getAllByText("Waiting for sign-in")).toHaveLength(2);
    expect(screen.getByText("Published, but not on sale yet")).toBeInTheDocument();
    expect(screen.getByText(/Finish Sign-in setup on the Integration tab/)).toBeInTheDocument();
    await expectNoViolations(container);
  });

  it("Plans & Pricing shows each plan's prices and publishes a new price with discount and set-up fee", async () => {
    const board = {
      product: { id: "p1", code: "easy_sample", name: "Sample" },
      books: [{ id: "b1", code: "direct_inr", name: "Direct INR", currency: "INR", region: "", priority: 100 }],
      features: [],
      can_manage: { catalog: true, pricing: true },
      plans: [
        {
          id: "pl1",
          code: "sample_team",
          name: "Sample Team",
          caption: "",
          description: "",
          status: "available",
          is_public: true,
          sort_order: 1,
          billing_type: "paid",
          kind: "standard",
          recommended: true,
          version: { id: "v1", version: 1, published_at: "2026-10-01T00:00:00Z", included_seats: 3, max_seats: null, trial_days: 0, features: {} },
          draft_version: null,
          prices: [
            {
              price_id: "pr1",
              plan_version_id: "v1",
              price_book_id: "b1",
              price_book_code: "direct_inr",
              region: "",
              currency: "INR",
              interval: "monthly",
              model: "flat",
              amount_minor: 49900,
              discount_bp: 0,
              net_amount_minor: 49900,
              setup_fee_minor: null,
              tax_behaviour: "exclusive",
              valid_from: "2026-10-01T00:00:00Z",
              valid_to: null,
              state: "current",
            },
          ],
        },
      ],
    };
    const calls = mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok(managed())],
      [`GET ${ADMIN}/store/products/p1/plans`]: [ok(board), ok(board)],
      [`POST ${ADMIN}/catalog/prices`]: [ok({ id: "pr2" })],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    fireEvent.click(await screen.findByRole("tab", { name: "Plans & pricing" }));
    expect(await screen.findByRole("heading", { name: "Sample Team" })).toBeInTheDocument();
    expect(screen.getByText("Recommended")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit price" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit price: Sample Team" });
    const monthly = within(dialog).getAllByRole("group")[0];
    fireEvent.change(within(monthly).getByLabelText(/^Price/), { target: { value: "599" } });
    fireEvent.change(within(monthly).getByLabelText(/^Discount/), { target: { value: "10" } });
    fireEvent.change(within(monthly).getByLabelText(/^Set-up fee/), { target: { value: "1000" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save price" }));
    await waitFor(() => expect(calls.some((c) => c.key === `POST ${ADMIN}/catalog/prices`)).toBe(true));
    const sent = calls.find((c) => c.key === `POST ${ADMIN}/catalog/prices`);
    expect(sent?.body).toMatchObject({
      price_book_id: "b1",
      plan_version_id: "v1",
      interval: "monthly",
      amount_minor: 59900,
      discount_bp: 1000,
      setup_fee_minor: 100000,
      valid_from: null,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText(/^Price of Sample Team updated\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Price books" }));
    expect(screen.getByRole("link", { name: "Manage pricing" })).toHaveAttribute("href", "/admin/pricing?product=easy_sample");
  });

  it("availability saves only the flags that changed, and archive is confirmed", async () => {
    query = "tab=availability";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok(managed())],
      [`PATCH ${ADMIN}/catalog/products/p1`]: [ok({})],
      [`POST ${ADMIN}/products/p1/archive`]: [ok(managed())],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    const channels = await screen.findByRole("region", { name: "Where it may be offered" });
    expect(within(channels).getByText("White-label").nextElementSibling).toHaveTextContent("Allowed");
    expect(screen.queryByRole("group", { name: "White-label" })).not.toBeInTheDocument();
    fireEvent.click(within(channels).getByRole("button", { name: "Edit availability" }));
    const popup = screen.getByRole("dialog", { name: "Where it may be offered" });
    // Nothing changed yet: nothing to save.
    expect(within(popup).getByRole("button", { name: "Save availability" })).toBeDisabled();
    const group = within(popup).getByRole("group", { name: "White-label" });
    fireEvent.click(within(group).getByLabelText("Not allowed"));
    fireEvent.click(within(popup).getByRole("button", { name: "Save availability" }));
    await waitFor(() => expect(calls.find((c) => c.key === `PATCH ${ADMIN}/catalog/products/p1`)?.body).toEqual({ white_label_enabled: false }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Availability saved.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    await waitFor(() => expect(calls.some((c) => c.key === `POST ${ADMIN}/products/p1/archive`)).toBe(true));
  });

  it("a trial may be switched on before the product has a plan", async () => {
    query = "tab=availability";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p2`]: [ok(managed(DRAFT))],
      [`PUT ${ADMIN}/catalog/products/p2/trial`]: [ok({})],
    });
    renderAs(MANAGE, <ProductDetail productId="p2" />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit trial" }));
    const popup = screen.getByRole("dialog", { name: "Trial" });
    const group = within(popup).getByRole("group", { name: "Free trial" });
    fireEvent.click(within(group).getByLabelText("Enabled"));
    fireEvent.change(within(popup).getByLabelText("Trial duration (days)"), { target: { value: "0" } });
    expect(within(popup).getByText("Enter a trial length from 1 to 365 days.")).toBeInTheDocument();
    expect(within(popup).getByRole("button", { name: "Save trial configuration" })).toBeDisabled();
    fireEvent.change(within(popup).getByLabelText("Trial duration (days)"), { target: { value: "7" } });
    fireEvent.click(within(popup).getByRole("button", { name: "Save trial configuration" }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === `PUT ${ADMIN}/catalog/products/p2/trial`)?.body).toEqual({
        enabled: true,
        duration_days: 7,
        seat_limit: null,
        payment_method_required: false,
        eligible_plan_codes: [],
        // ADR-078: the default rule, unless changed - once per organization, anyone.
        repeat_policy: "never",
        repeat_after_days: null,
        eligibility: "all_organizations",
        one_trial_per_person: false,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Trial configuration for Draft Tool saved.")).toBeInTheDocument();
  });

  it("sets who may trial a product and how often (ADR-078)", async () => {
    query = "tab=availability";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p2`]: [ok(managed(DRAFT))],
      [`PUT ${ADMIN}/catalog/products/p2/trial`]: [ok({})],
      [`GET ${ADMIN}/catalog/products/p2/role-policy`]: [ok(ROLE_POLICY)],
    });
    renderAs(MANAGE, <ProductDetail productId="p2" />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit trial" }));
    const popup = screen.getByRole("dialog", { name: "Trial" });
    fireEvent.click(within(within(popup).getByRole("group", { name: "Repeat trials" })).getByLabelText("Again after a waiting period"));
    const days = within(popup).getByLabelText("Days after a trial ends before another may start");
    fireEvent.change(days, { target: { value: "0" } });
    expect(within(popup).getByText("Enter 1 to 730 days.")).toBeInTheDocument();
    expect(within(popup).getByRole("button", { name: "Save trial configuration" })).toBeDisabled();
    fireEvent.change(days, { target: { value: "60" } });
    fireEvent.click(within(within(popup).getByRole("group", { name: "Who can start a trial" })).getByLabelText("Only organizations that never bought it"));
    fireEvent.click(within(popup).getByLabelText(/One trial per person/));
    fireEvent.click(within(popup).getByRole("button", { name: "Save trial configuration" }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === `PUT ${ADMIN}/catalog/products/p2/trial`)?.body).toMatchObject({
        repeat_policy: "after_cooldown",
        repeat_after_days: 60,
        eligibility: "new_customers",
        one_trial_per_person: true,
      }),
    );
  });

  it("sets the default product roles, never a platform role (ADR-078)", async () => {
    query = "tab=availability";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p2`]: [ok(managed(DRAFT))],
      [`GET ${ADMIN}/catalog/products/p2/role-policy`]: [ok(ROLE_POLICY)],
      [`PUT ${ADMIN}/catalog/products/p2/role-policy`]: [ok({ ...ROLE_POLICY, custom: { member: "agent" } })],
    });
    renderAs(MANAGE, <ProductDetail productId="p2" />);
    const section = await screen.findByRole("region", { name: "Default product roles" });
    expect(await within(section).findByText("Owner")).toBeInTheDocument();
    expect(within(section).getAllByText(/platform default/).length).toBe(5);
    fireEvent.click(within(section).getByRole("button", { name: "Edit roles" }));
    const popup = screen.getByRole("dialog", { name: "Default product roles" });
    fireEvent.change(within(popup).getByLabelText("Owner"), { target: { value: "super_admin" } });
    expect(within(popup).getByText(/not a platform or staff role/)).toBeInTheDocument();
    expect(within(popup).getByRole("button", { name: "Save roles" })).toBeDisabled();
    fireEvent.change(within(popup).getByLabelText("Owner"), { target: { value: "admin" } });
    fireEvent.change(within(popup).getByLabelText("Member"), { target: { value: "agent" } });
    fireEvent.click(within(popup).getByRole("button", { name: "Save roles" }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === `PUT ${ADMIN}/catalog/products/p2/role-policy`)?.body).toEqual({
        policy: { owner: "admin", admin: "admin", billing_manager: "member", member: "agent", readonly: "viewer" },
      }),
    );
  });

  it("the store listing saves only what changed, and the slug is fixed once on sale", async () => {
    query = "tab=listing";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok(managed())],
      [`PATCH ${ADMIN}/catalog/products/p1`]: [ok({})],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    const listing = await screen.findByRole("region", { name: "Identity and store listing" });
    expect(within(listing).getByText("Sampling for teams.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Product slug/)).not.toBeInTheDocument();
    fireEvent.click(within(listing).getByRole("button", { name: "Edit listing" }));
    const popup = screen.getByRole("dialog", { name: "Identity and store listing" });
    expect(within(popup).getByLabelText(/^Product slug/)).toBeDisabled();
    expect(within(popup).getByRole("button", { name: "Save listing" })).toBeDisabled();
    fireEvent.change(within(popup).getByLabelText("Store title"), { target: { value: "Easy Sample Pro" } });
    fireEvent.click(within(popup).getByRole("button", { name: "Save listing" }));
    await waitFor(() => expect(calls.find((c) => c.key === `PATCH ${ADMIN}/catalog/products/p1`)?.body).toEqual({ store_title: "Easy Sample Pro" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Store listing saved.")).toBeInTheDocument();
  });

  it("the store listing takes a YouTube or Vimeo video, and refuses any other link", async () => {
    query = "tab=listing";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok(managed())],
      [`PATCH ${ADMIN}/catalog/products/p1`]: [ok({})],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit listing" }));
    const popup = screen.getByRole("dialog", { name: "Identity and store listing" });
    const field = within(popup).getByLabelText("Product video");
    fireEvent.change(field, { target: { value: "https://example.com/clip.mp4" } });
    expect(within(popup).getByText("Use a YouTube or Vimeo link.")).toBeInTheDocument();
    expect(within(popup).getByRole("button", { name: "Save listing" })).toBeDisabled();
    fireEvent.click(within(popup).getByRole("button", { name: "Save listing" }));
    expect(calls.find((c) => c.key === `PATCH ${ADMIN}/catalog/products/p1`)).toBeUndefined();

    fireEvent.change(field, { target: { value: " https://youtu.be/dQw4w9WgXcQ " } });
    fireEvent.click(within(popup).getByRole("button", { name: "Save listing" }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === `PATCH ${ADMIN}/catalog/products/p1`)?.body).toEqual({ video_url: "https://youtu.be/dQw4w9WgXcQ" }),
    );
  });

  it("merchandising sets the marketplace's product type, best for, integrations and Best Seller", async () => {
    query = "tab=listing";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok(managed())],
      [`PATCH ${ADMIN}/catalog/products/p1`]: [ok({})],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit merchandising" }));
    const form = screen.getByRole("dialog", { name: "Store merchandising" });
    fireEvent.change(within(form).getByLabelText("Product type"), { target: { value: "ai_tool" } });
    const bestFor = within(form).getByRole("group", { name: "Best for" });
    fireEvent.click(within(bestFor).getByLabelText("Agencies"));
    fireEvent.click(within(bestFor).getByLabelText("Startups"));
    fireEvent.change(within(form).getByLabelText("Integrations"), { target: { value: "WhatsApp, Gmail ," } });
    fireEvent.click(within(form).getByLabelText(/Best Seller/));
    fireEvent.click(within(form).getByRole("button", { name: "Save merchandising" }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === `PATCH ${ADMIN}/catalog/products/p1`)?.body).toEqual({
        product_type: "ai_tool",
        // In the fixed list's order, whatever order they were ticked in.
        best_for: ["startups", "agencies"],
        integrations: ["WhatsApp", "Gmail"],
        best_seller: true,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Store merchandising saved.")).toBeInTheDocument();
  });

  it("merchandising sets the Store card's accent colour and the Best for Teams view (Store redesign)", async () => {
    query = "tab=listing";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok(managed())],
      [`PATCH ${ADMIN}/catalog/products/p1`]: [ok({})],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    expect(await screen.findByText("Automatic (from the category)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit merchandising" }));
    const form = screen.getByRole("dialog", { name: "Store merchandising" });
    const accent = within(form).getByLabelText("Card accent colour");
    expect(within(accent).getAllByRole("option").map((o) => o.getAttribute("value"))).toEqual(["", "green", "blue", "purple", "orange", "sky", "pink", "teal"]);
    fireEvent.change(accent, { target: { value: "purple" } });
    fireEvent.click(within(form).getByLabelText(/Best for Teams/));
    fireEvent.click(within(form).getByRole("button", { name: "Save merchandising" }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === `PATCH ${ADMIN}/catalog/products/p1`)?.body).toEqual({ accent: "purple", best_for_teams: true }),
    );
  });

  it("merchandising refuses an integration name the server would refuse", async () => {
    query = "tab=listing";
    const calls = mockApi({ [`GET ${ADMIN}/products/p1`]: [ok(managed())] });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit merchandising" }));
    const form = screen.getByRole("dialog", { name: "Store merchandising" });
    fireEvent.change(within(form).getByLabelText("Integrations"), { target: { value: "x".repeat(33) } });
    expect(within(form).getByText("Each integration name is at most 32 characters.")).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Save merchandising" })).toBeDisabled();
    expect(calls.find((c) => c.key.startsWith("PATCH"))).toBeUndefined();
  });

  it("uploads a product video from the computer, and refuses one it cannot play", async () => {
    query = "tab=listing";
    mockApi({ [`GET ${ADMIN}/products/p2`]: [ok(managed(DRAFT)), ok(managed(DRAFT))] });
    renderAs(MANAGE, <ProductDetail productId="p2" />);
    const input = await screen.findByLabelText("Product video file");
    fireEvent.change(input, { target: { files: [new File(["x"], "clip.mov", { type: "video/quicktime" })] } });
    expect(await screen.findByText(/clip\.mov: Choose an MP4 or WebM video/)).toBeInTheDocument();
    const huge = new File(["x"], "huge.mp4", { type: "video/mp4" });
    Object.defineProperty(huge, "size", { value: 91 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [huge] } });
    expect(await screen.findByText(/the limit is 90 MB/)).toBeInTheDocument();
    expect(uploads).toEqual([]);

    fireEvent.change(input, { target: { files: [new File(["....ftypmp42"], "demo.mp4", { type: "video/mp4" })] } });
    await waitFor(() => expect(uploads.map((u) => [u.url, u.type])).toEqual([[`${ADMIN}/products/p2/media?kind=video`, "video/mp4"]]));
  });

  it("shows the stored video with its player and removes it", async () => {
    query = "tab=listing";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok({ ...managed(), product: { ...managed().product, video: { id: "v1", content_type: "video/mp4", size_bytes: 5 * 1024 * 1024, extension: "mp4" } } }), ok(managed())],
      [`DELETE ${ADMIN}/products/p1/media/v1`]: [ok({ deleted: true })],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    const player = await screen.findByLabelText("Current product video");
    expect(player.getAttribute("src")).toBe(`${ADMIN}/products/p1/media/v1`);
    expect(screen.getByText(/Current video \(5(\.0)? MB\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove video" }));
    await waitFor(() => expect(calls.some((c) => c.key === `DELETE ${ADMIN}/products/p1/media/v1`)).toBe(true));
  });

  it("uploads a new logo immediately, with progress, to this product only", async () => {
    query = "tab=listing";
    mockApi({ [`GET ${ADMIN}/products/p2`]: [ok(managed(DRAFT))] });
    renderAs(MANAGE, <ProductDetail productId="p2" />);
    fireEvent.change(await screen.findByLabelText("Product logo"), { target: { files: [pngFile(200, 200)] } });
    await waitFor(() => expect(uploads.map((u) => u.url)).toEqual([`${ADMIN}/products/p2/media?kind=logo`]));
  });

  it("the activity tab lists who did what", async () => {
    query = "tab=activity";
    mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok(managed())],
      [`GET ${ADMIN}/products/p1/activity`]: [
        ok({
          results: [
            { id: "a1", occurred_at: "2026-10-27T10:00:00Z", action: "commercial.product.published", label: "Published", summary: "listing: listed, status: available", actor: "admin@workeasy360.com" },
            { id: "a2", occurred_at: "2026-10-26T10:00:00Z", action: "commercial.product.created", label: "Created", summary: "", actor: "admin@workeasy360.com" },
          ],
          next_cursor: null,
          has_more: false,
        }),
      ],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    expect(await screen.findByText("Created")).toBeInTheDocument();
    expect(screen.getByText("Published", { selector: "span[class*=activityWhat]" })).toBeInTheDocument();
    expect(screen.getAllByText(/admin@workeasy360\.com/)).toHaveLength(2);
  });

  it("without the audit grant there is no Activity tab; a viewer cannot edit", async () => {
    mockApi({ [`GET ${ADMIN}/products/p1`]: [ok(managed(product(), { can_see_activity: false }))] });
    renderAs(VIEW, <ProductDetail productId="p1" />);
    await screen.findByRole("heading", { level: 1, name: "Easy Sample" });
    expect(screen.queryByRole("tab", { name: "Activity" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unpublish" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Store listing" }));
    expect(screen.getByText(/Editing the listing needs/)).toBeInTheDocument();
  });
  it("the application URL reads on the page and is edited in a popup that refuses a non-https address", async () => {
    query = "tab=integration";
    const calls = mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok(managed())],
      [`PATCH ${ADMIN}/catalog/products/p1`]: [ok({})],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    const summary = await screen.findByRole("region", { name: "Integration" });
    expect(within(summary).getByText("Application URL").nextElementSibling).toHaveTextContent("https://sample.workeasy360.com");
    fireEvent.click(within(summary).getByRole("button", { name: "Edit application URL" }));
    const popup = screen.getByRole("dialog", { name: "Application URL" });
    const field = within(popup).getByLabelText("Application URL");
    expect(field).toHaveValue("https://sample.workeasy360.com");
    fireEvent.change(field, { target: { value: "http://sample.example.com" } });
    expect(within(popup).getByText("The application URL must be an https:// address.")).toBeInTheDocument();
    expect(within(popup).getByRole("button", { name: "Save application URL" })).toBeDisabled();
    fireEvent.change(field, { target: { value: " https://app.example.com " } });
    fireEvent.click(within(popup).getByRole("button", { name: "Save application URL" }));
    await waitFor(() => expect(calls.find((c) => c.key === `PATCH ${ADMIN}/catalog/products/p1`)?.body).toEqual({ application_url: "https://app.example.com" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Application URL saved.")).toBeInTheDocument();
  });

  it("updates: a new update and a row's edit open the same fields in a popup", async () => {
    query = "tab=updates";
    const update = {
      id: "u1",
      kind: "release",
      slug: "spring-release",
      title: "Spring release",
      summary: "",
      body: "",
      banner_id: null,
      banner_url: null,
      landing_url: "",
      status: "published",
      page_path: "/products/easy-sample/updates/spring-release",
      published_at: "2026-10-20T10:00:00Z",
      archived_at: null,
    };
    const calls = mockApi({
      [`GET ${ADMIN}/products/p1`]: [ok(managed())],
      [`GET ${ADMIN}/products/p1/updates`]: [ok({ updates: [update], approved_hosts: ["www.workeasy360.com"], images: [] })],
      [`POST ${ADMIN}/products/p1/updates`]: [{ status: 201, body: { id: "u2" } }],
      [`PATCH ${ADMIN}/products/p1/updates/u1`]: [ok({ id: "u1" })],
    });
    renderAs(MANAGE, <ProductDetail productId="p1" />);
    expect(await screen.findByRole("rowheader", { name: "Spring release" })).toBeInTheDocument();
    // No form sits open on the page.
    expect(screen.queryByLabelText("Title")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New update" }));
    let popup = screen.getByRole("dialog", { name: "New update" });
    expect(within(popup).getByRole("button", { name: "Create draft" })).toBeDisabled();
    fireEvent.change(within(popup).getByLabelText("Title"), { target: { value: "Faster reports" } });
    expect(within(popup).getByLabelText("Page address")).toHaveValue("faster-reports");
    fireEvent.click(within(popup).getByRole("button", { name: "Create draft" }));
    await waitFor(() => expect(calls.find((c) => c.key === `POST ${ADMIN}/products/p1/updates`)?.body).toMatchObject({ kind: "release", title: "Faster reports", slug: "faster-reports", banner_id: null }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Draft update created.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit Spring release" }));
    popup = screen.getByRole("dialog", { name: "Edit Spring release" });
    // A published update's address is fixed, and never sent again.
    expect(within(popup).getByLabelText("Page address")).toBeDisabled();
    fireEvent.change(within(popup).getByLabelText("Summary"), { target: { value: "What is new." } });
    fireEvent.click(within(popup).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((c) => c.key === `PATCH ${ADMIN}/products/p1/updates/u1`)).toBe(true));
    const sent = calls.find((c) => c.key === `PATCH ${ADMIN}/products/p1/updates/u1`)?.body as Record<string, unknown>;
    expect(sent).toMatchObject({ title: "Spring release", summary: "What is new." });
    expect(sent.slug).toBeUndefined();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Update saved.")).toBeInTheDocument();
  });
});
