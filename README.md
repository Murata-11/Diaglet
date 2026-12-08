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
