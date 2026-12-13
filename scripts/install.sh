#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
# Development environment only; no global CLI replacement.
uv sync
uv run devctl --version
