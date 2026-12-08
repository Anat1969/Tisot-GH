import { useEffect, useMemo, useState } from "react";
import { ask, loadCal, watch, type Answer, type AskStop, type Board, type Cand, type Dest } from "./api";
import Map3D, { type Pin } from "./Map3D";
import { thumb } from "./images";
import { addDays, bookingUrl, gcalUrl, hasWeekend, ils, nights as nightsOf, range, tripHash } from "./util";

// לפי צורך: ענת כותבת מה בא לה, ובוחרת חלון זמן. הרדאר נותן את הטיסות והמחירים (עובדה),
// והמתכנן (AI) בוחר מתוכם, מספר למה, ובונה מסלול. המסלול מוצג כציר זמן בצד וכמסלול על המפה.

type When = "this" | "next" | "two" | "month" | "year";
const WHEN: [When, string][] = [["this", "סוף השבוע הזה"], ["next", "סוף השבוע הבא"], ["two", "בשבועיים הקרובים"], ["month", "בחודש הקרוב"], ["year", "כל השנה"]];
const EXAMPLES = ["סוף השבוע הזה, משישי עד שני, כמה שיותר שעות. אני, בעלי והבן בן 18 רגע לפני הגיוס: חוויית כריסמס וסקי", "חמים, ים ואוכל טוב, 4 לילות", "עיר של אמנות ומוזיאונים, בלי הרבה הליכה"];
const today = () => new Date().toISOString().slice(0, 10);
const dow = (s: string) => new Date(s + "T12:00:00").getDay();

/** "סוף השבוע הזה" נקרא גם מתוך הטקסט, כדי שלא צריך לבחור פעמיים */
function whenFromText(q: string): When | null {
  if (/(סוף ה?שבוע|סופ["״]?ש)\s*(ה)?(זה|קרוב)|השבוע/.test(q)) return "this";
  if (/(סוף ה?שבוע|סופ["״]?ש)\s*(ה)?בא/.test(q)) return "next";
  if (/שבועיים/.test(q)) return "two";
  if (/חודש/.test(q)) return "month";
  return null;
}

const DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
/** "משישי עד שני": ימי יציאה וחזרה מדויקים מתוך הטקסט */
function daysFromText(q: string): [number, number] | null {
  const m = q.match(new RegExp(`מ(?:יום )?(${DAYS.join("|")})\\s+(?:עד|ל|ועד)\\s*(?:יום )?(${DAYS.join("|")})`));
  return m ? [DAYS.indexOf(m[1]), DAYS.indexOf(m[2])] : null;
}

/** האם טיול נכנס לחלון: סוף שבוע הוא יציאה ברביעי עד שישי של אותו שבוע, וחזרה אחרי שבת */
function fits(w: When, out: string, back: string, exact?: [number, number] | null) {
  const t = today();
  if (out <= t) return false;
  const days = (Date.parse(out) - Date.parse(t)) / 864e5;
  if (w === "year") return true;
  if (w === "two") return days <= 14;
  if (w === "month") return days <= 31;
  const fri = addDays(t, ((5 - dow(t) + 7) % 7) + (w === "next" ? 7 : 0));
  if (exact) return out === addDays(fri, exact[0] - 5) && back === addDays(fri, exact[1] - 5 + (exact[1] <= exact[0] ? 7 : 0));
  return out >= addDays(fri, -2) && out <= fri && hasWeekend(out, back);
}
const whenLabel = (w: When, q = "") => {
  const ex = (w === "this" || w === "next") ? daysFromText(q) : null;
  if (ex) {
    const t = today(), fri = addDays(t, ((5 - dow(t) + 7) % 7) + (w === "next" ? 7 : 0));
    const o = addDays(fri, ex[0] - 5), b = addDays(fri, ex[1] - 5 + (ex[1] <= ex[0] ? 7 : 0));
    return `מ${DAYS[ex[0]]} ${+o.slice(8)}.${+o.slice(5, 7)} עד ${DAYS[ex[1]]} ${+b.slice(8)}.${+b.slice(5, 7)}`;
  }
  if (w !== "this" && w !== "next") return WHEN.find((x) => x[0] === w)![1];
  const t = today(), fri = addDays(t, ((5 - dow(t) + 7) % 7) + (w === "next" ? 7 : 0));
  return `${WHEN.find((x) => x[0] === w)![1]} (שישי ${fri.slice(8)}.${+fri.slice(5, 7)})`;
};

const calCache = new Map<string, Promise<[string, number, number][]>>();
const cal = (code: string) => { if (!calCache.has(code)) calCache.set(code, loadCal(code).catch(() => [])); return calCache.get(code)!; };

/** הטיסה הזולה ביותר לכל יעד בחלון הזמן, מלוח המחירים המלא של הרדאר.
 *  כשביקשו ימים מדויקים ואין בדיוק אותם, לוקחים את הקרוב ביותר באותו סוף שבוע, ומסמנים שזה לא מדויק. */
async function candidates(board: Board, w: When, exact: [number, number] | null): Promise<Cand[]> {
  const out: Cand[] = [];
  await Promise.all(board.dests.filter((d) => d.active && d.n).map(async (d) => {
    let best: Cand | null = null;
    const rows = await cal(d.code);
    for (const pass of exact ? [true, false] : [false]) {
      for (const [o, n, p] of rows) {
        const b = addDays(o, n);
        if (fits(w, o, b, pass ? exact : null) && (!best || p < best.price)) best = { code: d.code, out: o, back: b, price: p, med: d.med, exact: pass || !exact };
      }
      if (best) break;
    }
    if (!best) return;
    // שעות הטיסה, כשהרדאר כבר הביא אותן לתאריכים האלה
    const f = board.flights?.find((x) => x.dest === d.code && x.out === best!.out && x.back === best!.back);
    if (f?.o && f?.b) best.times = `הלוך ${f.o.airline} ${f.o.dep}-${f.o.arr}, חזור ${f.b.airline} ${f.b.dep}-${f.b.arr}`;
    out.push(best);
  }));
  return out.sort((a, b) => Number(b.exact) - Number(a.exact) || a.price - b.price);
}

const km = (a: AskStop, b: AskStop) => {
  const r = Math.PI / 180, x = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
};
const legText = (k: number) => (k < 1.2 ? `${Math.round(k * 1000)} מ' · כ-${Math.max(2, Math.round(k * 13))} דק' ברגל` : k < 6 ? `${k.toFixed(1)} ק"מ · כ-${Math.round(k * 13)} דק' ברגל` : `${Math.round(k)} ק"מ · נסיעה`);

/** תמונה לכל עצירה: ויקיפדיה לפי השם המקומי, ואם לא נמצא, חיפוש עם שם העיר. נשמר במכשיר. */
function useStopImages(stops: AskStop[], city: string) {
  const [imgs, setImgs] = useState<Record<string, string>>({});
  const key = stops.map((s) => s.local).join("|");
  useEffect(() => {
    let dead = false;
    const store: Record<string, string> = JSON.parse(localStorage.getItem("tisot.askimg") ?? "{}");
    setImgs(store);
    const missing = [...new Set(stops.map((s) => s.local).filter((t) => t && !(t in store)))].slice(0, 20);
    if (!missing.length) return;
    (async () => {
      const found: Record<string, string> = {};
      for (const t of missing) {
        for (const u of [
          `https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&redirects=1&prop=pageimages&piprop=thumbnail&pithumbsize=500&titles=${encodeURIComponent(t)}`,
          `https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrlimit=1&prop=pageimages&piprop=thumbnail&pithumbsize=500&gsrsearch=${encodeURIComponent(`${t} ${city}`)}`,
        ]) {
          try {
            const r = await fetch(u);
            if (!r.ok) break;
            const pg = Object.values(((await r.json()).query?.pages ?? {}) as Record<string, { thumbnail?: { source: string } }>)[0];
            const src = pg?.thumbnail?.source.split("?")[0] ?? "";
            if (src && !/\.svg|logo|map|flag|coat/i.test(src)) { found[t] = src; break; }
            found[t] = "";
          } catch { break; }
        }
      }
      if (dead) return;
      const all = { ...JSON.parse(localStorage.getItem("tisot.askimg") ?? "{}"), ...found };
      try { localStorage.setItem("tisot.askimg", JSON.stringify(all)); } catch { /* מכשיר בלי אחסון */ }
      setImgs(all);
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, city]);
  return imgs;
}

type Saved = { q: string; w: When; cands: Cand[]; answer: Answer };
const SAVE = "tisot.ask";

export default function Ask({ board, onChange }: { board: Board; onChange: () => void }) {
  const saved: Saved | null = useMemo(() => { try { return JSON.parse(sessionStorage.getItem(SAVE) ?? "null"); } catch { return null; } }, []);
  const [q, setQ] = useState(saved?.q ?? "");
  const [w, setW] = useState<When>(saved?.w ?? "this");
  const [touched, setTouched] = useState(false);
  const [cands, setCands] = useState<Cand[]>(saved?.cands ?? []);
  const [answer, setAnswer] = useState<Answer | null>(saved?.answer ?? null);
  const [state, setState] = useState<"idle" | "flights" | "thinking" | "err">("idle");
  const [err, setErr] = useState("");
  const [day, setDay] = useState(0);
  const [focus, setFocus] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  // חלון הזמן נקרא מהטקסט, כל עוד ענת לא בחרה בעצמה
  useEffect(() => { const f = whenFromText(q); if (f && !touched) setW(f); }, [q, touched]);

  const run = async (focusCode?: string) => {
    setErr("");
    try {
      setState("flights");
      if (!focusCode) setAnswer(null);
      const c = focusCode ? cands : await candidates(board, w, w === "this" || w === "next" ? daysFromText(q) : null);
      if (!c.length) throw new Error(`אין ברדאר טיסות ל${whenLabel(w, q)}. נסי חלון זמן רחב יותר.`);
      setCands(c);
      setState("thinking");
      const a = await ask(q.trim(), whenLabel(w, q), c, focusCode);
      setAnswer(a); setDay(0); setFocus(null); setState("idle");
      sessionStorage.setItem(SAVE, JSON.stringify({ q, w, cands: c, answer: a }));
    } catch (e) { setErr(String((e as Error).message ?? e)); setState("err"); }
  };

  const dest = (code: string) => board.dests.find((d) => d.code === code) as Dest | undefined;
  const plan = answer?.plan;
  const pd = plan ? dest(plan.code) : undefined;
  const pc = plan ? cands.find((c) => c.code === plan.code) : undefined;
  const stops = plan?.days[day]?.stops ?? [];
  const imgs = useStopImages(plan?.days.flatMap((d) => d.stops) ?? [], pd?.en ?? "");

  const { pins, lines } = useMemo(() => {
    if (!plan) return {
      lines: [] as [number, number][][],
      pins: cands.map((c) => { const d = dest(c.code)!; return { id: c.code, lat: d.lat, lng: d.lng, cls: "plain", img: thumb(d.img, 120), label: `${d.he} <b>${ils(c.price)}</b>` }; }) as Pin[],
    };
    const other = plan.days.flatMap((d, i) => (i === day ? [] : d.stops.map((s, j) => ({ id: `s${i}-${j}`, lat: s.lat, lng: s.lng, label: s.name, cls: "dim", img: thumb(imgs[s.local], 120) }))));
    return {
      lines: [stops.map((s) => [s.lat, s.lng] as [number, number])],
      pins: [...other, ...(answer?.agent?.stay ? [{ id: "stay", lat: answer.agent.stay.lat, lng: answer.agent.stay.lng, label: `לינה: ${answer.agent.stay.area}`, cls: "stay" }] : []), ...stops.map((s, j) => ({ id: `s${day}-${j}`, lat: s.lat, lng: s.lng, label: s.name, badge: String(j + 1), img: thumb(imgs[s.local], 120), cls: s.need ? "gem" : "" }))] as Pin[],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, day, imgs, cands, answer]);
  const busy = state === "flights" || state === "thinking";
  const party = answer?.brief?.party ?? 1;

  return (
    <div className="trip ask">
      <section className="t-panel">
        <div className="t-body">
          <form className="ask-form" onSubmit={(e) => { e.preventDefault(); if (q.trim().length > 2 && !busy) run(); }}>
            <h1>מה בא לך?</h1>
            <textarea value={q} rows={2} placeholder="למשל: סוף השבוע הזה, חגיגות כריסמס וקרבה לסקי" aria-label="מה בא לך"
              onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); (e.currentTarget.form as HTMLFormElement).requestSubmit(); } }} />
            <div className="filters" role="group" aria-label="מתי">
              <span className="lbl">מתי</span>
              {WHEN.map(([k, t]) => <button type="button" key={k} className="chip press" aria-pressed={w === k} onClick={() => { setW(k); setTouched(true); }}>{t}</button>)}
            </div>
            {!answer && !busy && (
              <div className="filters ask-ex"><span className="lbl">דוגמאות</span>
                {EXAMPLES.map((x) => <button type="button" key={x} className="chip press" onClick={() => { setQ(x); setTouched(false); }}>{x}</button>)}
              </div>
            )}
            <button className="btn primary press" disabled={busy || q.trim().length < 3}>
              {state === "flights" ? "אוסף טיסות מהרדאר..." : state === "thinking" ? "המתכנן בוחר ובונה מסלול..." : "לחפש"}
            </button>
            {err && <p className="note">{err}</p>}
          </form>

          {answer && (
            <>
              {answer.brief && (
                <section className="brief">
                  <p className="kicker mono">האפיון · כך הבנו את הבקשה</p>
                  <p><b>{answer.brief.who}</b> · {answer.brief.window}</p>
                  {answer.brief.moment && <p className="moment">{answer.brief.moment}</p>}
                  <p className="needs">{answer.brief.must.map((n) => <i key={n} className="must">{n}</i>)}{answer.brief.nice.map((n) => <i key={n} className="nice">{n}</i>)}</p>
                </section>
              )}
              <blockquote className="quote">
                <p className="tagline">{answer.title}</p>
                <p>{answer.story}</p>
                <cite className="mono">המחירים והתאריכים מהרדאר · הבחירה, הסיפור והמסלול נכתבו בעזרת AI, כדאי לאמת אירועים ושעות</cite>
              </blockquote>

              <ol className="picks">
                {answer.picks.map((p, i) => {
                  const d = dest(p.code), c = cands.find((x) => x.code === p.code);
                  if (!d || !c) return null;
                  const off = c.med ? 1 - c.price / c.med : 0;
                  return (
                    <li key={p.code}>
                      <button className={`pick press ${plan?.code === p.code ? "on" : ""}`} disabled={busy}
                        onClick={() => (plan?.code === p.code ? setFocus(null) : run(p.code))}>
                        {d.img ? <img src={thumb(d.img, 250)} alt="" /> : <span className="s-img">{d.code}</span>}
                        <span className="tx">
                          <span className="pk-head"><b>{i + 1}. {d.he}</b><span className="mono">{ils(c.price)} ₪{off > 0.02 ? <small className="s-off"> · {Math.round(off * 100)}% מתחת לרגיל</small> : null}</span></span>
                          <small className="mono">{range(c.out, c.back)} · {nightsOf(c.out, c.back)} לילות{c.exact === false ? " · הכי קרוב לימים שביקשת" : ""}
                            {party > 1 ? ` · ${party} נוסעים: ${ils(c.price * party)} ₪` : ""}{c.times ? ` · ${c.times}` : ""}</small>
                          <span>{p.why}</span>
                          <span className="needs">{answer.needs.map((n) => <i key={n} className={p.meets.includes(n) ? "yes" : "no"}>{n}</i>)}</span>
                          {p.miss && <small className="miss">חסר: {p.miss}</small>}
                          {plan?.code === p.code && p.flight && <small className="flight">הטיסה לחפש: {p.flight}{p.hours ? ` · ${p.hours} בשטח` : ""}</small>}
                          <span className="fit" aria-label={`התאמה ${p.fit}`}><i style={{ width: `${p.fit}%` }} /></span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>

              {answer.outside && answer.outside.length > 0 && (
                <section className="outside">
                  <p className="kicker mono">כדאי להוסיף לרדאר · עוד אין מחירים</p>
                  {answer.outside.map((o) => { const d = dest(o.code); return d && (
                    <div key={o.code} className="s-res idle">
                      {d.img ? <img src={thumb(d.img, 120)} alt="" /> : <span className="s-img">{d.code}</span>}
                      <span><b>{d.he}</b><small>{o.why}</small></span>
                      <span className="s-acts">
                        <button className="btn press" disabled={adding === d.code || d.active} onClick={async () => { setAdding(d.code); try { await watch(d.code, true); onChange(); } finally { setAdding(null); } }}>{d.active ? "ברדאר" : adding === d.code ? "מוסיף..." : "להוסיף לרדאר"}</button>
                        <a className="s-ext" href={`https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from Tel Aviv to ${d.en}`)}&curr=ILS&hl=he`} target="_blank" rel="noreferrer">מחירים עכשיו ב-Google Flights</a>
                      </span>
                    </div>
                  ); })}
                </section>
              )}

              {plan && pd && pc && (
                <>
                  <h2><span className="mono">המסלול ב{pd.he}</span>{range(pc.out, pc.back)}</h2>
                  <div className="actions">
                    <a className="btn primary press" href={tripHash(pd.code, pc.out, pc.back)}>הטיסה והטיול</a>
                    <a className="btn press" href={gcalUrl(pd, pc.out, pc.back, pc.price)} target="_blank" rel="noreferrer">ליומן</a>
                    <a className="btn press" href={bookingUrl(pd.en, pc.out, pc.back)} target="_blank" rel="noreferrer">Booking</a>
                  </div>
                  {answer.agent && (
                    <section className="agent">
                      <p className="kicker mono">הסוכן ממליץ · הערכה, לא הצעת מחיר</p>
                      {answer.agent.stay && <p><b>לינה:</b> <button className="linkish" onClick={() => setFocus("stay")}>{answer.agent.stay.area}</button>. {answer.agent.stay.why} <a href={bookingUrl(`${answer.agent.stay.area}, ${pd.en}`, pc.out, pc.back)} target="_blank" rel="noreferrer">לינה שם ב-Booking</a></p>}
                      {answer.agent.ski && <p><b>סקי:</b> {answer.agent.ski}</p>}
                      {answer.agent.budget && <p><b>תקציב:</b> {answer.agent.budget}</p>}
                      {answer.agent.verify.length > 0 && <><p><b>לבדוק לפני שמזמינים:</b></p><ol className="verify">{answer.agent.verify.map((v) => <li key={v}>{v}</li>)}</ol></>}
                    </section>
                  )}
                  <div className="tabs" role="tablist">
                    {plan.days.map((d, i) => <button key={i} role="tab" className="chip press" aria-pressed={day === i} onClick={() => { setDay(i); setFocus(null); }}>יום {i + 1}</button>)}
                  </div>
                  <h2><span className="mono">יום {day + 1}</span>{plan.days[day]?.title}</h2>
                  <ol className="tl">
                    {stops.map((s, j) => (
                      <li key={j}>
                        <button className={`card press ${focus === `s${day}-${j}` ? "on" : ""}`} onClick={() => setFocus(`s${day}-${j}`)}>
                          <span className="tl-when mono"><em>{j + 1}</em>{s.when}</span>
                          {imgs[s.local] ? <img className="ph" src={thumb(imgs[s.local], 250)} alt="" loading="lazy" /> : <span className="ph none">{s.name.slice(0, 1)}</span>}
                          <span className="tx">
                            <b>{s.name}</b>
                            <small className="mono">{s.local} · כ-{s.mins} דק'{s.need ? <> · <mark>{s.need}</mark></> : null}</small>
                            <span>{s.note}</span>
                          </span>
                        </button>
                        {j < stops.length - 1 && <span className="tl-walk mono">{legText(km(s, stops[j + 1]))}</span>}
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </>
          )}
        </div>
      </section>

      <div className="t-stage">
        <Map3D key={plan ? `city-${plan.code}` : "world"} world={!plan} pins={pins.length ? pins : [{ id: "TLV", lat: 32.01, lng: 34.89, label: "תל אביב", cls: "origin" }]}
          lines={lines} focusId={focus} onPick={(id) => (plan ? setFocus(id) : undefined)} fitKey={`${plan?.code ?? "w"}-${day}-${pins.length}`} className="t-map" />
        {plan && <p className="ask-legend glass mono"><span className="sw gem" />עונה על הבקשה · הקו: סדר העצירות, לא מסלול נסיעה</p>}
      </div>
    </div>
  );
}
