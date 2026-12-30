import { describe, expect, it } from "vitest";
import { BULK_LIMIT, changesForItems, countRecent, diffData, isFeeChange, mergeChanges, type ChangeSnap, type ChangesFile } from "./changes";

type E = ChangeSnap["etfs"][number];
const kr = (code: string, over: Partial<E> = {}): E => ({ code, name: `국내 ${code}`, fee: 0.5, m: { firstDate: "20200101" }, ...over });
const us = (code: string, over: Partial<E> = {}): E => ({ code, name: `${code} ETF`, market: "US", fee: 0.5, m: { firstDate: "20200101" }, ...over });
const snap = (etfs: E[], asOf = "20261201", asOfUs = "20261130"): ChangeSnap => ({ asOf, asOfUs, etfs });
const idx = (...rows: [string, string, string][]) => ({ etfs: rows });
const base = [kr("000001"), us("SPY")];
const baseIdx = idx(["OLD", "Old ETF", "low-trading"]);

describe("diffData: 신규 상장", () => {
  it("직전에 없고 막 상장한 국내 ETF 를 첫 거래일과 함께 잡는다", () => {
    const r = diffData(snap(base), snap([...base, kr("000002", { m: { firstDate: "20261124" } })]), baseIdx, baseIdx);
    expect(r).toEqual([{ d: "20261201", t: "new", c: "000002", n: "국내 000002", l: "20261124" }]);
  });
  it("없던 코드라도 오래전에 상장한 것(빠졌다 돌아온 종목·출처 변경)은 신규가 아니다", () => {
    expect(diffData(snap(base), snap([...base, kr("000002")]), baseIdx, baseIdx)).toEqual([]);
  });
  it("해외 미수집 종목은 '20일 미만'·'자료 없음'일 때만, 해외 기준일로 기록한다", () => {
    const now = idx(["OLD", "Old ETF", "low-trading"], ["NEWA", "New A", "short"], ["NEWB", "New B", "no-data"], ["CCC", "Known C", "low-trading"], ["DDD", "D ETN", "etn"]);
    const r = diffData(snap(base), snap(base), baseIdx, now);
    expect(r.map((e) => [e.c, e.t, e.m, e.d])).toEqual([["NEWA", "new", "US", "20261130"], ["NEWB", "new", "US", "20261130"]]);
  });
  it("색인에 있다가 수집 종목이 된 것(또는 반대)은 소식이 아니다", () => {
    const r = diffData(snap(base), snap([...base, us("OLD", { m: { firstDate: "20261120" } })]), baseIdx, idx(["X", "X", "low-trading"]));
    expect(r).toEqual([]);
    expect(diffData(snap(base), snap([kr("000001")]), baseIdx, idx(["OLD", "Old ETF", "low-trading"], ["SPY", "SPY ETF", "short"]))).toEqual([]);
  });
  it("비교할 해외 데이터가 이전에 없었으면(처음 수집) 해외 소식을 만들지 않는다", () => {
    expect(diffData(snap([kr("000001")]), snap(base), null, idx(["N", "N", "short"]))).toEqual([]);
    expect(diffData(snap(base), snap(base), null, idx(["N", "N", "short"]))).toEqual([]);
  });
  it("한 번에 너무 많이 늘면 출처가 바뀐 것으로 보고 통째로 건너뛴다", () => {
    const many = (n: number) => idx(["OLD", "Old ETF", "low-trading"], ...Array.from({ length: n }, (_, i): [string, string, string] => [`N${i}`, `N${i}`, "short"]));
    expect(diffData(snap(base), snap(base), baseIdx, many(BULK_LIMIT))).toHaveLength(BULK_LIMIT);
    expect(diffData(snap(base), snap(base), baseIdx, many(BULK_LIMIT + 1))).toEqual([]);
  });
});

describe("diffData: 사라짐·보수", () => {
  it("국내·해외에서 사라진 ETF 를 잡되, 일시 오류로 못 받은 것은 세지 않는다", () => {
    const r = diffData(snap([...base, kr("000009"), us("ZZZ")]), snap(base), baseIdx, idx(["K", "K", "low-trading"]), ["ZZZ"]);
    expect(r.map((e) => [e.t, e.c, e.n])).toEqual([["gone", "000009", "국내 000009"], ["gone", "OLD", "Old ETF"]]);
  });
  it("보수 변화는 믿을 만한 것만: 0.01%p 이상, 두 배 이내, 0·없음 제외", () => {
    expect(isFeeChange(0.32, 0.3)).toBe(true);
    expect(isFeeChange(0.04, 0.03)).toBe(true);
    expect(isFeeChange(0.1353, 0.1352)).toBe(false);
    expect(isFeeChange(0.03, 0.15)).toBe(false);
    expect(isFeeChange(0.05, 0)).toBe(false);
    expect(isFeeChange(0.5, null)).toBe(false);
    expect(isFeeChange(null, 0.5)).toBe(false);
    const r = diffData(snap(base), snap([kr("000001", { fee: 0.45 }), us("SPY", { fee: 0.5 })]), baseIdx, baseIdx);
    expect(r).toEqual([{ d: "20261201", t: "fee", c: "000001", n: "국내 000001", f: [0.5, 0.45] }]);
  });
});

describe("mergeChanges", () => {
  const file = (events: ChangesFile["events"], since = "20261001"): ChangesFile => ({ version: 1, since, events });
  it("최근 것부터 쌓고 시작일을 유지한다. 처음이면 지금 기준일이 시작일", () => {
    const old = file([{ d: "20261101", t: "new", c: "000001", n: "a" }]);
    const r = mergeChanges(old, [{ d: "20261201", t: "gone", c: "X", n: "x" }, { d: "20261201", t: "new", c: "Y", n: "y" }], snap(base), baseIdx);
    expect(r.events.map((e) => e.c)).toEqual(["Y", "X", "000001"]);
    expect(r.since).toBe("20261001");
    expect(mergeChanges(null, [], snap(base), null)).toEqual({ version: 1, since: "20261201", events: [] });
  });
  it("사라졌던 종목이 다시 나타나면 기록을 지우고 신규로도 치지 않는다", () => {
    const old = file([{ d: "20261120", t: "gone", c: "SPY", n: "SPY", m: "US" }]);
    const r = mergeChanges(old, [{ d: "20261130", t: "new", c: "SPY", n: "SPY", m: "US", l: "20261110" }], snap(base), baseIdx);
    expect(r.events).toEqual([]);
  });
  it("보수가 원래대로 돌아오면(제공처 값이 흔들린 것) 앞의 기록까지 지운다", () => {
    const old = file([{ d: "20261120", t: "fee", c: "SPY", n: "SPY", m: "US", f: [0.5, 0.6] }]);
    expect(mergeChanges(old, [{ d: "20261130", t: "fee", c: "SPY", n: "SPY", m: "US", f: [0.6, 0.5] }], snap(base), baseIdx).events).toEqual([]);
  });
  it("같은 갱신을 두 번 합쳐도 겹치지 않고, 180일 지난 것은 버린다", () => {
    const e = { d: "20261201", t: "new" as const, c: "Y", n: "y" };
    const once = mergeChanges(file([{ d: "20260501", t: "new", c: "Z", n: "z" }]), [e], snap(base), baseIdx);
    expect(once.events).toEqual([e]);
    expect(mergeChanges(once, [e], snap(base), baseIdx).events).toEqual([e]);
  });
});

describe("화면용 계산", () => {
  const f: ChangesFile = {
    version: 1, since: "20261001",
    events: [
      { d: "20261201", t: "fee", c: "SPY", n: "SPY", f: [0.1, 0.09] },
      { d: "20261115", t: "gone", c: "A", n: "A" },
      { d: "20261020", t: "new", c: "A", n: "A" },
    ],
  };
  it("최근 며칠의 종류별 개수", () => {
    expect(countRecent(f, "20261202", 30)).toEqual({ new: 0, gone: 1, fee: 1 });
  });
  it("담은 날 이후의 소식만, 담은 날을 모르면 전부, 신규 상장은 뺀다", () => {
    expect(changesForItems(f, [{ code: "SPY", addedAt: "2026-12-05" }, { code: "A", addedAt: "2026-11-15" }]).map((e) => e.t)).toEqual(["gone"]);
    expect(changesForItems(f, [{ code: "SPY", addedAt: "" }]).map((e) => e.c)).toEqual(["SPY"]);
  });
});
