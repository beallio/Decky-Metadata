import shutil
import subprocess
from pathlib import Path

import pytest

DEPLOY = Path(__file__).resolve().parents[1] / "scripts/deck/deploy.sh"


@pytest.mark.parametrize(
    ("args", "code"),
    [(["--help"], 0), (["-h"], 0), (["--nobuild"], 2), (["--no-build", "--help"], 2)],
)
def test_options_that_do_not_deploy_only_print_usage(tmp_path, args, code):
    # Outside a repository the script cannot reach its build or copy steps, even if this check breaks.
    script = shutil.copy(DEPLOY, tmp_path)
    result = subprocess.run(["bash", script, *args], cwd=tmp_path, capture_output=True, text=True, check=False)
    assert result.returncode == code
    assert "usage: deploy.sh [--no-build]" in result.stdout + result.stderr
