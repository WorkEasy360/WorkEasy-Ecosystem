import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { SignInConnection, SignInSetup } from "@/lib/api/controlPlane";
import { SignInSetupCard } from "./SignInSetupCard";
import { AdminContextForTest, expectNoViolations, mockApi, ok } from "../testSupport";

/**
 * Super Admin -> Products -> a product -> Integration -> WorkEasy360 Sign-in
 * (ADR-074, redesigned 2026-12-03): one connection status the server computed -
 * never one this page decides - the facts the product is configured with, the
 * first problem's exact reason and how to resolve it, every check, and
 * Connect / Run verification / Retry (one server check) for managers only.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams("tab=integration"),
  usePathname: () => "/admin/products/id-future",
}));

const BASE = "/api/v1/admin/products/future_product/integration/sign-in-setup";
const MANAGE = ["platform.staff_integration.manage"];

const DOMAIN_PROBLEM = {
  key: "domain",
  label: "Domain ownership",
  status: "pending",
  detail: 'Publish TXT _w360-product-verify.future.example.com = "w360-product-verify=abc", then Check now.',
  fix: "Publish the DNS TXT record shown, wait for it to be visible, then choose Run verification.",
};

function connection(overrides: Partial<SignInConnection> = {}): SignInConnection {
  return {
    status: "verification_in_progress",
    label: "Verification in Progress",
    connected: false,
    suspended: false,
    local_only: false,
    problems: [DOMAIN_PROBLEM],
    ...overrides,
  };
}

function setup(overrides: Partial<SignInSetup> = {}): SignInSetup {
  return {
    product_code: "future_product",
    automatic: true,
    state: "verification_required",
    state_label: "Verification Required",
    checks: [
      { key: "application_url", label: "Application URL", status: "passed", detail: "https://future.example.com" },
      { key: "proof", label: "Key possession proof", status: "passed", detail: "The application holds the key it publishes." },
      { key: "domain", label: "Domain ownership", status: "pending", detail: DOMAIN_PROBLEM.detail },
    ],
    application_url: "https://future.example.com",
    document_url: "https://future.example.com/.well-known/workeasy360-sso",
    client_id: "cid-future",
    integration_status: "draft",
    connector: { name: "workeasy360-sso", version: "0.4.0" },
    attempts: 1,
    last_checked_at: "2026-11-19T10:00:00Z",
    next_check_at: "2026-11-19T10:10:00Z",
    activated_at: null,
    connection: connection(),
    product_url: "https://future.example.com",
    auth_server: "https://auth.workeasy360.com",
    callback_urls: [{ url: "https://future.example.com/auth/workeasy360/callback/", placeholder: false }],
    connector_status: "detected",
    last_verified_at: "2026-11-19T10:00:00Z",
    ...overrides,
  };
}

const CONNECTED = setup({
  state: "active",
  state_label: "Active",
  integration_status: "active",
  checks: [],
  connection: connection({ status: "connected", label: "Connected", connected: true, problems: [] }),
});

function renderCard(permissions: string[], manage: boolean, onReconfigure?: () => void) {
  return render(
    <AdminContextForTest permissions={permissions}>
      <SignInSetupCard code="future_product" manage={manage} onReconfigure={onReconfigure} />
    </AdminContextForTest>,
  );
}

describe("WorkEasy360 Sign-in card", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("shows the server's status, every fact the product is configured with and each check", async () => {
    mockApi({ [`GET ${BASE}`]: [ok(setup())] });
    const { container } = renderCard(MANAGE, true);
    expect((await screen.findAllByText("Verification in Progress")).length).toBeGreaterThan(0);
    expect(screen.getByText("cid-future")).toBeInTheDocument();
    expect(screen.getByText("future_product")).toBeInTheDocument();
    expect(screen.getAllByText("https://future.example.com").length).toBeGreaterThan(0);
    expect(screen.getByText("https://future.example.com/auth/workeasy360/callback/")).toBeInTheDocument();
    expect(screen.getByText(/https:\/\/auth\.workeasy360\.com/)).toBeInTheDocument();
    expect(screen.getByText("Detected")).toBeInTheDocument();
    expect(screen.getByText("(workeasy360-sso 0.4.0)")).toBeInTheDocument();
    expect(screen.getByText("https://future.example.com/.well-known/workeasy360-sso")).toBeInTheDocument();
    const checks = within(screen.getByRole("list", { name: "Sign-in setup checks" })).getAllByRole("listitem");
    expect(checks).toHaveLength(3);
    expect(checks[2]).toHaveTextContent("Domain ownership");
    expect(checks[2]).toHaveTextContent("Waiting");
    await expectNoViolations(container);
  });

  it("states the first problem's exact reason and how to resolve it", async () => {
    mockApi({ [`GET ${BASE}`]: [ok(setup())] });
    renderCard(MANAGE, true);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Domain ownership");
    expect(alert).toHaveTextContent("TXT _w360-product-verify.future.example.com");
    expect(alert).toHaveTextContent("To resolve: Publish the DNS TXT record shown");
  });

  it.each([
    ["not_connected", "Not Connected", "Connect WorkEasy360 Sign-in"],
    ["configuration_required", "Configuration Required", "Run verification"],
    ["verification_in_progress", "Verification in Progress", "Run verification"],
    ["verification_failed", "Verification Failed", "Retry connection"],
    ["connected", "Connected", "Run verification"],
  ] as const)("labels %s as the server named it and offers %s", async (status, label, action) => {
    mockApi({
      [`GET ${BASE}`]: [ok(setup({ connection: connection({ status, label, connected: status === "connected" }) }))],
    });
    renderCard(MANAGE, true);
    expect((await screen.findAllByText(label)).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: `${action}: run every sign-in check now` })).toBeInTheDocument();
  });

  it("runs every check on the server, then shows its new answer", async () => {
    const calls = mockApi({
      [`GET ${BASE}`]: [ok(setup()), ok(CONNECTED)],
      [`POST ${BASE}/check`]: [ok(CONNECTED)],
    });
    renderCard(MANAGE, true);
    fireEvent.click(await screen.findByRole("button", { name: "Run verification: run every sign-in check now" }));
    expect((await screen.findAllByText("Connected")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(calls.filter((c) => c.key === `POST ${BASE}/check`)).toHaveLength(1);
  });

  it("offers the actions to managers only, but lets anyone read the errors", async () => {
    mockApi({ [`GET ${BASE}`]: [ok(setup())] });
    renderCard(["platform.staff_integration.view"], false, vi.fn());
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: /run every sign-in check/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reconfigure integration" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View integration errors (1)" }));
    const errors = screen.getByRole("list", { name: "Integration errors" });
    expect(errors).toHaveTextContent("To resolve: Publish the DNS TXT record shown");
  });

  it("opens the failed verification's errors at once and reconfigures on request", async () => {
    const reconfigure = vi.fn();
    mockApi({
      [`GET ${BASE}`]: [
        ok(
          setup({
            state: "failed",
            connection: connection({
              status: "verification_failed",
              label: "Verification Failed",
              problems: [{ key: "proof", label: "Key possession proof", status: "failed", detail: "The proof does not verify.", fix: "Check WORKEASY360_KEY_ID." }],
            }),
          }),
        ),
      ],
    });
    renderCard(MANAGE, true, reconfigure);
    expect(await screen.findByRole("list", { name: "Integration errors" })).toHaveTextContent("Check WORKEASY360_KEY_ID.");
    fireEvent.click(screen.getByRole("button", { name: "Reconfigure integration" }));
    expect(reconfigure).toHaveBeenCalledOnce();
  });

  it("works with a server older than the connection status", async () => {
    const older = setup({ state: "failed" });
    delete older.connection;
    mockApi({ [`GET ${BASE}`]: [ok(older)] });
    renderCard(MANAGE, true);
    expect((await screen.findAllByText("Verification Failed")).length).toBeGreaterThan(0);
  });

  it("says a product set up by hand is never switched off by the checks", async () => {
    mockApi({
      [`GET ${BASE}`]: [ok(setup({ automatic: false, state: null, state_label: "Set up by hand", checks: [], connection: undefined }))],
    });
    renderCard(MANAGE, true);
    expect(await screen.findByText(/set up by hand/)).toHaveTextContent("never switched off");
  });

  it("shows a refused check as an alert and keeps the last answer", async () => {
    mockApi({
      [`GET ${BASE}`]: [ok(CONNECTED)],
      [`POST ${BASE}/check`]: [{ status: 429, body: { detail: "Too many checks. Wait a minute." } }],
    });
    renderCard(MANAGE, true);
    fireEvent.click(await screen.findByRole("button", { name: "Run verification: run every sign-in check now" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.getAllByText("Connected").length).toBeGreaterThan(0);
  });
});
