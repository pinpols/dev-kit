"""Contract tests run in both environments. Toolkit tests use pipe input, never a shell."""

import json
import subprocess
import sys

import pytest

from devkit.commands.registry import build_parser
from devkit.workbench.session import Session


def test_static_metadata_and_mutual_exclusion():
    s = Session(build_parser())
    assert "--plain" not in s.complete("/skills scan --json --p")
    assert "--json" not in s.complete("/doctor --plain --")
    assert "--open" not in s.complete("/skills scan --no-open --")
    assert s.complete("/skills scan --jobs=4 --e") == ["--engine", "--extra"]
    assert s.complete("/skills scan --engine=c") == ["--engine=cisco"]
    assert s.complete("/skills scan --engine=n") == ["--engine=nvidia"]
    assert "--engine" in s.complete("/skills scan --engine=cisco --")
    assert "--extra" in s.complete('/skills scan --extra "中文 路径" --')
    assert "--jobs" not in s.complete("/skills scan --jobs 3 --")
    assert s.complete("/skills scan --output-dir ") == []
    assert s.complete("/skills scan --engine=bad") == []
    assert s.complete('/skills scan --extra "unfinished') == []


def test_no_import_in_direct_mode():
    subprocess.run(
        [
            sys.executable,
            "-c",
            """import sys
from devkit.cli import main
for args in (['--help'],['--version'],['modules','--json'],['doctor','--plain']):
    assert main(args)==0
assert 'prompt_toolkit' not in sys.modules
assert 'devkit.workbench.enhanced' not in sys.modules
""",
        ],
        check=True,
        capture_output=True,
    )


def test_fresh_confirmation_before_writes(tmp_path, capsys):
    from devkit.core.db import Database

    source = tmp_path / "source.db"
    target = tmp_path / "dest.db"
    with Database(source):
        pass
    session = Session(build_parser())
    cmd = f'/storage restore --from "{source}" --db-path "{target}" --json'
    prompts = []
    session.execute(cmd, confirm=lambda text: prompts.append(text))
    assert not prompts and not target.exists()
    assert json.loads(capsys.readouterr().out)["code"] == 2
    session.execute(cmd + " --yes", confirm=lambda text: prompts.append(text))
    assert len(prompts) == 1 and not target.exists()
    assert json.loads(capsys.readouterr().out)["code"] == 2
    session.execute(cmd + " --yes", confirm=lambda _: True)
    assert target.exists()
    assert json.loads(capsys.readouterr().out)["restored"] == str(target)


@pytest.fixture
def enhanced():
    pytest.importorskip("prompt_toolkit")
    from prompt_toolkit.application import create_app_session
    from prompt_toolkit.input import create_pipe_input
    from prompt_toolkit.output import DummyOutput

    from devkit.workbench.enhanced import EnhancedEditor

    with (
        create_pipe_input() as pipe,
        create_app_session(input=pipe, output=DummyOutput()),
    ):
        session = Session(build_parser())
        yield EnhancedEditor(session), pipe


def test_description_and_fuzzy_only_in_editor(enhanced):
    from prompt_toolkit.document import Document

    editor, _ = enhanced

    def candidates(line):
        return list(editor.input.completer.get_completions(Document(line), None))

    matched = candidates("/skls")
    assert matched[0].text == "/skills"
    assert "Skills" in matched[0].display_meta_text
    assert matched[0].start_position == -5
    assert editor.session.complete("/skls") == []
    assert "并发" in candidates("/skills scan --jo")[0].display_meta_text


def test_real_buffer_history_multiline_and_cancel(enhanced):
    editor, pipe = enhanced
    pipe.send_text("/modules\r")
    assert editor.session.execute(editor.read(), editor.remember)
    pipe.send_text("/skills review set --note private-marker\r")
    editor.session.execute(editor.read(), editor.remember)
    assert editor.history.get_strings() == ["/modules"]
    pipe.send_text("/skills scan\x1b\r--inventory-only\r")
    assert editor.read() == "/skills scan\n--inventory-only"
    pipe.send_text("\x03")
    with pytest.raises(KeyboardInterrupt):
        editor.read()
    assert editor.history.get_strings() == ["/modules"]


@pytest.mark.parametrize(
    "keys,allowed",
    [("\r", False), ("no\r", False), ("\x03", False), ("\x04", False), ("yes\r", True)],
)
def test_isolated_confirmation_buffer(enhanced, keys, allowed):
    editor, pipe = enhanced
    pipe.send_text(keys)
    assert editor.confirm("fixture") == allowed
    assert editor.history.get_strings() == []


def test_selected_completion_requires_second_enter(enhanced):
    import asyncio

    editor, pipe = enhanced

    async def scenario():
        task = asyncio.create_task(editor.input.prompt_async())
        pipe.send_text("/skls")
        buf = editor.input.default_buffer

        async def until(predicate):
            while not predicate():
                await asyncio.sleep(0.01)

        await until(lambda: buf.complete_state and buf.complete_state.completions)
        pipe.send_text("\t")
        await until(lambda: buf.text == "/skills")
        pipe.send_text("\r")
        await until(lambda: buf.text == "/skills " or task.done())
        assert not task.done()
        pipe.send_text("\r")
        assert (await task).strip() == "/skills"

    asyncio.run(asyncio.wait_for(scenario(), timeout=4))


def test_multiline_is_one_command_not_a_queue(capsys):
    session = Session(build_parser())
    session.execute("/doctor\n/modules")
    assert not capsys.readouterr().out
    session.execute("/skills reports --output-dir\n/dev/null --json")
    assert json.loads(capsys.readouterr().out) == []


def test_editor_history_search(enhanced):
    editor, pipe = enhanced
    editor.session.execute("/modules", editor.remember)
    editor.session.execute("/doctor --plain", editor.remember)
    pipe.send_text("\x12mod\r\r")
    assert editor.read() == "/modules"
