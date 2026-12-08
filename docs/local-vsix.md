# ローカル VSIX の再現ビルド

Python、Node.js 20 以上、npm を用意し、同じ Git コミットと同じ依存解決結果で次を実行する。

```sh
python scripts/package_vsix.py dist/diaglet-local-0.1.0.vsix
```

梱包は公式 `@vscode/vsce@3.6.0` を一時ディレクトリで実行する。`diaglet-local.diaglet` はローカル検証用の仮識別子。VSIX には拡張の実行ファイル、README、既存 LICENSE が入る。生成される ZIP エントリの時刻を一定にする。コピー元ファイルの時刻と間接依存の解決結果は固定していない。

VS Code の **Extensions: Install from VSIX…** で導入する。Python SDK は同じ版の wheel から別途導入し、**Diaglet: Python Path** に実行ファイルを指定する。導入した拡張で `.diaglet` を開き、追加・移動・保存・再読込を確認する。このブランチには未公開のラベル、サイズ、接続、キャンバスドラッグ編集を含めない。
