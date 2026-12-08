# ローカル VSIX の再現ビルド

Python、Node.js 20 以上、npm を用意し、同じ Git コミットで次を実行する。

```sh
python scripts/package_vsix.py dist/diaglet-local-0.1.0.vsix
```

梱包はロック済みの公式 `@vscode/vsce@3.6.0` と間接依存を `npm ci` で一時ディレクトリに導入して実行する。`diaglet-local.diaglet` はローカル検証用の仮識別子。VSIX には拡張の実行ファイル、README、既存 LICENSE が入る。全 ZIP エントリの時刻を一定にする。Node.js と npm のバージョン、OS、梱包ツール自身の動作変更までは固定していない。

VS Code の **Extensions: Install from VSIX…** で導入する。Python SDK は同じ版の wheel から別途導入し、**Diaglet: Python Path** に実行ファイルを指定する。導入した拡張で `.diaglet` を開き、追加・移動・保存・再読込を確認する。このブランチには未公開のラベル、サイズ、接続、キャンバスドラッグ編集を含めない。
