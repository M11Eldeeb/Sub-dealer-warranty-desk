// The parts replaced on warranty claims, and where each old (defective) part is now. Pure functions, used by the Parts page.
//
// A part counts as replaced when the repair is done (after-repair evidence sent, or the claim closed). A rejected claim counts
// only the parts that had been supplied and received. A cancelled line (never fitted, or a new part sent back unused) does not count.

const DONE = ["repair_submitted", "repair_returned", "closed"];
const SUPPLIED = "Supplied to Sub-Dealer";

export const REPLACED_SELECT =
  "id, claim_number, vin, vehicle_model, work_order_number, dealer_work_order_number, status, parts_received_at, repair_completed_at, closed_at, created_at, defected_part_arrived, branch_id, branches(name), claim_parts(id, name, part_number, qty, status, defected_arrived_at)";

function replacedParts(claim) {
  const parts = (claim.claim_parts || []).filter((p) => p.status !== "Cancelled");
  if (claim.status === "rejected") return claim.parts_received_at ? parts.filter((p) => p.status === SUPPLIED || p.defected_arrived_at) : [];
  return DONE.includes(claim.status) || claim.repair_completed_at ? parts : [];
}

/** Where the old part is. `returned` splits the two groups the page shows; `state` says more for those still at the branch. */
function whereIs(claim, part, item) {
  if (part.defected_arrived_at || claim.defected_part_arrived) return { returned: true, state: "Returned to dealer" };
  if (item?.decision === "pending") return { returned: false, state: "Sent, waiting for the check" };
  if (item?.decision === "not_received") return { returned: false, state: "Not received by dealer" };
  if (claim.status === "closed" || claim.status === "rejected") return { returned: false, state: "Not sent yet" };
  return { returned: false, state: "Claim not closed yet" };
}

/** One row per replaced part line. `items` are defect_return_items with their return (number, status, date). */
export function replacedRows(claims, items) {
  // the newest return request that lists a part decides where it stands (a cancelled request does not count)
  const latest = new Map();
  for (const it of items) {
    if (!it.defect_returns || it.defect_returns.status === "cancelled") continue;
    const have = latest.get(it.part_id);
    if (!have || it.defect_returns.created_at > have.defect_returns.created_at) latest.set(it.part_id, it);
  }
  const rows = [];
  for (const c of claims) {
    for (const p of replacedParts(c)) {
      const item = latest.get(p.id);
      rows.push({
        id: p.id,
        claimId: c.id,
        claim: c.claim_number,
        wo: c.dealer_work_order_number || c.work_order_number || "",
        vin: c.vin || "",
        model: c.vehicle_model || "Unknown model",
        branchId: c.branch_id,
        branch: c.branches?.name || "",
        name: String(p.name || "").trim(),
        number: p.part_number || "",
        qty: Number(p.qty) || 1,
        date: c.repair_completed_at || c.closed_at || c.parts_received_at || c.created_at,
        returnNumber: item?.defect_returns?.return_number || "",
        returnId: item?.return_id || "",
        ...whereIs(c, p, item),
      });
    }
  }
  return rows.sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.name.localeCompare(b.name));
}

/** Parts counted by quantity, not by line: a line "× 2" is two parts. */
export const pieces = (rows) => rows.reduce((s, r) => s + r.qty, 0);

/** Pieces added up per value of `key`, biggest first: [{ label, value }]. */
function top(rows, key, limit) {
  const map = new Map();
  for (const r of rows) {
    const label = key(r);
    map.set(label, (map.get(label) || 0) + r.qty);
  }
  return [...map].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label)).slice(0, limit);
}

/** "2026-12" in Saudi time. */
export const monthKey = (iso) => new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 7);

/** The first month of a period of `n` months that ends this month (null for all time). */
export function sinceMonth(n, now = new Date()) {
  if (!n) return null;
  const [y, m] = monthKey(now.toISOString()).split("-").map(Number);
  return new Date(Date.UTC(y, m - n, 1)).toISOString().slice(0, 7);
}

export function replacedStats(rows, now = new Date()) {
  const total = pieces(rows);
  const returned = pieces(rows.filter((r) => r.returned));
  const months = Array.from({ length: 6 }, (_, i) => sinceMonth(6 - i, now));
  return {
    total,
    returned,
    held: total - returned,
    rate: total ? returned / total : null,
    claims: new Set(rows.map((r) => r.claimId)).size,
    kinds: new Set(rows.map((r) => r.name.toUpperCase())).size,
    months: months.map((key) => ({ key, value: pieces(rows.filter((r) => monthKey(r.date) === key)) })),
    topParts: top(rows, (r) => r.name.toUpperCase(), 8),
    models: top(rows, (r) => r.model, 8),
    branches: top(rows, (r) => r.branch, 20).map((b) => ({ ...b, returned: pieces(rows.filter((r) => r.branch === b.label && r.returned)) })),
  };
}
