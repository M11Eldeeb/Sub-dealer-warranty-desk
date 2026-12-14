"use client";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { CheckCircle2, Loader2 } from "lucide-react";

const BTN = "px-2.5 py-1.5 rounded font-bold text-[0.6875rem] disabled:opacity-40 disabled:cursor-not-allowed";

/**
 * "Confirm receipt" for a new part the sub-dealer sent back (dealer, admin, parts team). Then says what happens to the line:
 * not needed any more (it is ignored from then on), or the correct part has to be sent.
 */
export default function ConfirmPartReturn({ partId, onDone, onError }) {
  const supabase = createClient();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(null);

  const confirm = async (needsReplacement) => {
    if (busy !== null) return;
    setBusy(needsReplacement);
    const { error } = await supabase.rpc("confirm_part_return", { p_part: partId, p_needs_replacement: needsReplacement });
    setBusy(null);
    if (error) return onError(error.message);
    onError("");
    setAsking(false);
    await onDone();
  };

  if (!asking)
    return (
      <button type="button" onClick={() => setAsking(true)} className={`${BTN} flex items-center gap-1 text-white bg-[#2E7D46] hover:bg-[#256638]`}>
        <CheckCircle2 size={12} /> Confirm receipt
      </button>
    );

  return (
    <div className="w-full space-y-1.5">
      <div className="text-xs font-bold text-[#111111]">The part is back. What happens now?</div>
      <div className="flex gap-2 flex-wrap">
        <button type="button" disabled={busy !== null} onClick={() => confirm(false)} className={`${BTN} flex items-center gap-1 text-white bg-[#2E7D46] hover:bg-[#256638]`}>
          {busy === false && <Loader2 size={11} className="animate-spin" />} Not needed, remove it
        </button>
        <button type="button" disabled={busy !== null} onClick={() => confirm(true)} className={`${BTN} flex items-center gap-1 text-white bg-[#5B4FB0] hover:bg-[#4A3F9A]`}>
          {busy === true && <Loader2 size={11} className="animate-spin" />} Wrong part, send the correct one
        </button>
        <button type="button" disabled={busy !== null} onClick={() => setAsking(false)} className={`${BTN} text-[#6E6E6E] hover:bg-white`}>
          Cancel
        </button>
      </div>
    </div>
  );
}
