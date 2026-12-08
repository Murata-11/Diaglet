"""Run with python -m examples.workflow OUTPUT_DIRECTORY."""

import argparse
from pathlib import Path

from diaglet import Diagram, load, save
from diaglet.geometry import observe
from diaglet.render import render_png, render_svg
from diaglet.storage import write_atomic


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    directory = parser.parse_args().output
    directory.mkdir(parents=True, exist_ok=True)

    diagram = Diagram()
    with diagram.transaction() as draft:
        draft.add_shape("input", x=16, y=40, width=110, height=52, label="入力")
        draft.add_shape("review", x=110, y=40, width=120, height=52, label="レビュー",
                        metadata={"owner": "編集者"})
        draft.add_shape("output", kind="ellipse", x=340, y=35, width=112, height=62, label="出力")
        draft.connect("inspect", "input", "review")
        draft.connect("publish", "review", "output", waypoints=[[310, 66]])
    source = directory / "flow.diaglet"
    save(diagram, source)
    diagram = load(source)

    overlaps = observe(diagram)["bounding_box_overlaps"]
    assert [item["ids"] for item in overlaps] == [["input", "review"]]
    write_atomic(directory / "before.png", render_png(diagram, background="#ffffff"))

    diagram.update_geometry("review", x=172)
    assert not observe(diagram)["bounding_box_overlaps"]
    write_atomic(directory / "after.svg", render_svg(diagram, background="#ffffff"))
    write_atomic(directory / "after.png", render_png(diagram, background="#ffffff"))
    save(diagram, source)


if __name__ == "__main__":
    main()
