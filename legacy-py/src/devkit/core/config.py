"""Validated defaults shared by the source checkout and installed wheels."""

import tomllib
from pathlib import Path


def resource(name: str) -> Path:
    package = Path(__file__).resolve().parents[1]
    for candidate in (
        package / "config" / name,
        package.parents[1] / "config" / name,
        package.parents[2] / "config" / name,
    ):
        if candidate.is_file():
            return candidate
    return package.parents[1] / "config" / name


def load_config() -> dict:
    with resource("defaults.toml").open("rb") as file:
        config = tomllib.load(file)
    path = Path.home() / ".config/devkit/config.toml"
    try:
        with path.open("rb") as file:
            override = tomllib.load(file)
    except FileNotFoundError:
        return config
    for group, values in override.items():
        if group not in config or not isinstance(values, dict):
            raise ValueError("invalid config group")
        for key, value in values.items():
            default = config[group].get(key)
            if default is None or type(value) is not type(default):
                raise ValueError("invalid config field")
            if type(value) is int and not 1 <= value <= (
                32 if key == "jobs" else 2147483647
            ):
                raise ValueError("invalid config range")
            if isinstance(value, str) and not value.startswith(("/", "~/")):
                raise ValueError("expected absolute path")
            if isinstance(value, list) and not all(isinstance(v, str) for v in value):
                raise ValueError("invalid roots")
            if key in {"auto_open", "network_allowed"} and value:
                raise ValueError("explicit operation required")
            config[group][key] = value
    return config
