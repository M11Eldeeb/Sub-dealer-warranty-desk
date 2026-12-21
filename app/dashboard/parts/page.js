"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { usePageTitle } from "@/lib/use-page-title";
import { createClient } from "@/lib/supabase/client";
import { LoadingShell, Header, Tabs } from "@/components/ui";
import { ResponsiveRows, Chip, SCRAP, scrapReason } from "@/components/defect-returns";
import ExportDefectedPartsButton from "@/components/ExportDefectedPartsButton";
import { ColumnChart, HBars, Ring, CountUp, monthLabel } from "@/components/charts";
import { REPLACED_SELECT, replacedRows, replacedStats, pieces, monthKey, sinceMonth } from "@/lib/replaced-parts";
import { Search, Cog, Undo2, Warehouse, Wrench, PackageOpen } from "lucide-react";

const PERIODS = [
  [0, "All time"],
  [1, "This month"],
  [3, "3 months"],
  [6, "6 months"],
  [12, "1 year"],
];
const PAGE = 50;
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { timeZone: "Asia/Riyadh", day: "numeric", month: "short", year: "numeric" });
const dateText = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

/** The day the claim's parts can be scrapped (the self-audit rule: Verification Date + 90 days), and where it stands. */
function ScrapCell({ info, loading }) {
  if (loading) return <span className="skeleton inline-block h-4 w-20 rounded" role="status" aria-label="Reading the scrap dates" />;
  if (!info) return <span className="text-xs text-[#6E6E6E]">—</span>;
  const ok = info.status === "can_scrap" || info.status === "already_scrapped";
  return (
    <div className="flex flex-col gap-1 sm:items-start items-end">
      {info.eligible_on && <span className="text-xs font-semibold whitespace-nowrap">{dateText(info.eligible_on)}</span>}
      {ok ? (
        <Chip spec={{ ...SCRAP.yes, label: info.status === "already_scrapped" ? "Already scrapped" : SCRAP.yes.label }} />
      ) : (
        <span className="text-[0.6875rem] text-[#6E6E6E] max-w-[14rem] sm:text-left text-right">{info.status === "not_yet" ? `Verified ${dateText(info.verification_date)}` : scrapReason(info)}</span>
      )}
    </div>
  );
}

const STATE_CHIP = {
  "Returned to dealer": { color: "#2E7D46", bg: "#E5F3E8" },
  "Sent, waiting for the check": { color: "#5B4FB0", bg: "#EAE7FA" },
  "Not received by dealer": { color: "#B23A32", bg: "#FAE4E2" },
  "Not sent yet": { color: "#A84917", bg: "#FDEBE0" },
  "Claim not closed yet": { color: "#696969", bg: "#F1F2F4" },
};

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

function Card({ title, subtitle, children, className = "" }) {
  return (
    <section className={`bg-white border border-[#ECECEC] rounded-[1.25rem] p-5 min-w-0 ${className}`}>
      <h2 className="text-sm font-bold text-[#111111]">{title}</h2>
      {subtitle && <p className="mt-0.5 text-xs text-[#6E6E6E]">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Tile({ label, value, note, tint, Icon }) {
  return (
    <div className="tint rounded-[1.25rem] p-5" style={{ "--tint": tint }}>
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-[#4D4D4D]">{label}</span>
        <span className="w-8 h-8 rounded-xl flex items-center justify-center" style={{ color: tint, background: `color-mix(in srgb, ${tint} 16%, transparent)` }}>
          <Icon size={16} aria-hidden="true" />
        </span>
      </div>
      <div className="mt-3 text-[1.6rem] leading-none font-black text-[#111111]">
        <CountUp value={value} />
      </div>
      <div className="mt-2 text-xs text-[#6E6E6E]">{note}</div>
    </div>
  );
}

/** Parts replaced on warranty claims: the numbers, and every part with where its old one is now. */
export default function ReplacedPartsPage() {
  usePageTitle("Parts");
  const router = useRouter();
  const supabase = createClient();
  const [profile, setProfile] = useState(null);
  const [all, setAll] = useState(null);
  const [error, setError] = useState("");
  const [period, setPeriod] = useState(0);
  const [branch, setBranch] = useState("");
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [scrap, setScrap] = useState(undefined); // undefined = reading, null = could not be read, otherwise { claimId: answer }
  const list = useRef(null);

  // the scrap dates come from the self-audit system, so they fill in after the list is already showing
  const loadScrap = async (ids) => {
    try {
      const res = await fetch("/api/parts/scrap-status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }), cache: "no-store" });
      if (!res.ok) throw new Error();
      setScrap((await res.json()).claims || {});
    } catch {
      setScrap(null);
    }
  };

  useEffect(() => {
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return router.push("/login");
      const { data: prof } = await supabase.from("profiles").select("*").eq("id", user.id).single();
      if (!prof || !["sub_dealer", "dealer", "admin", "manager"].includes(prof.role)) return router.push("/");
      setProfile(prof);
      try {
        const [claims, items] = await Promise.all([
          readAll(() => supabase.from("claims").select(REPLACED_SELECT).eq("kind", "claim").order("created_at", { ascending: false })),
          readAll(() => supabase.from("defect_return_items").select("id, part_id, return_id, decision, defect_returns(return_number, status, created_at)").order("id")),
        ]);
        const rows = replacedRows(claims, items);
        setAll(rows);
        if (["dealer", "admin", "manager"].includes(prof.role)) loadScrap([...new Set(rows.map((r) => r.claimId))]);
      } catch (e) {
        setError(e.message || "The parts could not be read.");
        setAll([]);
      }
    })();
  }, []);

  const signOut = async () => {
    await supabase.auth.signOut();
    router.push("/login");
  };

  const branches = useMemo(() => [...new Map((all || []).map((r) => [r.branchId, r.branch]))].sort((a, b) => a[1].localeCompare(b[1])), [all]);
  // the period and branch apply to everything; the tabs and search only to the list
  const scoped = useMemo(() => {
    const since = sinceMonth(period);
    return (all || []).filter((r) => (!branch || r.branchId === branch) && (!since || monthKey(r.date) >= since));
  }, [all, period, branch]);
  const stats = useMemo(() => replacedStats(scoped), [scoped]);

  if (!all || !profile) return <LoadingShell />;

  const q = query.trim().toLowerCase();
  const listed = scoped.filter(
    (r) => (tab === "all" || r.returned === (tab === "returned")) && (!q || [r.name, r.number, r.claim, r.wo, r.vin, r.model, r.branch, r.returnNumber].some((v) => v.toLowerCase().includes(q)))
  );
  // a click on a chart filters the list below it
  const show = (next) => {
    if (next.tab !== undefined) setTab(next.tab);
    setQuery(next.query ?? "");
    setShown(PAGE);
    list.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const showScrap = ["dealer", "admin", "manager"].includes(profile.role);
  const columns = [
    {
      key: "part",
      label: "Part",
      cardTitle: true,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#111111]">{r.name}</div>
          <div className="font-mono text-xs text-[#6E6E6E]">
            {r.number} × {r.qty}
          </div>
        </div>
      ),
    },
    {
      key: "claim",
      label: "Claim",
      render: (r) => (
        <Link href={`/claims/${r.claimId}`} className="font-mono text-xs text-[#111111] hover:text-[#E4002B] hover:underline">
          {r.claim}
          {r.wo && <span className="block text-[#6E6E6E]">{r.wo}</span>}
        </Link>
      ),
    },
    {
      key: "vehicle",
      label: "Vehicle",
      render: (r) => (
        <div>
          <div className="text-xs text-[#111111]">{r.model}</div>
          <div className="font-mono text-[0.6875rem] text-[#6E6E6E] break-all">{r.vin}</div>
        </div>
      ),
    },
    { key: "branch", label: "Branch", render: (r) => <span className="text-xs">{r.branch}</span> },
    { key: "date", label: "Replaced", render: (r) => <span className="text-xs whitespace-nowrap">{day(r.date)}</span> },
    {
      key: "state",
      label: "Old part",
      render: (r) => (
        <div>
          <Chip spec={{ label: r.state, ...STATE_CHIP[r.state] }} />
          {r.returnNumber && (
            <Link href={`/defect-returns/${r.returnId}`} className="block mt-1 font-mono text-[0.6875rem] text-[#6E6E6E] hover:underline">
              {r.returnNumber}
            </Link>
          )}
        </div>
      ),
    },
    ...(showScrap ? [{ key: "scrap", label: "Scrap date", render: (r) => <ScrapCell loading={scrap === undefined} info={scrap?.[r.claimId]} /> }] : []),
  ];
  const pill = (active) => `px-3 py-1.5 rounded-full text-xs font-bold transition-colors ${active ? "bg-[#111111] text-white" : "bg-white border border-[#E0E0E0] text-[#4D4D4D] hover:border-[#111111]"}`;

  return (
    <div className="min-h-screen bg-[#F4F4F4]">
      <Header profile={profile} onSignOut={signOut} />
      <div role="main" className="max-w-6xl mx-auto px-4 sm:px-6 py-5 sm:py-6 page-in">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-[#111111] mb-1">Parts</h1>
            <p className="text-sm text-[#6E6E6E]">Every part replaced on warranty claims, and whether the old part is back at the dealer or still at the sub-dealer.</p>
          </div>
          <div className="shrink-0">
            <ExportDefectedPartsButton />
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap mb-4">
          <div role="radiogroup" aria-label="Period" className="flex gap-1.5 flex-wrap">
            {PERIODS.map(([n, label]) => (
              <button key={n} type="button" role="radio" aria-checked={period === n} onClick={() => { setPeriod(n); setShown(PAGE); }} className={pill(period === n)}>
                {label}
              </button>
            ))}
          </div>
          {branches.length > 1 && (
            <select aria-label="Branch" value={branch} onChange={(e) => { setBranch(e.target.value); setShown(PAGE); }} className="input text-xs w-auto sm:ml-auto">
              <option value="">All branches</option>
              {branches.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </div>

        {error && <div className="text-xs text-[#B23A32] bg-[#FAE4E2] border border-[#F2C9A8] rounded p-2 mb-3">{error}</div>}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
          <Tile label="Parts replaced" value={stats.total} note={`${stats.claims} claim${stats.claims === 1 ? "" : "s"}`} tint="#E4002B" Icon={Wrench} />
          <Tile label="Returned to dealer" value={stats.returned} note="Old part arrived" tint="#2E9E5B" Icon={Undo2} />
          <Tile label="Still with sub-dealer" value={stats.held} note="Old part not back yet" tint="#C77700" Icon={Warehouse} />
          <Tile label="Different parts" value={stats.kinds} note="By part name" tint="#5B4FB0" Icon={Cog} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 mb-3">
          <Card title="Returned so far" subtitle="Share of replaced parts back at the dealer">
            <div className="flex items-center justify-center gap-5 flex-wrap">
              <Ring value={stats.rate} color="#2E9E5B" restColor="#C77700" label="Returned" onSelect={(key) => show({ tab: key === "share" ? "returned" : "held" })} />
              <ul className="text-xs space-y-1.5">
                <li className="flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full bg-[#2E9E5B]" /> Returned: <b>{stats.returned}</b></li>
                <li className="flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full bg-[#C77700]" /> With sub-dealer: <b>{stats.held}</b></li>
              </ul>
            </div>
          </Card>
          <Card title="Replaced per month" subtitle="Last 6 months, pieces" className="lg:col-span-2">
            <ColumnChart data={stats.months.map((m) => ({ label: monthLabel(m.key), value: m.value }))} ariaLabel="Parts replaced per month" />
          </Card>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 mb-3">
          <Card title="Most replaced parts" subtitle="Click one to list it">
            <HBars rows={stats.topParts} onSelect={(r) => show({ tab: "all", query: r.label })} />
          </Card>
          <Card title="By vehicle model" subtitle="Click one to list its parts">
            <HBars rows={stats.models} color="#5B4FB0" onSelect={(r) => show({ tab: "all", query: r.label })} />
          </Card>
          <Card title="By branch" subtitle="Returned out of replaced">
            {stats.branches.length === 0 ? (
              <p className="text-sm text-[#6E6E6E]">Nothing yet.</p>
            ) : (
              <ul className="space-y-2.5">
                {stats.branches.map((b) => (
                  <li key={b.label}>
                    <div className="flex items-baseline justify-between gap-3 text-xs">
                      <span className="font-semibold text-[#262626] truncate">{b.label}</span>
                      <span className="font-bold text-[#111111] tabular-nums shrink-0">
                        {b.returned} / {b.value}
                      </span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-[#C77700] overflow-hidden" aria-hidden="true">
                      <div className="h-full bg-[#2E9E5B]" style={{ width: `${(b.returned / b.value) * 100}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div ref={list} className="pt-3">
          <div className="flex items-center justify-between mb-3 flex-wrap gap-3">
            <Tabs
              value={tab}
              onChange={(key) => { setTab(key); setShown(PAGE); }}
              layoutId="parts-tab-pill"
              tabs={[
                { key: "all", label: "All parts", count: pieces(scoped) },
                { key: "returned", label: "Returned to dealer", count: pieces(scoped.filter((r) => r.returned)) },
                { key: "held", label: "With sub-dealer", count: pieces(scoped.filter((r) => !r.returned)) },
              ]}
            />
            <div className="relative w-full sm:w-auto">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#6E6E6E]" />
              <input
                value={query}
                onChange={(e) => { setQuery(e.target.value); setShown(PAGE); }}
                aria-label="Search parts"
                placeholder="Search part, claim, WO#, VIN, model..."
                className="pl-8 pr-3 py-3 sm:py-2 rounded-lg border border-[#E0E0E0] text-sm bg-white outline-none focus:border-[#E4002B] w-full sm:w-72"
              />
            </div>
          </div>

          {listed.length === 0 ? (
            <div className="text-center py-16 text-[#6E6E6E]">
              <PackageOpen className="mx-auto mb-2" size={24} />
              No parts here.
            </div>
          ) : (
            <>
              <ResponsiveRows columns={columns} rows={listed.slice(0, shown)} rowKey={(r) => r.id} />
              {listed.length > shown && (
                <button type="button" onClick={() => setShown((n) => n + PAGE)} className="mt-3 mx-auto block px-4 py-2 rounded-full border border-[#111111] text-xs font-bold text-[#111111] hover:bg-white">
                  Show more ({listed.length - shown} left)
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
