import { useState } from "react";
import type { Board, Dest } from "./api";
import { thumb } from "./images";
import Legs from "./Legs";
import { MONTHS, bookingUrl, daysUntil, gcalUrl, ils, opportunities, range, tripHash, type Filter, type Opp } from "./util";

// מיון לוח ההמראות. "הזדמנות" הוא הסדר של הרדאר.
// קרבה = זמן טיסה הלוך: של הטיסה הזולה בתאריכים האלה, אחרת הקצרה שנבדקה ליעד, אחרת הערכה לפי מרחק אווירי מנתב"ג.
const SORTS = [["opp", "הזדמנות"], ["off", "אחוז הנחה"], ["date", "תאריכים"], ["price", "עלות"], ["near", "זמן טיסה"], ["abc", "א-ב"], ["country", "מדינה"]] as const;
type Sort = (typeof SORTS)[number][0];
const TLV = { lat: 32.0, lng: 34.87 };
const km = (d: Dest) => {
  const r = Math.PI / 180, a = Math.sin(((d.lat - TLV.lat) * r) / 2) ** 2 + Math.cos(TLV.lat * r) * Math.cos(d.lat * r) * Math.sin(((d.lng - TLV.lng) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
};
type Fly = { min: number; est: boolean };
function flyTime(board: Board, o: Opp): Fly {
  const fs = (board.flights ?? []).filter((f) => f.dest === o.dest.code && f.o?.minutes);
  const exact = fs.find((f) => f.out === o.deal.out && f.back === o.deal.back);
  if (exact) return { min: exact.o!.minutes, est: false };
  if (fs.length) return { min: Math.min(...fs.map((f) => f.o!.minutes)), est: false };
  return { min: Math.round(30 + (km(o.dest) / 780) * 60), est: true };
}
const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
function sorted(opps: Opp[], s: Sort, fly: Map<string, Fly>): Opp[] {
  const he = (a: string, b: string) => a.localeCompare(b, "he");
  const by: Record<Sort, (a: Opp, b: Opp) => number> = {
    opp: () => 0,
    off: (a, b) => b.off - a.off,
    date: (a, b) => a.deal.out.localeCompare(b.deal.out) || a.deal.p - b.deal.p,
    price: (a, b) => a.deal.p - b.deal.p,
    near: (a, b) => fly.get(a.dest.code)!.min - fly.get(b.dest.code)!.min,
    abc: (a, b) => he(a.dest.he, b.dest.he),
    country: (a, b) => he(a.dest.country, b.dest.country) || he(a.dest.he, b.dest.he),
  };
  return [...opps].sort(by[s]);
}

// תמונה בשורה. אם לא נטענה: אריח עם האות הראשונה, לא תמונה שבורה.
function RowImg({ d }: { d: Dest }) {
  const [bad, setBad] = useState(false);
  return d.img && !bad ? <img className="r-img" src={thumb(d.img, 120)} alt="" loading="lazy" onError={() => setBad(true)} /> : <span className="r-img none">{d.he[0]}</span>;
}

export function Filters({ filter, setFilter }: { filter: Filter; setFilter: (f: Filter) => void }) {
  const toggle = (n: number) => {
    const has = filter.nights.includes(n);
    const next = has ? filter.nights.filter((x) => x !== n) : [...filter.nights, n];
    if (next.length) setFilter({ ...filter, nights: next });
  };
  return (
    <div className="filters">
      <span className="lbl mono">לילות</span>
      {[3, 4, 5].map((n) => <button key={n} className="chip press" aria-pressed={filter.nights.includes(n)} onClick={() => toggle(n)}>{n}</button>)}
      <span className="lbl mono">מתי</span>
      {([["all", "כל השנה"], ["soon", "60 הימים הקרובים"], ["weekend", "כולל סופ\"ש"]] as const).map(([k, t]) => (
        <button key={k} className="chip press" aria-pressed={filter.when === k} onClick={() => setFilter({ ...filter, when: k })}>{t}</button>
      ))}
    </div>
  );
}

/** המחיר הזול בכל חודש ליעד. התובנה מחושבת מהנתונים, לא כתובה ביד. */
export function MonthBars({ dest, pick }: { dest: Dest; pick?: (out: string, back: string) => void }) {
  const by = new Map<string, { p: number; out: string; back: string }>();
  for (const d of dest.deals) {
    const ym = d.out.slice(0, 7);
    if (!by.has(ym) || by.get(ym)!.p > d.p) by.set(ym, { p: d.p, out: d.out, back: d.back });
  }
  const rows = [...by.entries()].sort();
  if (rows.length < 2) return null;
  const hi = Math.max(...rows.map(([, v]) => v.p));
  const lo = Math.min(...rows.map(([, v]) => v.p));
  const cheap = rows.filter(([, v]) => v.p <= lo * 1.08).map(([ym]) => MONTHS[+ym.slice(5) - 1]);
  return (
    <div className="months">
      <div className="bars">
        {rows.map(([ym, v]) => (
          <button key={ym} className={`bar-col ${v.p <= lo * 1.08 ? "cheap" : ""}`} onClick={() => pick?.(v.out, v.back)} title={`${ils(v.p)} ₪`}>
            <span className="mono val">{ils(v.p)}</span>
            <i style={{ height: `${Math.max(8, (v.p / hi) * 100)}%` }} />
            <span className="mono mon">{MONTHS[+ym.slice(5) - 1]}</span>
          </button>
        ))}
      </div>
      <p className="insight"><mark>{cheap.join(", ")}</mark> הם החודשים הזולים. היקר ביותר עולה פי {(hi / lo).toFixed(1)}.</p>
    </div>
  );
}

export default function Home({ board, filter, setFilter }: { board: Board; filter: Filter; setFilter: (f: Filter) => void }) {
  const opps = opportunities(board, filter);
  // לחיצה על שורה בלוח מציגה את היעד על הקיר, עם התמונה בגדול. "לפתוח את הטיול" ממשיך לדף שלו.
  const [sel, setSel] = useState<string | null>(null);
  const [sort, setSortState] = useState<Sort>(() => (SORTS.some(([k]) => k === localStorage.getItem("tisot.sort")) ? localStorage.getItem("tisot.sort") as Sort : "opp"));
  const setSort = (k: Sort) => { setSortState(k); localStorage.setItem("tisot.sort", k); };
  const fly = new Map(opps.map((o) => [o.dest.code, flyTime(board, o)]));
  const rows = sorted(opps, sort, fly);
  const top = opps.find((o) => o.dest.code === sel) ?? opps[0];
  const pick = (code: string) => {
    setSel(code);
    if (matchMedia("(max-width: 900px)").matches) document.querySelector(".hero")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const pending = board.dests.filter((d) => d.active && !d.n).length;

  return (
    <div className="home">
      <section className="hero" style={top?.dest.img ? { backgroundImage: `url('${thumb(top.dest.img, 1920)}')` } : undefined}>
        <div className="scrim" />
        <Filters filter={filter} setFilter={setFilter} />
        {!top ? (
          <p className="empty">אין כרגע הזדמנות שמתאימה לבחירה. הרדאר ממשיך לסרוק, אפשר להרחיב את הבחירה.</p>
        ) : (
          <>
            <p className="kicker mono" key={`k-${top.dest.code}`}>{top === opps[0] ? "ההזדמנות של עכשיו" : `מקום ${rows.indexOf(top) + 1} בלוח`}{top.soon ? <b className="soon"> · בעוד {daysUntil(top.deal.out)} ימים</b> : ` · בעוד ${daysUntil(top.deal.out)} ימים`}</p>
            <h1 className="city" key={`c-${top.dest.code}`}>{top.dest.he}</h1>
            <p className="where">{top.dest.country} · {range(top.deal.out, top.deal.back)} · {top.deal.n} לילות</p>
            <div className="price-row">
              <span className="price mono">{ils(top.deal.p)}<small> ₪</small></span>
              <span className="vs">
                <b className="off">{Math.round(top.off * 100)}% מתחת לרגיל</b>
                <span className="mono">בדרך כלל {ils(top.dest.med)} ₪ הלוך-חזור</span>
              </span>
            </div>
            <Legs board={board} dest={top.dest.code} out={top.deal.out} back={top.deal.back} />
            <div className="actions">
              <a className="btn primary press" href={tripHash(top.dest.code, top.deal.out, top.deal.back)}>לפתוח את הטיול</a>
              <a className="btn press" href={gcalUrl(top.dest, top.deal.out, top.deal.back, top.deal.p)} target="_blank" rel="noreferrer">ליומן</a>
              <a className="btn press" href={bookingUrl(top.dest.en, top.deal.out, top.deal.back)} target="_blank" rel="noreferrer">לינה ב-Booking</a>
            </div>
            <MonthBars dest={top.dest} pick={(o, b) => (location.hash = tripHash(top.dest.code, o, b))} />
          </>
        )}
      </section>

      <aside className="board">
        <h2 className="mono">לוח ההמראות <span>{opps.length} יעדים</span></h2>
        <div className="filters sort" role="group" aria-label="מיון הלוח"><span className="lbl">מיון</span>
          {SORTS.map(([k, t]) => <button key={k} type="button" className="chip press" aria-pressed={sort === k} onClick={() => setSort(k)}>{t}</button>)}
        </div>
        <div className="rows">
          {rows.map((o, i) => (
            <button key={o.dest.code} className={`row press ${o === top ? "first" : ""}`} aria-pressed={o === top} onClick={() => pick(o.dest.code)} title={`${i + 1}. ${o.dest.he}`}>
              <RowImg d={o.dest} />
              <span className="r-city">{o.dest.he}<small>{o.dest.country}{sort === "near" ? ` · טיסה ${fly.get(o.dest.code)!.est ? "כ-" : ""}${hm(fly.get(o.dest.code)!.min)}` : ""}</small></span>
              <span className="r-date mono">{range(o.deal.out, o.deal.back)}</span>
              <span className="r-price mono">{ils(o.deal.p)} ₪</span>
              <span className={`r-off mono ${o.off >= 0.25 ? "good" : ""}`}>{o.off > 0 ? `${Math.round(o.off * 100)}%-` : "רגיל"}</span>
            </button>
          ))}
        </div>
        {pending > 0 && <p className="note mono">עוד {pending} יעדים בסריקה ראשונה. הלוח מתמלא לבד.</p>}
      </aside>
    </div>
  );
}
