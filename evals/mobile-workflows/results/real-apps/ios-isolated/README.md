# iOS 12課題の再評価と XCTest の遅延修正

2026年12月19日。両者とも12/12成功。24試行の全件でシミュレータを再起動し、TouchEventsCompleted のタイムアウトは0件だった。Argent が8課題、Focused が4課題で速かった。入力を伴う7課題に経過時間差の93.9%が集中した。

[試行一覧](attempts.csv)・[12組の比較](pairs.csv)・[362件の実際の呼び出し](calls.csv)・[XCTest の再現と検証](xctest.csv)

## 測定方法

専用 iPhone 17 Simulator、iOS 27.3、Xcode 27.3。Joplin 6課題を終えて端末を停止してから Immich 6課題を実施した。1台ずつ、各プロバイダーの初回を含め毎回再起動。各アプリで先行側を交互に入れ替え、Joplin は Focused から、Immich は Argent から開始。どちらも先行6回。各条件1試行。失敗を除外したり再試行に置換したりしていない。

Codex CLI 0.172.0、gpt-6.2-sol、low、150秒、新規 ephemeral context、既存の ChatGPT 認証。シェル・他プロバイダー・テストコードを与えず、同一の課題文を使用した。ホストが Joplin の SQLite と Immich のサーバー状態を検証し、保存後の独立再集計でも照合した。[実行方法](../../../REAL_APPS.md)の real_apps.py に両アプリとも `--reboot-ios-before-attempt --ios-timing default` を指定。Joplin は `--arms focused argent`、Immich は逆順。

[前回のツール環境](../../five-providers/environment.json)と同じ Appium MCP 3.2.0、XCUITest Driver 13.8.6、WDA 17.2.1、Argent 0.39.0。全試行で実際のツール定義のハッシュが一致した。Focused は13ツール、Argent は90ツール。Focused の idle は10秒、cool-off は0.5秒。開発中の設定短縮は適用していない。

- Joplin v3.7.24 は[遅延調査](../ios-latency/README.md)の Release バイナリを再利用した。
- Immich v4.0.0 は[前回](../environment.json)と同じコミット・ツールチェーンで再ビルド。両者に同じ署名済み Debug バイナリを使用。実行ファイル SHA-256 は `7c97d9e34e18db24f80f80245d8c3d276612bd8e1f5f948b23fd662616951f08`、kernel_blob は `a8c7e3ce39dbc5fa7f77389bdb97ef0befced891a2e0068a056416c264042f09`。専用サーバーの3イメージは前回と一致した。
- Joplin 前半の一部と Immich の依存関係準備・コード生成が重なった。Immich の Xcode ビルドとサーバー起動は Joplin 終了後。前回との時間差にはビルド、負荷、モデル判断の違いも含まれる。

## どこで差が出たか

表の時間は Codex 起動から終了まで。モデル応答、ターン中の MCP 接続・発見、ツール実行を含む。差は Focused から Argent を引いた秒数。回数は MCP リクエストを数え、複数ステップも1回、ツールエラーも含む。

| アプリ | 課題 | Focused 秒 | Argent 秒 | 差 | 呼び出し F / A | 単独読み取り F / A |
|---|---|---:|---:|---:|---:|---:|
| Joplin | ノートブック作成 | 55.15 | 25.32 | +29.83 | 36 / 5 | 11 / 1 |
| | ノート作成 | 72.38 | 36.45 | +35.93 | 22 / 9 | 10 / 2 |
| | 改名 | 64.12 | 29.85 | +34.27 | 34 / 7 | 11 / 1 |
| | To-do 化 | 18.66 | 22.27 | −3.60 | 6 / 5 | 2 / 1 |
| | ゴミ箱へ移動 | 18.98 | 38.08 | −19.10 | 5 / 8 | 1 / 3 |
| | タグ付け | 46.14 | 28.88 | +17.26 | 21 / 10 | 5 / 1 |
| Immich | お気に入り | 21.37 | 24.19 | −2.82 | 8 / 4 | 6 / 2 |
| | アルバム改名 | 78.84 | 43.65 | +35.19 | 59 / 12 | 22 / 2 |
| | 写真を追加 | 45.63 | 30.74 | +14.89 | 20 / 9 | 14 / 2 |
| | アーカイブ | 49.56 | 29.86 | +19.69 | 25 / 7 | 14 / 1 |
| | 説明を編集 | 43.73 | 38.67 | +5.06 | 21 / 12 | 12 / 2 |
| | アルバム作成 | 21.06 | 40.12 | −19.06 | 7 / 10 | 4 / 2 |
| 合計 | | 535.61 | 388.06 | +147.55 | 264 / 98 | 112 / 20 |

再起動は合計60.810秒対61.885秒、バックエンド起動・事前 discovery は251.865秒対21.660秒。Focused は各回で WDA を起動した。Argent は一部の初期化を最初の要求時に行う。この3区間の和は848.289秒対471.609秒。アプリ復元、事前状態確認、終了処理、ホスト検証、ログ集計は含まない。

### 入力と復旧

ノートブック作成、ノート作成、ノート改名、タグ付け、アルバム改名、説明編集、アルバム作成の7件は381.414秒対242.923秒、200回対65回。残り5件は154.200秒対145.141秒。入力課題の差138.491秒には探索、確認、モデル時間も含まれる。文字入力そのものの処理時間ではない。

- Joplin ノートブック作成で Focused は11回目の key actions で Travel plans を送信。13回目の XML は Tplans、再入力後は Tplan。17〜21回目は削除キーの座標を5回タップし、22〜33回目で12文字を1文字ずつタップ。34回目に正しい値を確認した。Argent は describe 1回、gesture-tap 3回、keyboard 1回。
- Joplin 改名で Focused の9回目は画面キーボードへの pointer 操作。10回目の XML は「TTtrraabbeell. Ttiippss」。19回目に空欄を確認し、31回目に Travel tips を確認した。Argent は clear を付けた keyboard 1回で入力した。
- Immich 改名で Focused は36タップ。XML 上の値は CityW walks、weekend walks、Weekend walks と変化した。59回の MCP 内部処理は合計16.092秒。Argent も8回目の keyboard がフォーカス不足で失敗したが、11回目の再入力で回復した。
- Joplin ノート作成で Argent は4回の run-sequence に9ステップをまとめた。Focused は全12課題で43回の appium_agent_actions に45ステップを渡した。復旧方法やバッチ化にはモデルの判断が含まれる。

### 再観察と画像

Focused の単独読み取りは snapshot 51、page source 52、screenshot 7、find element 2。Argent は describe 14、screenshot 6。差92件は総呼び出し差166件の55.4%。Focused の単独読み取りの内部処理は計13.268秒。追加ターンに伴う推論・通信時間の内訳は未計測。

| タップ | 回数 | 次に単独読み取り |
|---|---:|---:|
| Focused appium_gesture | 91 | 31 |
| Focused appium_agent_actions 単独 tap | 40 | 11 |
| Argent gesture-tap | 64 | 2 |

Argent の gesture-tap 64件すべてに操作後の画面情報があり、30件は画像も含んだ。Focused の agent_actions も43件すべてで行または差分を返した。Argent 全体で画像付き結果46件、Focused は3件。Focused はお気に入りで returnRawBase64 を指定した3回が画像付き、既存アルバム追加の4回は保存パスだけ。追加では絞り込みに saveToFile が必要というエラーが1回あった。

Focused が速い例もある。ゴミ箱への移動は snapshot、長押し、タップ3回で完了。Argent は describe 2回、screenshot、タップ5回。Immich アルバム作成は Focused が写真を長押しし、6回目に type と tap をまとめた。Argent は写真を開いて keyboard と複数のタップで進めた。

総トークンは4,391,333対3,155,725。入力からキャッシュ済み入力を引くと226,309対270,451。出力は9,908対5,310。費用は推定していない。calls.csv は完了順で、引数の値や画像を除いた。server_ms は Focused のサーバーログの durationMs。Argent 側は同じ計測がないため空欄。Focused の全264件の合計は125.351秒。並行呼び出しがあると和は実経過時間と異なる。

## XCTest の5秒遅延の修正

24試行を終えてから、Joplin の専用端末に Travel を導入して別実験を行った。今回の比較には agent-device は参加していない。以下は前回の5プロバイダー比較で見つかった実行順依存を調べたもの。テストには[前回の XCTest ケース](../ios-latency/UITestingUITests.m)を使い、otool で WebDriverAgentLib 非リンクを確認した。

agent-device 0.22.7 の close 後もシミュレータに com.callstack.agentdevice.runner.uitests.xctrunner が残った。この状態で Argent の describe、gesture-tap を実行して MCP を閉じると、後続の XCTest でタッチ完了確認がタイムアウトした。各セルは3タップの中央値。

| 条件 | 秒 | タイムアウト |
|---|---:|---:|
| 切り替え前 | 0.318 | 0 |
| close のみで切り替え | 5.340 | 3 |
| 遅延中に専用 daemon stop --clean を実行 | 0.334 | 0 |
| 切り替え前に同じ終了処理を実行 | 0.332 | 0 |
| 修正後の実際の MCP 経路 1 | 0.328 | 0 |
| 修正後の実際の MCP 経路 2 | 0.327 | 0 |
| 再現確認、ランナー残存 | 5.320 | 3 |
| 同じ端末で残存ランナーだけを終了 | 0.330 | 0 |

最後の2条件は Simulator を再起動せず、testmanagerd のプロセスも同一だった。専用端末に今回作ったランナーだけを終了した。遅い3回で testmanagerd が TouchEventsCompleted の5秒タイムアウトを記録し、3〜6ms後に tap が戻った。残存ランナーを取り除くと復旧することを確認できた。Apple 内部でどのプロセスに通知が配信されるかまでは未検証。

[共通の終了処理](../../../compare-providers.py)と[評価ランナー](../../../benchmark.py)で、iOS の agent-device 試行ごとに新規の専用 state directory を割り当てた。MCP 終了後、close に続いて専用ディレクトリを明示した daemon stop --clean を実行する。例外時にも実行し、失敗すれば後続の試行へ進まない。Android と Argent の終了処理、Appium 製品コード、XCTest 本体は変更していない。実験で行ったプロセスの直接終了は実装に含めていない。

実際の接続試験では、先行する試験の後に端末をリセットせず開始した予備試行で agent-device の click が HID エラーを返した。異常終了時も残存ランナーはなかった。改めて各系列の開始時にだけ再起動し、agent-device MCP の snapshot と click、Argent MCP の describe と gesture-tap、XCTest タップ3回を順に実行した。2系列とも切り替え途中に再起動せず、agent-device 使用中に存在したランナーが終了後に消え、6タップすべてが0.46秒未満だった。逆順の HID 問題については未解決なので比較時の再起動は維持する。

### 別の長時間操作

24試行中、Focused の5秒超は Joplin ノート作成の9回目の座標タップだけだった。appium_gesture から W3C POST /actions を実行し、ツール全体で21.878秒。testmanagerd は16:43:07.489にイベント合成を開始し、07.577に TouchEventsCompleted による確認を記録、07.768に再生を完了した。WDA は07.801から最大0.5秒の idle 確認を開始し、応答がないまま続行した。次の WDA ログまで約21秒の空白がある。採取したプロセスサンプルはこの区間の後だった。5秒の確認タイムアウトとは区別し、残りの待ち場所は未特定とする。
