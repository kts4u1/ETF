import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DEFAULT_PREFS, rankEtfs } from "../core/scoring";
import { countByMarket, mergeSavedPrefs, type MarketCounts } from "../core/market-view";
import type { ChangesFile } from "../core/changes";
import type { HoldingsFile } from "../core/overlap";
import type { EtfRecord, Preferences, Recommendation, Scored, SeriesFile, Snapshot, UsIndexFile } from "../core/types";
import { tr } from "../core/i18n";
import { useLang } from "./lang";
import { readJson, writeJson } from "./storage";

export interface ComboCell {
  n: number;
  ret: number;
  mdd: number;
  p10: number;
  dRet: number;
  dRetCI: number | null;
  dMdd: number;
  dMddCI: number | null;
  mddWin: number;
}
export interface BacktestSummary {
  asOf: string;
  nEtf: number;
  nDates: number;
  profiles: Record<string, Record<string, BacktestCell>>;
  /** 조합 제안 검증: 성향 → 보유기간(m3/m6/m12) → 전략명 → 결과 */
  combos?: Record<string, Record<string, Record<string, ComboCell>>>;
  comboMonths?: number;
  /** 백테스트에 포함된 상장폐지 ETF 수(0이면 생존편향 미보정) */
  delistedIncluded?: number;
  /** 상장폐지 목록을 만든 KRX 스냅샷 기준일(YYYYMMDD, 오름차순). 이 날짜 이후에 폐지된 ETF만 확실히 포함됨 */
  delistedSnapshots?: string[];
}
export interface BacktestCell {
  n: number;
  top: number;
  cand: number;
  excess: number;
  win: number;
  indepN: number;
  indepMean: number;
  /** 비중첩 표본이 2개 미만이면 null(JSON 직렬화 시 NaN → null) */
  indepCI: number | null;
  topMdd: number;
  candMdd: number;
  naiveTop: number;
  naiveMdd: number;
  ic: number | null;
  icCI: number | null;
}

interface AppData {
  snap: Snapshot;
  /** 스냅샷의 시장별 ETF 수(화면 문구에 개수를 박아 두지 않기 위해 여기서 센다) */
  counts: MarketCounts;
  byCode: Map<string, EtfRecord>;
  prefs: Preferences;
  setPrefs: (patch: Partial<Preferences>) => void;
  resetPrefs: () => void;
  /** 동일 지수 중복 제거(설정에 따라)된 추천 결과 */
  rec: Recommendation;
  /** 중복 제거 없이 모든 후보를 점수화한 결과 — 탐색/상세에서 점수 조회용 */
  scoreOf: (code: string) => Scored | undefined;
  allScored: Scored[];
  excludedBy: Map<string, string>;
}

const Ctx = createContext<AppData | null>(null);
// 앱 이름이 바뀌어도 저장된 설정(및 App.tsx 의 테마 키)이 사라지지 않도록 예전 접두사를 유지한다.
const PREFS_KEY = "etf-picker:prefs:v1";

/** 저장된 설정 복원. 시장 필터가 생기기 전에 저장된 설정에는 market 이 없으므로 기본값(전체)으로 채운다. */
function loadPrefs(): Preferences {
  return mergeSavedPrefs(readJson<unknown>(PREFS_KEY));
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export function DataProvider({ children }: { children: ReactNode }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefsState] = useState<Preferences>(loadPrefs);
  const { lang } = useLang();

  useEffect(() => {
    getJson<Snapshot>("./data/snapshot.json")
      .then(setSnap)
      .catch((e: Error) => setError(e.message));
  }, []);

  const setPrefs = useCallback((patch: Partial<Preferences>) => {
    setPrefsState((cur) => {
      const next = { ...cur, ...patch };
      writeJson(PREFS_KEY, next);
      return next;
    });
  }, []);
  const resetPrefs = useCallback(() => {
    setPrefsState(DEFAULT_PREFS);
    writeJson(PREFS_KEY, DEFAULT_PREFS);
  }, []);

  const derived = useMemo(() => {
    if (!snap) return null;
    const byCode = new Map(snap.etfs.map((e) => [e.code, e]));
    const counts = countByMarket(snap.etfs);
    const rec = rankEtfs(snap.etfs, prefs);
    const all = prefs.dedupe ? rankEtfs(snap.etfs, { ...prefs, dedupe: false }) : rec;
    const scoreMap = new Map(all.ranked.map((s) => [s.etf.code, s]));
    const excludedBy = new Map(all.excluded.map((x) => [x.etf.code, x.reason]));
    return { byCode, counts, rec, all, scoreMap, excludedBy };
    // lang: 제외 사유 같은 문장이 결과 안에 들어 있어 언어가 바뀌면 다시 계산한다
  }, [snap, prefs, lang]);

  if (error) {
    return (
      <div className="state-box" role="alert">
        <h2>{tr("데이터를 불러오지 못했습니다", "Could not load the data")}</h2>
        <p>{error}</p>
        <p>
          {tr("처음 실행이라면 터미널에서 ", "If this is your first run, collect the ETF data first with ")}<code>npm run sync</code>{tr(" 로 ETF 데이터를 먼저 수집해 주세요.", " in a terminal.")}
        </p>
      </div>
    );
  }
  if (!snap || !derived) return <div className="state-box">{tr("ETF 데이터를 불러오는 중…", "Loading ETF data…")}</div>;

  const value: AppData = {
    snap,
    counts: derived.counts,
    byCode: derived.byCode,
    prefs,
    setPrefs,
    resetPrefs,
    rec: derived.rec,
    allScored: derived.all.ranked,
    scoreOf: (code) => derived.scoreMap.get(code),
    excludedBy: derived.excludedBy,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppData {
  const v = useContext(Ctx);
  if (!v) throw new Error("DataProvider 밖에서 useApp 을 호출했습니다.");
  return v;
}

// ───────── 지연 로딩 데이터(차트 시계열, 백테스트 요약) ─────────

/** url 이 null 이면 아직 받지 않는다(필요해질 때 url 을 주면 그때 받는다). */
function useLazy<T>(url: string | null): { data: T | null; error: boolean } {
  const [state, setState] = useState<{ data: T | null; error: boolean }>(() => ({ data: (url ? (cache.get(url) as T | undefined) : undefined) ?? null, error: false }));
  useEffect(() => {
    if (!url) return;
    if (cache.has(url)) {
      setState({ data: cache.get(url) as T, error: false });
      return;
    }
    let alive = true;
    getJson<T>(url)
      .then((d) => {
        cache.set(url, d);
        if (alive) setState({ data: d, error: false });
      })
      .catch(() => alive && setState({ data: null, error: true }));
    return () => {
      alive = false;
    };
  }, [url]);
  return state;
}
const cache = new Map<string, unknown>();

export const useSeries = () => useLazy<SeriesFile>("./data/series.json");
/** 새 소식 기록. 파일이 없는 예전 배포에서는 error 가 된다 */
export const useChanges = () => useLazy<ChangesFile>("./data/changes.json");
export const useBacktest = () => useLazy<BacktestSummary>("./data/backtest.json");
/** 구성종목(겹침 분석). 약 1MB 라 겹침 화면에서만 지연 로딩한다. */
export const useHoldings = () => useLazy<HoldingsFile>("./data/holdings.json");
/** 수집 기준 밖의 미국 상장 ETF 이름 색인. 검색할 때(enabled)만 받는다. 파일이 없으면 error 만 true 이고 화면은 그대로 동작한다. */
export const useUsIndex = (enabled: boolean) => useLazy<UsIndexFile>(enabled ? "./data/us-index.json" : null);
