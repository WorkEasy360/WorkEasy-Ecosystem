"use client";

import { Suspense } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { CheckoutScreen as CartCheckoutScreen } from "@/features/console/CommerceScreens";
import { CheckoutScreen } from "@/features/store/Checkout";
import { ConsoleStoreSurface } from "@/features/store/surface";

/** Checkout. One plan or a free trial (ADR-080): the Store's own checkout, for
 * this organization - the same page as the public Store's. A cart, a bundle or a
 * trial's activation keeps User Admin's own order page. */
function Chooser() {
  const { orgSlug } = useParams<{ orgSlug: string }>();
  const params = useSearchParams();
  if (params.get("cart") || params.get("bundle") || params.get("activate")) return <CartCheckoutScreen />;
  return (
    <ConsoleStoreSurface orgSlug={orgSlug}>
      <CheckoutScreen />
    </ConsoleStoreSurface>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense fallback={<p aria-live="polite">Loading checkout…</p>}>
      <Chooser />
    </Suspense>
  );
}
