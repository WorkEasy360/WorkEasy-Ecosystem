"""QA BUG-006 (2026-12-04): the Store's "Price: low to high" compared raw amounts,
so ₹2,999 a quarter (₹11,996 a year) sorted below ₹9,999 a year. Prices now sort
per month, and the sort's label says so."""

from __future__ import annotations

from workeasy360.commercial.controlplane import store


def _card(
    code: str, amount: int | None, interval: str = "monthly", per_month: bool = True
):
    price = None
    if amount is not None:
        price = {"amount_minor": amount, "interval": interval, "currency": "INR"}
        if per_month:
            price["per_month_minor"] = store.per_month_minor(amount, interval)
    return {"title": code.title(), "code": code, "price": price, "sort_order": 0}


def test_per_month_is_integer_arithmetic_rounded_to_the_nearest_paisa():
    assert store.per_month_minor(299_900, "quarterly") == 99_967
    assert store.per_month_minor(999_900, "annual") == 83_325
    assert store.per_month_minor(99_900, "monthly") == 99_900
    assert store.per_month_minor(5_000, "one_time") == 5_000
    assert store.per_month_minor(5_000, "no-such-interval") == 5_000


def test_the_qa_ordering_is_now_per_month():
    cards = [
        _card("booking", 99_900, "quarterly"),
        _card("hrms", 99_900, "quarterly"),
        _card("crm", 299_900, "quarterly"),
        _card("learn", 299_900, "quarterly"),
        _card("website", 999_900, "annual"),
        _card("books", 999_900, "annual"),
        _card("help", None),
    ]
    order = [c["code"] for c in store._sorted(cards, "price_asc")]
    # ₹9,999/yr = ₹833/mo sorts before ₹2,999/qtr = ₹1,000/mo.
    assert order == ["booking", "hrms", "books", "website", "crm", "learn", "help"]
    desc = [c["code"] for c in store._sorted(cards, "price_desc")]
    assert desc[:2] == ["crm", "learn"] and desc[-1] == "help"


def test_a_card_without_the_figure_sorts_the_same_way():
    with_figure = [_card("a", 299_900, "quarterly"), _card("b", 999_900, "annual")]
    without = [
        _card("a", 299_900, "quarterly", False),
        _card("b", 999_900, "annual", False),
    ]
    assert [c["code"] for c in store._sorted(with_figure, "price_asc")] == ["b", "a"]
    assert [c["code"] for c in store._sorted(without, "price_asc")] == ["b", "a"]


def test_the_sort_label_says_what_it_compares():
    assert store.SORTS["price_asc"] == "Price per month: low to high"
