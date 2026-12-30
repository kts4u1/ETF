// 새 소식 기록(public/data/changes.json)을 git 기록으로부터 처음부터 다시 만든다. 규칙은 src/core/changes.ts.
// 평소에는 필요 없다 — 자동 갱신(scripts/data-changed.ts)이 커밋할 때마다 덧붙인다. 규칙을 바꿨거나 파일이 깨졌을 때 쓴다.
// 사용: git fetch --unshallow (얕은 복제라면) && npx tsx scripts/rebuild-changes.ts
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { diffData, mergeChanges, type ChangeIndex, type ChangeSnap, type ChangesFile } from "../src/core/changes";

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
const show = <T>(rev: string, path: string): T | null => {
  try {
    return JSON.parse(git("show", `${rev}:${path}`)) as T;
  } catch {
    return null;
  }
};

const revs = git("log", "--reverse", "--format=%h", "--", "public/data/snapshot.json").trim().split("\n");
let file: ChangesFile | null = null;
let prev: { snap: ChangeSnap; idx: ChangeIndex | null } | null = null;
const step = (label: string, snap: ChangeSnap | null, idx: ChangeIndex | null) => {
  if (!snap) return;
  const fresh = prev ? diffData(prev.snap, snap, prev.idx, idx) : [];
  const n = (t: string) => fresh.filter((e) => e.t === t).length;
  if (fresh.length) console.log(`${label} ${snap.asOf}: 신규 ${n("new")}, 사라짐 ${n("gone")}, 보수 ${n("fee")}`);
  file = mergeChanges(file, fresh, snap, idx);
  prev = { snap, idx };
};
for (const r of revs) step(r, show<ChangeSnap>(r, "public/data/snapshot.json"), show<ChangeIndex>(r, "public/data/us-index.json"));
const read = <T>(p: string) => JSON.parse(readFileSync(p, "utf8")) as T;
step("작업 폴더", read<ChangeSnap>("public/data/snapshot.json"), read<ChangeIndex>("public/data/us-index.json"));
writeFileSync("public/data/changes.json", `${JSON.stringify(file)}\n`);
console.log(`public/data/changes.json: ${(file as ChangesFile | null)?.events.length ?? 0}건`);
