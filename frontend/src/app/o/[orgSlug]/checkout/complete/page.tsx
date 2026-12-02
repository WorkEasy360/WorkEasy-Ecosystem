"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { CheckoutCompleteScreen } from "@/features/store/CheckoutComplete";
import { ConsoleStoreSurface } from "@/features/store/surface";

/** The confirmation after a User Admin Store purchase or trial (ADR-080): the
 * Store's own page - it asks the server what happened. */
export default function CheckoutCompletePage() {
  const { orgSlug } = useParams<{ orgSlug: string }>();
  return (
    <ConsoleStoreSurface orgSlug={orgSlug}>
      <Suspense fallback={<p aria-live="polite">Loading…</p>}>
        <CheckoutCompleteScreen />
      </Suspense>
    </ConsoleStoreSurface>
  );
}
