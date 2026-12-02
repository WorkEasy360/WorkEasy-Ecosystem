"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { StoreCatalogScreen } from "@/features/store/StoreCatalog";
import { ConsoleStoreSurface } from "@/features/store/surface";

/** The User Admin Store (ADR-080): the public Store's own catalog - the same
 * cards, filters and buttons - for this organization, inside User Admin. */
export default function StorePage() {
  const { orgSlug } = useParams<{ orgSlug: string }>();
  return (
    <ConsoleStoreSurface orgSlug={orgSlug}>
      <Suspense fallback={<p aria-live="polite">Loading the Store…</p>}>
        <StoreCatalogScreen />
      </Suspense>
    </ConsoleStoreSurface>
  );
}
