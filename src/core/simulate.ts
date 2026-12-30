/**
 * "과거에 이렇게 샀다면" 계산기(순수 로직). 주간 종가(분배금 보정, 해외는 원화 환산)로 매달 넣기(적립)와 한 번에 넣기(거치)를 재연한다.
 *
 * 가정(화면에도 적는다): 넣을 때마다 정한 비중대로 소수 단위까지 사고, 중간에 비중을 다시 맞추지 않으며, 세금·매매 수수료·환전 비용은 넣지 않는다.
 * 총보수는 가격에 이미 반영되어 있다. 과거를 그대로 따라 한 결과일 뿐 앞으로의 예상이 아니다.
 */
export type SimMode = "monthly" | "lump";

export interface SimMember {
  code: string;
  /** 비중(합이 1이 아니어도 된다 — 비율로 맞춘다) */
  weight: number;
  /** dates 와 같은 길이의 종가. 상장 전은 null */
  values: readonly (number | null)[];
}

export interface SimInput {
  /** YYYYMMDD 오름차순(약 1주 간격) */
  dates: readonly string[];
  members: readonly SimMember[];
  mode: SimMode;
  /** 매달(적립) 또는 처음 한 번(거치) 넣는 금액(원) */
  amount: number;
  /** 최근 몇 년을 볼지 */
  years: number;
}

export interface SimResult {
  startDate: string;
  endDate: string;
  /** 요청한 기간보다 늦게 시작했으면 그 원인(가장 늦게 상장한 ETF)의 코드, 아니면 null */
  lateCode: string | null;
  buys: number;
  invested: number;
  value: number;
  /** 넣은 돈 대비 수익률 */
  ret: number;
  /** 연 환산 수익률(적립은 돈이 들어간 시점을 반영한 내부수익률). 1년 미만이면 null */
  annual: number | null;
  /** 넣은 돈보다 가장 많이 줄어 있던 때 */
  worst: { date: string; ret: number };
  path: { dates: string[]; value: number[]; invested: number[] };
  members: { code: string; share: number; invested: number; value: number; ret: number }[];
}

const DAY = 86_400_000;
const time = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)));
const daysOf = (a: string, b: string) => (time(b) - time(a)) / DAY;
/** ymd 에서 months 개월 옮긴 날짜(YYYYMMDD). 말일이 없는 달은 그 달의 말일로 */
export function shiftMonths(ymd: string, months: number): string {
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(4, 6)) - 1 + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const d = new Date(Date.UTC(y, m, Math.min(Number(ymd.slice(6, 8)), last)));
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

const usable = (v: number | null | undefined): v is number => typeof v === "number" && v > 0;

/** 모든 ETF에 시세가 있는 첫 위치와, 그 위치를 정한(가장 늦은) ETF */
export function commonStart(members: readonly SimMember[]): { index: number; code: string } | null {
  let index = 0;
  let code = members[0]?.code ?? "";
  for (const m of members) {
    const i = m.values.findIndex(usable);
    if (i < 0) return null;
    if (i > index) {
      index = i;
      code = m.code;
    }
  }
  return { index, code };
}

/** 여러 번 나눠 넣은 돈의 연 환산 수익률: Σ 넣은 돈 × (1+r)^남은 해 = 평가금액 이 되는 r(이분법). 구할 수 없으면 null */
export function moneyWeighted(flows: readonly { date: string; amount: number }[], end: string, value: number): number | null {
  if (!flows.length || !(value > 0)) return null;
  const f = (r: number) => flows.reduce((a, x) => a + x.amount * (1 + r) ** (daysOf(x.date, end) / 365), 0) - value;
  let lo = -0.999;
  let hi = 10;
  if (f(lo) > 0 || f(hi) < 0) return null;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

export function simulate({ dates, members, mode, amount, years }: SimInput): SimResult | null {
  const total = members.reduce((a, m) => a + Math.max(0, m.weight), 0);
  const end = dates.length - 1;
  if (!members.length || !(total > 0) || !(amount > 0) || end < 1) return null;
  const common = commonStart(members);
  if (!common) return null;
  const from = shiftMonths(dates[end] as string, -Math.round(years * 12));
  const asked = Math.max(0, dates.findIndex((d) => d >= from));
  const start = Math.max(asked, common.index);
  if (start >= end) return null;

  const w = members.map((m) => Math.max(0, m.weight) / total);
  const units = members.map(() => 0);
  const paid = members.map(() => 0);
  const flows: { date: string; amount: number }[] = [];
  const path = { dates: [] as string[], value: [] as number[], invested: [] as number[] };
  let invested = 0;
  let worst = { date: dates[start] as string, ret: 0 };
  let month = "";
  const price = (k: number, i: number) => members[k]!.values[i] as number;
  for (let i = start; i <= end; i++) {
    const d = dates[i] as string;
    if (members.some((m) => !usable(m.values[i]))) return null;
    if (mode === "monthly" ? d.slice(0, 6) !== month : i === start) {
      month = d.slice(0, 6);
      members.forEach((_, k) => {
        units[k]! += (amount * w[k]!) / price(k, i);
        paid[k]! += amount * w[k]!;
      });
      invested += amount;
      flows.push({ date: d, amount });
    }
    const value = units.reduce((a, u, k) => a + u * price(k, i), 0);
    const r = value / invested - 1;
    if (r < worst.ret) worst = { date: d, ret: r };
    path.dates.push(d);
    path.value.push(value);
    path.invested.push(invested);
  }
  const value = path.value[path.value.length - 1] as number;
  const startDate = dates[start] as string;
  const endDate = dates[end] as string;
  return {
    startDate,
    endDate,
    lateCode: common.index > asked ? common.code : null,
    buys: flows.length,
    invested,
    value,
    ret: value / invested - 1,
    annual: daysOf(startDate, endDate) >= 364 ? moneyWeighted(flows, endDate, value) : null,
    worst,
    path,
    members: members.map((m, k) => {
      const v = units[k]! * price(k, end);
      return { code: m.code, share: w[k]!, invested: paid[k]!, value: v, ret: paid[k]! > 0 ? v / paid[k]! - 1 : 0 };
    }),
  };
}

export interface HoldingRange {
  /** 비교한 시작 시점 수(서로 겹치는 기간이라 독립된 표본이 아니다) */
  n: number;
  worst: { from: string; ret: number };
  median: number;
  best: { from: string; ret: number };
  /** 손실로 끝난 비율 */
  lossRate: number;
}

/** 같은 비중으로 아무 때나 한 번에 사서 1년을 들고 있었다면: 시작 시점마다의 1년 수익률 분포. 시작 시점이 20개 미만이면 null */
export function oneYearRange(dates: readonly string[], members: readonly SimMember[]): HoldingRange | null {
  const total = members.reduce((a, m) => a + Math.max(0, m.weight), 0);
  const common = commonStart(members);
  if (!common || !(total > 0)) return null;
  const rows: { from: string; ret: number }[] = [];
  let j = common.index;
  for (let i = common.index; i < dates.length; i++) {
    const to = shiftMonths(dates[i] as string, 12);
    while (j < dates.length && (dates[j] as string) < to) j++;
    if (j >= dates.length) break;
    let v = 0;
    for (const m of members) {
      const a = m.values[i];
      const b = m.values[j];
      if (!usable(a) || !usable(b)) return null;
      v += (Math.max(0, m.weight) / total) * (b / a);
    }
    rows.push({ from: dates[i] as string, ret: v - 1 });
  }
  if (rows.length < 20) return null;
  const s = [...rows].sort((a, b) => a.ret - b.ret);
  const mid = s.length >> 1;
  return {
    n: s.length,
    worst: s[0]!,
    median: s.length % 2 ? s[mid]!.ret : (s[mid - 1]!.ret + s[mid]!.ret) / 2,
    best: s[s.length - 1]!,
    lossRate: s.filter((x) => x.ret < 0).length / s.length,
  };
}

/** 어떤 날(YYYYMMDD) 이후의 등락률: 그날 또는 바로 앞의 주간 종가 → 가장 최근 종가. 아직 그 뒤의 종가가 없거나 상장 전이면 null */
export function returnSince(dates: readonly string[], values: readonly (number | null)[], ymd: string): { from: string; ret: number } | null {
  let base = -1;
  for (let i = 0; i < dates.length && (dates[i] as string) <= ymd; i++) base = i;
  const last = dates.length - 1;
  if (base < 0 || base >= last || !usable(values[base]) || !usable(values[last])) return null;
  return { from: dates[base] as string, ret: (values[last] as number) / (values[base] as number) - 1 };
}
