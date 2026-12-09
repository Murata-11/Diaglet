# ローカル VSIX の再現ビルド

Python 3.10 以上、Node.js 22.0.0 以上、npm を用意し、同じ Git コミットで次を実行する。Node.js の最低条件はロック済みの間接依存（例：`@azure/identity@4.14.1`）に由来する。

```sh
python scripts/package_vsix.py dist/diaglet-local-0.1.0.vsix
```

梱包はロック済みの公式 `@vscode/vsce@3.6.0` と間接依存を `npm ci --engine-strict` で一時ディレクトリに導入して実行する。`diaglet-local.diaglet` はローカル検証用の仮識別子。`vscode/package.json` の `files` に記載した実行ファイル、Webview の素材、README、およびルートの LICENSE を梱包し、VSIX の内容を検査する。全 ZIP エントリの時刻を一定にする。出力先が既に存在する場合は上書きせず拒否する。

VS Code の **Extensions: Install from VSIX…** で導入する。Python SDK は同じ版の wheel から別途導入し、**Diaglet: Python Path** に実行ファイルを指定する。導入した拡張で `.diaglet` を開き、追加・移動・保存・再読込を確認する。

## 異なる checkout での確認

同じコミットを別々の作業ツリーへ展開し、各ツリーから異なる出力パスへ上記コマンドで梱包する。ソースの更新時刻を変えて `stat` で確認し、`sha256sum` と `cmp` で VSIX 全体を比較する。元の図面や梱包済み配布物を上書きしない。ソース内容を変更した対照では SHA-256 が変わることも確認する。

`npm ci` は固定したロックファイルの整合性とパッケージを検査する。Node.js、npm、OS、レジストリへの到達性は利用環境に依存するため、これらを変えた再現性は別に検証する。
