import { apiFetch } from "./client";
import type { AppDirectoryEntry, SeatBulkResult, SeatFilter, SeatOverview } from "./types";

export function getAppDirectory(orgSlug: string): Promise<{ apps: AppDirectoryEntry[] }> {
  return apiFetch(`/api/v1/orgs/${orgSlug}/apps`);
}

export const LAUNCH_PATH = (orgSlug: string, productCode: string): string =>
  `/api/v1/orgs/${orgSlug}/apps/${productCode}/launch`;

export interface LaunchResult {
  redirect_url: string;
  state: string;
}

/**
 * Requests a launch. The backend re-checks access and, on success, answers
 * with the **one, server-computed destination** to send the browser to next
 * - never a value this app chose or a client-supplied URL (Task 55: launch
 * URLs are admin-configured; the browser never submits one).
 *
 * Not a real `<form>` POST to a 302, on purpose: every real product's launch
 * URL is a different origin, and this app's own CSP (`form-action 'self'`)
 * refuses a form submission that answers with a cross-origin redirect -
 * verified in Chrome, not assumed. `apiFetch` already sends
 * `Accept: application/json`, which is what makes the backend answer with
 * this JSON body instead of a 302 (`launcher_views._wants_json`). A denial
 * (409) throws `ApiError`, whose `body.state` is one of
 * `AppDirectoryEntry["state"]` - the caller renders it with
 * `launchCopy.launchDenialMessage`, never the raw code.
 *
 * The caller is responsible for the actual navigation
 * (`window.location.assign(redirect_url)`), which is what makes it a real
 * top-level browser navigation and not a background fetch of the product's
 * page (Task 17/54 preserved: this function never reads the response body
 * as anything but a URL to hand the browser, and never handles a token).
 *
 * The `Idempotency-Key` marks the request as safe to replay (2026-10 audit).
 * A launch writes nothing - it re-runs the access decision - so a replay is
 * harmless, and the header is what lets the edge's HTTP transport retry it
 * when the POST went down a keep-alive connection that a recycling gunicorn
 * worker had just closed. Without it that race surfaced as a 502 on about
 * 1 launch in 1,300 under sustained load (docs/phase-12/07-load-test.md).
 */
export function launchProduct(orgSlug: string, productCode: string): Promise<LaunchResult> {
  return apiFetch(LAUNCH_PATH(orgSlug, productCode), {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
}

export const SIGN_IN_PATH = (orgSlug: string, productCode: string): string =>
  `/api/v1/orgs/${orgSlug}/apps/${productCode}/sign-in`;

/**
 * Explore Products' "Sign in" (ADR-074): the same contract as
 * `launchProduct` - a same-origin POST answered with one server-built
 * destination, then an explicit top-level navigation by the caller - for a
 * product the organization may not hold. The backend reads no entitlement
 * here: WorkEasy360's account chooser comes next, then the authorization
 * endpoint decides access and the product shows its own "no access" page when
 * the answer is no. A 409 means the product cannot be signed in to through
 * WorkEasy360 right now; its `body.state` is `suspended` or `unavailable`.
 */
export function signInToProduct(orgSlug: string, productCode: string): Promise<LaunchResult> {
  return apiFetch(SIGN_IN_PATH(orgSlug, productCode), {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
}

export function getSeatOverview(
  orgSlug: string,
  productCode: string,
  query: { q?: string; filter?: SeatFilter; cursor?: string | null; limit?: number } = {},
): Promise<SeatOverview> {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.filter && query.filter !== "all") params.set("filter", query.filter);
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.limit) params.set("limit", String(query.limit));
  const qs = params.toString();
  return apiFetch(`/api/v1/orgs/${orgSlug}/apps/${productCode}/seats${qs ? `?${qs}` : ""}`);
}

/** Assign or remove access for several members at once (ADR-084). Assigning is
 * all or none: when the seats left are fewer than asked, nothing changes and
 * the server says how many are free (409 `seat_limit_reached`). */
export function bulkSeats(
  orgSlug: string,
  productCode: string,
  action: "assign" | "release",
  membershipIds: string[],
): Promise<SeatBulkResult> {
  return apiFetch(`/api/v1/orgs/${orgSlug}/apps/${productCode}/seats/bulk`, {
    method: "POST",
    body: JSON.stringify({ action, membership_ids: membershipIds }),
  });
}

export function assignSeat(
  orgSlug: string,
  productCode: string,
  membershipId: string,
): Promise<void> {
  return apiFetch(`/api/v1/orgs/${orgSlug}/apps/${productCode}/seats/${membershipId}`, {
    method: "POST",
  });
}

export function releaseSeat(
  orgSlug: string,
  productCode: string,
  membershipId: string,
): Promise<void> {
  return apiFetch(`/api/v1/orgs/${orgSlug}/apps/${productCode}/seats/${membershipId}`, {
    method: "DELETE",
  });
}
