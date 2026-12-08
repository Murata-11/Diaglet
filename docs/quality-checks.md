# Python 品質チェック

Python 3.12 の環境で、リポジトリのルートから実行します。GitHub Actions の3ジョブも同じコマンドを使います。

```sh
python -m pip install --no-cache-dir -r scripts/requirements-build.txt
python scripts/check.py
```

コマンドは `unittest` を実行し、一時ディレクトリに wheel をビルドします。その wheel を新規仮想環境へオフラインで導入し、チェックアウト外から SDK の構造差分・選択適用・再保存、およびインストール済み CLI の検証・SVG 描画を試します。Inkscape が PATH にあれば実際の PNG テストも実行します。未導入の場合、その1件は `skipped` としてログに出ます。

## GitHub Actions

公開リポジトリ `Murata-11/Diaglet` の PR で、`ubuntu-24.04`、`windows-2025`、`macos-15` の標準ランナーを使います。権限は `contents: read`。キャッシュ、成果物アップロード、公開処理はありません。CI ジョブでは Inkscape を追加インストールしません。

このワークフローは初回の足場です。リポジトリ側の必須チェック設定、静的解析、ビジュアル回帰、性能測定、VSIX の作成・導入は未設定です。今後、マージを制御する場合は、権限のある管理者が3ジョブを必須チェックに設定し、失敗した PR がブロックされることを確認します。

## VS Code 実機確認の手順

Node のブリッジテストは Python 呼び出しの結合テストです。VS Code 上の起動・編集・保存には、VS Code デスクトップ本体と SDK をインストールした Python が必要です。

1. [README の開発用エディタ手順](../README.md#vs-code-開発用エディタ)に従い、拡張開発ホストを起動し、`Diaglet: Python Path` を設定する。
2. 次のコマンドで試験用の新規図面を作り、`smoke.diaglet` を **Diaglet Diagram** で開く。Inkscape は不要。
   ```sh
   python -c "from diaglet import Diagram, save; save(Diagram(), 'smoke.diaglet')"
   ```
3. フォームで ID `smoke`、座標 `(0, 0)` の矩形を追加し、プレビューを確認する。次に Move で `(45, 30)` へ移動し、VS Code の保存コマンドを実行する。
4. `python -m diaglet validate smoke.diaglet` と `python -m diaglet inspect smoke.diaglet` で、図形 `smoke` の座標が `(45, 30)` と出ることを確認する。VS Code でファイルを閉じて再度開き、保存した図形の位置を確認する。

## VS Code Desktop の自動確認

公開リポジトリの Ubuntu 24.04 標準ランナーで、公式の `@vscode/test-electron` と `xvfb-run` を使います。VS Code Desktop 1.100.3 を一時ディレクトリに取得し、独立したプロファイルで起動します。Playwright Core は付属 Chromium のローカルデバッグポートに接続します。別のブラウザーのダウンロードは不要です。

Linux で再現する場合は、Node.js 22、Python 3.12、Xvfb、`xauth`、VS Code Desktop の Linux 実行時ライブラリを用意し、リポジトリのルートから実行します。

```sh
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
python -m venv "$test_dir/python"
export DIAGLET_TEST_PYTHON="$test_dir/python/bin/python"
"$DIAGLET_TEST_PYTHON" -m pip install --no-cache-dir -r scripts/requirements-build.txt
"$DIAGLET_TEST_PYTHON" -m pip install --no-cache-dir --no-index --no-build-isolation --no-deps .
npm ci --prefix vscode/test --cache "$test_dir/npm" --ignore-scripts --no-audit --no-fund
xvfb-run -a node vscode/test/run-desktop.js
```

合成図面を Custom Editor で開き、Webview のフォームで図形追加と移動、VS Code の標準保存、タブを閉じて再度開いたときの座標、図形の削除と保存を検証します。テスト用の公開コマンドや製品コードのフックは使いません。テレメトリと製品更新は一時プロファイルで無効にします。ダウンロード、プロファイル、テスト図面は一時領域に置き、キャッシュや成果物のアップロードは行いません。同じテストで、クリーンな状態での SDK 更新の再読込、Undo/Redo、外部上書き後の通常保存の拒否、Save As による未保存版の回収も検証します。Linux のフォーム操作が対象です。他 OS の GUI、ドラッグ、VSIX 導入は未検証です。

公式パッケージ等で VS Code Desktop を用意済みの場合、`DIAGLET_VSCODE_EXECUTABLE` に VS Code の実行ファイルの絶対パスを指定できます。一時プロファイルと合成図面は通常の実行と同じです。

[VS Code の拡張テストガイド](https://code.visualstudio.com/api/working-with-extensions/testing-extension)・[Linux CI のガイド](https://code.visualstudio.com/api/working-with-extensions/continuous-integration)

Git レビューのテストには `--no-lazy-fetch` 対応の Git を PATH に置きます。Python テストと Desktop E2E が合成ローカルリポジトリを一時領域に作り、比較対象を固定したまま図面レビューを検証します。Desktop の Git 比較画面の PNG が手元で必要な場合は、ローカル実行時のみ `DIAGLET_TEST_SCREENSHOT` に新規 PNG の絶対パスを指定できます。
