import { issueAccountsPass, issueHandoff } from "@/lib/api/auth";
import { isState } from "@/lib/portals";

/**
 * ADR-071: where a sign-in on WorkEasy360 Accounts goes next.
 *
 * - The customer portal sent the person here to sign in (`mode=user` with its
 *   binding value `state`): hand the sign-in to it - a one-time code in the
 *   URL fragment of its `/auth/continue` (ADR-043), redeemed there for its own
 *   host-only session. The page it opens is decided by the server from `next`.
 * - ADR-073: the Store did (`mode=store` with the Store's binding value): the
 *   same hand-off, to the Store's own `/auth/continue` - so the Store and every
 *   product opened afterwards share this one sign-in.
 * - Otherwise this was a sign-in to Accounts itself: its own account page, or
 *   the Accounts page `next` names.
 */
export function accountsPage(raw: string | null | undefined): string {
  // Only Accounts' own account pages: a plain path, never a URL, a query or
  // anything that could leave this host.
  return raw && /^\/account(\/[a-z0-9-]+)*\/?$/.test(raw) ? raw : "/account";
}

export function handsOffToApp(params: URLSearchParams): boolean {
  const mode = params.get("mode");
  return isState(params.get("state")) && (mode === null || mode === "user");
}

/** ADR-073: the Store asked for this sign-in, with its binding value. */
export function handsOffToStore(params: URLSearchParams): boolean {
  return isState(params.get("state")) && params.get("mode") === "store";
}

export async function continueFromAccounts(params: URLSearchParams, go: (url: string) => void = (u) => window.location.replace(u)): Promise<void> {
  const mode = handsOffToApp(params) ? "user" : handsOffToStore(params) ? "store" : null;
  if (mode) {
    try {
      const { redirect_url } = await issueHandoff(mode, params.get("next"), params.get("state") as string);
      go(redirect_url);
      return;
    } catch {
      // The binding value was refused (expired, malformed): the account page;
      // the portal starts a fresh sign-in the next time it is opened.
    }
  }
  go(accountsPage(params.get("next")));
}

/**
 * The customer portal signs in on its own host (owner, 30 Nov 2026), and while
 * WorkEasy360 Accounts hosts identity it hands that sign-in on to Accounts at
 * once, so the products opened next - which sign in there - need no second
 * password: a single-use pass, posted to Accounts in a form body (a top-level
 * navigation, never a URL), and Accounts sends the browser straight back to
 * `destination` here. The address bar never stays on Accounts.
 *
 * Without a pass (Accounts does not host identity, or it was refused) the
 * person simply goes on to `destination`, signed in here.
 */
export async function signInToAccountsToo(
  authOrigin: string,
  destination: string,
  go: (url: string) => void = (u) => window.location.assign(u),
  submit: (action: string, code: string) => void = postPass,
): Promise<void> {
  try {
    const pass = await issueAccountsPass(destination);
    // Only ever to WorkEasy360 Accounts' own address, whatever an answer says.
    if (new URL(pass.action).origin !== new URL(authOrigin).origin) throw new Error("unexpected pass target");
    submit(pass.action, pass.code);
  } catch {
    go(destination);
  }
}

function postPass(action: string, code: string): void {
  const form = document.createElement("form");
  form.method = "post";
  form.action = action;
  form.style.display = "none";
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "code";
  input.value = code;
  form.appendChild(input);
  document.body.appendChild(form);
  form.submit();
}
