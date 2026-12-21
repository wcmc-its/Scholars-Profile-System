/**
 * Score repeated extraction draws of one arm, or compare two arms, against the graded gold.
 *
 * One draw is a sample: Sonnet 5.5 takes no temperature, so the same paste can yield different
 * concepts. This averages over draws first and only then compares fixtures.
 *
 *   npx tsx sponsor-draws.ts --selftest
 *   npx tsx sponsor-draws.ts <gold.json> <armDir>              # one arm
 *   npx tsx sponsor-draws.ts <gold.json> <baseDir> <newDir>    # two arms: adds the top-ten rule
 *
 *   <armDir>/*.json : one file per draw, {"<id>": ["cwid", ...ranked] | null}  (null = unmeasured)
 *   NI_OUT=<dir>       writes base.json and new.json for sponsor-ni-test.ts (fixture means over draws)
 *   UNJUDGED_OUT=<f>   writes {"<id>": [cwid]}: everyone in any top K who has no grade. Judge these
 *                      and fold them in (sponsor-merge-union.sh) BEFORE reading any gate.
 *
 * Top-ten rule: an arm is blocked if on any fixture its mean count of grade-2+ people in the top
 * ten is lower by 1.0 or more AND the count fell in at least 70% of draws, pairing draws by name.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { join } from "node:path";

type Grades = Record<string, number>;
type Gold = Record<string, Grades>;
type Draw = Record<string, string[] | null>;

const K = Number(process.env.K ?? 20);
/** Mean of the defined values. nDCG is undefined, not 0, when nobody in the gold has a grade above 0. */
const mean = (xs: readonly (number | null)[]) => {
  const ys = xs.filter((x): x is number => x !== null);
  return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null;
};

/** nDCG@k, same gain, discount and ideal as sponsor-score.jq: an ungraded person counts 0. */
function ndcg(actual: readonly string[], g: Grades, k = K): number | null {
  const dcg = (gs: readonly number[]) =>
    gs.slice(0, k).reduce((s, x, i) => s + (2 ** x - 1) / Math.log2(i + 2), 0);
  const ideal = dcg(Object.values(g).sort((a, b) => b - a));
  return ideal > 0 ? dcg(actual.map((c) => g[c] ?? 0)) / ideal : null;
}

const topTen = (actual: readonly string[], g: Grades, min: number) =>
  actual.slice(0, 10).filter((c) => (g[c] ?? 0) >= min).length;

function score(gold: Gold, draws: readonly Draw[], ids: readonly string[]) {
  return ids.map((id) => {
    const lists = draws.map((d) => d[id] as string[]);
    const g = gold[id];
    const graded = lists.map((l) => l.filter((c) => c in g));
    return {
      id,
      relevant: Object.values(g).filter((x) => x >= 2).length,
      ndcg: lists.map((l) => ndcg(l, g)),
      ndcgGraded: graded.map((l) => ndcg(l, g)),
      top10g2: lists.map((l) => topTen(l, g, 2)),
      top10g3: lists.map((l) => topTen(l, g, 3)),
      coverage: graded.map((l) => l.length / Object.keys(g).length),
    };
  });
}

function topTenRule(base: readonly number[], next: readonly number[]) {
  const net = next.map((n, i) => n - base[i]);
  const fell = net.filter((n) => n < 0).length;
  const m = mean(net) as number;
  return { net: m, fell, blocked: m <= -1 && fell >= 0.7 * net.length };
}

function unjudged(gold: Gold, draws: readonly Draw[]): Record<string, string[]> {
  return Object.fromEntries(
    Object.keys(gold).map((id) => [
      id,
      [...new Set(draws.flatMap((d) => (d[id] ?? []).slice(0, K)))].filter((c) => !(c in gold[id])).sort(),
    ]),
  );
}

function selftest() {
  const g: Grades = { A: 3, B: 2, C: 1 };
  // The same known answer sponsor-eval.sh --selftest holds sponsor-score.jq to.
  assert.ok(Math.abs((ndcg(["A", "C", "B", "X"], g, 4) as number) - 0.97212) < 1e-4);
  assert.equal(ndcg(["A"], { A: 0 }), null);
  const gold: Gold = { f: g };
  const [s] = score(gold, [{ f: ["X", "A", "B"] }, { f: ["C", "A"] }], ["f"]);
  assert.deepEqual([s.top10g2, s.top10g3], [[2, 1], [1, 1]]);
  assert.ok((s.ndcgGraded[0] as number) > (s.ndcg[0] as number), "dropping an ungraded person must raise graded-only nDCG");
  // Nobody relevant: left out of the nDCG mean, still counted (as 0 people) in the top ten.
  const [none] = score({ n: { A: 0 } }, [{ n: ["A"] }], ["n"]);
  assert.deepEqual([none.ndcg, none.top10g2, mean([...none.ndcg, 0.5])], [[null], [0], 0.5]);
  assert.deepEqual(unjudged(gold, [{ f: ["X", "A"] }, { f: null }]), { f: ["X"] });
  // Both halves of the rule are needed: size of the fall, and how often it happened.
  const ten = (n: number) => Array<number>(10).fill(n);
  assert.equal(topTenRule(ten(8), ten(7)).blocked, true);
  assert.equal(topTenRule(ten(8), [...ten(8).slice(4), 7, 7, 7, 7]).blocked, false);
  assert.equal(topTenRule(ten(8), [...ten(8).slice(4), 4, 4, 4, 4]).blocked, false);
  console.log("selftest PASS");
}

function load(dir: string): { names: string[]; draws: Draw[] } {
  const names = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  if (names.length === 0) throw new Error(`no draws in ${dir}`);
  return { names, draws: names.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Draw) };
}

function main() {
  const [goldPath, baseDir, newDir] = process.argv.slice(2);
  if (goldPath === "--selftest") return selftest();
  if (!goldPath || !baseDir) throw new Error("usage: sponsor-draws.ts <gold.json> <baseDir> [newDir]");
  const { prompts } = JSON.parse(readFileSync(goldPath, "utf8")) as {
    prompts: { id: string; ideal: { cwid: string; grade: number }[] }[];
  };
  const gold: Gold = Object.fromEntries(
    prompts.map((p) => [p.id, Object.fromEntries(p.ideal.map((i) => [i.cwid, i.grade]))]),
  );
  const arms = [baseDir, newDir].filter(Boolean).map(load);
  if (arms[1] && arms[1].names.join() !== arms[0].names.join())
    throw new Error("the two arms must hold the same draw file names; draws are paired by name");
  const all = arms.flatMap((a) => a.draws);

  // A fixture any draw failed to measure is dropped from every arm, never scored as a zero.
  const ids = Object.keys(gold).filter((id) => all.every((d) => Array.isArray(d[id])));
  const dropped = Object.keys(gold).filter((id) => !ids.includes(id));
  if (ids.length === 0) throw new Error("no fixture was measured in every draw");
  console.log(`gold=${goldPath}  k=${K}  draws=${arms[0].draws.length}  fixtures=${ids.length}/${Object.keys(gold).length}`);
  if (dropped.length) console.log(`⚠ dropped, unmeasured in at least one draw: ${dropped.join(", ")}`);

  const todo = unjudged(gold, all);
  const nTodo = Object.values(todo).flat().length;
  if (process.env.UNJUDGED_OUT) writeFileSync(process.env.UNJUDGED_OUT, JSON.stringify(todo, null, 1));
  console.log(nTodo ? `⚠ ${nTodo} ungraded people in the top ${K}: judge them before reading any gate` : `every top-${K} person is graded`);

  const f = (x: number | null, d = 4) => (x === null ? "n/a" : x.toFixed(d));
  const scored = arms.map((a) => score(gold, a.draws, ids));
  scored.forEach((rows, a) => {
    const perDraw = arms[a].draws.map((_, d) => mean(rows.map((r) => r.ndcg[d])) as number);
    const m = mean(perDraw) as number;
    const sd = Math.sqrt(perDraw.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, perDraw.length - 1));
    const over = (key: "ndcgGraded" | "top10g2" | "top10g3" | "coverage") => mean(rows.map((r) => mean(r[key])));
    console.log(`\n== arm ${[baseDir, newDir][a]}`);
    console.log(
      `nDCG@${K} ${f(m)}  over ${rows.length - rows.filter((r) => r.ndcg[0] === null).length} fixtures; draws: sd ${f(sd)}, range ${f(Math.max(...perDraw) - Math.min(...perDraw))} | graded-only ${f(over("ndcgGraded"))}` +
        ` | top ten: grade 2+ ${f(over("top10g2"), 2)}, grade 3 ${f(over("top10g3"), 2)} | coverage ${f(over("coverage"), 3)}`,
    );
    const undef = rows.filter((r) => r.ndcg[0] === null).map((r) => r.id);
    if (undef.length) console.log(`⚠ nobody above grade 0, so no nDCG: ${undef.join(", ")}`);
    for (const r of rows)
      console.log(`  ${r.id.padEnd(28)} nDCG ${f(mean(r.ndcg))}  grade 2+ ${f(mean(r.top10g2), 1)}  grade 3 ${f(mean(r.top10g3), 1)}  (gold has ${r.relevant} at 2+)`);
    if (process.env.NI_OUT)
      writeFileSync(
        join(process.env.NI_OUT, a === 0 ? "base.json" : "new.json"),
        JSON.stringify(rows.filter((r) => r.ndcg[0] !== null).map((r) => ({ id: r.id, ndcg_at_k: mean(r.ndcg) }))),
      );
  });
  if (scored[1]) {
    console.log("\n== new minus base");
    let blocked = 0;
    scored[1].forEach((r, i) => {
      const t = topTenRule(scored[0][i].top10g2, r.top10g2);
      blocked += Number(t.blocked);
      console.log(
        `  ${r.id.padEnd(28)} nDCG ${r.ndcg[0] === null ? "n/a" : f((mean(r.ndcg) as number) - (mean(scored[0][i].ndcg) as number))}  grade 2+ in top ten ${f(t.net, 1)}, fell in ${t.fell}/${r.top10g2.length}${t.blocked ? "  <-- BLOCK" : ""}`,
      );
    });
    console.log(`top-ten rule: ${blocked ? `BLOCKED on ${blocked} fixture(s)` : "clear"}`);
  }
}

main();
