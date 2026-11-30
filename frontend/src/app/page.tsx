import { headers } from "next/headers";
import { LoginScreen } from "@/features/auth/LoginScreen";
import { LandingPage } from "@/features/site/SitePages";
import { SiteShell } from "@/features/site/SiteShell";
import { StoreHomeScreen } from "@/features/store/StoreHome";
import { StoreShell } from "@/features/store/StoreShell";
import { portalForHost, readPortalOrigins } from "@/lib/portals";
import { storeMetadata } from "@/lib/storeMeta";

/** Whether this request is on the Digital Store's own host (ADR-065). */
async function onStoreHost(): Promise<boolean> {
  const origins = readPortalOrigins(process.env);
  if (!origins?.store) return false;
  return portalForHost((await headers()).get("host") ?? "", origins) === "store";
}

/** Whether this request is on the customer portal's host (multi-portal mode). */
async function onCustomerPortal(): Promise<boolean> {
  const origins = readPortalOrigins(process.env);
  if (!origins) return false;
  return portalForHost((await headers()).get("host") ?? "", origins) === "app";
}

export async function generateMetadata() {
  if (!(await onStoreHost())) return {};
  return storeMetadata({
    path: "/store",
    title: "WorkEasy360 Store - Business apps, plans and credits",
    description: "Discover WorkEasy360 business apps, compare plans and prices, buy subscriptions, recharge wallets and join the partner programme.",
  });
}

/**
 * `/` - on the customer portal (https://app.workeasy360.com/) its sign-in, on
 * its own address: the owner, 30 Nov 2026 - no front page there, and no
 * redirect to WorkEasy360 Accounts. A signed-in visit never gets here (the
 * proxy opens the dashboard). The public front page is served only in
 * single-host mode.
 *
 * ADR-065: on the Digital Store's own host the root *is* the marketplace
 * (https://store.workeasy360.com/), served here rather than rewritten, so the
 * address stays the host's root.
 */
export default async function HomePage() {
  if (await onStoreHost()) {
    return (
      <StoreShell>
        <StoreHomeScreen />
      </StoreShell>
    );
  }
  if (await onCustomerPortal()) return <LoginScreen portal="app" />;
  return (
    <SiteShell>
      <LandingPage />
    </SiteShell>
  );
}
