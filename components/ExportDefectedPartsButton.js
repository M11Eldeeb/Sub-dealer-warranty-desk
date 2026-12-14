"use client";
import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Download, Loader2, ChevronDown } from "lucide-react";

// The defective parts a sub-dealer owes the dealer: parts of closed claims, and of rejected claims whose parts had been supplied
// (the same rule as the "New return request" page).
const ELIGIBLE = ["closed", "rejected"];
const SUPPLIED = "Supplied to Sub-Dealer";
const owed = (claim) => (claim.status === "rejected" ? (claim.parts_received_at ? claim.claim_parts.filter((p) => p.status === SUPPLIED || p.defected_arrived_at) : []) : claim.claim_parts.filter((p) => p.status !== "Cancelled"));

const CHOICES = [
  { key: "all", label: "All parts", hint: "Every defective part, returned or not", file: "all" },
  { key: "returned", label: "Returned parts", hint: "Arrived at the dealer branch", file: "returned" },
  { key: "pending", label: "Not returned yet", hint: "Not sent, waiting for the check, or not received", file: "not-returned-yet" },
];

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { timeZone: "Asia/Riyadh", day: "numeric", month: "short", year: "numeric" }) : "");

/** Reads a table page by page (the database returns at most 1000 rows a call). */
async function readAll(build) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

/** Export data: all defective parts, only those already returned, or only those not returned yet, as an Excel file. */
export default function ExportDefectedPartsButton() {
  const supabase = createClient();
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(null);
  const [error, setError] = useState("");
  const box = useRef(null);

  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      if (box.current && !box.current.contains(e.target)) setOpen(false);
    };
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const run = async (choice) => {
    if (working) return;
    setWorking(choice.key);
    setError("");
    try {
      const [claims, items] = await Promise.all([
        readAll(() =>
          supabase
            .from("claims")
            .select("id, claim_number, vin, work_order_number, dealer_work_order_number, status, parts_received_at, created_at, branches(name), claim_parts(id, name, part_number, qty, status, defected_arrived_at)")
            .eq("kind", "claim")
            .in("status", ELIGIBLE)
            .order("created_at", { ascending: false })
        ),
        readAll(() => supabase.from("defect_return_items").select("id, part_id, decision, decided_at, defect_returns(return_number, status, created_at)").order("id")),
      ]);

      // the newest return that lists each part decides where the part stands (a cancelled request does not count)
      const latest = new Map();
      for (const it of items) {
        if (!it.defect_returns || it.defect_returns.status === "cancelled") continue;
        const have = latest.get(it.part_id);
        if (!have || it.defect_returns.created_at > have.defect_returns.created_at) latest.set(it.part_id, it);
      }

      const rows = [];
      for (const claim of claims) {
        for (const p of owed(claim)) {
          const it = latest.get(p.id);
          const arrived = !!p.defected_arrived_at;
          const state = arrived ? "Returned" : it?.decision === "pending" ? "Sent, waiting for the check" : it?.decision === "not_received" ? "Not received, send again" : "Not sent yet";
          if (choice.key === "returned" && !arrived) continue;
          if (choice.key === "pending" && arrived) continue;
          rows.push({
            Branch: claim.branches?.name || "",
            "Claim #": claim.claim_number,
            "Work order #": claim.work_order_number || "",
            "Dealer WO#": claim.dealer_work_order_number || "",
            VIN: claim.vin || "",
            "Claim status": claim.status === "closed" ? "Closed" : "Rejected",
            "Part name": p.name,
            "Part number": p.part_number || "",
            Qty: p.qty,
            "Return status": state,
            "Return #": it?.defect_returns?.return_number || "",
            "Sent on": it ? day(it.defect_returns.created_at) : "",
            "Arrived on": day(p.defected_arrived_at),
          });
        }
      }
      if (rows.length === 0) {
        setError(choice.key === "returned" ? "No part has been returned yet." : choice.key === "pending" ? "Every part has been returned." : "There are no parts to export.");
        return;
      }
      rows.sort((a, b) => a.Branch.localeCompare(b.Branch) || a["Claim #"].localeCompare(b["Claim #"]) || a["Part name"].localeCompare(b["Part name"]));

      const XLSX = await import("xlsx");
      const sheet = XLSX.utils.json_to_sheet(rows);
      sheet["!cols"] = [{ wch: 20 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 20 }, { wch: 12 }, { wch: 30 }, { wch: 16 }, { wch: 6 }, { wch: 26 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
      sheet["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: 12 } }) };
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, "Defected parts");
      XLSX.writeFile(book, `defected-parts-${choice.file}-${new Date().toISOString().slice(0, 10)}.xlsx`);
      setOpen(false);
    } catch (e) {
      setError(e.message || "The export failed.");
    } finally {
      setWorking(null);
    }
  };

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center gap-1.5 px-4 py-2 rounded-lg font-bold text-xs text-[#111111] bg-white border border-[#E0E0E0] hover:border-[#111111] transition-colors"
      >
        <Download size={14} /> Export data <ChevronDown size={13} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-[#E0E0E0] bg-white p-1.5 shadow-lg">
          {CHOICES.map((c) => (
            <button
              key={c.key}
              role="menuitem"
              type="button"
              disabled={!!working}
              onClick={() => run(c)}
              className="w-full flex items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-[#F4F4F4] disabled:opacity-60"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-[#111111]">{c.label}</span>
                <span className="block text-[0.6875rem] text-[#6E6E6E]">{c.hint}</span>
              </span>
              {working === c.key && <Loader2 size={14} className="animate-spin text-[#6E6E6E]" />}
            </button>
          ))}
          {error && <div className="mx-1 mt-1 mb-0.5 rounded-md bg-[#FAE4E2] px-2.5 py-1.5 text-xs text-[#B23A32]">{error}</div>}
          <div className="px-3 pt-1 pb-1.5 text-[0.6875rem] text-[#6E6E6E]">Downloads an Excel file.</div>
        </div>
      )}
    </div>
  );
}
