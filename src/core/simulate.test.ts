import { afterEach, describe, expect, it } from "vitest";
import { fmtMoney } from "./format";
import { setLang } from "./i18n";
import { commonStart, moneyWeighted, oneYearRange, returnSince, shiftMonths, simulate, type SimMember } from "./simulate";

/** from 부터 7일 간격 날짜 n 개(YYYYMMDD) */
const weeks = (from: string, n: number) =>
  Array.from({ length: n }, (_, i) => new Date(Date.UTC(+from.slice(0, 4), +from.slice(4, 6) - 1, +from.slice(6, 8)) + i * 7 * 86_400_000).toISOString().slice(0, 10).replace(/-/g, ""));
const flat = (code: string, n: number, v = 100): SimMember => ({ code, weight: 1, values: Array(n).fill(v) as number[] });

describe("simulate", () => {
  const dates = weeks("20240105", 105); // 2024-01-05 ~ 2026-01-02, 약 2년

  it("가격이 그대로면 넣은 돈이 그대로 남고 연 수익률은 0", () => {
    const r = simulate({ dates, members: [flat("A", 105)], mode: "monthly", amount: 300_000, years: 1 })!;
    expect(r.buys).toBe(13); // 2025-01 ~ 2026-01, 달마다 첫 주에 한 번
    expect(r.invested).toBe(300_000 * 13);
    expect(r.value).toBeCloseTo(r.invested, 6);
    expect(r.annual).toBeCloseTo(0, 6);
    expect(r.worst.ret).toBeCloseTo(0, 9);
  });

  it("한 번에 넣기: 두 배가 되면 수익률 100%, 연 환산은 기간으로 나눈 값", () => {
    const values = dates.map((_, i) => 100 * 2 ** (i / 104));
    const r = simulate({ dates, members: [{ code: "A", weight: 1, values }], mode: "lump", amount: 1e7, years: 5 })!;
    expect(r.startDate).toBe(dates[0]);
    expect(r.buys).toBe(1);
    expect(r.ret).toBeCloseTo(1, 9);
    expect(r.annual).toBeCloseTo(2 ** (365 / 728) - 1, 6);
  });

  it("적립은 손으로 계산한 값과 같다(가격 100 → 50 → 100, 비중 3:1)", () => {
    const d = ["20260105", "20260202", "20260302"];
    const a: SimMember = { code: "A", weight: 3, values: [100, 50, 100] };
    const b: SimMember = { code: "B", weight: 1, values: [10, 10, 10] };
    const r = simulate({ dates: d, members: [a, b], mode: "monthly", amount: 400, years: 1 })!;
    // A: 300/100 + 300/50 + 300/100 = 12좌 → 1,200 / B: 300 → 300
    expect(r.value).toBeCloseTo(1_500, 9);
    expect(r.invested).toBe(1_200);
    expect(r.members.map((m) => m.share)).toEqual([0.75, 0.25]);
    expect(r.members[0]!.ret).toBeCloseTo(1200 / 900 - 1, 9);
    // 둘째 달: A 3×50+6×50=450, B 200 → 650 / 800
    expect(r.worst).toEqual({ date: "20260202", ret: 650 / 800 - 1 });
    expect(r.annual).toBeNull(); // 1년 미만은 연 환산하지 않는다
  });

  it("늦게 상장한 ETF 가 있으면 그때부터 계산하고 어느 ETF 때문인지 알려 준다", () => {
    const late: SimMember = { code: "NEW", weight: 1, values: dates.map((_, i) => (i < 60 ? null : 100)) };
    const r = simulate({ dates, members: [flat("A", 105), late], mode: "monthly", amount: 1, years: 2 })!;
    expect(r.startDate).toBe(dates[60]);
    expect(r.lateCode).toBe("NEW");
    expect(simulate({ dates, members: [flat("A", 105)], mode: "monthly", amount: 1, years: 2 })!.lateCode).toBeNull();
  });

  it("계산할 수 없는 입력은 null", () => {
    expect(simulate({ dates, members: [], mode: "lump", amount: 1, years: 1 })).toBeNull();
    expect(simulate({ dates, members: [{ ...flat("A", 105), weight: 0 }], mode: "lump", amount: 1, years: 1 })).toBeNull();
    expect(simulate({ dates, members: [flat("A", 105)], mode: "lump", amount: 0, years: 1 })).toBeNull();
    expect(simulate({ dates, members: [{ code: "X", weight: 1, values: dates.map(() => null) }], mode: "lump", amount: 1, years: 1 })).toBeNull();
    const lastOnly: SimMember = { code: "X", weight: 1, values: dates.map((_, i) => (i === 104 ? 1 : null)) };
    expect(simulate({ dates, members: [lastOnly], mode: "lump", amount: 1, years: 1 })).toBeNull();
  });

  it("비중이 같으면 합계가 100이 아니어도 결과가 같다", () => {
    const up: SimMember = { code: "B", weight: 1, values: dates.map((_, i) => 100 + i) };
    const x = simulate({ dates, members: [flat("A", 105), up], mode: "monthly", amount: 1e6, years: 1 })!;
    const y = simulate({ dates, members: [{ ...flat("A", 105), weight: 40 }, { ...up, weight: 40 }], mode: "monthly", amount: 1e6, years: 1 })!;
    expect(y.value).toBeCloseTo(x.value, 6);
  });
});

describe("보조 계산", () => {
  it("shiftMonths: 말일이 없는 달은 말일로", () => {
    expect(shiftMonths("20260331", -1)).toBe("20260228");
    expect(shiftMonths("20260115", 12)).toBe("20270115");
    expect(shiftMonths("20260115", -36)).toBe("20230115");
  });
  it("commonStart: 시세가 전혀 없으면 null", () => {
    expect(commonStart([{ code: "A", weight: 1, values: [null, null] }])).toBeNull();
    expect(commonStart([flat("A", 2), { code: "B", weight: 1, values: [null, 5] }])).toEqual({ index: 1, code: "B" });
  });
  it("moneyWeighted: 1년 전 100, 지금 110 → 10%", () => {
    expect(moneyWeighted([{ date: "20250101", amount: 100 }], "20260101", 110)).toBeCloseTo(0.1, 9);
    expect(moneyWeighted([{ date: "20250101", amount: 100 }], "20260101", 40)).toBeCloseTo(-0.6, 9);
    expect(moneyWeighted([], "20260101", 110)).toBeNull();
  });
  it("oneYearRange: 시작 시점마다 1년 뒤 수익률의 최저·중간·최고와 손실 비율", () => {
    const dates = weeks("20230106", 157);
    const steady: SimMember = { code: "A", weight: 1, values: dates.map((_, i) => 1.1 ** (i / 52)) };
    const r = oneYearRange(dates, [steady])!;
    expect(r.median).toBeCloseTo(0.1, 2);
    expect(r.lossRate).toBe(0);
    expect(r.worst.ret).toBeLessThanOrEqual(r.best.ret);
    const down: SimMember = { code: "A", weight: 1, values: dates.map((_, i) => 0.9 ** (i / 52)) };
    expect(oneYearRange(dates, [down])!.lossRate).toBe(1);
    expect(oneYearRange(dates.slice(0, 60), [flat("A", 60)])).toBeNull(); // 시작 시점이 너무 적다
  });
  it("returnSince: 담은 날 또는 바로 앞 종가부터, 아직 다음 종가가 없으면 null", () => {
    const d = ["20261201", "20261208", "20261215"];
    expect(returnSince(d, [100, 110, 121], "20261210")).toEqual({ from: "20261208", ret: 121 / 110 - 1 });
    expect(returnSince(d, [100, 110, 121], "20261215")).toBeNull();
    expect(returnSince(d, [100, 110, 121], "20261130")).toBeNull();
    expect(returnSince(d, [null, null, 121], "20261208")).toBeNull();
  });
});

describe("fmtMoney", () => {
  afterEach(() => setLang("ko"));
  it("만 원 단위까지", () => {
    expect(fmtMoney(300_000)).toBe("30만원");
    expect(fmtMoney(12_345_678)).toBe("1,235만원");
    expect(fmtMoney(123_450_000)).toBe("1억 2,345만원");
    expect(fmtMoney(200_000_000)).toBe("2억원");
    expect(fmtMoney(-1_230_000)).toBe("-123만원");
  });
  it("영어", () => {
    setLang("en");
    expect(fmtMoney(12_345_678)).toBe("₩12,350,000");
  });
});
