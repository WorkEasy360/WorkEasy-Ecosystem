import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { AppCard } from "./AppCard";
import { mockApi } from "@/features/controlplane/testSupport";
import type { AppDirectoryEntry } from "@/lib/api/types";

function app(overrides: Partial<AppDirectoryEntry>): AppDirectoryEntry {
  return {
    product_code: "crm",
    display_name: "CRM",
    description: "Manage your customers.",
    licensing_mode: "per_seat",
    state: "active",
    can_launch: true,
    entitlement_status: null,
    slug: "crm",
    tagline: "",
    category: "",
    icon: "",
    sso: "connected",
    health: { status: "unknown", checked_at: null },
    trial: null,
    plan: null,
    seats: null,
    renews_at: null,
    cancel_at: null,
    sign_in: null,
    ...overrides,
  };
}

describe("AppCard", () => {
  it("renders an Open action for an active app", () => {
    render(<AppCard orgSlug="acme" app={app({ state: "active", can_launch: true })} />);
    expect(screen.getByRole("button", { name: "Sign in to CRM" })).toBeInTheDocument();
  });

  it("never renders an Open action for a no_seat app (Task 8/16: state drives the UI, not a guess)", () => {
    render(<AppCard orgSlug="acme" app={app({ state: "no_seat", can_launch: false })} />);
    expect(screen.queryByRole("button", { name: "Sign in to CRM" })).not.toBeInTheDocument();
    expect(screen.getByText("No seat")).toBeInTheDocument();
    expect(screen.getByText("Ask an admin")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Assign a seat/ })).not.toBeInTheDocument();
  });

  it("points someone who assigns seats at Product access instead of telling them to ask an admin (Phase 12)", () => {
    render(
      <AppCard
        orgSlug="acme"
        app={app({ state: "no_seat", can_launch: false })}
        seatsHref="/o/acme/settings/products"
      />,
    );
    expect(screen.queryByRole("button", { name: "Sign in to CRM" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Assign a seat: / })).toHaveAttribute("href", "/o/acme/settings/products");
    expect(screen.queryByText("Ask an admin")).not.toBeInTheDocument();
    expect(screen.queryByText(/Ask an administrator/)).not.toBeInTheDocument();
  });

  it("renders a Coming soon badge with no action for an unavailable product", () => {
    render(
      <AppCard orgSlug="acme" app={app({ state: "product_unavailable", can_launch: false })} />,
    );
    expect(screen.getByText("Coming soon")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("never puts a destination into the static markup - Open carries no href or action naming a URL (Task 6/55)", () => {
    render(<AppCard orgSlug="acme" app={app({ state: "active" })} />);
    expect(document.querySelector("form")).not.toBeInTheDocument();
    expect(document.querySelector("[href]")).toBeNull();
  });

  it("opens exactly the destination the server answers with, as a real navigation", async () => {
    const calls = mockApi({
      "POST /api/v1/orgs/acme/apps/crm/launch": [
        { status: 200, body: { redirect_url: "https://crm.example.com/launch?organization=org-1", state: "active" } },
      ],
    });
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });

    render(<AppCard orgSlug="acme" app={app({ state: "active" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in to CRM" }));

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://crm.example.com/launch?organization=org-1"),
    );
    // Marked replayable, so the edge can retry it across a worker recycle
    // (2026-10 audit); a launch writes nothing.
    expect(calls[0].headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("shows the denial in words, never the raw code, and does not navigate", async () => {
    mockApi({
      "POST /api/v1/orgs/acme/apps/crm/launch": [
        { status: 409, body: { code: "launch_denied", state: "no_seat", product_code: "crm" } },
      ],
    });
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });

    render(<AppCard orgSlug="acme" app={app({ state: "active" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in to CRM" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You don't have a seat for that product yet. Ask an administrator to assign you one.",
    );
    expect(screen.queryByText("no_seat")).not.toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it("says a read-only (suspended) organization is why, instead of a generic failure (Phase 12)", async () => {
    mockApi({
      "POST /api/v1/orgs/acme/apps/crm/launch": [{ status: 402, body: { code: "organization_not_writable" } }],
    });
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });

    render(<AppCard orgSlug="acme" app={app({ state: "active" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in to CRM" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/organization is read-only/);
    expect(screen.queryByText("organization_not_writable")).not.toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it("keeps the generic sentence for a code it does not know", async () => {
    mockApi({
      "POST /api/v1/orgs/acme/apps/crm/launch": [{ status: 500, body: { code: "internal_error" } }],
    });
    render(<AppCard orgSlug="acme" app={app({ state: "active" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in to CRM" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That app couldn't be opened right now.");
  });
});

describe("AppCard - Phase 11 facts and status", () => {
  it("shows the product's icon, category, plan, seats and renewal date, all from the server", () => {
    render(
      <AppCard
        orgSlug="acme"
        app={app({
          category: "Sales / CRM",
          icon: "customers",
          entitlement_status: "active",
          plan: { code: "crm_pro", name: "CRM Pro" },
          seats: { total: 10, used: 8 },
          renews_at: "2026-11-01T00:00:00Z",
        })}
      />,
    );
    expect(screen.getByText("Sales / CRM")).toBeInTheDocument();
    expect(screen.getByText("Active", { selector: "li" })).toBeInTheDocument();
    expect(screen.getByText("CRM Pro")).toBeInTheDocument();
    expect(screen.getByText("8 of 10")).toBeInTheDocument();
    expect(screen.getByText(/1 Nov 2026/)).toBeInTheDocument();
    // An unknown icon key never falls through to a monogram silently mismatched.
    expect(document.querySelector("svg")).toBeInTheDocument();
  });

  it("draws the Store's icon for a product with no icon key - never a blank tile, a monogram or an image", () => {
    // HRMS, Booking and Learn have no icon key (the owner's review, 2026-12-03).
    render(<AppCard orgSlug="acme" app={app({ display_name: "WorkEasy HRMS", category: "HR & People", icon: "" })} />);
    const tile = document.querySelector("[data-glyph]");
    expect(tile).toHaveAttribute("data-glyph", "users");
    expect(tile?.querySelector("svg")).not.toBeNull();
    expect(tile).toHaveTextContent("");
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows trial days remaining, and no renewal date for a trial", () => {
    render(
      <AppCard
        orgSlug="acme"
        app={app({
          entitlement_status: "trial",
          trial: { id: "t1", ends_at: "2026-10-05T00:00:00Z", days_left: 6 },
        })}
      />,
    );
    expect(screen.getByText("Trial", { selector: "li" })).toBeInTheDocument();
    expect(screen.getByText("6 days left")).toBeInTheDocument();
    expect(screen.queryByText("Renews")).not.toBeInTheDocument();
  });

  it("says 1 day left, not 1 days left", () => {
    render(<AppCard orgSlug="acme" app={app({ trial: { id: "t1", ends_at: "x", days_left: 1 } })} />);
    expect(screen.getByText("1 day left")).toBeInTheDocument();
  });

  it("a suspended subscription still opens - read-only, not blocked (the platform's own policy)", () => {
    render(<AppCard orgSlug="acme" app={app({ entitlement_status: "suspended", state: "active" })} />);
    expect(screen.getByText("Suspended", { selector: "li" })).toBeInTheDocument();
    expect(screen.getByText(/Read-only until payment resumes/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in to CRM" })).toBeEnabled();
  });

  it("a cancelled subscription still shows Active, with an ending note - it has not lost access yet", () => {
    render(<AppCard orgSlug="acme" app={app({ entitlement_status: "cancelled", cancel_at: "2026-12-01T00:00:00Z" })} />);
    expect(screen.getByText("Active", { selector: "li" })).toBeInTheDocument();
    expect(screen.getByText(/Ending/)).toBeInTheDocument();
    expect(screen.queryByText("Renews")).not.toBeInTheDocument();
  });

  it("shows no plan, seats or renewal to a member who may not see subscriptions - the server never sent them", () => {
    // The server omits these fields for such a caller (launcher_views._card_extras);
    // the frontend renders exactly what it was given, never a guess.
    render(<AppCard orgSlug="acme" app={app({ entitlement_status: "active" })} />);
    expect(screen.queryByText("Plan")).not.toBeInTheDocument();
    expect(screen.queryByText("Seats")).not.toBeInTheDocument();
    expect(screen.queryByText("Renews")).not.toBeInTheDocument();
  });

  it("never renders an unknown icon key as a URL or markup", () => {
    render(<AppCard orgSlug="acme" app={app({ display_name: "Zeta", icon: "javascript:alert(1)" })} />);
    // The key matches nothing, so the tile is the plain box - drawn by this app.
    expect(document.querySelector("[data-glyph]")).toHaveAttribute("data-glyph", "box");
    expect(document.body.innerHTML).not.toContain("javascript:");
  });

  it("says a Markdown description as plain text - its first paragraph, no marks (the HRMS card, 2026-12-03)", () => {
    render(
      <AppCard
        orgSlug="acme"
        app={app({
          display_name: "WorkEasy HRMS",
          description: [
            "## Smart HR for growing teams",
            "",
            "Run **payroll**, attendance and [leave](https://example.com) in one place.",
            "",
            "**Key Features**",
            "- Payroll",
            "- Attendance",
          ].join("\n"),
        })}
      />,
    );
    expect(screen.getByText("Run payroll, attendance and leave in one place.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/##|\*\*|Key Features|https:/);
  });
});

describe("AppCard - actions (2026-12-03: one main, one secondary, the rest behind ⋯)", () => {
  const signIn = {
    sso: "enabled" as const,
    mode: "sso_optional" as const,
    product_login_available: true,
    override: "inherit" as const,
    preference: "auto_sso" as const,
    effective: "auto_sso" as const,
    constraint: "" as const,
  };

  it("shows Open, Manage and a ⋯ menu holding View details and Sign-in preference", () => {
    const onDetails = vi.fn();
    render(
      <AppCard
        orgSlug="acme"
        app={app({ entitlement_status: "active", sign_in: signIn })}
        manageHref="/o/acme/settings/billing"
        onDetails={onDetails}
      />,
    );
    expect(screen.getByRole("button", { name: "Sign in to CRM" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manage subscription: CRM" })).toHaveAttribute("href", "/o/acme/settings/billing");
    // Nothing else is on the card until the menu opens.
    expect(screen.queryByRole("button", { name: /View details/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Sign-in preference/ })).not.toBeInTheDocument();

    const more = screen.getByRole("button", { name: "More actions for CRM" });
    expect(more).toHaveAttribute("aria-haspopup", "menu");
    expect(more).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu", { name: "More actions for CRM" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["View details", "Sign-in preference"]);
    expect(within(menu).getByRole("menuitem", { name: "Sign-in preference" })).toHaveAttribute(
      "href",
      "/o/acme/settings/sign-in-preferences",
    );
    // Opened on its first item; arrow keys move.
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(items[1]).toHaveFocus();

    // Escape closes it and gives focus back to the ⋯ button.
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(more).toHaveFocus();

    // View details does what the button did.
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: "View details" }));
    expect(onDetails).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("closes the ⋯ menu on a click outside it", () => {
    render(<AppCard orgSlug="acme" app={app({ sign_in: signIn })} onDetails={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "More actions for CRM" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("offers View details in the menu on a card it cannot open, beside its own main action", () => {
    render(<AppCard orgSlug="acme" app={app({ state: "no_entitlement", can_launch: false })} onDetails={vi.fn()} />);
    expect(screen.getByRole("link", { name: "Explore products" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More actions for CRM" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["View details"]);
  });
});
