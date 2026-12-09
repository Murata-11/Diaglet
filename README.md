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

既存ファイルに保存するには、そのパスから `load()` したオブジェクトを編集して `save()` します。版が変わっていれば `DiagramError.code == "save_conflict"` になり、ディスク上の版と手元の編集が保持されます。最新ファイルを再読込し、自分の変更を確認して適用し直してください。新規作成と同じオブジェクトでの連続保存にも `save()` を使えます。

SDK の書き手同士は、同じ解決済みパスに対して同一ディレクトリの `.diaglet-*.lock` で版の照合と保存を直列化します。このロックファイルは利用中に削除しないでください。VS Code の保存やファイルを直接変更するツールはロックに参加しません。SDK は照合前の変更を検出できますが、照合から置換までの間に行われる外部書き込みは保護対象外です。

## 図面の確認

PNG を出力するときは、ローカルの Inkscape 実行ファイルを PATH に置きます。Python SDK の実行時依存パッケージはありません。

```sh
demo=$(mktemp -d)
python -m examples.workflow "$demo"
python -m diaglet validate "$demo/flow.diaglet"
python -m diaglet inspect "$demo/flow.diaglet"
python -m diaglet render "$demo/flow.diaglet" "$demo/preview.svg"
python -m diaglet render "$demo/flow.diaglet" "$demo/crop.png" --region 160 30 160 72 --padding 0 --scale 2
```

`inspect` は図形の境界・隣接関係、実際に描画する接続線の点列、図面範囲、境界矩形の重なりを JSON で返します。図形の境界矩形は `[x, y, 幅, 高さ]` です。Python からは `diaglet.geometry.observe`、`diaglet.render.render_svg`、`diaglet.render.render_png` に未保存の `Diagram` を渡せます。

ファイルの構造は [JSON Schema](docs/diagram-v1.schema.json) を参照してください。重複キー、図形と接続を横断する ID の一意性、端点参照、文字およびサイズの制約は `diaglet validate` で確認できます。

## VS Code 開発用エディタ

SDK をローカル Python 環境へ `python -m pip install .` で導入します。VS Code の **Diaglet: Python Path** にその環境の Python 実行ファイルを設定してください。VS Code が入った環境で、リポジトリのルートから `code --extensionDevelopmentPath="$PWD/vscode"` を起動し、サンプルの `flow.diaglet` を **Diaglet Diagram** で開きます。**Reopen Editor With…** からテキストエディタへ切り替えられます。

検証用 VSIX では、承認済みのローカル wheel を、選んだ Python で `python -m pip install --no-index "<wheelのパス>"` と手動で導入できます。すでに SDK が入っている Python を **Diaglet: Python Path** で選ぶ場合は再導入不要です。VS Code のユーザー設定に実行ファイルを指定し、設定欄を離れて値を確定してから図面を開き直してください。設定の変更が反映されない場合は、開いている編集を保存して **Developer: Reload Window** を実行し、図面を開き直してください。公開配布元は未定です。

フォームから図形の追加、座標移動、削除を実行できます。接続が残る図形の削除は Python 側の参照検証で拒否されます。変更結果は VS Code の図面エディタに反映され、保存は VS Code の通常の操作で行います。

図面表示の **+** / **−** と **Reset View** で視点を操作できます。表示にフォーカスしたときは `+` / `-` / `0` で倍率の変更・復帰、矢印キーまたはスクロールでパンします。表示の **100%** は最初の表示倍率に対する比率です。幅の広い図面は初期表示時にエディタ幅へ縮小されるため、実寸の 100% とは限りません。視点は図面、Undo 履歴、保存内容、SVG/PNG 出力倍率を変更しません。

編集中にディスク上の版が変わると通知され、通常保存は拒否されます。未保存の図面を残すには **Save As** で新しいファイル名を指定してください。その後、元のファイルを開き直して外部の変更を確認し、必要な編集を適用し直せます。**File: Revert File** は未保存の編集を破棄してディスクの版を読み直します。編集がない場合、読み込み可能な外部変更は自動で反映されます。

## Python で図面の変更を確認する

```python
from diaglet import load, save
from diaglet.diff import apply_changes, compare

before = load("flow.diaglet")
after = load("proposed.diaglet")
review = compare(before, after)
print(review.to_dict())

# output 図形に対応する変更を確認したうえで選択する。
approved = apply_changes(before, review, [("shapes", "output")])
save(approved, "flow.diaglet")
```

選択に必要な変更が含まれず参照が切れると、適用はエラーになります。比較元が変わっていれば `stale_base` が返ります。適用は別の図面を返し、ディスクへの保存は `save` で明示します。

VS Code では、保存済みの図面を開き **Compare Saved Diagram…** から別のローカル図面を選択します。図形・接続の ID と追加・削除・変更が表示されます。チェックした行だけを **Apply Selected to Preview** で未保存の図面へ反映し、結果を確認してから通常保存します。参照が切れる選択や比較中に変わったファイルは拒否されます。

変更レビューの **Change type** で一覧とビジュアル差分の強調を追加・削除・変更に絞れます。ビジュアル差分は通常プレビューの上に変更前後を並べ、同じ座標範囲、色、線種、凡例で比較できます。非表示になったチェックは表示を戻すと残っています。**Apply Visible Selection to Preview** が適用するのは、表示中のチェック済み変更だけです。

SDK では `diaglet.visual_diff.render_diff_svg(before, after)` と `render_diff_png(before, after)` が画像バイト列を返します。絞り込みは `operation="add"`、`"remove"`、`"modify"` を指定します。PNG はローカルの Inkscape を使用します。

保存済み作業図面を過去の Git 版と比較するには **Compare with Git Commit…** を使い、`HEAD` またはローカルのコミット ID を入力します。対象は同じリポジトリ相対パスの図面です。表示された完全なコミット ID が適用やフィルター切り替えでも使われます。Git は `--no-lazy-fetch` 対応版が必要です。ローカルにコミットや図面の内容がなければエラーを表示します。
