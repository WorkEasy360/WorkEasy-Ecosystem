"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { consoleApi } from "@/lib/api/console";
import { publicApi, type PublicStorePage, type PublicStoreProductPage } from "@/lib/api/public";
import { StoreAccountProvider } from "./account";
import { checkoutHref, trialHref, type CheckoutArgs } from "./checkoutLinks";
import { storePaths } from "./links";
import { ProductAccessProvider } from "./productAccess";
import shell from "./Store.module.css";

/**
 * Where the Store is being shown (ADR-080: one Store, two places).
 *
 * The public Store (store.workeasy360.com) and the User Admin Store
 * (`/o/<organization>/store`) draw the *same* cards, product page, checkout and
 * confirmation. What differs is only this: where links go, which endpoint lists
 * the products (the public catalog, or the organization's own listing - narrowed
 * by its partner and priced in its billing currency) and which organization a
 * purchase is for. Every component reads it from here; none of them knows which
 * Store it is in, so a change to one is a change to both.
 */

export interface StorePaths {
  home: string;
  products: (query?: string) => string;
  product: (slug: string, code: string) => string;
  checkout: (args: CheckoutArgs) => string;
  trial: (product: string, plan: string) => string;
  /** The checkout's own address (with its query), to come back to after signing in. */
  checkoutBase: string;
  complete: string;
}

export interface StoreSurface {
  kind: "public" | "console";
  /** The organization a console Store is for (fixed); `null` on the public Store. */
  orgSlug: string | null;
  paths: StorePaths;
  loadStore: (query: Record<string, string | undefined>) => Promise<PublicStorePage>;
  loadProduct: (slug: string, code: string) => Promise<PublicStoreProductPage>;
}

export const PUBLIC_SURFACE: StoreSurface = {
  kind: "public",
  orgSlug: null,
  paths: {
    home: storePaths.home,
    products: (query) => (query ? `${storePaths.products}?${query}` : storePaths.products),
    product: (slug) => storePaths.product(slug),
    checkout: checkoutHref,
    trial: trialHref,
    checkoutBase: storePaths.checkout,
    complete: storePaths.complete,
  },
  loadStore: (query) => publicApi.store(query),
  loadProduct: (slug) => publicApi.storeProduct(slug),
};

export function consoleSurface(orgSlug: string): StoreSurface {
  const base = `/o/${encodeURIComponent(orgSlug)}`;
  const withBase = (href: string) => href.replace(/^\/store\/checkout/, `${base}/checkout`);
  return {
    kind: "console",
    orgSlug,
    paths: {
      home: `${base}/store`,
      products: (query) => (query ? `${base}/store?${query}` : `${base}/store`),
      product: (_slug, code) => `${base}/store/${encodeURIComponent(code)}`,
      checkout: (args) => withBase(checkoutHref(args)),
      trial: (product, plan) => withBase(trialHref(product, plan)),
      checkoutBase: `${base}/checkout`,
      complete: `${base}/checkout/complete`,
    },
    // The organization's own listing: what its partner lets it buy, in its
    // billing currency - drawn exactly like the public Store's.
    loadStore: (query) => consoleApi.store(orgSlug, query) as unknown as Promise<PublicStorePage>,
    loadProduct: (_slug, code) => consoleApi.storeProduct(orgSlug, code) as unknown as Promise<PublicStoreProductPage>,
  };
}

const SurfaceContext = createContext<StoreSurface>(PUBLIC_SURFACE);

export function useStoreSurface(): StoreSurface {
  return useContext(SurfaceContext);
}

export function useStorePaths(): StorePaths {
  return useContext(SurfaceContext).paths;
}

/** The User Admin Store: the shared Store for one organization, inside the console. */
export function ConsoleStoreSurface({ orgSlug, children }: { orgSlug: string; children: ReactNode }) {
  const surface = useMemo(() => consoleSurface(orgSlug), [orgSlug]);
  return (
    <SurfaceContext.Provider value={surface}>
      <StoreAccountProvider fixedOrganization={orgSlug}>
        <ProductAccessProvider>
          <div className={shell.embedded}>{children}</div>
        </ProductAccessProvider>
      </StoreAccountProvider>
    </SurfaceContext.Provider>
  );
}
