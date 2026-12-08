// טיסות: סורקים רק כשענת כאן. כניסה לאפליקציה קוראת לפונקציה הזו, והיא מפעילה את הסורק ב-GitHub Actions.
// מפעילה לכל היותר פעם ב-40 דקות, ולא כשהסריקה האחרונה טרייה משעה. בלי מפתח: רק מסמנת שענת כאן.
// מפתח: TISOT_GITHUB_TOKEN (fine-grained, Actions: read/write על Anat1969/Tisot-GH). אם חסר, מנסה את CGH_GITHUB_TOKEN.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization, apikey", "access-control-allow-methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json; charset=utf-8" } });
const ago = (t: string | null) => (t ? Date.now() - new Date(t).getTime() : Infinity);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const { data: st } = await db.rpc("tisot_wake");
    if (ago(st?.last_run) < 60 * 6e4) return json({ scanning: false, reason: "fresh", state: st });
    if (ago(st?.dispatch_at) < 40 * 6e4) return json({ scanning: ago(st?.dispatch_at) < 12 * 6e4, reason: "already", state: st });
    const token = Deno.env.get("TISOT_GITHUB_TOKEN") ?? Deno.env.get("CGH_GITHUB_TOKEN");
    if (!token) return json({ scanning: false, reason: "no-token", state: st });
    const r = await fetch("https://api.github.com/repos/Anat1969/Tisot-GH/actions/workflows/scan.yml/dispatches", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "tisot-wake", "x-github-api-version": "2022-11-28" },
      body: JSON.stringify({ ref: "main" }),
    });
    if (r.status !== 204) return json({ scanning: false, reason: `github-${r.status}`, state: st });
    await db.from("tisot_state").update({ dispatch_at: new Date().toISOString() }).eq("id", 1);
    return json({ scanning: true, reason: "started", state: { ...st, dispatch_at: new Date().toISOString() } });
  } catch (e) {
    return json({ scanning: false, reason: String((e as Error).message ?? e) }, 500);
  }
});
