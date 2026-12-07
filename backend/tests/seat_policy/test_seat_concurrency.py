"""ADR-084: seat use is transactional - concurrency never exceeds the limit.

Real threads and real commits (``transaction=True``): members racing for the
last free seats, and two bulk assignments racing for the same seats.
"""

from __future__ import annotations

import threading

import pytest
from django.db import connection

from tests.purchase_access.conftest import buy, in_scope, seat_holders
from tests.seat_policy.conftest import set_product

pytestmark = pytest.mark.django_db(transaction=True)


def _race(workers):
    barrier = threading.Barrier(len(workers))
    results: list = [None] * len(workers)

    def run(i, work):
        barrier.wait()
        try:
            results[i] = work()
        except Exception as exc:  # the loser of a race may be refused
            results[i] = exc
        finally:
            connection.close()

    threads = [threading.Thread(target=run, args=(i, w)) for i, w in enumerate(workers)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return results


def test_members_racing_for_the_last_seats_never_exceed_the_pool(
    shop, pad, platform_admin, in_tenant
):
    from workeasy360.platform.entitlements.services import seats

    set_product(platform_admin, in_tenant, pad, default_included_seats=3)
    buy(shop, "pad_team")  # 3 seats; the buyer holds one, two are free
    members = [shop["add"]("member")["membership"].id for _ in range(6)]

    def claim(membership_id):
        def work():
            with in_scope(shop["id"]):
                return seats.claim_seat(
                    shop["id"],
                    pool_key="pad",
                    membership_id=membership_id,
                    authorized=True,
                )

        return work

    results = _race([claim(m) for m in members])
    assert results.count(seats.CLAIM_CLAIMED) == 2, results
    assert results.count(seats.CLAIM_FULL) == 4, results
    assert len(seat_holders(shop["id"], "pad")) == 3


def test_one_member_signing_in_on_several_devices_at_once_holds_one_seat(shop, pad):
    from workeasy360.platform.entitlements.services import seats

    buy(shop, "pad_team")
    member = shop["add"]("member")["membership"].id

    def work():
        with in_scope(shop["id"]):
            return seats.claim_seat(
                shop["id"], pool_key="pad", membership_id=member, authorized=True
            )

    results = _race([work] * 4)
    assert set(results) <= {seats.CLAIM_CLAIMED, seats.CLAIM_HELD}, results
    assert member in seat_holders(shop["id"], "pad")
    assert len(seat_holders(shop["id"], "pad")) == 2


def test_two_bulk_assignments_racing_for_the_same_seats_cannot_both_win(
    shop, pad, platform_admin, in_tenant
):
    from workeasy360.contracts.errors import SeatLimitReached
    from workeasy360.platform.entitlements.services import seats

    set_product(
        platform_admin,
        in_tenant,
        pad,
        default_included_seats=3,
        seat_assignment="required",
    )
    buy(shop, "pad_team")  # two free seats
    first = [shop["add"]("member")["membership"].id for _ in range(2)]
    second = [shop["add"]("member")["membership"].id for _ in range(2)]

    def bulk(ids):
        def work():
            with in_scope(shop["id"]):
                return seats.assign_seats(
                    shop["id"],
                    pool_key="pad",
                    membership_ids=ids,
                    assigned_by_membership_id=shop["membership"].id,
                )

        return work

    results = _race([bulk(first), bulk(second)])
    refused = [r for r in results if isinstance(r, SeatLimitReached)]
    assert len(refused) == 1, results
    holders = seat_holders(shop["id"], "pad")
    assert len(holders) == 3
    # All or nothing: exactly one whole selection got in.
    assert set(first) <= holders or set(second) <= holders
