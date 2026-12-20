# iOS タップ遅延の切り分け

[実アプリ比較](../README.md)の追試。Apple M5 Pro、macOS 27.2.1、Xcode 27.3、iOS 27.3 (24C5037i) の専用 iPhone 17 Simulator で実施。[バージョン記録](../../five-providers/environment.json)の XCUITest Driver 13.8.6、WDA 17.2.1、Argent 0.39.0、agent-device 0.22.7 を使用した。

## 5秒を消費する区間

シミュレータのログに以下の記録が残った。

```text
13:49:53.226 testmanagerd [com.apple.dt.xctest:Default]
Timed out after waiting 5.0s for TouchEventsCompleted, event will be implicitly confirmed with no error other than this log message.
```

タッチの完了通知を待つ XCTest のタイムアウト。確認が得られなくても暗黙に成功扱いになる。最初の低速な WDA 直接タップ3回、続く XCTest タップ3回で各1件を確認。XCTest の3回はタイムアウトが 13:50:21.198、26.983、32.769、tap から戻った時刻がそれぞれ 21.205、26.991、32.774。差は5〜8ms。サーバー側が遅延を重ねているかどうかと、端末側で通知が失われる原因は別の問いになる。

Appium と WDA の HTTP 処理を外しても発生する。再現には WDA プロジェクトのコピーで Runner のテストを[この XCTest ケース](UITestingUITests.m)に置き換えた。WDA ライブラリはリンクされるがサーバーを起動せず、XCUIElement.tap を直接呼んだ。元の6試行の Simulator は削除済み。過去の WDA ログの Synthesize event から次の idle 確認までの約5.3秒と整合するが、過去の全48呼び出しについて同一原因を確認できたわけではない。

## 設定の比較

Travel pass の中央を WDA の POST /session/{id}/wda/tap でタップ。測定対象はローカル HTTP 往復。各回の間に450msの休止を置き、計測から除外した。同じ遅延中のセッションに設定を適用し、GET /appium/settings で読み戻した。単位は秒。

| waitForIdleTimeout | animationCoolOffTimeout | 1回目 | 2回目 |
|---:|---:|---:|---:|
| 10 | 0.5 | 5.360 | 5.356 |
| 1 | 0.5 | 5.361 | 5.370 |
| 10 | 0 | 5.387 | 5.371 |
| 0 | 0 | 5.421 | 5.540 |
| 10 | 0.5 | 5.372 | 5.372 |

[同期に関する capabilities](https://appium.github.io/appium-xcuitest-driver/latest/reference/capabilities/) と [settings](https://appium.github.io/appium-xcuitest-driver/latest/reference/settings/) の変更ではこの5秒は消えなかった。Appium MCP は標準で animationCoolOffTimeout を0.5秒に設定している。同期を切ると遷移途中を観察する可能性があるため、既定値は維持した。

## プロバイダーを切り替えたときの再現性

[個別のタップ記録](taps.csv)は52回の初期検証と12回のライブラリ非リンク検証を含む。各セルは連続3回のタップの中央値（秒）。agent-device は専用の state directory と session で open、snapshot、click、close。Argent は専用ホームで公式 MCP を起動して describe、gesture-tap を1回ずつ実行し、MCP を閉じた。介入は Travel アプリだけに限定した。

| 端末・測定経路 | 初期 | agent-device 後 | 続けて Argent 後 | 再起動後 | 再度 agent-device 後 | 続けて Argent 後 |
|---|---:|---:|---:|---:|---:|---:|
| 1・WDA 直接 | 0.359 | 0.351 | 5.376 | 下記参照 | | |
| 2・XCTest | 0.320 | 0.311 | 5.355 | 0.318 | 0.323 | 5.319 |
| 3・XCTest のみ | 0.739 | 0.310 | 5.346 | 0.357 | | |

端末1の再起動直後は XCTest で0.312秒。その後に Argent のみ実行した場合は XCTest で0.329秒、WDAで0.369秒だった。順序依存性は複数端末で観測した。どのプロバイダーのどの処理が完了通知の欠落を起こすか、逆順でも再現するかは未確定。端末2では各プロバイダー間に XCTest を起動し直しても再現した。単に新規セッションを作るだけでは防げない。

端末3ではコピーしたプロジェクトの Runner から WebDriverAgentLib.framework のリンクとコピーを除き、テストバイナリの `otool -L` で非リンクを確認。テストは同一の Objective-C ファイルを使用。下表の時刻はローカル時刻。

| testmanagerd の5秒タイムアウト | XCTest の tap から復帰 | tap 所要秒 |
|---|---|---:|
| 14:02:23.417 | 14:02:23.423 | 5.3700 |
| 14:02:29.189 | 14:02:29.197 | 5.3137 |
| 14:02:34.995 | 14:02:35.004 | 5.3464 |

## 実アプリの固定操作

Joplin v3.7.24 を同一コミットから再ビルドした。前回のバイナリとはハッシュが異なる。この追試内では同じアプリを使用した。

- executable SHA-256 `d0c7ba5f6da4eab44c8cd24692b6d1ab913e2380b37d61bc6108d8671fa1c61d`
- main.jsbundle SHA-256 `67678e4094974bb67bf8e5af204caa0b284042a901e288ae69bb60ee0694610a`

前回の To-do 化で観測した [Focused の6呼び出し](../../../ios-todo-replay.mjs) を診断専用に再生した。最初の snapshot、4回の単独 tap、最後の page source。各回で新しい参照を取得し、タイトル、本文ハッシュ、他のノート等を含めてホスト側の SQLite 検証を行った。モデルにはこの手順を渡していない。

[再生ログ](replay.csv)の client_ms は MCP の往復の和、server_ms はツール実行ログの和。起動準備・再起動・確認用の待機・DB照合は含まない。端末2では同一端末、同一プロファイルで再起動の有無を比較した。

| 端末2 | タイムアウト | MCP 往復合計 | サーバー合計 | DB |
|---|---:|---:|---:|---|
| 遅延再現直後 | 4 | 25.565秒 | 25.530秒 | 合格 |
| 再起動後 | 0 | 6.065秒 | 6.008秒 | 合格 |

差は19.500秒（76.3%）。この回の再起動5.965秒を足しても12.030秒。端末1の再起動後は既定設定で3.918秒、idle 1秒・cool-off 0秒の組み合わせで2.905秒。各条件1回で、同時に別端末を動かした時間帯がある。端末2の再起動後に WDA の MJPEG ポート競合が記録された。再生では MJPEG を利用していない。以降の単独検証は専用ポートで実行した。

## 再起動後の設定比較

端末2だけを起動。WDA プロセスを維持し、各回で Appium セッションと MCP サーバーを新規作成した。DB を毎回復元して同じ6呼び出しを順方向・逆方向に再生した。設定値はドライバーの応答で確認した。8回とも DB 検証に合格し、タッチのタイムアウトは0件。条件ごとの標本数は2。

| プロファイル | idle | cool-off | 往路の合計秒 | 復路の合計秒 |
|---|---:|---:|---:|---:|
| default | 10 | 0.5 | 3.347 | 2.848 |
| idle | 1 | 0.5 | 2.811 | 2.831 |
| cool | 10 | 0 | 2.931 | 2.800 |
| short | 1 | 0 | 2.758 | 2.802 |

最初の default の第1タップは851ms、最後は637ms。2回目の default と short の差は46〜90ms。初回効果とばらつきがあり、他アプリを含む既定値変更を支持する証拠は弱い。個別に試すには [実行手順](../../../REAL_APPS.md#isolated-ios-timing-runs) を参照。短縮する2項目は以下のとおり。

```json
{
  "appium:waitForIdleTimeout": 1,
  "appium:settings[animationCoolOffTimeout]": 0
}
```

## 自律実行の追試

[6件の自律試行](autonomous.csv)では毎回、専用端末を再起動し、Codex CLI 0.172.0、gpt-6.2-sol、low、150秒、同じプロンプトと外部検証を使用。turn_s は Codex 起動から終了まで。restart_s、startup_s、検証、ログの集計は別計測または対象外。タップ単体や固定操作の所要時間と混同しないこと。

初回の4試行は端末1で行い、別端末での切り分け作業と重なった。To-do 化は Argent が22.947秒、Focused が46.100秒。改名は Focused が97.264秒、Argent が58.002秒。4件とも成功し TouchEventsCompleted タイムアウトは0件だった。並行実行中のメモリ負荷が大きく、端末2で予定した設定比較の準備が simctl terminate の20秒制限を超過した。モデル実行前のため自律試行には含めず、上の設定比較は端末単独でやり直した。

Focused の To-do で7.324秒かかった呼び出しでは、タップの合成区間は0.74秒。改名の座標タップで POST /actions が返るまでを含むツール時間は58.459秒。後者は WDA ログに約58秒の空白があり、詳細な待ち場所は特定できなかった。これらを5秒タイムアウトに分類していない。

端末2単独で、毎回再起動し、idle の既定値を維持して cool-off だけを0にした場合も検証した。どちらも外部の DB 検証に合格し、タッチ完了タイムアウトは0件だった。

| 課題 | 初回比較の Focused | 今回の単独実行 | MCP 回数（前→今回） | 今回の最長ツール |
|---|---:|---:|---:|---:|
| To-do 化 | 40.137秒 | 18.147秒 | 6 → 6 | 0.918秒 |
| 改名 | 78.689秒 | 44.997秒 | 18 → 16 | 1.734秒 |

To-do 化は呼び出しの種類・順序が前回と一致し、サーバー時間の和は23.475秒から3.242秒に短縮した。改名のサーバー時間の和は9.990秒。page source の pattern 指定に対して saveToFile が必要というエラーが1回あり、その後に回復した。2課題の再起動は合計9.486秒、起動準備は合計29.121秒。表には含まない。アプリ再ビルド、負荷、実行順、モデル判断の違いがある。表の短縮を設定単独の効果には帰属できない。

今後は同じ端末でプロバイダーを切り替える比較なら全条件で `--reboot-ios-before-attempt` を指定し、再起動を別計測する。1台ずつ実行し、`touch_timeouts` と最長ツールの両方を残す。長い処理をすべて同じ障害として扱わない。今回の改善は評価ランナーに限定した。Appium MCP の製品既定値、WDA、ドライバー、対象アプリの挙動は変更していない。
