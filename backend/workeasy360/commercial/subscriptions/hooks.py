"""The commercial-change notification point.

``commercial/provisioning`` reads subscription state, so ``subscriptions``
cannot import it back without a cycle. The dependency is inverted with an
explicit registry - the same shape ``observability.register_probe`` uses
where a lower layer must be driven by a higher one (ADR-015).

**This is not a Django signal.** A signal fires invisibly, in an unspecified
order, and silently does nothing for bulk operations, which is why F-8 bans
them across modules. A registry is greppable (``grep -r
on_commercial_change`` is the complete list of listeners), ordered, and
registered from exactly one place.

**Losing a notification is survivable and that is deliberate.** It is a
latency optimisation, not the correctness mechanism: entitlements are also
recomputed by the scheduled reconciliation pass, which derives the same
answer from the same durable state. A listener that raises is logged and
skipped, because a failure to provision must not roll back a commercial
change that has already been committed and billed for.
"""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

from workeasy360.platform.observability.logging import get_logger
from workeasy360.platform.observability.metrics import metrics

logger = get_logger(__name__)

#: Counted so a broken listener is visible before a customer reports it.
PROVISIONING_FAILURES = "commercial_provisioning_failures_total"

CommercialChangeListener = Callable[[UUID], None]

_listeners: list[tuple[str, CommercialChangeListener]] = []


def on_commercial_change(name: str, listener: CommercialChangeListener) -> None:
    """Register a listener. Idempotent on ``name``.

    Idempotent because ``AppConfig.ready`` can run more than once in a test
    process, and a listener registered twice would reconcile twice per
    change - harmless but wasteful, and it would make the query-count
    assertions lie.
    """
    for index, (existing, _) in enumerate(_listeners):
        if existing == name:
            _listeners[index] = (name, listener)
            return
    _listeners.append((name, listener))


def notify_commercial_change(organization_id: UUID) -> None:
    """Tell every listener that this organization's commercial state moved.

    Called **after** the business transaction's work is complete, never
    inside a lock or before the change is durable.
    """
    for name, listener in _listeners:
        try:
            listener(organization_id)
        except Exception as exc:
            metrics.increment(PROVISIONING_FAILURES, listener=name)
            logger.error(
                "commercial.change_listener.failed",
                listener=name,
                organization_id=str(organization_id),
                error_type=type(exc).__name__,
            )


# --- a change to a product every holder of it must see (ADR-084) -------------
#
# A product's seat defaults change what *every* organization holding it is
# entitled to, not one organization's. The control plane, which makes the
# change, may not import provisioning (A10: only provisioning imports the
# entitlement writer), so the same inversion is used: provisioning registers
# what "recompute everyone holding this product" means, and the control plane
# only says that the product moved. The hourly ``reconcile_all`` is still the
# guarantee.

CatalogChangeListener = Callable[[str], None]

_catalog_listeners: list[tuple[str, CatalogChangeListener]] = []


def on_catalog_change(name: str, listener: CatalogChangeListener) -> None:
    """Register a listener for product-wide changes. Idempotent on ``name``."""
    for index, (existing, _) in enumerate(_catalog_listeners):
        if existing == name:
            _catalog_listeners[index] = (name, listener)
            return
    _catalog_listeners.append((name, listener))


def notify_catalog_change(product_code: str) -> None:
    """Tell every listener that what a product grants has changed. Called
    after the change is committed; a failing listener is logged and skipped."""
    for name, listener in _catalog_listeners:
        try:
            listener(product_code)
        except Exception as exc:
            metrics.increment(PROVISIONING_FAILURES, listener=name)
            logger.error(
                "catalog.change_listener.failed",
                listener=name,
                product_code=product_code,
                error_type=type(exc).__name__,
            )


def reset_listeners() -> None:
    """Test hook only."""
    _listeners.clear()
    _catalog_listeners.clear()
