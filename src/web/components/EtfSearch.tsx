import { useMemo, useState } from "react";
import { typeLine } from "../../core/explain";
import { tr } from "../../core/i18n";
import { matchRank } from "../../core/market-view";
import type { EtfRecord } from "../../core/types";
import { useApp } from "../data";
import { MarketBadge } from "./bits";

/** 이름·코드·티커로 ETF를 찾아 고르는 검색 칸(비교·계산기 공용). 고르면 onPick 을 부르고 검색어를 비운다 */
export function EtfSearch({ exclude, onPick, label }: { exclude: readonly string[]; onPick: (e: EtfRecord) => void; label: string }) {
  const { snap } = useApp();
  const [q, setQ] = useState("");
  const results = useMemo(() => {
    if (!q.trim()) return [];
    // 티커·코드가 정확히 맞는 것을 먼저(예: SPY 를 입력하면 이름에 spy 가 들어간 다른 ETF보다 위에)
    return snap.etfs
      .filter((e) => !exclude.includes(e.code))
      .map((e) => ({ e, rank: matchRank(e, q) }))
      .filter((x) => x.rank > 0)
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 8)
      .map((x) => x.e);
  }, [q, snap, exclude]);
  return (
    <div className="add">
      <input type="search" placeholder={tr("이름·코드·티커로 검색해 추가 (예: 반도체, 069500, SPY)", "Search by name, code or ticker to add (e.g. semiconductor, 069500, SPY)")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={label} />
      {results.length > 0 && (
        <ul className="suggest">
          {results.map((r) => (
            <li key={r.code}>
              <button type="button" onClick={() => { onPick(r); setQ(""); }}><MarketBadge etf={r} /> {r.name} <span className="muted">{r.code} · {typeLine(r)}</span></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
