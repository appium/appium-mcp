# iOS 入力経路の切り分け

2026-12-19。iPhone 17 Simulator、iOS 27.3、Xcode 27.3、Joplin 3.7.24 Release。以下は自律エージェントの計測とは別に実施した、テスト用入力欄での再現実験。[全61件](probes.csv)に入力結果をそのまま収録した。実ユーザーの入力は使用していない。

## 欠落

[前回の呼び出し](../ios-isolated/calls.csv)の Joplin notebook 11 回目は、モデルが正しい文字列を各文字一対の keyDown と keyUp として生成した。W3C actions を送信し、応答は成功。後続の画面取得では `Tplans` になっていた。14 回目はバックスペースと再入力の混在であり、最初の送信と同一条件ではない。最終的にはキーボードの座標タップで復旧した。

- Appium MCP 3.2.0 の組み込み XCUITest Driver 13.8.6 が WDA 17.2.1 へ POST /actions を転送。WDA の FBW3CActionsSynthesizer は通常文字をまとめて XCPointerEventPath の typeText に渡す。/wda/keys と /element/:id/value も XCUIElement+FBTyping の FBTypeText で XCTest のテキストイベントを使う。特殊キーやタッチ列は別経路。
- MCP とドライバーを外し、Joplin のノートブック作成欄に直接 WDA から `Travel plans` を送信。開始値が毎回プレースホルダーであることを確認。各設定で WDA 設定値を GET し、毎回クリアし直し、送信終了の 300 ms 後に XML を取得した。タイマーは送信リクエストから応答まで。クリア、読み戻し、設定は除外した。
- WDA も外し、[XCTest 単体](UITestingUITests.m)で同じ画面を毎回起動。イベント合成と公開 API の両方で実行し、400 ms 後に確認。CSV の public は周波数を指定できない公開 typeText。event は WDA と同じ形式の XCTest 非公開 API を使う調査専用コード。実験には前回の [WDA 非リンク構成](../ios-latency/README.md)のテスト本体を差し替えたものを使用した。

|周波数|WDA actions|WDA keys|WDA value|WDA 平均送信秒、3経路計9件|XCTest event|
|---:|---:|---:|---:|---:|---:|
|60|2/3|3/3|3/3|0.444|2/3|
|45|3/3|3/3|3/3|0.531|3/3|
|30|3/3|3/3|3/3|0.644|未実施|
|15|3/3|3/3|3/3|1.032|3/3|
|8|3/3|3/3|3/3|1.691|未実施|

公開 API は 3/3 成功。失敗した 2 件はいずれも `Tavel plans` で、XCTest のイベント合成から iOS キーボード、Joplin の編集処理までのどこかで文字が落ちた。イベント合成成功は文字列一致を保証しない。アプリ内部のイベント受信を計測していないため XCTest 単独の不具合とは断定できない。前回の 45 での欠落はこの小標本では再現しなかった。60 は初回の試行を含み、45 は追加試行。順序や初期化の影響が残る。15 は余裕を見た実験値で、最適値や改善の因果効果は未確定。

### 設定経路

[XCUITest capabilities](https://appium.github.io/appium-xcuitest-driver/latest/reference/capabilities/) と [settings](https://appium.github.io/appium-xcuitest-driver/latest/reference/settings/#maxtypingfrequency) に maxTypingFrequency がある。公式資料の単位表記は毎分だが、今回の WDA の XCUIElement+FBTyping.h は letters per sec と記載。実測でも 12 文字を 15 で約 1 秒、8 で約 1.7 秒であり、毎秒の挙動と整合する。

組み込みドライバーでは、元のコードはセッション作成後に既定の 45 を設定していた。cap のみを指定してもこれで上書きされる。修正版では明示 cap を維持し、明示 settings があればそちらを優先。指定なしは従来どおり 45。今回の全 Focused 試行で WDA セッション作成リクエストの 15 と、事後の周波数上書きがないことをログで確認した。既存版での設定には `{"appium:settings[maxTypingFrequency]":15}`、修正版では `{"appium:maxTypingFrequency":15}` も利用できる。

## 重複

前回の Joplin rename 9 回目はキー入力の API を使わず、[12 回の画面タップ](pointer.csv)を単一の W3C pointer ソースで要求していた。先頭は Shift。各行は viewport の pointerMove、pointerDown、pause、pointerUp、pause。座標とタイミングはそのまま、入力欄は空のノートブック名に統一。毎回新しい WDA セッションでキーボードが出ていることを確認して同じ列を一度だけ送った。早期の探索ではクリア後にキーボード状態が揃わなかったため、比較にはこの独立起動の 4 件を使った。

|WDA|15|45|
|---|---|---|
|17.2.1|TTtrraabbeell. Ttiippss|TTtrraabbeell. Ttiippss|
|[検証用パッチ](lifted-path.patch)|travel tips|travel tips|

FBBaseActionsSynthesizer は直前のイベントパスを維持する。FBPointerUpItem で liftUp 後も次の FBPointerMoveItem が同じパスへ moveToPoint を追加し、さらに次の down が別の接触を生成する。検証用パッチは up 後の接触していない移動を古いパスに追加せず、次の down に位置を任せた。同じ XCTest のまま重複が両条件で消えた。先頭の Shift は元々大文字状態のキーボードを切り替え、小文字になった。座標入力ではキーボード状態と配列も結果に影響する。

パッチは一時コピーでビルド・検証した。WDA 本体への公開、依存関係の書き換え、エージェント比較への適用はしていない。ドラッグ、複数指、圧力、複合パスの回帰試験は未実施。

## Argent

[固定版の iOS Simulator 分岐](https://github.com/software-mansion/argent/blob/50523d0c214c428b0ba425ca4cc6be9b721b7321/packages/tool-server/src/tools/keyboard/platforms/ios.ts)では、必要に応じてフォーカス確認または clear を行い、[simulator-server の HID](https://github.com/software-mansion/argent/blob/50523d0c214c428b0ba425ca4cc6be9b721b7321/packages/tool-server/src/tools/keyboard/simulator-server-keys.ts)でキーを送る。保持 20 ms、既定の間隔設定 50 ms。実機用の XCTest runner と経路が異なる。[読み戻し](https://github.com/software-mansion/argent/blob/50523d0c214c428b0ba425ca4cc6be9b721b7321/packages/tool-server/src/tools/keyboard/ios-readback.ts)では入力前に空で識別可能な欄を対象にし、欠落の疑いを警告する。ACK と文字列の一致を区別する設計を参考に、Focused では既存の Appium API を使って入力直後の全体値との一致を返すようにした。
