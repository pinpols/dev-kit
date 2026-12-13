"""Choose the entry mode once. Explicit commands never open a session."""

import sys

from devkit.commands.registry import build_parser, dispatch
from devkit.core.policy import interactive


def main(argv: list[str] | None = None) -> int:
    words = list(sys.argv[1:] if argv is None else argv)
    parser = build_parser()
    if not words:
        if not interactive():
            parser.print_usage(sys.stderr)
            return 2
        from devkit.workbench.session import run

        return run(parser)
    return dispatch(parser, words)


if __name__ == "__main__":
    raise SystemExit(main())
