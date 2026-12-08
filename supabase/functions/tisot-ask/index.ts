// טיסות: חיפוש לפי צורך. ענת כותבת מה היא רוצה ("סוף השבוע הזה, חגיגות כריסמס וקרבה לסקי"),
// האפליקציה שולחת את היעדים שיש להם טיסה בחלון הזמן, עם המחיר מהרדאר, ו-Gemini החינמי בוחר, מנמק ובונה מסלול.
// המחירים והתאריכים הם עובדה מהרדאר. ההתאמה, הסיפור והמסלול הם הערכה של AI, ומסומנים כך באפליקציה.
// התשובה נשמרת ב-tisot_asks לפי הבקשה, כדי שאותה שאלה לא תעלה פעמיים. לכל היותר 20 תשובות חדשות בשעה.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization, apikey", "access-control-allow-methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json; charset=utf-8" } });
const MODELS = ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-2.5-flash", "gemini-2.0-flash"];

const SYSTEM = `אתה מתכנן טיולים קצרים מתל אביב, שמכיר לעומק את ערי אירופה והמזרח הקרוב, את העונות ואת האירועים שלהן.
מקבלים בקשה חופשית, חלון זמן, ורשימת יעדים שיש אליהם טיסה בחלון הזה, עם מחיר. בוחרים רק מתוך הרשימה.
כתוב בעברית טבעית, קצרה ומקצועית. בלי אמוג'י ובלי סימני קריאה. בלי קלישאות של עלון תיירות. עדיף פרט מוחשי אחד על שלושה שמות תואר.
אמת לפני הכול: רק אירועים ומקומות שקיימים באמת בתאריכים האלה. אם אינך בטוח שאירוע מתקיים בתאריך, כתוב "כדאי לבדוק". אל תמציא.
התאמה נמדדת מול כל אחד מחלקי הבקשה בנפרד. אם יעד עונה רק על חלק, אמור על איזה חלק לא.
החזר JSON בלבד, במבנה הזה בדיוק:
{
 "title": "כותרת של 4 עד 8 מילים שאומרת את התשובה, לא את השאלה",
 "story": "שלושה עד ארבעה משפטים: מה הבקשה דורשת, איזה יעד עונה עליה הכי טוב ולמה, ומה המחיר",
 "needs": ["חלק אחד של הבקשה במילה או שתיים"],
 "picks": [{"code": "XXX", "fit": 0, "why": "משפט אחד: למה זה מתאים לבקשה", "meets": ["החלקים שהיעד עונה עליהם, בדיוק כפי שהם ב-needs"], "miss": "מה חסר, או ריק"}],
 "plan": {"code": "XXX", "days": [{"title": "כותרת היום", "stops": [{"name": "שם בעברית", "local": "השם בשפת המקום או באנגלית, כמו בוויקיפדיה", "lat": 0, "lng": 0, "when": "בוקר|צהריים|אחר הצהריים|ערב", "kind": "אירוע|סקי|טבע|תרבות|אוכל|לינה", "mins": 60, "note": "מה עושים שם, ולמה זה עונה על הבקשה", "need": "החלק בבקשה שהעצירה עונה עליו, מתוך needs, או ריק"}]}]}
}
כללים: 3 עד 5 יעדים ב-picks, מסודרים לפי fit (0 עד 100). המסלול (plan) הוא ליעד שמבקשים בשדה focus, ואם אין, ליעד הראשון.
מספר הימים במסלול לפי מספר הלילות ועוד אחד, לכל היותר 4. 3 עד 5 עצירות ביום, מסודרות לפי קרבה וזמן, עם קואורדינטות מדויקות.
טיול יום מחוץ לעיר (למשל לאתר סקי) מותר, ואז ציין בהערה כמה זמן הנסיעה ובמה.`;

async function gemini(prompt: string) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new Error("חסר GEMINI_API_KEY");
  let last = "";
  for (const model of MODELS) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.5, maxOutputTokens: 12000, thinkingConfig: { thinkingBudget: 0 } },
        }),
      });
      if (!r.ok) { last = model + " " + r.status; continue; }
      const j = await r.json();
      const text = (j?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
      const a = text.indexOf("{"), b = text.lastIndexOf("}");
      return { model, data: JSON.parse(text.slice(a, b + 1)) };
    } catch (e) { last = model + " " + String((e as Error).message).slice(0, 80); }
  }
  throw new Error("המתכנן לא זמין כרגע (" + last + ")");
}

type Cand = { code: string; out: string; back: string; price: number; med: number | null };

function clean(g: any, cands: Cand[], dests: Map<string, any>) {
  const s = (v: unknown, n = 300) => String(v ?? "").slice(0, n);
  const ok = new Set(cands.map((c) => c.code));
  const needs = (Array.isArray(g.needs) ? g.needs : []).slice(0, 5).map((x: unknown) => s(x, 30));
  const picks = (Array.isArray(g.picks) ? g.picks : []).filter((p: any) => ok.has(String(p.code))).slice(0, 5).map((p: any) => ({
    code: String(p.code), fit: Math.max(0, Math.min(100, Number(p.fit) || 0)), why: s(p.why, 240),
    meets: (Array.isArray(p.meets) ? p.meets : []).map((x: unknown) => s(x, 30)).filter((x: string) => needs.includes(x)), miss: s(p.miss, 160),
  }));
  if (!picks.length) throw new Error("לא נמצא יעד מתאים ברשימה");
  const planCode = ok.has(String(g.plan?.code)) ? String(g.plan.code) : picks[0].code;
  const d = dests.get(planCode);
  // עצירה רחוקה מהיעד ביותר מ-250 ק"מ היא כנראה טעות: לא מציגים אותה
  const near = (x: any) => typeof x?.lat === "number" && typeof x?.lng === "number" && Math.abs(x.lat - d.lat) < 2.3 && Math.abs(x.lng - d.lng) < 3.2;
  const days = (Array.isArray(g.plan?.days) ? g.plan.days : []).slice(0, 4).map((day: any) => ({
    title: s(day.title, 80),
    stops: (Array.isArray(day.stops) ? day.stops : []).filter(near).slice(0, 6).map((x: any) => ({
      name: s(x.name, 80), local: s(x.local, 80), lat: x.lat, lng: x.lng, when: s(x.when, 20), kind: s(x.kind, 12),
      mins: Number(x.mins) || 60, note: s(x.note, 260), need: needs.includes(s(x.need, 30)) ? s(x.need, 30) : "",
    })),
  })).filter((day: any) => day.stops.length);
  if (!days.length) throw new Error("המסלול חזר ריק");
  return { title: s(g.title, 90), story: s(g.story, 700), needs, picks, plan: { code: planCode, days } };
}

async function hash(t: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(b)].slice(0, 16).map((x) => x.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const query = String(body.query ?? "").trim().slice(0, 300);
    const when = String(body.when ?? "").slice(0, 80);
    const focus = /^[A-Z]{3}$/.test(String(body.focus ?? "")) ? String(body.focus) : "";
    const cands: Cand[] = (Array.isArray(body.cands) ? body.cands : []).slice(0, 40)
      .filter((c: any) => /^[A-Z]{3}$/.test(String(c.code)) && /^\d{4}-\d\d-\d\d$/.test(String(c.out)) && /^\d{4}-\d\d-\d\d$/.test(String(c.back)) && Number(c.price) > 0)
      .map((c: any) => ({ code: String(c.code), out: String(c.out), back: String(c.back), price: Math.round(Number(c.price)), med: c.med ? Math.round(Number(c.med)) : null }));
    if (query.length < 3) return json({ error: "כתבי מה בא לך, במשפט" }, 400);
    if (!cands.length) return json({ error: "אין ברדאר טיסות בחלון הזמן הזה" }, 400);

    const key = await hash(JSON.stringify([query, when, focus, cands.map((c) => [c.code, c.out, c.back, c.price])]));
    const { data: saved } = await db.from("tisot_asks").select("data").eq("key", key).maybeSingle();
    if (saved) return json({ answer: saved.data, cached: true });
    const { count } = await db.from("tisot_asks").select("key", { count: "exact", head: true }).gt("created_at", new Date(Date.now() - 36e5).toISOString());
    if ((count ?? 0) >= 20) return json({ error: "היו הרבה חיפושים בשעה האחרונה. נסי שוב בעוד כמה דקות." }, 429);

    const { data: rows } = await db.from("tisot_dests").select("code,he,en,country,lat,lng").in("code", cands.map((c) => c.code));
    const dests = new Map((rows ?? []).map((r: any) => [r.code, r]));
    const list = cands.filter((c) => dests.has(c.code)).map((c) => {
      const d = dests.get(c.code);
      return `${c.code} | ${d.he} (${d.en}), ${d.country} | ${c.out} עד ${c.back} | ${c.price} ש"ח${c.med ? `, בדרך כלל ${c.med}` : ""}`;
    }).join("\n");
    const prompt = `הבקשה: ${query}\nחלון הזמן: ${when}\n${focus ? `focus: ${focus}\n` : ""}היעדים שיש אליהם טיסה בחלון, עם המחיר הזול ביותר:\n${list}`;
    const out = await gemini(prompt);
    const answer = clean(out.data, cands, dests);
    await db.from("tisot_asks").upsert({ key, query: `${query} | ${when}${focus ? ` | ${focus}` : ""}`, data: answer, model: out.model });
    return json({ answer, cached: false });
  } catch (e) {
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
