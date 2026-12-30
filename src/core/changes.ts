/**
 * 새 소식: 새로 상장한 ETF · 목록에서 사라진 ETF · 총보수가 바뀐 ETF 를 날짜별로 쌓아 둔 기록(순수 로직).
 *
 * 데이터 갱신이 커밋될 때마다(scripts/data-changed.ts) 직전 커밋의 데이터와 비교해 public/data/changes.json 에 덧붙인다.
 * 제공처 데이터는 흔들리기 때문에, 틀린 소식을 내보내지 않는 쪽으로 거른다.
 * - 신규: 직전에 없던 코드이면서 "정말 막 상장했다"는 근거가 있을 때만. 수집 종목은 첫 거래일이 NEW_MAX_AGE_DAYS 이내, 해외 미수집 종목은
 *   수집 못 한 사유가 "거래일 20일 미만"·"시세 자료 없음"일 때만 본다. 목록 출처가 바뀌거나 일시 오류로 빠졌다가 돌아온 종목이 신규로 잡히지 않는다.
 * - 사라짐: 상장폐지뿐 아니라 티커 변경·합병도 이렇게 보인다. 다시 나타나면 기록에서 지운다. 이번 수집에서 일시 오류로 못 받은 종목은 세지 않는다.
 * - 보수: 0·없음과의 변화, 두 배 넘게 뛰는 변화는 제공처 오류일 때가 많아 뺀다. 원래 값으로 돌아오면 앞의 기록도 지운다.
 * - 한 번에 BULK_LIMIT 개를 넘으면 목록 출처가 바뀐 것으로 보고 그 종류는 통째로 건너뛴다.
 */
import type { UsSkipReason } from "./types";

export type ChangeKind = "new" | "gone" | "fee";

export interface ChangeEvent {
  /** 확인한 데이터의 시세 기준일 YYYYMMDD(실제 상장일·폐지일과 며칠 다를 수 있다) */
  d: string;
  t: ChangeKind;
  c: string;
  n: string;
  /** 해외(미국) 상장이면 "US" */
  m?: "US";
  /** 첫 거래일 YYYYMMDD(신규이고 알 수 있을 때만) */
  l?: string;
  /** 총보수 [이전, 이후] % */
  f?: [number, number];
}

export interface ChangesFile {
  version: 1;
  /** 기록을 시작한 날 YYYYMMDD */
  since: string;
  /** 최근 것부터 */
  events: ChangeEvent[];
}

/** 비교에 필요한 만큼의 스냅샷 모양 */
export interface ChangeSnap {
  asOf: string;
  asOfUs?: string;
  etfs: ReadonlyArray<{ code: string; name: string; market?: string; fee: number | null; m: { firstDate: string } }>;
}
/** UsIndexFile.etfs 와 같은 모양: [티커, 이름, 사유][] */
export interface ChangeIndex {
  etfs: ReadonlyArray<ReadonlyArray<string>>;
}

export const NEW_MAX_AGE_DAYS = 60;
export const KEEP_DAYS = 180;
export const MAX_EVENTS = 2000;
export const BULK_LIMIT = 100;
const FRESH_REASONS: ReadonlySet<string> = new Set<UsSkipReason>(["short", "no-data"]);

const dayNo = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8))) / 86_400_000;
const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{8}$/.test(s);
export const daysBetween = (from: string, to: string): number => Math.round(dayNo(to) - dayNo(from));

/** 믿을 만한 보수 변화인가(둘 다 양수, 0.01%p 이상, 두 배 이내) */
export function isFeeChange(from: number | null, to: number | null): boolean {
  if (from === null || to === null || !(from > 0) || !(to > 0)) return false;
  if (Math.abs(to - from) < 0.01 - 1e-9) return false;
  return to / from <= 2 && from / to <= 2;
}

/** 두 데이터의 차이를 소식으로. unavailable 은 이번 수집에서 일시 오류로 못 받은 코드 */
export function diffData(
  was: ChangeSnap,
  now: ChangeSnap,
  wasIdx: ChangeIndex | null,
  nowIdx: ChangeIndex | null,
  unavailable: Iterable<string> = [],
): ChangeEvent[] {
  const skip = new Set(unavailable);
  const out: ChangeEvent[] = [];
  const add = (xs: ChangeEvent[]) => {
    if (xs.length <= BULK_LIMIT) out.push(...xs);
  };
  const fresh = (first: string, d: string) => isYmd(first) && isYmd(d) && daysBetween(first, d) <= NEW_MAX_AGE_DAYS;

  for (const us of [false, true]) {
    const d = us ? now.asOfUs : now.asOf;
    if (!isYmd(d)) continue;
    const pick = (s: ChangeSnap) => new Map(s.etfs.filter((e) => (e.market === "US") === us).map((e) => [e.code, e]));
    const a = pick(was);
    const b = pick(now);
    // 해외는 수집 종목과 이름 색인(미수집)을 합쳐서 본다. ETN 은 ETF 가 아니므로 뺀다
    const names = (idx: ChangeIndex | null) => new Map((us ? (idx?.etfs ?? []) : []).filter((r) => r[2] !== "etn").map((r) => [r[0] as string, r]));
    const ai = names(wasIdx);
    const bi = names(nowIdx);
    if (a.size === 0 || (us && (ai.size === 0 || bi.size === 0))) continue; // 비교할 이전 데이터가 없다
    const mk = us ? { m: "US" as const } : {};

    const fresher: ChangeEvent[] = [];
    for (const e of b.values()) {
      if (!a.has(e.code) && !ai.has(e.code) && fresh(e.m.firstDate, d)) fresher.push({ d, t: "new", c: e.code, n: e.name, ...mk, l: e.m.firstDate });
    }
    for (const [c, r] of bi) {
      if (!b.has(c) && !a.has(c) && !ai.has(c) && FRESH_REASONS.has(r[2] ?? "")) fresher.push({ d, t: "new", c, n: r[1] || c, ...mk });
    }
    add(fresher);

    const lost: ChangeEvent[] = [];
    for (const [c, n] of [...[...a.values()].map((e) => [e.code, e.name] as const), ...[...ai.values()].map((r) => [r[0] as string, r[1] || (r[0] as string)] as const)]) {
      if (!b.has(c) && !bi.has(c) && !skip.has(c) && !lost.some((x) => x.c === c)) lost.push({ d, t: "gone", c, n, ...mk });
    }
    add(lost);

    const fees: ChangeEvent[] = [];
    for (const e of b.values()) {
      const p = a.get(e.code);
      if (p && isFeeChange(p.fee, e.fee)) fees.push({ d, t: "fee", c: e.code, n: e.name, ...mk, f: [p.fee as number, e.fee as number] });
    }
    add(fees);
  }
  return out;
}

const KIND_ORDER: Record<ChangeKind, number> = { new: 0, fee: 1, gone: 2 };

/** 기록에 새 소식을 합친다: 되돌아온 것(다시 나타난 종목·원래대로 돌아온 보수)은 앞의 기록까지 지우고, 오래된 것은 버린다 */
export function mergeChanges(file: ChangesFile | null, fresh: readonly ChangeEvent[], now: ChangeSnap, nowIdx: ChangeIndex | null): ChangesFile {
  const present = new Set([...now.etfs.map((e) => e.code), ...(nowIdx?.etfs ?? []).map((r) => r[0] as string)]);
  const old = file?.events ?? [];
  const back = new Set(old.filter((e) => e.t === "gone" && present.has(e.c)).map((e) => e.c));
  let events = old.filter((e) => !(e.t === "gone" && back.has(e.c)));
  for (const e of fresh) {
    if (e.t === "new" && back.has(e.c)) continue; // 빠졌다가 돌아온 것은 신규 상장이 아니다
    if (e.t === "fee" && e.f) {
      const [from, to] = e.f;
      const undone = events.find((x) => x.t === "fee" && x.c === e.c && x.f && Math.abs(x.f[0] - to) < 1e-9 && Math.abs(x.f[1] - from) < 1e-9);
      if (undone) {
        events = events.filter((x) => x !== undone);
        continue;
      }
    }
    if (!events.some((x) => x.t === e.t && x.c === e.c && x.d === e.d)) events.push(e);
  }
  const newest = [now.asOf, now.asOfUs].filter(isYmd).sort().pop() ?? now.asOf;
  events = events
    .filter((e) => daysBetween(e.d, newest) <= KEEP_DAYS)
    .sort((x, y) => y.d.localeCompare(x.d) || KIND_ORDER[x.t] - KIND_ORDER[y.t] || (x.m ?? "").localeCompare(y.m ?? "") || x.c.localeCompare(y.c))
    .slice(0, MAX_EVENTS);
  return { version: 1, since: file?.since ?? now.asOf, events };
}

/** 최근 days 일 동안의 종류별 개수(newest 는 데이터 기준일) */
export function countRecent(file: ChangesFile, newest: string, days: number): Record<ChangeKind, number> {
  const n: Record<ChangeKind, number> = { new: 0, gone: 0, fee: 0 };
  for (const e of file.events) if (daysBetween(e.d, newest) < days) n[e.t]++;
  return n;
}

/** 장바구니에 담은 뒤에 생긴 소식(담은 날을 모르면 전부). 신규 상장은 알릴 일이 아니라서 뺀다 */
export function changesForItems(file: ChangesFile, items: ReadonlyArray<{ code: string; addedAt: string }>): ChangeEvent[] {
  const added = new Map(items.map((i) => [i.code, i.addedAt.replace(/-/g, "")]));
  return file.events.filter((e) => e.t !== "new" && added.has(e.c) && e.d >= (added.get(e.c) as string));
}
