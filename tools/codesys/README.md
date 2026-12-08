# CODESYS 用のファイル（PLCopen XML）

PICOT Blocks を CODESYS に取り込める形（PLCopen XML、TC6 2.00）にします。ブロックの中身は `st/` の ST そのままです。

**CODESYS での取り込み・コンパイル・試験の合格は、まだ確かめていません。** 確かめたのは、試験の XML を素の ST に戻したものが STruC++ 0.8.0 で全件合格することまでです。

## ファイル

できあがりのファイルは、リリースに添付しています。自分で作るときは、リポジトリの一番上で次を実行します（Node.js 20 以降）。

```
node tools/codesys/make_plcopen.mjs
```

`tools/codesys/out/` に次ができます。

| ファイル | 中身 |
|---|---|
| `PICOT_Blocks.xml` | データ型 10（`PB_xxx_Cfg`・`PB_ReqPort`）、`PB_IsFinite`、ブロック 9 種 |
| `PICOT_Blocks_Test.xml` | 試験 184 件（確認 3,184 項目）。1 件ずつの FUNCTION_BLOCK（`T_xxx`）と、全部を 1 回流す `PROGRAM PBT_Run` |
| `test_plain/` | 上の 2 つを素の ST に戻したもの。`node tools/codesys/check_plain.mjs` で STruC++ に流して検算します（STruC++ 0.8.0 のコマンド版を PATH に置くか、環境変数 `STRUCPP` で場所を指定） |

STruC++ の `TEST`・`ASSERT` は CODESYS に無いので、試験は `IF` で失敗を数える形に書き換えています。1 つ失敗しても最後まで流して数えます。

## CODESYS での試し方

1. CODESYS Development System V3.5 で、標準プロジェクトを作ります（デバイスは CODESYS Control Win V3 x64、PLC_PRG は ST）
2. プロジェクト → 「PLCopenXML のインポート」で `PICOT_Blocks.xml`、続けて `PICOT_Blocks_Test.xml` を取り込みます
3. ビルドします
4. PLC_PRG に `PBT_Run();` の 1 行を書きます
5. ソフト PLC を起動し、ログインして書き込み、実行します
6. `PBT_Run` の値で、`done = TRUE`・`nTests = 184`・`nCheck = 3184`・`nFail = 0`・`firstFail` が空、を確かめます

うまくいかないとき：

- 試験は最初のスキャンで 184 件をまとめて流すので、1 スキャンが長くなります。ウォッチドッグで止まったら、タスクのウォッチドッグを切るか、時間を延ばしてください
- 試験の中で 0 で割って NaN・無限大を作っています。ここで例外で止まる場合は、ソフト PLC の設定によります

結果（ビルドのメッセージ、`PBT_Run` の値）を Issue で教えてもらえると助かります。
