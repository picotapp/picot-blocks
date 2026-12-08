# 変更履歴

## 0.2.0（2026-12-08）

CODESYS 用のファイルを足しました。ブロックの中身（ST）は 0.1.0 と同じです。

- `PICOT_Blocks.xml`：ブロック 9 種・データ型・共通の関数を PLCopen XML（TC6 2.00）にしたもの。CODESYS の「PLCopenXML のインポート」で取り込めます
- `PICOT_Blocks_Test.xml`：テストベクタと、ブロックをつないだ試験の全部（184 件・3,184 項目）を、CODESYS で動く素の ST にしたもの。`PBT_Run` を呼ぶと、`nFail` に失敗の数が出ます
- 2 つともリリースに添付しています。作り方は `tools/codesys/`
- 試験の XML を素の ST に戻したものを STruC++ 0.8.0 で流し、全件合格を確かめました。**CODESYS での取り込み・コンパイル・試験の合格は、まだ確かめていません。** 結果は Issue で教えてもらえると助かります
- 試験の中のインスタンス名 `sel` を `slc` に変えました（標準関数 SEL と名前がぶつかるため）

## 0.1.0（2026-11-27）

最初の版。

- ブロック 9 種：PB_AnaMon・PB_BinMon・PB_DevCore・PB_Pid・PB_AnaOut・PB_Split・PB_Select・PB_Intlk・PB_ReqDispatch
- 仕様書・テストベクタ・JavaScript の参照実装・ST。テストベクタは JavaScript と ST（STruC++ 0.8.0）の両方で全件合格
- ブロックをつないだ試験：調節計 → 出力、調節計 → スプリットレンジ → 弁 2 つ、2 台の調節計のオーバーライド、カスケード、受付箱
