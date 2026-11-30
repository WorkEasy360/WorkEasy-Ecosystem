import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { LoginScreen } from "@/features/auth/LoginScreen";
import { signInToAccountsToo } from "@/features/auth/accountsSignIn";
import { PortalsProvider } from "@/lib/portalContext";
import type { PortalOrigins } from "@/lib/portals";

/**
 * The owner, 30 Nov 2026: https://app.workeasy360.com/ shows the "Account Login"
 * page on its own address - no redirect to WorkEasy360 Accounts. Products sign in
 * on Accounts, so right after the password the page hands the same sign-in on to
 * Accounts with a single-use pass (posted in a form body), and Accounts sends the
 * browser straight back. Accounts off: the customer portal's own sign-in, as before.
 */

let query = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(query),
  usePathname: () => "/",
}));

const OFF: PortalOrigins = {
  admin: "https://admin.workeasy360.com",
  partner: "https://partner.workeasy360.com",
  app: "https://app.workeasy360.com",
  auth: "https://accounts.workeasy360.com",
  store: "",
};
const ON: PortalOrigins = { ...OFF, accountsIdentity: true };
const ACTION = "https://accounts.workeasy360.com/api/v1/auth/accounts-pass/enter";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let calls: { url: string; body: unknown }[] = [];
let passAnswer: () => Response = () => json({ action: ACTION, code: "c".repeat(43) });

function mockServer() {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, body });
    if (url.startsWith("/api/v1/auth/session")) return json({ authenticated: false });
    if (url.startsWith("/api/v1/auth/login")) return json({ user_id: "u1", email: "ravi@example.com", name: "Ravi" });
    if (url.startsWith("/api/v1/auth/accounts-pass")) return passAnswer();
    return json({ brand: null }, 404);
  }) as unknown as typeof fetch;
}

let submitted: HTMLFormElement[] = [];

beforeEach(() => {
  query = "";
  passAnswer = () => json({ action: ACTION, code: "c".repeat(43) });
  submitted = [];
  vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) {
    submitted.push(this);
  });
  mockServer();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function renderOn(origins: PortalOrigins) {
  return render(
    <PortalsProvider origins={origins}>
      <LoginScreen portal="app" />
    </PortalsProvider>,
  );
}

async function signIn() {
  fireEvent.change(await screen.findByLabelText("Email Address"), { target: { value: "ravi@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse battery staple 42" } });
  fireEvent.click(screen.getByRole("button", { name: "Log In to WorkEasy360" }));
}

describe("the customer portal's sign-in, on its own address", () => {
  it("is the Account Login page, naming the customer portal's address", async () => {
    renderOn(ON);
    expect(await screen.findByRole("heading", { level: 1, name: "Account Login" })).toBeInTheDocument();
    expect(screen.getByText("app.workeasy360.com")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create WorkEasy360 Account" })).toBeInTheDocument();
  });

  it("signs in here, then posts a single-use pass to Accounts in a form body", async () => {
    renderOn(ON);
    await signIn();
    await waitFor(() => expect(submitted).toHaveLength(1));
    const form = submitted[0];
    expect(form.method).toBe("post");
    expect(form.action).toBe(ACTION);
    expect((form.querySelector("input[name=code]") as HTMLInputElement).value).toBe("c".repeat(43));
    // Signed in on this host first, then the pass - which comes back to the dashboard.
    const login = calls.findIndex((c) => c.url.startsWith("/api/v1/auth/login"));
    const pass = calls.findIndex((c) => c.url.startsWith("/api/v1/auth/accounts-pass"));
    expect(login).toBeGreaterThanOrEqual(0);
    expect(pass).toBeGreaterThan(login);
    expect(calls[pass].body).toEqual({ next: "/dashboard?mode=user" });
  });

  it("comes back to the page that asked for the sign-in", async () => {
    query = "next=%2Fo%2Facme%2Fbilling";
    renderOn(ON);
    await signIn();
    await waitFor(() => expect(submitted).toHaveLength(1));
    const pass = calls.find((c) => c.url.startsWith("/api/v1/auth/accounts-pass"));
    expect(pass?.body).toEqual({ next: "/o/acme/billing" });
  });

  it("is the customer portal's own sign-in while Accounts does not host identity", async () => {
    renderOn(OFF);
    await waitFor(() => expect(screen.queryByRole("heading", { level: 1, name: "Account Login" })).not.toBeInTheDocument());
    expect(calls.some((c) => c.url.startsWith("/api/v1/auth/accounts-pass"))).toBe(false);
  });
});

describe("handing the sign-in on to Accounts", () => {
  it("posts only to Accounts' own address, whatever an answer says", async () => {
    passAnswer = () => json({ action: "https://evil.example/enter", code: "c".repeat(43) });
    const go = vi.fn();
    const submit = vi.fn();
    await signInToAccountsToo(ON.auth, "/dashboard", go, submit);
    expect(submit).not.toHaveBeenCalled();
    expect(go).toHaveBeenCalledWith("/dashboard");
  });

  it("without a pass, simply goes on, signed in here", async () => {
    passAnswer = () => json({ code: "not_found" }, 404);
    const go = vi.fn();
    const submit = vi.fn();
    await signInToAccountsToo(ON.auth, "/o/acme/apps", go, submit);
    expect(submit).not.toHaveBeenCalled();
    expect(go).toHaveBeenCalledWith("/o/acme/apps");
  });

  it("with a pass, posts it and goes nowhere else", async () => {
    const go = vi.fn();
    const submit = vi.fn();
    await signInToAccountsToo(ON.auth, "/dashboard", go, submit);
    expect(submit).toHaveBeenCalledWith(ACTION, "c".repeat(43));
    expect(go).not.toHaveBeenCalled();
  });
});
