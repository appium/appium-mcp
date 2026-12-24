# ビルド済み WDA の起動比較

2026-12-19。専用 iPhone 17 Simulator、iOS 27.3、Xcode 27.3、Appium MCP 3.2.0 ローカル修正版、XCUITest Driver 13.8.6、Joplin 3.7.24 Release。各試行で再起動した。[実測 CSV](startup.csv)・[セットアップ](../../../../README.md#five-provider-travel-preferences-evaluation)

[公式 v16.15.3](https://github.com/appium/WebDriverAgent/releases/tag/v16.15.3) の WebDriverAgentRunner-Build-Sim-arm64.zip を取得し、公開 SHA-256 `02f22b68338bd9c63b30626bb0c639f9e7d6fb260d3b9e30e72c3eb2dd710e1e` を検証。実行中の WDA が報告したバージョンは 16.15.2。比較時点でローカル版 17.2.1 と同じタグの配布物は取得できなかった。

## 起動方式を切り分ける固定操作

毎回新しい Focused サーバーを用意して独立に tools/list を取得。Joplin の To-do 変換を既存の ios-todo-replay.mjs で実行し、6 試行すべてで同じ 6 呼び出し、同じ 14 ツール、SQLite 検証成功。モデルの推論時間は含まない。実行順は表の上から各 2 回で、順序とキャッシュの影響が残る。各行の分類はドライバーログの実際のバージョンと起動方法で照合した。試行用の仮ラベルが実際のインストール内容と異なるケースが 2 件あったため、CSV は実際の値を使用した。

|WDA|起動|準備・探索 秒|平均 秒|
|---|---|---|---:|
|公式配布 16.15.2|usePreinstalledWDA|11.445 / 10.219|10.832|
|ローカル 17.2.1|xcodebuild test-without-building|20.679 / 18.955|19.817|
|同じローカル 17.2.1|usePreinstalledWDA|9.673 / 7.963|8.818|

同じ 17.2.1 で平均 10.999 秒短縮。xcodebuild 経由は外部 WDA の準備が約 13.61 秒。事前インストールではドライバーが直接起動し、WDA 起動要求からセッション要求まで平均 2.24 秒。起動方法を変えてもセッション確立やアプリ起動の時間は残る。

CSV の setup_s はバックエンド起動直前からツール探索完了まで。external_wda_est_s は外部プロセスを使う場合のみ wda.log と server.log の作成時刻差。driver_wda_s は wdaStartAttempted から wdaSessionAttempted、driver_session_s はそこから wdaSessionStarted まで。いずれも setup_s の内数。再起動、ダウンロード、展開、事前ビルド、インストールとアプリ状態復元は別扱い。空欄は未計測。

## 公式配布版での自律実行

real_apps.py に `--wda-app "$WDA_APP" --arms focused --reboot-ios-before-attempt --ios-text-input --ios-input-refs --task notebook --task note --task rename --task tag` を指定。maxTypingFrequency は 30。Codex CLI 0.172.0、gpt-6.2-sol、low、150 秒、新規 ephemeral context。全 4 件で SQLite と再集計の判定が一致し、成功。TouchEventsCompleted タイムアウトは 0 件。初回インストールは 7.255 秒、以降は再インストールなし。準備は合計 39.632 秒、平均 9.908 秒。エージェント実行は別に合計 143.045 秒。前回の入力実験とは設定やモデルの操作が異なるため、起動方式の差には上の固定操作を使う。

## 起動失敗と対策

探索段階で同じバンドルを入れ直してすぐに再起動する手順では、2 回とも launchd_sim が古いコンテナの実行ファイルを参照し、起動できなかった。再起動後の追加 6 秒待機だけでも解消しなかった。この 2 件は操作前の失敗で、表の時間平均に含めていない。実装は最初の Appium 試行の起動後に一度だけインストールする。各セッションでは webDriverAgentUrl を渡さず usePreinstalledWDA で起動。従来経路は --wda-build で選択可能。対象は Apple silicon 上の iOS Simulator に限る。
