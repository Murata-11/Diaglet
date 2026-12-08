"""Command-line access to the SDK's validation and observation."""

import argparse
import json
from pathlib import Path
import sys

from .debug import render_debug_png, render_debug_svg
from .errors import DiagramError
from .geometry import observe
from .render import render_png, render_svg
from .storage import load, write_atomic


def main() -> int:
    """Run one CLI operation and return a process exit code."""
    parser = argparse.ArgumentParser(prog="diaglet")
    commands = parser.add_subparsers(dest="command", required=True)
    for command, help_text in (
        ("validate", "validate a diagram file"),
        ("inspect", "print geometry, adjacency, overlaps, and connection intersections"),
    ):
        subparser = commands.add_parser(command, help=help_text)
        subparser.add_argument("source", type=Path)
    render = commands.add_parser("render", help="export SVG or PNG")
    render.add_argument("source", type=Path)
    render.add_argument("output", type=Path, help="output ending in .svg or .png")
    render.add_argument("--region", type=float, nargs=4, metavar=("X", "Y", "WIDTH", "HEIGHT"))
    render.add_argument("--padding", type=float, default=16)
    render.add_argument("--scale", type=float, default=1)
    render.add_argument("--background")
    render.add_argument("--debug", action="store_true", help="mark connection crossings and shape collisions")
    args = parser.parse_args()

    try:
        diagram = load(args.source)
        if args.command == "validate":
            print('{"valid": true}')
        elif args.command == "inspect":
            print(json.dumps(observe(diagram), ensure_ascii=False, sort_keys=True, allow_nan=False))
        else:
            renderers = ({".svg": render_debug_svg, ".png": render_debug_png} if args.debug
                         else {".svg": render_svg, ".png": render_png})
            renderer = renderers.get(args.output.suffix.lower())
            if renderer is None:
                raise DiagramError("invalid_output", str(args.output), "Expected .svg or .png output")
            if args.source.resolve() == args.output.resolve():
                raise DiagramError("invalid_output", str(args.output), "Output must differ from input")
            region = tuple(args.region) if args.region is not None else None
            content = renderer(diagram, region=region, padding=args.padding,
                               scale=args.scale, background=args.background)
            write_atomic(args.output, content)
    except DiagramError as error:
        print(json.dumps(error.as_dict(), ensure_ascii=True), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
