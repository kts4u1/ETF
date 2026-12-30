import { useMemo, useState } from "react";
import { fmtDate, fmtMoney, fmtRatio, fmtWon } from "../../core/format";
import { fmtNum, tr } from "../../core/i18n";
import { isOverseas } from "../../core/market";
import { fxNote } from "../../core/market-view";
import { oneYearRange, simulate, type SimMember, type SimMode } from "../../core/simulate";
import { useBasket } from "../basket";
import { Delta, Disclaimer, FxNote, MarketBadge } from "../components/bits";
import { EtfSearch } from "../components/EtfSearch";
import { LineChart } from "../components/LineChart";
import { useApp, useSeries } from "../data";
import { etfHref } from "../router";
import { fullValues } from "../series-utils";
import { readJson, writeJson } from "../storage";

export const CALC_MAX = 8;
const CALC_KEY = "etf-picker:calc:v1";
const YEARS = [1, 2, 3, 5] as const;
const MONEY_MAX = 1e11; // 1,000억 원 — 넘치는 숫자 입력을 막는 상한
const DEFAULT_AMOUNT: Record<SimMode, number> = { monthly: 300_000, lump: 10_000_000 };
const QUICK: Record<SimMode, number[]> = {
  monthly: [100_000, 300_000, 500_000, 1_000_000],
  lump: [1_000_000, 5_000_000, 10_000_000, 50_000_000],
};

interface Pick { code: string; w: number }
interface CalcState {
  picks: Pick[];
  mode: SimMode;
  amount: Record<SimMode, number>;
  years: number;
}

/** n 개로 똑같이 나눈 % 정수(합 100): 3개 → 34, 33, 33 */
export const evenWeights = (n: number): number[] => Array.from({ length: n }, (_, i) => Math.floor(100 / n) + (i < 100 % n ? 1 : 0));
const even = (codes: string[]): Pick[] => evenWeights(codes.length).map((w, i) => ({ code: codes[i] as string, w }));
const isEven = (p: Pick[]) => p.every((x, i) => x.w === evenWeights(p.length)[i]);
const clampW = (n: number) => Math.min(100, Math.max(0, Math.round(n)));

/** 저장된 값(미지의 JSON)을 안전한 상태로. 데이터에 없는 ETF 는 뺀다 */
function restore(raw: unknown, has: (code: string) => boolean): Partial<CalcState> {
  if (!raw || typeof raw !== "object") return {};
  const o = raw as Record<string, unknown>;
  const out: Partial<CalcState> = {};
  if (Array.isArray(o.picks)) {
    const seen = new Set<string>();
    out.picks = (o.picks as unknown[])
      .filter((p): p is Pick => !!p && typeof p === "object" && typeof (p as Pick).code === "string" && Number.isFinite((p as Pick).w))
      .filter((p) => has(p.code) && !seen.has(p.code) && !!seen.add(p.code))
      .slice(0, CALC_MAX)
      .map((p) => ({ code: p.code, w: clampW(p.w) }));
  }
  if (o.mode === "monthly" || o.mode === "lump") out.mode = o.mode;
  if ((YEARS as readonly number[]).includes(o.years as number)) out.years = o.years as number;
  const a = o.amount as Record<string, unknown> | undefined;
  const money = (v: unknown, d: number) => (typeof v === "number" && v > 0 && v <= MONEY_MAX ? Math.round(v) : d);
  if (a && typeof a === "object") out.amount = { monthly: money(a.monthly, DEFAULT_AMOUNT.monthly), lump: money(a.lump, DEFAULT_AMOUNT.lump) };
  return out;
}

export function Calc({ query }: { query: URLSearchParams }) {
  const { byCode, snap } = useApp();
  const { data: series, error } = useSeries();
  const basket = useBasket();
  const [st, setSt] = useState<CalcState>(() => {
    const saved = restore(readJson<unknown>(CALC_KEY), (c) => byCode.has(c));
    // 링크로 들어온 ETF·비중이 먼저, 없으면 지난번 입력, 그것도 없으면 순자산이 가장 큰 국내 ETF 하나로 예시를 보여 준다
    const raw = (query.get("codes") ?? "").split(",").map((c) => c.trim());
    const ws = (query.get("w") ?? "").split(",").map(Number);
    const linked = raw.map((c, i) => ({ code: byCode.get(c)?.code ?? byCode.get(c.toUpperCase())?.code ?? "", w: ws[i] ?? NaN }))
      .filter((p, i, xs) => p.code && xs.findIndex((x) => x.code === p.code) === i)
      .slice(0, CALC_MAX);
    const big = snap.etfs.filter((e) => !isOverseas(e)).reduce((a, b) => (b.aumEok > a.aumEok ? b : a), snap.etfs[0]!);
    const picks = linked.length
      ? linked.every((p) => p.w > 0) ? linked.map((p) => ({ code: p.code, w: clampW(p.w) })) : even(linked.map((p) => p.code))
      : saved.picks?.length ? saved.picks : even([big.code]);
    return { mode: "monthly", amount: DEFAULT_AMOUNT, years: 3, ...saved, picks };
  });
  const set = (patch: Partial<CalcState>) =>
    setSt((cur) => {
      const next = { ...cur, ...patch };
      writeJson(CALC_KEY, next);
      return next;
    });

  const { picks, mode, years } = st;
  const amount = st.amount[mode];
  const etfs = picks.map((p) => byCode.get(p.code)!);
  const codes = useMemo(() => picks.map((p) => p.code), [picks]);
  const sum = picks.reduce((a, p) => a + p.w, 0);
  const hasOverseas = etfs.some(isOverseas);
  const basketCodes = basket.items.map((i) => i.code).filter((c) => byCode.has(c)).slice(0, CALC_MAX);
  const sameAsBasket = basketCodes.length === codes.length && basketCodes.every((c) => codes.includes(c));

  const add = (code: string) => {
    const next = [...picks, { code, w: 0 }];
    // 똑같이 나눈 상태였으면 계속 똑같이, 직접 정한 비중이 있으면 그대로 두고 평균만큼 넣는다
    set({ picks: isEven(picks) ? even(next.map((p) => p.code)) : [...picks, { code, w: clampW(sum / picks.length) }] });
  };
  const remove = (code: string) => {
    const next = picks.filter((p) => p.code !== code);
    set({ picks: isEven(picks) ? even(next.map((p) => p.code)) : next });
  };

  const out = useMemo(() => {
    if (!series) return null;
    const members: SimMember[] = picks.map((p) => ({ code: p.code, weight: p.w, values: fullValues(series, p.code) }));
    const main = simulate({ dates: series.grid, members, mode, amount, years });
    if (!main) return { main: null, other: null, range: null };
    // 같은 총액을 다른 방식으로 넣었다면: 적립 ↔ 거치. 같은 기간이어야 하므로 시작일이 같을 때만 견준다
    const flip = mode === "monthly" ? "lump" : "monthly";
    const months = flip === "monthly" ? new Set(main.path.dates.map((d) => d.slice(0, 6))).size : 1;
    const other = simulate({ dates: series.grid, members, mode: flip, amount: main.invested / months, years });
    return { main, other, range: oneYearRange(series.grid, members) };
  }, [series, picks, mode, amount, years]);
  const r = out?.main ?? null;

  return (
    <>
      <h1>{tr("적립·목돈 계산기", "Savings calculator")}</h1>
      <p className="lead">{tr("이 ETF를 매달 사 모았거나 한 번에 샀다면 지금 얼마가 됐을지, 실제 과거 가격으로 계산합니다. 앞으로의 예상이 아닙니다.", "See what buying these ETFs every month, or all at once, would be worth today, using actual past prices. This is not a forecast.")}</p>

      <section className="card calc-form" aria-label={tr("계산 조건", "Inputs")}>
        <div className="field">
          <span className="field-label">{tr(`ETF와 비중 (최대 ${CALC_MAX}개)`, `ETFs and weights (up to ${CALC_MAX})`)}</span>
          <ul className="calc-picks">
            {picks.map((p, i) => {
              const e = etfs[i]!;
              return (
                <li key={p.code}>
                  <span className="calc-name"><MarketBadge etf={e} /> <a href={etfHref(e.code)}>{e.name}</a></span>
                  {picks.length > 1 && (
                    <label className="calc-weight">
                      <span className="sr-only">{tr(`${e.name} 비중(%)`, `Weight of ${e.name} (%)`)}</span>
                      <input type="text" inputMode="numeric" value={p.w === 0 ? "" : String(p.w)} placeholder="0" onChange={(ev) => {
                        const n = clampW(Number(ev.target.value.replace(/\D/g, "").slice(0, 3)));
                        set({ picks: picks.map((x) => (x.code === p.code ? { ...x, w: n } : x)) });
                      }} />
                      <span aria-hidden>%</span>
                    </label>
                  )}
                  {picks.length > 1 && <button type="button" className="icon-btn" onClick={() => remove(p.code)} aria-label={tr(`${e.name} 빼기`, `Remove ${e.name}`)}>✕</button>}
                </li>
              );
            })}
          </ul>
          {picks.length > 1 && (
            <p className="calc-sum">
              <span className={sum === 100 ? "muted" : ""}>
                {sum === 100 ? tr("비중 합계 100%", "Weights add up to 100%")
                  : sum === 0 ? tr("비중을 하나 이상 입력하세요.", "Enter at least one weight.")
                  : tr(`비중 합계 ${sum}% — 비율대로 100%로 맞춰 계산합니다.`, `Weights add up to ${sum}%, so they are scaled to 100%.`)}
              </span>
              {!isEven(picks) && <button type="button" className="link-btn" onClick={() => set({ picks: even(codes) })}>{tr("똑같이 나누기", "Split evenly")}</button>}
            </p>
          )}
          {picks.length < CALC_MAX && <EtfSearch exclude={codes} onPick={(e) => add(e.code)} label={tr("계산에 넣을 ETF 검색", "Search ETFs to add to the calculation")} />}
          {basketCodes.length > 0 && !sameAsBasket && (
            <p className="calc-sum"><button type="button" className="btn ghost" onClick={() => set({ picks: even(basketCodes) })}>{tr(`장바구니의 ${basketCodes.length}개로 바꾸기`, `Use the ${basketCodes.length} in my basket`)}</button></p>
          )}
        </div>

        <div className="controls-row">
          <div className="field">
            <span className="field-label" id="cm">{tr("넣는 방법", "How to invest")}</span>
            <div className="seg" role="radiogroup" aria-labelledby="cm">
              {(["monthly", "lump"] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={mode === k} className={mode === k ? "on" : ""} onClick={() => set({ mode: k })}>{k === "monthly" ? tr("매달 조금씩", "Every month") : tr("한 번에", "All at once")}</button>
              ))}
            </div>
          </div>
          <div className="field">
            <span className="field-label" id="cy">{tr("언제부터", "Starting")}</span>
            <div className="seg" role="radiogroup" aria-labelledby="cy">
              {YEARS.map((y) => (
                <button key={y} type="button" role="radio" aria-checked={years === y} className={years === y ? "on" : ""} onClick={() => set({ years: y })}>{tr(`${y}년 전`, `${y}y ago`)}</button>
              ))}
            </div>
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="calc-amount">{mode === "monthly" ? tr("매달 넣는 돈", "Amount per month") : tr("처음에 넣는 돈", "Amount at the start")}</label>
          <div className="calc-money">
            <input id="calc-amount" type="text" inputMode="numeric" autoComplete="off" value={amount ? fmtNum(amount) : ""} placeholder="0" onChange={(e) => {
              const n = Math.min(MONEY_MAX, Number(e.target.value.replace(/\D/g, "").slice(0, 12)));
              set({ amount: { ...st.amount, [mode]: n } });
            }} aria-describedby="calc-amount-h" />
            <span id="calc-amount-h" className="muted">{tr("원", "KRW")}{amount >= 10_000 ? ` = ${fmtMoney(amount)}` : ""}</span>
          </div>
          <div className="chips-row">
            {QUICK[mode].map((v) => <button key={v} type="button" className={`chip-btn${amount === v ? " on" : ""}`} aria-pressed={amount === v} onClick={() => set({ amount: { ...st.amount, [mode]: v } })}>{fmtMoney(v)}</button>)}
          </div>
        </div>
      </section>

      {error ? (
        <div className="card empty">{tr("가격 기록을 불러오지 못했습니다. 잠시 뒤 새로고침해 보세요.", "Could not load the price history. Try refreshing in a moment.")}</div>
      ) : !out ? (
        <div className="chart-loading">{tr("가격 기록을 불러오는 중…", "Loading price history…")}</div>
      ) : !r ? (
        <div className="card empty">
          {amount <= 0 ? tr("넣는 돈을 입력하세요.", "Enter an amount.")
            : sum === 0 ? tr("비중을 하나 이상 입력하세요.", "Enter at least one weight.")
            : tr("가격 기록이 너무 짧아 계산할 수 없는 ETF가 있습니다(막 상장). 다른 ETF로 바꿔 보세요.", "One of these ETFs is too new to have enough price history. Try another one.")}
        </div>
      ) : (
        <>
          <section className="card" aria-labelledby="res-h">
            <h2 id="res-h">{tr(`${fmtDate(r.startDate)}부터 ${mode === "monthly" ? `매달 ${fmtMoney(amount)}씩 ${r.buys}번` : `${fmtMoney(amount)}을 한 번에`} 넣었다면`, `If you had invested ${fmtMoney(amount)} ${mode === "monthly" ? `every month, ${r.buys} times,` : "once"} from ${fmtDate(r.startDate)}`)}</h2>
            <p className="calc-big"><b>{fmtMoney(r.value)}</b> <Delta v={r.ret} /></p>
            <dl className="stats">
              <div><dt>{tr("넣은 돈", "Paid in")}</dt><dd>{fmtMoney(r.invested)}</dd></div>
              <div><dt>{r.value >= r.invested ? tr("번 돈", "Gain") : tr("잃은 돈", "Loss")}</dt><dd>{fmtMoney(Math.abs(r.value - r.invested))}</dd></div>
              <div><dt>{tr("연 환산 수익률", "Annualized return")}</dt><dd>{r.annual === null ? "-" : fmtRatio(r.annual, 1, true)}</dd></div>
              <div><dt>{tr("가장 나빴던 때", "Worst moment")}</dt><dd>{r.worst.ret < -0.0005 ? <>{fmtRatio(r.worst.ret, 1)} <small className="muted nowrap">{fmtDate(r.worst.date)}</small></> : tr("원금 아래로 내려간 적 없음", "Never below paid-in")}</dd></div>
            </dl>
            {r.lateCode && (
              <p className="notice">{tr(`${byCode.get(r.lateCode)?.name ?? r.lateCode}의 가격 기록이 ${fmtDate(r.startDate)}부터 있어서 그때부터 계산했습니다.`, `${byCode.get(r.lateCode)?.name ?? r.lateCode} has prices only from ${fmtDate(r.startDate)}, so the calculation starts there.`)}</p>
            )}
            <LineChart
              dates={r.path.dates}
              series={[
                { id: "v", label: tr("평가금액", "Value"), color: "var(--series-1)", emphasis: true, values: r.path.value },
                { id: "i", label: tr("넣은 돈", "Paid in"), color: "var(--text-3)", values: r.path.invested },
              ]}
              yFormat={fmtWon}
              ariaLabel={tr("넣은 돈과 평가금액의 변화 차트", "Chart of amount paid in and value over time")}
            />
            {out.other && out.other.startDate === r.startDate && (
              <p>
                {mode === "monthly"
                  ? tr(`같은 돈(${fmtMoney(r.invested)})을 첫날 한 번에 넣었다면 `, `Investing the same total (${fmtMoney(r.invested)}) all at once on the first day would be `)
                  : tr(`같은 돈을 ${out.other.buys}번으로 나눠 매달 넣었다면 `, `Splitting the same total into ${out.other.buys} monthly buys would be `)}
                <b>{fmtMoney(out.other.value)}</b> (<Delta v={out.other.ret} />){tr("이었습니다.", ".")}
              </p>
            )}
          </section>

          {picks.length > 1 && (
            <section className="card" aria-labelledby="mem-h">
              <h2 id="mem-h">{tr("ETF별 결과", "Result by ETF")}</h2>
              <ul className="calc-members">
                {r.members.map((m) => (
                  <li key={m.code}>
                    <span>{byCode.get(m.code)?.name ?? m.code} <small className="muted">{fmtRatio(m.share, 0)}</small></span>
                    <span className="calc-mv"><b>{fmtMoney(m.value)}</b> <Delta v={m.ret} /></span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card" aria-labelledby="rng-h">
            <h2 id="rng-h">{tr("시작한 때가 달랐다면", "If you had started at another time")}</h2>
            {out.range ? (
              <>
                <p>{tr("같은 비중으로 한 번에 사서 1년 뒤 판 결과를, 가격 기록이 있는 모든 주에 대해 계산했습니다.", "The result of buying once at these weights and selling a year later, for every week in the price history.")}</p>
                <dl className="stats">
                  <div><dt>{tr("최악", "Worst")}</dt><dd><Delta v={out.range.worst.ret} /> <small className="muted nowrap">{fmtDate(out.range.worst.from)}</small></dd></div>
                  <div><dt>{tr("중간", "Middle")}</dt><dd><Delta v={out.range.median} /></dd></div>
                  <div><dt>{tr("최고", "Best")}</dt><dd><Delta v={out.range.best.ret} /> <small className="muted nowrap">{fmtDate(out.range.best.from)}</small></dd></div>
                  <div><dt>{tr("손실로 끝난 비율", "Ended in a loss")}</dt><dd>{fmtRatio(out.range.lossRate, 0)}</dd></div>
                </dl>
                <p className="hint">{tr(`시작 시점 ${fmtNum(out.range.n)}개. 기간이 서로 겹쳐서 독립된 ${fmtNum(out.range.n)}번의 시험은 아닙니다.`, `${fmtNum(out.range.n)} starting weeks. The periods overlap, so these are not ${fmtNum(out.range.n)} independent trials.`)}</p>
              </>
            ) : (
              <p className="muted">{tr("가격 기록이 1년 반이 안 되어 시작 시점별 결과를 낼 수 없습니다.", "There is less than about a year and a half of price history, so this cannot be calculated.")}</p>
            )}
          </section>

          <p className="hint">{tr("주간 종가(분배금을 다시 투자한 것으로 보정)로 계산했습니다. 소수 단위까지 샀다고 보고, 중간에 비중을 다시 맞추지 않았으며, 세금·매매 수수료·환전 비용은 넣지 않았습니다. 총보수는 가격에 이미 들어 있습니다. 지금 데이터에 있는 ETF만 고를 수 있어, 그사이 상장폐지된 ETF의 나쁜 결과는 보이지 않습니다.", "Uses weekly closes adjusted as if distributions were reinvested. Assumes fractional shares and no rebalancing, and leaves out taxes, trading fees and currency exchange costs. The expense ratio is already in the price. Only ETFs in the current data can be chosen, so poor results of ETFs that were delisted along the way are not shown.")}</p>
          {hasOverseas && <FxNote>{fxNote()} {tr("— 해외(미국) 상장 ETF의 결과에는 환율 변동이 들어 있습니다.", "— results for US-listed ETFs include currency moves.")}</FxNote>}
        </>
      )}
      <Disclaimer />
    </>
  );
}
