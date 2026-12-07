"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { assignSeat, bulkSeats, getSeatOverview, releaseSeat } from "@/lib/api/launcher";
import type { SeatFilter, SeatMember, SeatOverview } from "@/lib/api/types";
import { ApiError } from "@/lib/api/client";
import { Alert, Badge, Button, EmptyState, LoadingBlock, SearchInput, StatCard, StatGrid, StatusChips, formatNumber, kit } from "@/features/controlplane/kit";
import { describeError } from "@/features/controlplane/ui";
import local from "@/features/console/ConsoleScreens.module.css";
import s from "./SeatTable.module.css";

type Load =
  | { status: "loading" }
  | { status: "forbidden" }
  | { status: "error" }
  | { status: "ready"; overview: SeatOverview };

const PAGE = 50;

const FILTERS: { value: SeatFilter; label: string }[] = [
  { value: "all", label: "All members" },
  { value: "assigned", label: "Assigned" },
  { value: "unassigned", label: "Not assigned" },
  { value: "removed", label: "Access removed" },
];

function accessOf(member: SeatMember): "assigned" | "removed" | "none" {
  if (member.access) return member.access;
  return member.held ? "assigned" : "none";
}

function nameOf(member: SeatMember): string {
  return member.name?.trim() || member.email;
}

/**
 * Who has access to one per-seat product, and assigning or removing it
 * (ADR-084): the seats included with the plan, bought on top, in total, in use
 * and free; the product's assignment policy; one page of members, searched
 * and filtered; and bulk assign / remove. The server decides every change:
 * assigning several members is all or none, and a refusal is said in words.
 */
export function SeatTable({ orgSlug, productCode }: { orgSlug: string; productCode: string }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<SeatFilter>("all");
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const headId = useId();

  const refresh = useCallback(() => {
    getSeatOverview(orgSlug, productCode, { q: search, filter, cursor: offset ? String(offset) : null, limit: PAGE })
      .then((overview) => setLoad({ status: "ready", overview }))
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 403) setLoad({ status: "forbidden" });
        else setLoad({ status: "error" });
      });
  }, [orgSlug, productCode, search, filter, offset]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const overview = load.status === "ready" ? load.overview : null;
  const members = useMemo(() => overview?.members ?? [], [overview]);
  const total = overview?.seats_total ?? 0;
  const assigned = overview?.seats_assigned ?? 0;
  const available = overview?.seats_available ?? Math.max(total - assigned, 0);
  const included = overview?.seats_included ?? total;
  const additional = overview?.seats_additional ?? 0;
  const optional = overview?.assignment === "optional";
  const full = available <= 0;
  const productName = overview?.display_name ?? productCode;

  const chosen = members.filter((m) => selected.has(m.membership_id));
  const toAssign = chosen.filter((m) => accessOf(m) !== "assigned");
  const toRemove = chosen.filter((m) => accessOf(m) === "assigned");
  const allOnPage = members.length > 0 && members.every((m) => selected.has(m.membership_id));

  function explain(err: unknown, wanted: number): string {
    if (err instanceof ApiError && err.code === "seat_limit_reached") {
      return wanted > 1
        ? `Not enough free seats: ${formatNumber(wanted)} selected, ${formatNumber(available)} free. Nothing was changed - remove access from someone or add seats, then try again.`
        : `All ${formatNumber(total)} seats are in use. Remove access from someone or add seats to give another member access.`;
    }
    return describeError(err);
  }

  async function toggle(member: SeatMember) {
    const has = accessOf(member) === "assigned";
    setPendingId(member.membership_id);
    setProblem(null);
    setNotice(null);
    try {
      if (has) await releaseSeat(orgSlug, productCode, member.membership_id);
      else await assignSeat(orgSlug, productCode, member.membership_id);
      setNotice(has ? `Access removed for ${nameOf(member)}.` : `${nameOf(member)} now has access.`);
      refresh();
    } catch (err) {
      // The table keeps its last known-good state and says why.
      setProblem(explain(err, 1));
    } finally {
      setPendingId(null);
    }
  }

  async function bulk(action: "assign" | "release") {
    const list = action === "assign" ? toAssign : toRemove;
    if (list.length === 0) return;
    setBulkBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const result = await bulkSeats(
        orgSlug,
        productCode,
        action,
        list.map((m) => m.membership_id),
      );
      const n = action === "assign" ? (result.assigned?.length ?? list.length) : (result.released?.length ?? list.length);
      setNotice(action === "assign" ? `Access assigned to ${formatNumber(n)} member${n === 1 ? "" : "s"}.` : `Access removed for ${formatNumber(n)} member${n === 1 ? "" : "s"}.`);
      setSelected(new Set());
      refresh();
    } catch (err) {
      setProblem(explain(err, list.length));
    } finally {
      setBulkBusy(false);
    }
  }

  function pick(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function pickPage(on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const m of members) {
        if (on) next.add(m.membership_id);
        else next.delete(m.membership_id);
      }
      return next;
    });
  }

  function reset() {
    setOffset(0);
    setSelected(new Set());
  }

  if (load.status === "loading") return <LoadingBlock what="seats" />;
  if (load.status === "forbidden") {
    return (
      <div role="alert">
        <EmptyState icon="lock" title="You don't have permission to manage seats for this product." hint="Contact Organization Admin." compact />
      </div>
    );
  }
  if (load.status === "error" || !overview) {
    return (
      <div role="alert">
        <EmptyState icon="alert" title="Couldn't load seats right now." compact />
      </div>
    );
  }

  const membersTotal = overview.members_total ?? members.length;
  const start = overview.offset ?? offset;
  const overLimit = overview.seats_over_limit ?? 0;

  return (
    <div className={local.section}>
      <StatGrid label={`Seats for ${productName}`}>
        <StatCard label="Included" value={formatNumber(included)} icon="box" tone="blue" note="With your plan or trial" />
        <StatCard label="Additional" value={formatNumber(additional)} icon="cart" tone="purple" note="Purchased on top" />
        <StatCard label="Total seats" value={formatNumber(total)} icon="users" tone="green" />
        <StatCard label="Assigned" value={formatNumber(assigned)} icon="userPlus" tone="orange" />
        <StatCard label="Available" value={formatNumber(available)} icon="checkCircle" tone={full ? "red" : "green"} />
      </StatGrid>

      <p className={s.policy}>
        <Badge tone={optional ? "info" : "neutral"}>Manual seat assignment {optional ? "optional" : "required"}</Badge>
        <span className={local.muted}>
          {optional
            ? `Members allowed to use products take a free seat the first time they open ${productName}. You can still assign or remove access here.`
            : `Only members you assign here can open ${productName}.`}
        </span>
      </p>

      {full && <Alert tone="warning">All {formatNumber(total)} seats are in use. Remove access from someone, or add seats, to give another member access.</Alert>}
      {overLimit > 0 && (
        <Alert tone="warning">
          {formatNumber(overLimit)} member{overLimit === 1 ? " holds" : "s hold"} a seat beyond your plan&apos;s seats. They keep access until you remove it from someone.
        </Alert>
      )}
      {problem && (
        <p role="alert" className="w360-error-text">
          {problem}
        </p>
      )}
      {notice && (
        <p role="status" className={s.notice}>
          {notice}
        </p>
      )}

      <div className={s.toolbar}>
        <SearchInput
          label="Search members"
          placeholder="Search by name or email"
          value={search}
          onSearch={(value) => {
            setSearch(value);
            reset();
          }}
        />
        <StatusChips
          label="Show"
          chips={FILTERS}
          value={filter}
          onChange={(value) => {
            setFilter(value);
            reset();
          }}
        />
      </div>

      {selected.size > 0 && (
        <div className={s.bulkBar} role="group" aria-label="Selected members">
          <strong>{formatNumber(selected.size)} selected</strong>
          <Button size="sm" icon="userPlus" onClick={() => void bulk("assign")} disabled={bulkBusy || toAssign.length === 0}>
            Assign access{toAssign.length ? ` (${formatNumber(toAssign.length)})` : ""}
          </Button>
          <Button size="sm" variant="secondary" icon="ban" onClick={() => void bulk("release")} disabled={bulkBusy || toRemove.length === 0}>
            Remove access{toRemove.length ? ` (${formatNumber(toRemove.length)})` : ""}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())} disabled={bulkBusy}>
            Clear selection
          </Button>
        </div>
      )}

      {members.length === 0 ? (
        <div className={kit.tableCard}>
          <EmptyState
            icon="users"
            title={search || filter !== "all" ? "No members match." : "No members to assign yet."}
            hint={search || filter !== "all" ? "Try another search or filter." : "Invite people to your organization first."}
            compact
          />
        </div>
      ) : (
        <div className={kit.tableCard}>
          <div className={kit.tableScroll} role="region" aria-labelledby={headId} tabIndex={0}>
            <table className={kit.dt}>
              <caption id={headId}>Product access for {productName}</caption>
              <thead>
                <tr>
                  <th scope="col" className={s.pickCol}>
                    <input type="checkbox" aria-label="Select every member on this page" checked={allOnPage} onChange={(e) => pickPage(e.target.checked)} />
                  </th>
                  <th scope="col">Member</th>
                  <th scope="col">Access</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => {
                  const access = accessOf(member);
                  const has = access === "assigned";
                  const who = nameOf(member);
                  return (
                    <tr key={member.membership_id}>
                      <td className={s.pickCol}>
                        <input type="checkbox" aria-label={`Select ${who}`} checked={selected.has(member.membership_id)} onChange={(e) => pick(member.membership_id, e.target.checked)} />
                      </td>
                      <td>
                        <span className={s.person}>
                          <span>
                            {who}
                            {member.is_owner && (
                              <>
                                {" "}
                                <Badge tone="neutral">Owner</Badge>
                              </>
                            )}
                          </span>
                          {member.name?.trim() && <span className={local.muted}>{member.email}</span>}
                        </span>
                      </td>
                      <td>
                        {has ? (
                          <Badge tone={member.over_limit ? "warning" : "success"}>{member.over_limit ? "Assigned - over limit" : "Assigned"}</Badge>
                        ) : access === "removed" ? (
                          <Badge tone="danger">Access removed</Badge>
                        ) : (
                          <Badge tone="neutral">{optional ? "Not yet used" : "Not assigned"}</Badge>
                        )}
                      </td>
                      <td>
                        <Button
                          size="sm"
                          variant={has ? "secondary" : "primary"}
                          icon={has ? "ban" : "plus"}
                          onClick={() => void toggle(member)}
                          disabled={bulkBusy || pendingId === member.membership_id || (!has && full)}
                          aria-label={has ? `Remove access for ${who}` : `Assign access to ${who}`}
                        >
                          {has ? "Remove access" : "Assign access"}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {membersTotal > 0 && (
        <div className={s.pager}>
          <span className={local.muted}>
            {formatNumber(membersTotal === 0 ? 0 : start + 1)}-{formatNumber(start + members.length)} of {formatNumber(membersTotal)} members
          </span>
          <Button size="sm" variant="secondary" icon="chevronLeft" disabled={offset === 0} onClick={() => setOffset(Math.max(offset - PAGE, 0))}>
            Previous
          </Button>
          <Button size="sm" variant="secondary" icon="chevronRight" disabled={!overview.has_more} onClick={() => setOffset(offset + PAGE)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
