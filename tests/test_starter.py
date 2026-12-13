import csv
import json

from devkit.cli import main
from devkit.core.report import write_report
from devkit.core.status import Check
from devkit.core.storage import check


def test_report(tmp_path):
    p = write_report([Check('<script>','WARN','=1+1')], tmp_path)
    assert '&lt;script&gt;' in (p/'index.html').read_text()
    assert (p/'summary.md').is_file()
    with (p/'results.csv').open(encoding='utf-8-sig') as f:
        assert list(csv.reader(f))[1][2] == "'=1+1"


def test_doctor_json(capsys):
    assert main(['doctor','--json']) == 0
    assert len(json.loads(capsys.readouterr().out)['checks']) == 9


def test_storage_missing(tmp_path):
    p = tmp_path/'missing.db'
    assert check(p) == 'not initialized'
    assert not p.exists()
