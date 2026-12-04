/**
 * The one fetch client (Task 56: no duplicate fetch clients - axios/ky add
 * nothing `fetch` doesn't already do at this app's scale).
 *
 * Every call is same-origin, through next.config.ts's rewrite to the Django
 * API - never a second origin, never wildcard CORS (Task 36). Every call is
 * `cache: "no-store"`: launcher/session/access state is security-sensitive
 * and must never be served stale for speed (Task 30) - only the catalog
 * metadata a decision is *built from* could ever be cached, and this app
 * does not attempt that optimisation without measuring a real need for it
 * first (Task 29: "do not optimize by guess").
 *
 * CSRF: Django's double-submit cookie. Read here, sent as a header on every
 * unsafe method - see docs/phase-4/07-security.md for why the cookie is
 * guaranteed to exist by the time this is ever called from a write.
 */

const CSRF_COOKIE = "w360_csrf";
/** Production's name (backend production.py, ADR-043): `__Host-` makes the
 * browser refuse a same-named cookie a sibling host plants for the parent
 * domain, which would otherwise hand an attacker a known token. */
const HOST_CSRF_COOKIE = "__Host-w360_csrf";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    const code =
      typeof body === "object" && body !== null && "code" in body
        ? String((body as { code: unknown }).code)
        : "";
    super(code || `Request failed with status ${status}`);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** The double-submit cookie's value, for the rare caller that cannot go
 * through {@link apiFetch} (which already attaches it as `X-CSRFToken` on
 * every unsafe method). Django accepts the same token as a
 * `csrfmiddlewaretoken` form field on a plain POST. */
export function getCsrfToken(): string | undefined {
  return readCookie(HOST_CSRF_COOKIE) ?? readCookie(CSRF_COOKIE);
}

function readCookie(name: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  const match = document.cookie.match(
    new RegExp(`(?:^|; )${name.replace(/[.$?*|{}()[\]\\/+^]/g, "\\$&")}=([^;]*)`),
  );
  return match ? decodeURIComponent(match[1]) : undefined;
}

export interface ApiOptions extends Omit<RequestInit, "cache"> {
  /** Query parameters, appended and encoded. */
  query?: Record<string, string | number | undefined>;
}

function buildUrl(path: string, query?: ApiOptions["query"]): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * Identical GETs in flight at the same moment share one request (QA BUG-007,
 * 2026-12-04: the top bar's bell and the dashboard each asked for the
 * organization's notifications on every load). Only while the request is in the
 * air: once it settles the entry is gone, so nothing is ever served from a cache
 * and the "no-store" rule above holds. Only plain GETs - no body, no abort signal,
 * no custom headers - and the URL carries the organization, so one
 * organization's answer can never reach another's caller. Every caller gets its
 * own copy of the body, so one caller changing it cannot change another's.
 */
const inFlight = new Map<string, Promise<{ status: number; body: unknown }>>();

/** Forgets every request in flight. For tests only: one test's unanswered request
 * must not be joined by the next test, which mocks its own answers. */
export function resetInFlightRequests(): void {
  inFlight.clear();
}

function shareable(method: string, init: RequestInit): boolean {
  return method === "GET" && init.body === undefined && !init.signal && init.headers === undefined;
}

function copy<T>(value: T): T {
  return value === undefined || value === null ? value : (structuredClone(value) as T);
}

/**
 * Calls the platform API. Throws {@link ApiError} on a non-2xx response so
 * callers write one `try/catch` rather than checking `res.ok` everywhere.
 */
export async function apiFetch<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const { query, ...init } = options;
  const method = (init.method ?? "GET").toUpperCase();
  if (shareable(method, init)) {
    const url = buildUrl(path, query);
    let shared = inFlight.get(url);
    if (shared === undefined) {
      shared = request(url, method, init).finally(() => inFlight.delete(url));
      inFlight.set(url, shared);
    }
    const { status, body } = await shared;
    if (status === 204) return undefined as T;
    if (status < 200 || status >= 300) throw new ApiError(status, copy(body));
    return copy(body) as T;
  }
  const { status, body } = await request(buildUrl(path, query), method, init);
  if (status === 204) return undefined as T;
  if (status < 200 || status >= 300) throw new ApiError(status, body);
  return body as T;
}

async function request(url: string, method: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!SAFE_METHODS.has(method)) {
    const token = readCookie(HOST_CSRF_COOKIE) ?? readCookie(CSRF_COOKIE);
    if (token) headers.set("X-CSRFToken", token);
  }

  const response = await fetch(url, {
    ...init,
    method,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  });

  if (response.status === 204) {
    return { status: 204, body: undefined };
  }

  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json") ? await response.json() : undefined;
  return { status: response.status, body };
}

/**
 * Sends one file as the raw request body (its type as `Content-Type`), with
 * the same CSRF header, same-origin credentials and {@link ApiError} semantics
 * as {@link apiFetch}. The one place `XMLHttpRequest` is used: `fetch` reports
 * no upload progress, and an image upload shows a progress bar (ADR-051).
 */
export function apiUpload<T>(
  path: string,
  file: Blob,
  options: { query?: ApiOptions["query"]; onProgress?: (percent: number) => void } = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", buildUrl(path, options.query));
    xhr.setRequestHeader("Accept", "application/json");
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    const token = readCookie(HOST_CSRF_COOKIE) ?? readCookie(CSRF_COOKIE);
    if (token) xhr.setRequestHeader("X-CSRFToken", token);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && options.onProgress) options.onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () => reject(new ApiError(0, undefined));
    xhr.onload = () => {
      let body: unknown;
      try {
        body = (xhr.getResponseHeader("content-type") ?? "").includes("application/json") ? JSON.parse(xhr.responseText) : undefined;
      } catch {
        body = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        options.onProgress?.(100);
        resolve(body as T);
      } else {
        reject(new ApiError(xhr.status, body));
      }
    };
    xhr.send(file);
  });
}
