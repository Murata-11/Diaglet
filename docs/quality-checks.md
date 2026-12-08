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
