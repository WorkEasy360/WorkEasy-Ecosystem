import type { EffectiveSignIn, ProductSignInMode, ProductSignInRow, SignInPreferenceValue, SsoState } from "@/lib/api/signIn";

/**
 * The words for universal sign-in (ADR-044). The server stores and decides
 * with enum values only; every sentence a person reads is here, so a value
 * the server adds later shows as itself rather than as a wrong sentence.
 */

/** The default for every product - the brief's three global choices. */
export const DEFAULT_LABELS: Record<EffectiveSignIn, { label: string; hint: string }> = {
  ask_once: {
    label: "Ask the first time I open each product after signing in",
    hint: "The first time you open a product, you pick which account to use. After that it opens directly until you sign out.",
  },
  auto_sso: {
    label: "Automatically sign me in to eligible WorkEasy360 products",
    hint: "Products open directly with your WorkEasy360 account. No second password.",
  },
  ask: {
    label: "Ask me each time",
    hint: "Every time you open a product, you choose your WorkEasy360 account or the product's own sign-in.",
  },
  product_login: {
    label: "Prefer each product's own sign-in",
    hint: "Products that have their own sign-in page open there. Products that only use WorkEasy360 ask you instead.",
  },
};

/** A per-product override, as an option in that product's list. */
export function overrideLabel(value: SignInPreferenceValue, productName: string, defaultValue: EffectiveSignIn): string {
  switch (value) {
    case "inherit":
      return `Use my default (${shortLabel(defaultValue)})`;
    case "ask_once":
      return "Ask the first time after each sign-in";
    case "auto_sso":
      return "Automatically use WorkEasy360";
    case "ask":
      return "Ask each time";
    case "product_login":
      return `Prefer ${productName} sign-in`;
    default:
      return String(value).replace(/_/g, " ");
  }
}

export function shortLabel(value: EffectiveSignIn): string {
  switch (value) {
    case "ask_once":
      return "ask once per sign-in";
    case "auto_sso":
      return "automatic";
    case "ask":
      return "ask each time";
    case "product_login":
      return "product sign-in";
    default:
      return String(value).replace(/_/g, " ");
  }
}

export const MODE_LABELS: Record<ProductSignInMode, string> = {
  sso_only: "WorkEasy360 sign-in only",
  sso_optional: "WorkEasy360 or its own sign-in",
  local_only: "Its own sign-in only",
};

export const SSO_STATE_LABELS: Record<SsoState, string> = {
  enabled: "Enabled",
  disabled: "Disabled",
  integration_required: "Integration required",
};

/** The one line a product card or a settings row says about what happens
 * (2026-12-03, the owner's review: plain words). One sentence with no full
 * stop, because the Sign-in preferences page says it as "Saved: <it>." */
export function whatHappens(row: Pick<ProductSignInRow, "sso" | "effective" | "constraint">, productName: string): string {
  if (row.sso !== "enabled") return "Separate product sign-in required";
  if (row.effective === "auto_sso") return "Opens directly with your WorkEasy360 account";
  if (row.effective === "ask_once") return "You pick which account to use the first time, then it opens directly";
  if (row.effective === "product_login") return `Opens ${productName}'s own sign-in page`;
  if (row.constraint === "product_requires_sso") {
    return `${productName} only works with WorkEasy360 sign-in, so you choose your account each time`;
  }
  return "You choose how to sign in each time you open it";
}

/** An account-trail entry for a preference change: the server records
 * `<product code or "default">=<value>`, or `reset`. */
export function describePreferenceChange(reason: string): string {
  if (reason === "reset") return "Product sign-in preferences reset to default";
  const [scope, value] = reason.split("=", 2);
  const what =
    value === "ask_once" || value === "auto_sso" || value === "ask" || value === "product_login"
      ? shortLabel(value)
      : (value ?? "").replace(/_/g, " ");
  if (!scope || !value) return "Product sign-in preference changed";
  return scope === "default"
    ? `Default product sign-in changed to ${what}`
    : `Product sign-in for ${scope.replace(/_/g, " ")} changed to ${value === "inherit" ? "my default" : what}`;
}
