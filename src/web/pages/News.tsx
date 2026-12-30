import { useMemo, useState, type ReactNode } from "react";
import { changesForItems, countRecent, type ChangeEvent, type ChangeKind } from "../../core/changes";
import { typeLine } from "../../core/explain";
import { fmtDate, fmtFee } from "../../core/format";
import { fmtNum, langRecord, tr } from "../../core/i18n";
import { MARKET_FILTERS, MARKET_FILTER_LABEL } from "../../core/market-view";
import type { MarketFilter } from "../../core/types";
import { useBasket } from "../basket";
import { BasketButton } from "../components/BasketButton";
import { Disclaimer, MarketBadge } from "../components/bits";
import { useApp, useChanges } from "../data";
import { etfHref, href } from "../router";

const KINDS = ["new", "fee", "gone"] as const;
export const KIND_LABEL = langRecord<ChangeKind>(
  { new: "새로 상장", fee: "보수 변경", gone: "목록에서 사라짐" },
  { new: "Newly listed", fee: "Fee changed", gone: "Gone from the list" },
);
const PAGE = 60;
const RECENT_DAYS = 30;

/** 소식 한 줄. 지금 데이터에 있는 ETF 면 상세 화면으로 이어지고 바로 담을 수 있다 */
function NewsRow({ e, showDate = false }: { e: ChangeEvent; showDate?: boolean }) {
  const { byCode } = useApp();
  const etf = byCode.get(e.c);
  const parts: ReactNode[] = [];
  if (e.t === "new") {
    if (etf) parts.push(typeLine(etf), `${tr("총보수", "Fee")} ${fmtFee(etf.fee)}`);
    if (e.l) parts.push(tr(`첫 거래일 ${fmtDate(e.l)}`, `First traded ${fmtDate(e.l)}`));
    if (!etf) parts.push(tr("아직 지표 없음", "no metrics yet"));
  } else if (e.t === "fee" && e.f) {
    const [a, b] = e.f;
    parts.push(
      <b key="f">{fmtFee(a)} → {fmtFee(b)}</b>,
      b < a ? tr("내렸어요", "lower") : tr("올랐어요", "higher"),
    );
  } else {
    parts.push(tr("상장폐지·만기·합병·티커 변경일 수 있어요", "May be delisted, matured, merged or renamed"));
  }
  return (
    <li className="news-row">
      <span className={`news-kind news-${e.t}`}>{KIND_LABEL[e.t]}</span>
      <div className="news-body">
        <span className="news-name">{etf ? <a href={etfHref(e.c)}>{etf.name}</a> : <b>{e.n}</b>}</span>
        <span className="muted">
          <MarketBadge etf={{ market: e.m }} /> {e.c}
          {showDate && ` · ${fmtDate(e.d)}`}
          {parts.map((p, i) => <span key={i}> · {p}</span>)}
        </span>
      </div>
      {etf && <BasketButton etf={etf} compact />}
    </li>
  );
}

export function News() {
  const { snap } = useApp();
  const { data: file, error } = useChanges();
  const { items } = useBasket();
  const [kind, setKind] = useState<ChangeKind>("new");
  const [mkt, setMkt] = useState<MarketFilter>("all");
  const [shown, setShown] = useState(PAGE);

  const inMarket = useMemo(() => (file?.events ?? []).filter((e) => mkt === "all" || (e.m ?? "KR") === mkt), [file, mkt]);
  const list = useMemo(() => inMarket.filter((e) => e.t === kind), [inMarket, kind]);
  const mine = useMemo(() => (file ? changesForItems(file, items) : []), [file, items]);
  const newest = snap.asOfUs && snap.asOfUs > snap.asOf ? snap.asOfUs : snap.asOf;
  const recent = file ? countRecent({ ...file, events: inMarket }, newest, RECENT_DAYS) : null;
  const days = useMemo(() => {
    const g = new Map<string, ChangeEvent[]>();
    for (const e of list.slice(0, shown)) g.set(e.d, [...(g.get(e.d) ?? []), e]);
    return [...g];
  }, [list, shown]);

  return (
    <>
      <h1>{tr("새 소식", "News")}</h1>
      <p className="lead">{tr("새로 상장한 ETF, 총보수가 바뀐 ETF, 목록에서 사라진 ETF를 데이터가 갱신될 때마다 직전과 비교해 모읍니다.", "ETFs that were newly listed, changed their fee or dropped off the list, found by comparing each data refresh with the one before.")}</p>

      {mine.length > 0 && (
        <section className="card notice" aria-labelledby="mine-h">
          <h2 id="mine-h">{tr("내 장바구니에 담은 ETF 소식", "News about ETFs in your basket")}</h2>
          <ul className="news-list">{mine.map((e) => <NewsRow key={`${e.t}${e.c}${e.d}`} e={e} showDate />)}</ul>
        </section>
      )}

      {error ? (
        <div className="card empty">{tr("소식 기록을 불러오지 못했습니다. 잠시 뒤 새로고침해 보세요.", "Could not load the news log. Try refreshing in a moment.")}</div>
      ) : !file ? (
        <div className="chart-loading">{tr("불러오는 중…", "Loading…")}</div>
      ) : (
        <>
          <section className="card controls" aria-label={tr("보기 설정", "View settings")}>
            <div className="controls-row">
              <div className="field">
                <span className="field-label" id="nk">{tr(`종류 (최근 ${RECENT_DAYS}일 개수)`, `Type (count over the last ${RECENT_DAYS} days)`)}</span>
                <div className="seg" role="radiogroup" aria-labelledby="nk">
                  {KINDS.map((k) => (
                    <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? "on" : ""} onClick={() => { setKind(k); setShown(PAGE); }}>
                      {KIND_LABEL[k]} {recent ? fmtNum(recent[k]) : ""}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <span className="field-label" id="nm">{tr("상장 시장", "Listing market")}</span>
                <div className="seg" role="radiogroup" aria-labelledby="nm">
                  {MARKET_FILTERS.map((k) => (
                    <button key={k} type="button" role="radio" aria-checked={mkt === k} className={mkt === k ? "on" : ""} onClick={() => { setMkt(k); setShown(PAGE); }}>{MARKET_FILTER_LABEL[k]}</button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {list.length === 0 ? (
            <div className="card empty">{tr(`${fmtDate(file.since)} 이후 기록된 소식이 없습니다.`, `Nothing recorded since ${fmtDate(file.since)}.`)}</div>
          ) : (
            days.map(([d, evs]) => (
              <section key={d} className="card news-day" aria-labelledby={`d${d}`}>
                <h2 id={`d${d}`}>{fmtDate(d)}</h2>
                <ul className="news-list">{evs.map((e) => <NewsRow key={`${e.t}${e.c}`} e={e} />)}</ul>
              </section>
            ))
          )}
          {list.length > shown && (
            <p className="more"><button type="button" className="btn ghost" onClick={() => setShown((n) => n + PAGE)}>{tr(`더 보기 (${Math.min(PAGE, list.length - shown)}개)`, `Show more (${Math.min(PAGE, list.length - shown)})`)}</button></p>
          )}
          <p className="hint">
            {tr(
              `${fmtDate(file.since)}부터 기록했고 최근 180일치만 둡니다. ‘아직 지표 없음’은 막 상장했거나 규모가 작아 수집 기준에 못 미친 해외 ETF입니다. 날짜는 변화를 확인한 데이터의 기준일이라 실제 상장일·폐지일과 며칠 다를 수 있습니다. 티커를 바꾼 해외 ETF는 ‘사라짐’과 ‘새로 상장’으로 나뉘어 보일 수 있고, 해외 보수는 야후 파이낸스 값이라 늦거나 틀릴 때가 있으니 운용사 공시를 확인하세요.`,
              `Recorded since ${fmtDate(file.since)}, keeping the last 180 days. “No metrics yet” marks US ETFs that just listed or are too small to meet the collection thresholds. Dates are the data date on which a change was seen, so they can differ from the actual listing or delisting date by a few days. A US ETF that changed its ticker may show up as both gone and newly listed, and US fees come from Yahoo Finance, which can be late or wrong, so check the issuer's disclosures.`,
            )}
          </p>
        </>
      )}
      <Disclaimer compact />
    </>
  );
}

/** 홈 화면의 한 줄 요약. 기록이 없으면 아무것도 보이지 않는다 */
export function NewsTeaser() {
  const { snap } = useApp();
  const { data: file } = useChanges();
  if (!file) return null;
  const newest = snap.asOfUs && snap.asOfUs > snap.asOf ? snap.asOfUs : snap.asOf;
  const n = countRecent(file, newest, RECENT_DAYS);
  if (n.new + n.fee + n.gone === 0) return null;
  return (
    <p className="hint news-teaser">
      {tr(
        `최근 ${RECENT_DAYS}일 소식: 새로 상장 ${fmtNum(n.new)}개 · 보수 변경 ${fmtNum(n.fee)}개 · 사라짐 ${fmtNum(n.gone)}개`,
        `Last ${RECENT_DAYS} days: ${fmtNum(n.new)} newly listed · ${fmtNum(n.fee)} fee changes · ${fmtNum(n.gone)} gone`,
      )}{" "}
      <a href={href("/news")}>{tr("새 소식 보기", "See the news")}</a>
    </p>
  );
}
