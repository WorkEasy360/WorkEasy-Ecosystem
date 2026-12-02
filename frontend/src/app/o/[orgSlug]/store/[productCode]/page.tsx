"use client";

import { useParams } from "next/navigation";
import { ProductDetailsScreen } from "@/features/store/ProductDetails";
import { ConsoleStoreSurface } from "@/features/store/surface";

/** The User Admin Store -> one product (ADR-080): the public Store's product
 * page, for this organization. */
export default function StoreProductPage() {
  const { orgSlug, productCode } = useParams<{ orgSlug: string; productCode: string }>();
  return (
    <ConsoleStoreSurface orgSlug={orgSlug}>
      <ProductDetailsScreen code={productCode} />
    </ConsoleStoreSurface>
  );
}
