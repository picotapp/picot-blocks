#!/usr/bin/env node
/**
 * PICOT Blocks を CODESYS に取り込む形（PLCopen XML、TC6 2.00）にする。
 *   node tools/codesys/make_plcopen.mjs
 *
 * 作るもの（out/、リポジトリに入れない）：
 *   PICOT_Blocks.xml       ブロック本体：データ型（PB_xxx_Cfg・PB_ReqPort）、PB_IsFinite、9 ブロック。st の ST をそのまま入れる
 *   PICOT_Blocks_Test.xml  試験：test-vectors の全ケース（vec2st.mjs で作る STruC++ の試験と同じ中身）と手で書いた試験を、
 *                          ケースごとの FUNCTION_BLOCK（T_xxx）にし、PROGRAM PBT_Run が 1 回ずつ呼んで数える
 *   test_plain/            試験を素の ST にしたもの（STruC++ で検算するため。check_plain.mjs）
 *
 * 試験の書き換え（STruC++ の TEST → 素の ST）：
 *   TEST 'ID' … END_TEST              → FUNCTION_BLOCK T_ID（VAR_OUTPUT nCheck・nFail・firstFail）
 *   ASSERT_EQ(a, b, 'm')              → IF (a) <> (b) THEN 失敗を数える
 *   ASSERT_NEAR(a, b, tol, 'm')       → ok := ABS((a) - (b)) <= tol; IF NOT ok …（NaN は失敗になる）
 *   ASSERT_TRUE(x, 'm') / FALSE       → ok := x; IF NOT ok … / IF ok …
 *   x := fb.Cfg; / x := fb.Ports;     → 消す（STruC++ の TEST の中だけで要る書き戻し。CODESYS の VAR_IN_OUT は参照なので要らない）
 * STruC++ の ASSERT は 1 つ失敗するとその試験を止めるが、こちらは最後まで流して数える。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const ST = join(root, "st");
const VEC = join(root, "test-vectors");
const STT = join(root, "tools", "st_test");
const OUT = join(here, "out");
const WORK = join(OUT, "work");
const PLAIN = join(OUT, "test_plain");

const VERSION = JSON.parse(readFileSync(join(root, "js", "package.json"), "utf8")).version;
const LIB_FILES = ["PB_Common.st", "PB_AnaMon.st", "PB_BinMon.st", "PB_DevCore.st", "PB_Pid.st", "PB_Intlk.st", "PB_ReqDispatch.st", "PB_AnaOut.st", "PB_Split.st", "PB_Select.st"];
const BLOCKS = ["PB_AnaMon", "PB_BinMon", "PB_DevCore", "PB_Pid", "PB_Intlk", "PB_ReqDispatch", "PB_AnaOut", "PB_Split", "PB_Select"];
const EXTRA_TESTS = ["test_PB_Pid_cascade.st", "test_PB_ReqDispatch_wired.st", "test_wired_out.st"];
const EXTRA_POUS = ["harness_dispatch.st"]; // 試験専用の FB（ブロック本体ではない）

// ---------- ST の読み取り ----------

const ELEMENTARY = new Set(["BOOL", "BYTE", "WORD", "DWORD", "LWORD", "SINT", "INT", "DINT", "LINT", "USINT", "UINT", "UDINT", "ULINT", "REAL", "LREAL", "TIME", "STRING"]);

/** (* … *) のコメントを消す（入れ子なし）。行の位置は保つ */
const stripComments = (s) => s.replace(/\(\*[\s\S]*?\*\)/g, (m) => m.replace(/[^\n]/g, " "));

/** 宣言の並び（VAR … END_VAR の中身）→ [{name, type, init}] */
function parseDecls(text) {
  const out = [];
  for (let d of stripComments(text).split(";")) {
    d = d.trim();
    if (!d) continue;
    const m = d.match(/^([\w\s,]+?)\s*:\s*([\s\S]+?)(?:\s*:=\s*([\s\S]+))?$/);
    if (!m) throw new Error(`宣言を読めない：${d}`);
    for (const name of m[1].split(",").map((x) => x.trim())) out.push({ name, type: m[2].replace(/\s+/g, " ").trim(), init: m[3]?.trim() });
  }
  return out;
}

/** ファイル → { types: [{name, members}], pous: [{name, kind, ret, sections: {kind: decls}, body}] } */
function parseFile(src) {
  const types = [];
  const pous = [];
  for (const m of src.matchAll(/\bTYPE\s+(\w+)\s*:\s*STRUCT\b([\s\S]*?)\bEND_STRUCT\s*;?\s*END_TYPE/g)) {
    types.push({ name: m[1], members: parseDecls(m[2]) });
  }
  const re = /\b(FUNCTION_BLOCK|FUNCTION|PROGRAM)\s+(\w+)(?:\s*:\s*(\w+))?([\s\S]*?)\bEND_\1\b/g;
  for (const m of stripCommentsKeepBody(src).matchAll(re)) {
    const [, kind, name, ret, inner] = m;
    const sections = [];
    let rest = inner;
    const sec = /^\s*(?:\(\*[\s\S]*?\*\)\s*)*\b(VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR)\b([\s\S]*?)\bEND_VAR\b/;
    let s;
    while ((s = rest.match(sec))) {
      sections.push({ kind: s[1], decls: parseDecls(s[2]) });
      rest = rest.slice(s.index + s[0].length);
    }
    pous.push({ name, kind, ret, sections, body: rest.replace(/^\s*\n/, "").replace(/\s+$/, "") + "\n" });
  }
  return { types, pous };
}

/** POU の見出しの前の注釈（ファイル冒頭の説明など）は POU に入れない。本文のコメントは残す */
function stripCommentsKeepBody(src) {
  // TYPE … END_TYPE を消して、POU の正規表現が TYPE の中身にかからないようにする
  return src.replace(/\bTYPE\s+\w+\s*:\s*STRUCT\b[\s\S]*?\bEND_TYPE/g, (m) => m.replace(/[^\n]/g, " "));
}

// ---------- PLCopen XML ----------

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function typeXml(t) {
  const arr = t.match(/^ARRAY\s*\[\s*(-?\d+)\s*\.\.\s*(-?\d+)\s*\]\s*OF\s+(.+)$/i);
  if (arr) return `<array><dimension lower="${arr[1]}" upper="${arr[2]}" /><baseType>${typeXml(arr[3].trim())}</baseType></array>`;
  const str = t.match(/^STRING\s*\(\s*(\d+)\s*\)$/i);
  if (str) return `<string length="${str[1]}" />`;
  if (ELEMENTARY.has(t.toUpperCase())) return t.toUpperCase() === "STRING" ? "<string />" : `<${t.toUpperCase()} />`;
  return `<derived name="${t}" />`;
}

function varXml(d, ind) {
  const init = d.init !== undefined ? `<initialValue><simpleValue value="${esc(d.init)}" /></initialValue>` : "";
  return `${ind}<variable name="${d.name}"><type>${typeXml(d.type)}</type>${init}</variable>\n`;
}

const SECTION_TAG = { VAR_INPUT: "inputVars", VAR_OUTPUT: "outputVars", VAR_IN_OUT: "inOutVars", VAR: "localVars" };
const POU_TYPE = { FUNCTION_BLOCK: "functionBlock", FUNCTION: "function", PROGRAM: "program" };

function pouXml(p) {
  let s = `      <pou name="${p.name}" pouType="${POU_TYPE[p.kind]}">\n        <interface>\n`;
  if (p.ret) s += `          <returnType>${typeXml(p.ret)}</returnType>\n`;
  for (const sec of p.sections) {
    s += `          <${SECTION_TAG[sec.kind]}>\n`;
    for (const d of sec.decls) s += varXml(d, "            ");
    s += `          </${SECTION_TAG[sec.kind]}>\n`;
  }
  s += `        </interface>\n        <body>\n          <ST>\n            <xhtml xmlns="http://www.w3.org/1999/xhtml">${esc(p.body)}</xhtml>\n          </ST>\n        </body>\n      </pou>\n`;
  return s;
}

function dutXml(t) {
  let s = `      <dataType name="${t.name}">\n        <baseType>\n          <struct>\n`;
  for (const m of t.members) s += varXml(m, "            ");
  return s + `          </struct>\n        </baseType>\n      </dataType>\n`;
}

function projectXml(name, types, pous) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, "");
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- ${name}：PICOT Blocks ${VERSION}（MIT）。make_plcopen.mjs で ST のソースから作った。手で直さない -->
<project xmlns="http://www.plcopen.org/xml/tc6_0200">
  <fileHeader companyName="PICOT" productName="PICOT Blocks" productVersion="${VERSION}" creationDateTime="${now}" />
  <contentHeader name="${name}" modificationDateTime="${now}">
    <coordinateInfo>
      <fbd><scaling x="1" y="1" /></fbd>
      <ld><scaling x="1" y="1" /></ld>
      <sfc><scaling x="1" y="1" /></sfc>
    </coordinateInfo>
  </contentHeader>
  <types>
    <dataTypes>
${types.map(dutXml).join("")}    </dataTypes>
    <pous>
${pous.map(pouXml).join("")}    </pous>
  </types>
  <instances>
    <configurations />
  </instances>
</project>
`;
}

// ---------- 試験の書き換え ----------

/** 引数の並びを、括弧と文字列を考えて分ける */
function splitArgs(s) {
  const out = [];
  let depth = 0, inStr = false, cur = "";
  for (const ch of s) {
    if (inStr) { cur += ch; if (ch === "'") inStr = false; continue; }
    if (ch === "'") { inStr = true; cur += ch; continue; }
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const fail = (msg, ind) => `${ind}nFail := nFail + 1;\n${ind}IF nFail = 1 THEN firstFail := ${msg}; END_IF;\n`;

function convertAssert(line) {
  const m = line.match(/^(\s*)ASSERT_(EQ|NEAR|TRUE|FALSE)\s*\(([\s\S]*)\)\s*;\s*$/);
  if (!m) return null;
  const [, ind, kind, argStr] = m;
  const a = splitArgs(argStr);
  const msg = a[a.length - 1];
  let s = `${ind}nCheck := nCheck + 1;\n`;
  const in2 = ind + "  ";
  if (kind === "EQ") s += `${ind}IF (${a[0]}) <> (${a[1]}) THEN\n${fail(msg, in2)}${ind}END_IF;\n`;
  if (kind === "NEAR") s += `${ind}ok := ABS((${a[0]}) - (${a[1]})) <= ${a[2]};\n${ind}IF NOT ok THEN\n${fail(msg, in2)}${ind}END_IF;\n`;
  if (kind === "TRUE") s += `${ind}ok := ${a[0]};\n${ind}IF NOT ok THEN\n${fail(msg, in2)}${ind}END_IF;\n`;
  if (kind === "FALSE") s += `${ind}ok := ${a[0]};\n${ind}IF ok THEN\n${fail(msg, in2)}${ind}END_IF;\n`;
  return s;
}

const WRITE_BACK = /^\s*\w+\s*:=\s*\w+\.(Cfg|Ports)\s*;\s*$/;

/** STruC++ の試験ファイル → [{name, id, pou}] */
function convertTests(src) {
  const tests = [];
  for (const m of src.matchAll(/^TEST\s+'([^']+)'\s*\n([\s\S]*?)^END_TEST\b/gm)) {
    const id = m[1];
    const name = "T_" + id.replace(/[^A-Za-z0-9]+/g, "_").replace(/_+$/, "");
    let inner = m[2];
    const varM = inner.match(/^\s*VAR\b([\s\S]*?)\bEND_VAR\b/);
    const locals = varM ? parseDecls(varM[1]) : [];
    if (varM) inner = inner.slice(varM.index + varM[0].length);
    const lines = [];
    let asserts = 0;
    // ASSERT は 1 行に収まっている（vec2st と手書きの試験の書き方）。念のため複数行にまたがるものは止める
    for (const line of inner.split("\n")) {
      if (WRITE_BACK.test(line)) continue;
      if (/ASSERT_/.test(line)) {
        const c = convertAssert(line);
        if (!c) throw new Error(`ASSERT を書き換えられない（${id}）：${line}`);
        lines.push(c.replace(/\n$/, ""));
        asserts++;
        continue;
      }
      lines.push(line);
    }
    tests.push({
      id,
      name,
      asserts,
      pou: {
        name,
        kind: "FUNCTION_BLOCK",
        sections: [
          { kind: "VAR_OUTPUT", decls: [{ name: "nCheck", type: "DINT" }, { name: "nFail", type: "DINT" }, { name: "firstFail", type: "STRING(80)" }] },
          { kind: "VAR", decls: [...locals, { name: "ok", type: "BOOL" }] },
        ],
        body: `(* 試験 ${id}（make_plcopen.mjs が STruC++ の試験から書き換えた） *)\n` + lines.join("\n").replace(/^\s*\n/, "").replace(/\s+$/, "") + "\n",
      },
    });
  }
  return tests;
}

function runnerPou(tests) {
  const calls = tests
    .map((t) => `  i_${t.name}();\n  nCheck := nCheck + i_${t.name}.nCheck;\n  IF i_${t.name}.nFail > 0 THEN\n    nFail := nFail + i_${t.name}.nFail;\n    nFailedTests := nFailedTests + 1;\n    IF firstFail = '' THEN firstFail := i_${t.name}.firstFail; END_IF;\n  END_IF;`)
    .join("\n");
  return {
    name: "PBT_Run",
    kind: "PROGRAM",
    sections: [
      {
        kind: "VAR",
        decls: [
          { name: "done", type: "BOOL" },
          { name: "nTests", type: "DINT" },
          { name: "nCheck", type: "DINT" },
          { name: "nFail", type: "DINT" },
          { name: "nFailedTests", type: "DINT" },
          { name: "firstFail", type: "STRING(80)" },
          ...tests.map((t) => ({ name: `i_${t.name}`, type: t.name })),
        ],
      },
    ],
    body: `(* PICOT Blocks の全試験を、最初のスキャンで 1 回だけ流す。
 * 見るところ：done = TRUE、nFail = 0、nCheck = ${tests.reduce((n, t) => n + t.asserts, 0)}、nTests = ${tests.length}。
 * 失敗があれば firstFail に最初の失敗の場所（ケース・ステップ・項目）が入る。 *)
IF NOT done THEN
  nTests := ${tests.length};
${calls}
  done := TRUE;
END_IF;
`,
  };
}

// ---------- 実行 ----------

rmSync(OUT, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
mkdirSync(PLAIN, { recursive: true });

const lib = { types: [], pous: [] };
for (const f of LIB_FILES) {
  const p = parseFile(readFileSync(join(ST, f), "utf8"));
  lib.types.push(...p.types);
  lib.pous.push(...p.pous);
}
writeFileSync(join(OUT, "PICOT_Blocks.xml"), projectXml("PICOT_Blocks", lib.types, lib.pous));

const tests = [];
for (const b of BLOCKS) {
  const t = join(WORK, `test_${b}.st`);
  execFileSync("node", [join(STT, "vec2st.mjs"), join(VEC, `${b}_基本版.json`), t, ...LIB_FILES.map((f) => join(ST, f))], { stdio: ["ignore", "ignore", "inherit"] });
  tests.push(...convertTests(readFileSync(t, "utf8")));
}
for (const f of EXTRA_TESTS) tests.push(...convertTests(readFileSync(join(STT, f), "utf8")));
const harness = EXTRA_POUS.flatMap((f) => parseFile(readFileSync(join(STT, f), "utf8")).pous);
const runner = runnerPou(tests);
writeFileSync(join(OUT, "PICOT_Blocks_Test.xml"), projectXml("PICOT_Blocks_Test", [], [...harness, ...tests.map((t) => t.pou), runner]));

// 検算用の素の ST（STruC++）
const stOf = (p) => {
  let s = `${p.kind} ${p.name}${p.ret ? " : " + p.ret : ""}\n`;
  for (const sec of p.sections) {
    s += `${sec.kind}\n` + sec.decls.map((d) => `  ${d.name} : ${d.type}${d.init !== undefined ? " := " + d.init : ""};\n`).join("") + "END_VAR\n";
  }
  return s + p.body + `END_${p.kind}\n\n`;
};
writeFileSync(join(PLAIN, "tests.st"), [...harness, ...tests.map((t) => t.pou), runner].map(stOf).join(""));
writeFileSync(join(PLAIN, "lib_roundtrip.st"), lib.types.map((t) => `TYPE ${t.name} :\nSTRUCT\n${t.members.map((m) => `  ${m.name} : ${m.type}${m.init !== undefined ? " := " + m.init : ""};\n`).join("")}END_STRUCT;\nEND_TYPE\n\n`).join("") + lib.pous.map(stOf).join(""));

const nAsserts = tests.reduce((n, t) => n + t.asserts, 0);
console.log(`PICOT_Blocks.xml：データ型 ${lib.types.length}・POU ${lib.pous.length}（${lib.pous.map((p) => p.name).join("・")}）`);
console.log(`PICOT_Blocks_Test.xml：試験 ${tests.length} 件・確認 ${nAsserts} 項目、試験専用の FB ${harness.length}、PROGRAM PBT_Run`);
