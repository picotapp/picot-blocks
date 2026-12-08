/**
 * make_plcopen.mjs が作った試験（out/test_plain/）を STruC++ で流し、PBT_Run が全件合格するかを確かめる。
 *   node tools/codesys/check_plain.mjs
 * PROGRAM PBT_Run を FUNCTION_BLOCK に読み替え、STruC++ の TEST で 1 回呼んで done・件数・nFail を見る。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const STRUCPP = process.env.STRUCPP ?? "strucpp";
const PLAIN = join(here, "out", "test_plain");

let t = readFileSync(join(PLAIN, "tests.st"), "utf8");
const m = t.match(/PROGRAM PBT_Run\b[\s\S]*?END_PROGRAM/);
if (!m) throw new Error("PROGRAM PBT_Run が見つからない（先に make_plcopen.mjs を実行する）");
t = t.replace(m[0], m[0].replace("PROGRAM PBT_Run", "FUNCTION_BLOCK PBT_Run_FB").replace(/END_PROGRAM$/, "END_FUNCTION_BLOCK"));
const nTests = Number(process.argv[2] ?? 184);
const nCheck = Number(process.argv[3] ?? 3184);

const dir = mkdtempSync(join(tmpdir(), "pb-codesys-"));
try {
  writeFileSync(join(dir, "tests_fb.st"), t);
  writeFileSync(join(dir, "run_test.st"), `TEST 'PBT_Run all'
VAR r : PBT_Run_FB; END_VAR
r();
ASSERT_TRUE(r.done, 'done');
ASSERT_EQ(r.nTests, ${nTests}, 'nTests');
ASSERT_EQ(r.nCheck, ${nCheck}, 'nCheck');
ASSERT_EQ(r.nFail, 0, 'nFail');
END_TEST
`);
  const out = execFileSync(STRUCPP, [join(PLAIN, "lib_roundtrip.st"), join(dir, "tests_fb.st"), "--test", join(dir, "run_test.st")], { encoding: "utf8" });
  console.log(out.trim());
} catch (e) {
  console.log((e.stdout ?? "") + (e.stderr ?? ""));
  console.log("不合格");
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
