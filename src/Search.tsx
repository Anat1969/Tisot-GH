import { useEffect, useMemo, useRef, useState } from "react";
import { watch, type Board, type Deal, type Dest } from "./api";
import { thumb } from "./images";
import { daysUntil, hasWeekend, ils, range, tripHash } from "./util";

// חיפוש בסרגל הראשי: מילות מפתח מצטברות. כל מילה שנבחרה מצמצמת, וההצעות מראות רק מה שעוד מחזיר תוצאות.
// חיפוש לא נגמר ב"לא נמצא": יעד שבמאגר ועוד לא ברדאר מוצג עם "להוסיף לרדאר", ומה שאין במאגר נפתח ב-Google Flights.
type Pair = { dest: Dest; deal: Deal; off: number };
/** dest: מילה שנבדקת ברמת היעד (יעד, ארץ), ולכן חלה גם על יעד שעוד אין לו מחירים */
type Term = { id: string; label: string; kind: string; test: (p: Pair) => boolean; dest?: (d: Dest) => boolean };

const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
const norm = (s: string) => s.toLowerCase().replace(/["'״׳\-.]/g, "").trim();
const hay = (d: Dest) => norm(`${d.he} ${d.en} ${d.country} ${d.code}`);
/** התאמה לתחילת מילה, כדי ש"פר" יציע פריז ולא ספרד */
const starts = (text: string, q: string) => !q || norm(text).split(/\s+/).some((w) => w.startsWith(q));
const destTerm = (id: string, label: string, kind: string, f: (d: Dest) => boolean): Term => ({ id, label, kind, dest: f, test: (p) => f(p.dest) });
const anyFlights = (q: string) =>
  `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from Tel Aviv to ${q}`)}&curr=ILS&hl=he`;
const destFlights = (d: Dest) => anyFlights(d.en);

function buildTerms(board: Board, pairs: Pair[]): Term[] {
  const t: Term[] = [];
  const months = new Set<number>(), nights = new Set<number>();
  for (const p of pairs) { months.add(+p.deal.out.slice(5, 7) - 1); nights.add(p.deal.n); }
  for (const c of new Set(board.dests.map((d) => d.country))) t.push(destTerm(`c:${c}`, c, "ארץ", (d) => d.country === c));
  for (const d of board.dests) t.push(destTerm(`d:${d.code}`, d.he, "יעד", (x) => x.code === d.code));
  for (const m of [...months].sort((a, b) => a - b)) t.push({ id: `m:${m}`, label: MONTHS[m], kind: "חודש", test: (p) => +p.deal.out.slice(5, 7) - 1 === m });
  for (const n of [...nights].sort((a, b) => a - b)) t.push({ id: `n:${n}`, label: `${n} לילות`, kind: "אורך", test: (p) => p.deal.n === n });
  t.push({ id: "w:weekend", label: "סופ״ש", kind: "מתי", test: (p) => hasWeekend(p.deal.out, p.deal.back) });
  t.push({ id: "w:soon", label: "יוצאים בקרוב", kind: "מתי", test: (p) => daysUntil(p.deal.out) <= 30 });
  t.push({ id: "o:25", label: "25% מתחת לרגיל", kind: "מחיר", test: (p) => p.off >= 0.25 });
  t.push({ id: "o:40", label: "40% מתחת לרגיל", kind: "מחיר", test: (p) => p.off >= 0.4 });
  return t;
}

/** תמונת היעד, ואם אין או שלא נטענה: אריח טיפוגרפי עם קוד שדה התעופה */
function Tile({ d }: { d: Dest }) {
  const [bad, setBad] = useState(false);
  return d.img && !bad ? <img src={thumb(d.img, 120)} alt="" loading="lazy" onError={() => setBad(true)} /> : <span className="s-img">{d.code}</span>;
}

type Props = { board: Board; onFound: (codes: string[] | null) => void; onChange: () => void };

export default function Search({ board, onFound, onChange }: Props) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Term[]>([]);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [adding, setAdding] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const pairs = useMemo<Pair[]>(() => board.dests.flatMap((dest) =>
    dest.deals.filter((deal) => daysUntil(deal.out) >= 1).map((deal) => ({ dest, deal, off: dest.med ? 1 - deal.p / dest.med : 0 }))), [board]);
  const terms = useMemo(() => buildTerms(board, pairs), [board, pairs]);
  const nq = norm(q);
  const active = Boolean(nq || picked.length);

  // מה שנשאר אחרי המילים שנבחרו
  const narrowed = useMemo(() => pairs.filter((p) => picked.every((t) => t.test(p))), [pairs, picked]);
  const oneDest = new Set(narrowed.map((p) => p.dest.code)).size === 1; // יעד אחד נשאר: סופרים תאריכים
  const destOnly = picked.every((t) => t.dest);
  const matchesDest = (d: Dest) => picked.every((t) => t.dest?.(d) ?? false);

  const suggestions = useMemo(() => {
    if (!active) return [];
    return terms
      .filter((t) => !picked.some((p) => p.id === t.id) && starts(t.kind === "יעד" ? hay(board.dests.find((d) => `d:${d.code}` === t.id)!) : t.label, nq))
      .map((t) => {
        const hit = narrowed.filter(t.test);
        // יעד או ארץ שעוד לא ברדאר: נשאר בהצעות, כדי שהחיפוש ימצא אותו
        const idle = destOnly && nq && t.dest ? board.dests.filter((d) => t.dest!(d) && matchesDest(d) && !pairs.some((p) => p.dest === d)).length : 0;
        return { t, hit: hit.length, idle, n: oneDest ? hit.length : new Set(hit.map((p) => p.dest.code)).size };
      })
      .filter((s) => (s.hit > 0 && (nq || s.hit < narrowed.length)) || s.idle > 0)
      .sort((a, b) => Number(norm(b.t.label).startsWith(nq)) - Number(norm(a.t.label).startsWith(nq)) || b.n - a.n)
      .slice(0, 8);
  }, [terms, picked, narrowed, nq, board, oneDest, destOnly, pairs, active]);

  const results = useMemo(() => {
    if (!active) return [];
    const best = new Map<string, Pair>();
    for (const p of narrowed) {
      if (nq && !starts(hay(p.dest), nq) && !suggestions.some((s) => s.t.test(p))) continue;
      const b = best.get(p.dest.code);
      if (!b || p.deal.p < b.deal.p) best.set(p.dest.code, p);
    }
    return [...best.values()].sort((a, b) => b.off - a.off).slice(0, 6);
  }, [narrowed, nq, active, suggestions]);

  // יעדים שבמאגר ועוד בלי מחירים: מוצגים, עם הוספה לרדאר
  const idle = useMemo(() => {
    if (!active || !destOnly) return [];
    return board.dests.filter((d) => !pairs.some((p) => p.dest === d) && matchesDest(d) &&
      (!nq || starts(hay(d), nq) || suggestions.some((s) => s.t.dest?.(d)))).slice(0, 4);
  }, [board, pairs, nq, active, destOnly, suggestions, picked]);

  const found = useMemo(() => (active ? [...new Set([...results.map((r) => r.dest.code), ...idle.map((d) => d.code)])] : null), [active, results, idle]);
  useEffect(() => onFound(found), [found?.join(","), onFound]);

  useEffect(() => {
    const on = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("mousedown", on);
    return () => removeEventListener("mousedown", on);
  }, []);
  useEffect(() => setHi(0), [nq, picked]);

  const pick = (t: Term) => { setPicked((p) => [...p, t]); setQ(""); input.current?.focus(); };
  const go = (p: Pair) => { location.hash = tripHash(p.dest.code, p.deal.out, p.deal.back); setOpen(false); };
  const clear = () => { setQ(""); setPicked([]); input.current?.focus(); };
  const addRadar = async (d: Dest) => {
    setAdding(d.code);
    try { if (await watch(d.code, true)) onChange(); } finally { setAdding(null); }
  };
  const items = suggestions.length + results.length;

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Backspace" && !q && picked.length) setPicked((p) => p.slice(0, -1));
    else if (e.key === "Escape") setOpen(false);
    else if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(items - 1, h + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === "Enter") {
      if (hi < suggestions.length) suggestions[hi] && pick(suggestions[hi].t);
      else results[hi - suggestions.length] && go(results[hi - suggestions.length]);
    }
  };
  const nothing = active && !results.length && !idle.length;

  return (
    <div className="search" ref={box} role="search">
      <div className="s-field" onClick={() => input.current?.focus()}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
        {picked.map((t) => (
          <span key={t.id} className="s-tok">{t.label}
            <button className="s-x" aria-label={`הסר ${t.label}`} onClick={(e) => { e.stopPropagation(); setPicked((p) => p.filter((x) => x.id !== t.id)); }}>×</button>
          </span>
        ))}
        <input ref={input} value={q} placeholder={picked.length ? "עוד מילה..." : "יעד, ארץ, חודש, סופ״ש..."} aria-label="חיפוש"
          onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
        {active && <button className="s-x s-clear" aria-label="נקה חיפוש" onClick={(e) => { e.stopPropagation(); clear(); }}>×</button>}
      </div>
      {open && active && (
        <div className="s-drop glass">
          {suggestions.length > 0 && (
            <div className="s-sugg">
              <span className="lbl">{picked.length ? "לצמצום" : "מילות מפתח"}</span>
              {suggestions.map((s, i) => (
                <button key={s.t.id} className="chip press" data-on={hi === i || undefined} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s.t)}>
                  <small>{s.t.kind}</small> {s.t.label} <small className="mono" title={oneDest ? "תאריכים" : "יעדים"}>{s.hit ? s.n : "חדש"}</small>
                </button>
              ))}
            </div>
          )}
          {results.map((p, i) => (
            <a key={p.dest.code} className="s-res" href={tripHash(p.dest.code, p.deal.out, p.deal.back)} data-on={hi === suggestions.length + i || undefined} onClick={() => setOpen(false)}>
              <Tile d={p.dest} />
              <span><b>{p.dest.he}</b><small>{range(p.deal.out, p.deal.back)}</small></span>
              <span className="s-price mono">{ils(p.deal.p)} ₪{p.off > 0.02 && <small className="s-off">{Math.round(p.off * 100)}% מתחת לרגיל</small>}</span>
            </a>
          ))}
          {idle.length > 0 && <span className="lbl s-sec">במאגר, עוד לא ברדאר</span>}
          {idle.map((d) => (
            <div key={d.code} className="s-res idle">
              <Tile d={d} />
              <span><b>{d.he}</b><small>{d.country} · עוד אין מחירים. אחרי ההוספה, הרדאר סורק אותו בהרצות הבאות.</small></span>
              <span className="s-acts">
                <button className="btn press" disabled={adding === d.code} onClick={() => addRadar(d)}>{adding === d.code ? "מוסיף..." : "להוסיף לרדאר"}</button>
                <a className="s-ext" href={destFlights(d)} target="_blank" rel="noreferrer">מחירים עכשיו ב-Google Flights</a>
              </span>
            </div>
          ))}
          {nothing && (
            <a className="s-res none" href={anyFlights(q || picked.map((t) => t.label).join(" "))} target="_blank" rel="noreferrer">
              <span className="s-img">חיפוש</span>
              <span><b>אין ברדאר תוצאה ל"{q || picked.map((t) => t.label).join(", ")}"</b><small>לחיפוש חי ב-Google Flights, מתל אביב</small></span>
              <span className="s-price">←</span>
            </a>
          )}
        </div>
      )}
    </div>
  );
}
