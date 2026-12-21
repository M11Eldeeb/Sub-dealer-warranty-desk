import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getScrapForClaims } from "@/lib/self-audit-scrap";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * When can the parts of these claims be scrapped? Dealer, admin and manager only (the Parts page).
 * POST { ids: [claimId, ...] } -> { claims: { [claimId]: { status, verification_date, eligible_on, batch_status, ... } } }
 */
export async function POST(request) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!["dealer", "admin", "manager"].includes(profile?.role)) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

  const body = (await request.json().catch(() => ({}))) || {};
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).filter((x) => typeof x === "string"))].slice(0, 1000);
  if (ids.length === 0) return NextResponse.json({ claims: {} });

  const claims = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from("claims").select("id, dealer_work_order_number, vin, gws_claim_id").in("id", ids.slice(i, i + 100));
    if (error) return NextResponse.json({ error: "Could not read the claims." }, { status: 500 });
    claims.push(...(data || []));
  }

  const { byKey, error } = await getScrapForClaims(claims);
  if (error) return NextResponse.json({ error }, { status: 502 });
  return NextResponse.json({ claims: byKey });
}
