"use client";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Plus, Loader2, Search, X } from "lucide-react";

const SUPPLIED = "Supplied to Sub-Dealer";
// same rule as a new return: every part of a closed claim; only the supplied and received parts of a rejected one
const owed = (claim) => {
  const parts = claim.claim_parts.filter((p) => p.status !== "Cancelled");
  if (claim.status === "rejected") return claim.parts_received_at ? parts.filter((p) => p.status === SUPPLIED) : [];
  return parts;
};

/** For the warranty officers: put more parts of the same branch into a return that already exists. */
export default function AddReturnParts({ ret, onAdded }) {
  const supabase = createClient();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState(null); // null while reading
  const [picked, setPicked] = useState(new Set());
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    setRows(null);
    setPicked(new Set());
    setQuery("");
    setError("");
    const [claims, items] = await Promise.all([
      supabase
        .from("claims")
        .select("id, claim_number, vin, work_order_number, dealer_work_order_number, status, parts_received_at, claim_parts(id, name, part_number, qty, status, defected_arrived_at)")
        .eq("kind", "claim")
        .eq("branch_id", ret.branch_id)
        .in("status", ["closed", "rejected"])
        .order("created_at", { ascending: false }),
      supabase.from("defect_return_items").select("part_id, return_id, decision, defect_returns(status, return_number)").in("decision", ["pending", "not_received"]),
    ]);
    if (claims.error || items.error) {
      setRows([]);
      return setError((claims.error || items.error).message);
    }
    const inThis = new Set(ret.defect_return_items.map((i) => i.part_id));
    const waiting = new Set(items.data.filter((i) => i.decision === "pending" && i.defect_returns?.status === "submitted").map((i) => i.part_id));
    const missed = new Map(items.data.filter((i) => i.decision === "not_received").map((i) => [i.part_id, i.defect_returns?.return_number]));
    setRows(
      claims.data.flatMap((c) =>
        owed(c)
          .filter((p) => !p.defected_arrived_at && !inThis.has(p.id) && !waiting.has(p.id))
          .map((p) => ({ ...p, claim: c, missedIn: missed.get(p.id) || null }))
      )
    );
  };

  const toggle = (id) =>
    setPicked((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const add = async () => {
    if (!picked.size || busy) return;
    setBusy(true);
    setError("");
    const { data: count, error: rpcError } = await supabase.rpc("add_defect_return_parts", { p_return: ret.id, p_part_ids: [...picked] });
    if (rpcError) {
      setBusy(false);
      return setError(rpcError.message);
    }
    await onAdded(count);
    setBusy(false);
    setOpen(false);
  };

  if (!open)
    return (
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          load();
        }}
        className="flex items-center gap-1.5 px-4 py-2 rounded-md border border-[#111111] text-xs font-bold text-[#111111] bg-white hover:bg-[#F1F2F4] transition-colors"
      >
        <Plus size={14} /> Add parts to this return
      </button>
    );

  const q = query.trim().toLowerCase();
  const shown = (rows || []).filter(
    (r) => !q || [r.name, r.part_number, r.claim.claim_number, r.claim.work_order_number, r.claim.dealer_work_order_number, r.claim.vin].some((v) => (v || "").toLowerCase().includes(q))
  );

  return (
    <section className="note-in bg-white border border-[#E0E0E0] rounded-lg p-4 sm:p-5" aria-label="Add parts">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 className="text-sm font-bold text-[#111111]">Add parts to this return</h2>
        <button type="button" onClick={() => setOpen(false)} disabled={busy} aria-label="Close" className="tap-auto tap-icon p-1.5 rounded-md text-[#6E6E6E] hover:bg-[#F1F2F4]">
          <X size={15} />
        </button>
      </div>

      {rows === null ? (
        <p className="flex items-center gap-2 text-sm text-[#6E6E6E]" role="status">
          <Loader2 size={14} className="animate-spin" /> Reading the parts…
        </p>
      ) : rows.length === 0 ? (
        !error && <p className="text-sm text-[#6E6E6E]">No other part of {ret.branches?.name} is waiting to be returned. A part shows here once its claim is closed, or rejected after the part was supplied and marked as arrived.</p>
      ) : (
        <>
          <div className="relative mb-2">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#6E6E6E]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search parts to add"
              placeholder="Search claim, work order, VIN or part..."
              className="pl-8 pr-3 py-3 sm:py-2 rounded-lg border border-[#E0E0E0] text-sm bg-white outline-none focus:border-[#E4002B] w-full"
            />
          </div>
          <ul className="space-y-1.5 max-h-80 overflow-y-auto">
            {shown.map((r) => (
              <li key={r.id}>
                <label className={`flex items-start gap-3 rounded-lg border p-2.5 cursor-pointer transition-colors ${picked.has(r.id) ? "border-[#E4002B] ring-1 ring-[#E4002B]" : "border-[#E0E0E0] hover:border-[#111111]"}`}>
                  <input type="checkbox" className="accent-[#E4002B] w-5 h-5 mt-0.5 shrink-0" checked={picked.has(r.id)} onChange={() => toggle(r.id)} disabled={busy} />
                  <span className="min-w-0 text-sm">
                    <span className="font-semibold text-[#111111] break-words">{r.name}</span>
                    {r.missedIn && <span className="ml-2 px-1.5 py-0.5 rounded bg-[#FAE4E2] text-[0.6875rem] font-bold text-[#B23A32] whitespace-nowrap">Not received in {r.missedIn}</span>}
                    <span className="block font-mono text-xs text-[#6E6E6E] break-words">
                      {[r.part_number, `× ${r.qty}`, r.claim.claim_number, r.claim.work_order_number, r.claim.dealer_work_order_number, r.claim.vin].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </label>
              </li>
            ))}
            {shown.length === 0 && <li className="py-6 text-center text-sm text-[#6E6E6E]">No part matches your search.</li>}
          </ul>
          <button type="button" onClick={add} disabled={!picked.size || busy} className="mt-3 flex items-center gap-1.5 px-4 py-2.5 rounded-md bg-[#E4002B] hover:bg-[#B8001F] text-white text-xs font-bold disabled:bg-[#D0D0D0] disabled:opacity-60 disabled:cursor-not-allowed transition-colors">
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={14} />} Add {picked.size || ""} part{picked.size === 1 ? "" : "s"}
          </button>
        </>
      )}

      {error && (
        <p role="alert" className="note-in text-sm text-[#B23A32] mt-3">
          {error}
        </p>
      )}
    </section>
  );
}
