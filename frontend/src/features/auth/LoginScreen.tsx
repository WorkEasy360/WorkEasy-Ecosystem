"use client";

import { Suspense, useEffect } from "react";
import { Logo } from "@/components/brand/Logo";
import { useSearchParams } from "next/navigation";
import { StatusScreen } from "@/components/StatusScreen";
import { useSession } from "@/lib/auth/useSession";
import { usePortals } from "@/lib/portalContext";
import { usePortalRouter } from "@/lib/portalRouter";
import { PORTAL_TO_MODE, type Portal } from "@/lib/portals";
import { AccountsLoginScreen } from "@/features/auth/AccountsLogin";
import { AdminLoginScreen } from "@/features/auth/AdminLogin";
import { LoginForm } from "@/features/auth/LoginForm";
import { continueFromAccounts, signInToAccountsToo } from "@/features/auth/accountsSignIn";
import { PartnerLoginScreen } from "@/features/auth/PartnerLogin";
import { UserLoginScreen } from "@/features/auth/UserLogin";
import { destinationAfterSignIn, parseMode, type SignInMode } from "@/features/auth/signInMode";
import { SignInSupport } from "@/features/controlplane/brandDisplay";
import { ACCOUNTS_NAME } from "@/features/signin/AccountsBrand";
import { useBranding, type HostBrand } from "@/features/controlplane/useBranding";
import brandStyles from "@/features/controlplane/ControlPlane.module.css";
import styles from "./LoginScreen.module.css";

/**
 * A partner host named in `?brand=` (Phase 12, D-035): a visitor handed over
 * from a partner's custom domain to this canonical sign-in page sees that
 * partner's brand here. Only a plain host name is accepted, and it is only a
 * lookup key - the server shows a brand solely for an *active, verified*
 * partner domain, and nothing here ever becomes a redirect target.
 */
export function brandHostParam(raw: string | null): string | undefined {
  const value = (raw ?? "").trim().toLowerCase();
  return /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(value)
    ? value
    : undefined;
}

/** A product asked for the password again (`prompt=login`, ADR-044). */
export function reauthenticating(params: URLSearchParams): boolean {
  return Boolean(params.get("resume")) && params.get("reauth") === "1";
}

/**
 * Which mode the page is in, as the address names it. A product sign-in
 * (`?resume=`) and a partner's branded sign-in (`?brand=`) are always the User
 * mode: the visitor is on their way to a product or a partner's customer
 * workspace, never the platform's console. Null when nothing names a mode -
 * the page then signs in as a User (there is no chooser: each portal's own
 * address names its mode).
 */
export function effectiveMode(params: URLSearchParams): SignInMode | null {
  if (params.get("resume") || brandHostParam(params.get("brand"))) return "user";
  return parseMode(params.get("mode"));
}

/** The portal this sign-in page is served on (multi-portal mode), or
 * `undefined` in single-host mode. */
type HostPortal = Portal | undefined;

/**
 * The mode the page signs in for. ADR-059: on the Admin, Partner and customer
 * portals the host itself names it - each is its own sign-in page, and the
 * session it creates is that host's. Elsewhere, what the address names, else
 * User.
 */
export function modeFor(portal: HostPortal, params: URLSearchParams): SignInMode {
  if (params.get("resume") || brandHostParam(params.get("brand"))) return "user";
  if (portal && portal !== "auth") return PORTAL_TO_MODE[portal];
  return effectiveMode(params) ?? "user";
}

function AlreadySignedInRedirect({ portal }: { portal: HostPortal }) {
  const router = usePortalRouter();
  const searchParams = useSearchParams();
  const session = useSession();

  useEffect(() => {
    if (session.status !== "ready" || !session.session.authenticated) return;
    // Already signed in. A resume link still needs completing (a second tab
    // may have logged in first); otherwise go where this sign-in page leads.
    const resume = searchParams.get("resume");
    // ADR-044: a product asked for a fresh sign-in (`prompt=login`). The
    // existing session is exactly what it does not want: the form stays, and
    // the server refuses to resume for a session older than the request.
    if (reauthenticating(searchParams)) return;
    if (resume) {
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = `/api/v1/integrations/oauth/resume?resume=${encodeURIComponent(resume)}`;
    } else if (portal === "auth") {
      // ADR-071: already signed in to WorkEasy360 Accounts - hand the sign-in to
      // the customer portal that asked (no second password), or the account page.
      void continueFromAccounts(searchParams);
    } else {
      // Single-host mode: what the address names, as before (no mode lets the
      // dashboard decide).
      const mode = portal ? modeFor(portal, searchParams) : effectiveMode(searchParams);
      router.replace(destinationAfterSignIn(mode, searchParams.get("next")));
    }
  }, [session, router, searchParams, portal]);

  return null;
}

/**
 * Looks up the partner's white-label brand once - the partner domain this
 * visitor was handed over from, or, on a verified partner host, that host
 * itself - and gives it to everything on the page that draws it (the heading
 * above the card, the support details below it).
 */
function BrandScope({ children }: { children: (brand: HostBrand | null) => React.ReactNode }) {
  const searchParams = useSearchParams();
  const brand = useBranding(brandHostParam(searchParams.get("brand")));
  return <>{children(brand)}</>;
}

function Heading({ brand, portal }: { brand: HostBrand | null; portal: HostPortal }) {
  const searchParams = useSearchParams();
  // The partner's own welcome message replaces the platform's tagline when it
  // chose to show one on the sign-in page; otherwise the tagline stays.
  const welcome = brand?.portal.login_show_welcome && brand.portal.welcome_message.trim();
  // The WorkEasy360 logo on the platform's own sign-in only. A partner-branded
  // sign-in never shows it - not even while that partner's brand is loading.
  const platform = !brand && !brandHostParam(searchParams.get("brand"));
  // ADR-067: the central sign-in host is WorkEasy360 Accounts.
  const title = brand?.brand_name ?? (platform && portal === "auth" ? ACCOUNTS_NAME : "WorkEasy360");
  return (
    <div className={styles.heading}>
      {platform && (
        <div className={styles.logoRow}>
          <Logo size="lg" />
        </div>
      )}
      {brand?.logo_url?.startsWith("/api/v1/") && (
        // eslint-disable-next-line @next/next/no-img-element -- same-origin, scanned PNG/JPEG
        <img src={brand.logo_url} alt="" className={brandStyles.logo} />
      )}
      <h1 className={styles.title}>{title}</h1>
      {welcome ? <p className={styles.tagline}>{welcome}</p> : <p className={styles.tagline}>One ecosystem to run your entire business.</p>}
    </div>
  );
}

const SIGN_IN_TITLE: Record<SignInMode, string> = {
  admin: "Admin Login",
  partner: "Sign in as Partner",
  user: "Sign in as User",
};

function SignInCard({ portal }: { portal: HostPortal }) {
  const searchParams = useSearchParams();
  const mode = modeFor(portal, searchParams);
  // The platform's own sign-in names its portal; a product's or a partner's says "Sign in".
  const platform = !searchParams.get("resume") && !brandHostParam(searchParams.get("brand"));
  return (
    <>
      <div className={styles.formHeader}>
        <h2 className={styles.cardTitle}>
          {reauthenticating(searchParams) ? "Confirm it's you" : platform || mode === "admin" ? SIGN_IN_TITLE[mode] : "Sign in"}
        </h2>
      </div>
      {searchParams.get("verified") === "1" && (
        // ADR-075: the email address is confirmed, and two-step is on, so the
        // sign-in still asks for the code.
        <p role="status" className={styles.note}>
          Your email address is confirmed. Sign in with your password and the code from your authenticator app.
        </p>
      )}
      {searchParams.get("closed") === "1" && (
        // Accounts V3: the person has just closed their account (Settings -> Close account).
        <p role="status" className={styles.note}>
          Your account is closed.
        </p>
      )}
      {reauthenticating(searchParams) && (
        <p className={styles.note}>
          The product you are opening asked WorkEasy360 to check it is really you. Enter your WorkEasy360 email and password
          again - or sign in as someone else.
        </p>
      )}
      <LoginForm
        mode={mode}
        onSignedIn={portal === "auth" && !searchParams.get("resume") ? () => void continueFromAccounts(searchParams) : undefined}
      />
    </>
  );
}

/** The Admin, Partner and customer portals' sign-ins have their own screens
 * (AdminLogin.tsx, PartnerLogin.tsx, UserLogin.tsx - the owner's reference
 * images). A product's or a partner's branded sign-in (`?resume=`, `?brand=`)
 * never does - it is the User mode, on the standard page - and neither does the
 * central sign-in host, which serves product sign-ins only.
 *
 * WorkEasy360 Accounts (the `auth` host) has its own screen since 2026-11-27 (the
 * owner's reference image "Account Login", AccountsLogin.tsx), for its own sign-in
 * and for product sign-ins alike - except a partner's branded sign-in (`?brand=`),
 * which never shows the WorkEasy360 story. */
function ScreenForMode({ portal, accountsHost }: { portal: HostPortal; accountsHost?: string }) {
  const searchParams = useSearchParams();
  const mode = modeFor(portal, searchParams);
  if (mode === "admin" || mode === "partner") {
    return (
      <>
        <AlreadySignedInRedirect portal={portal} />
        {mode === "admin" ? <AdminLoginScreen /> : <PartnerLoginScreen />}
      </>
    );
  }
  if (portal === "auth" && !brandHostParam(searchParams.get("brand"))) {
    return (
      <>
        <AlreadySignedInRedirect portal={portal} />
        <AccountsLoginScreen accountsHost={accountsHost} />
      </>
    );
  }
  if (portal === "app" && !brandHostParam(searchParams.get("brand"))) {
    return (
      <>
        <AlreadySignedInRedirect portal={portal} />
        <CustomerPortalSignIn />
      </>
    );
  }
  const plain = Boolean(searchParams.get("resume")) || Boolean(brandHostParam(searchParams.get("brand"))) || portal === "auth";
  if (!plain) {
    return (
      <>
        <AlreadySignedInRedirect portal={portal} />
        <UserLoginScreen />
      </>
    );
  }
  return <StandardSignIn portal={portal} />;
}

/**
 * The customer portal's sign-in while WorkEasy360 Accounts hosts identity (owner,
 * 30 Nov 2026): Accounts' own page ("Account Login"), served on the customer
 * portal's own address - never a redirect to Accounts. After the password the
 * sign-in is handed on to Accounts (a single-use pass), which sends the browser
 * straight back here, so the first product opened needs no second password.
 * Accounts off: the customer portal's own sign-in (UserLogin.tsx), as before.
 */
function CustomerPortalSignIn() {
  const origins = usePortals();
  const searchParams = useSearchParams();
  if (!origins?.accountsIdentity) return <UserLoginScreen />;
  const destination = destinationAfterSignIn("user", searchParams.get("next"));
  return (
    <AccountsLoginScreen
      accountsHost={new URL(origins.app).host}
      onSignedIn={() => void signInToAccountsToo(origins.auth, destination)}
    />
  );
}

export function LoginScreen({ portal, accountsHost }: { portal?: Portal; accountsHost?: string } = {}) {
  return (
    <Suspense fallback={<StatusScreen>Loading…</StatusScreen>}>
      <ScreenForMode portal={portal} accountsHost={accountsHost} />
    </Suspense>
  );
}

function StandardSignIn({ portal }: { portal?: Portal }) {
  return (
    <main id="w360-main" className={`w360-container ${styles.main}`}>
      <Suspense fallback={null}>
        <AlreadySignedInRedirect portal={portal} />
      </Suspense>
      <div className={styles.column}>
        <Suspense
          fallback={
            <>
              <div className={styles.heading}>
                <h1 className={styles.title}>WorkEasy360</h1>
              </div>
              <div className={`w360-card ${styles.card}`}>
                <p>Loading…</p>
              </div>
            </>
          }
        >
          <BrandScope>
            {(brand) => (
              <>
                <Heading brand={brand} portal={portal} />
                <div className={`w360-card ${styles.card}`}>
                  <Suspense fallback={<p>Loading…</p>}>
                    <SignInCard portal={portal} />
                  </Suspense>
                </div>
                {/* Support details when the partner chose to show them, and its website. */}
                <SignInSupport brand={brand} centered />
              </>
            )}
          </BrandScope>
        </Suspense>
      </div>
    </main>
  );
}
