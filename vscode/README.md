# Diaglet

ローカルの `.diaglet` 図面を開き、図形を編集できる VS Code 拡張です。

## ローカル導入

VS Code のコマンドパレットから **Extensions: Install from VSIX…** を選び、手元の VSIX を指定します。インストールする人に npm は不要です。

Python 3.10 以降で、配布元から受け取った同じ版の SDK wheel を選択した環境に導入します。

```sh
python -m pip install --no-index --no-deps /path/to/diaglet-0.1.0-py3-none-any.whl
```

VS Code の **Diaglet: Python Path** に、その環境の Python 実行ファイルの絶対パスを設定します。SDK がない状態で開いていた場合は **Developer: Reload Window** を実行します。ローカルの `.diaglet` を開き、必要なら **Reopen Editor With… → Diaglet Diagram** を選びます。

この検証用 VSIX の `diaglet-local.diaglet` はローカル識別子です。
