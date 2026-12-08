# Diaglet

ローカルの図面を操作・検証する Python SDK。現在は [要件 v1.0](REQUIREMENTS.md) §10.3 の最初の実装単位です。

Python 3.10 以降で、リポジトリのルートから実行できます。

```python
from diaglet import Diagram, load, save

diagram = Diagram()
diagram.add_shape("input", x=0, y=0, width=100, height=50, label="入力")
diagram.add_shape("output", kind="ellipse", x=160, y=0, width=120, height=50, label="出力")
diagram.connect("flow", "input", "output")
save(diagram, "flow.diaglet")

diagram = load("flow.diaglet")
with diagram.transaction() as draft:
    draft.update_geometry("output", y=25)
save(diagram, "flow.diaglet")
```

テストは `python -m unittest discover -s tests -v` で実行できます。

## 図面の確認

PNG を出力するときは、ローカルの Inkscape 実行ファイルを PATH に置きます。Python SDK の実行時依存パッケージはありません。

```sh
python -m examples.workflow /tmp/diaglet-demo
python -m diaglet validate /tmp/diaglet-demo/flow.diaglet
python -m diaglet inspect /tmp/diaglet-demo/flow.diaglet
python -m diaglet render /tmp/diaglet-demo/flow.diaglet /tmp/diaglet-demo/preview.svg
python -m diaglet render /tmp/diaglet-demo/flow.diaglet /tmp/diaglet-demo/crop.png --region 160 30 160 72 --padding 0 --scale 2
```

`inspect` は図形の境界・隣接関係、実際に描画する接続線の点列、図面範囲、境界矩形の重なりを JSON で返します。図形の境界矩形は `[x, y, 幅, 高さ]` です。Python からは `diaglet.geometry.observe`、`diaglet.render.render_svg`、`diaglet.render.render_png` に未保存の `Diagram` を渡せます。

ファイルの構造は [JSON Schema](docs/diagram-v1.schema.json) を参照してください。重複キー、図形と接続を横断する ID の一意性、端点参照、文字およびサイズの制約は `diaglet validate` で確認できます。

## VS Code 開発用エディタ

SDK をローカル Python 環境へ `python -m pip install .` で導入します。VS Code の **Diaglet: Python Path** にその環境の Python 実行ファイルを設定してください。VS Code が入った環境で、リポジトリのルートから `code --extensionDevelopmentPath="$PWD/vscode"` を起動し、サンプルの `flow.diaglet` を **Diaglet Diagram** で開きます。**Reopen Editor With…** からテキストエディタへ切り替えられます。

フォームから図形の追加、座標移動、削除を実行できます。接続が残る図形の削除は Python 側の参照検証で拒否されます。変更結果は VS Code のテキスト文書に反映され、保存は VS Code の操作で行います。
