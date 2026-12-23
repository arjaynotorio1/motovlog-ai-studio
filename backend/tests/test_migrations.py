import os
import subprocess
import sys
from pathlib import Path


def test_alembic_migrations_upgrade_downgrade(tmp_path):
    root = Path(__file__).resolve().parents[1]
    env = dict(os.environ)
    env["STUDIO_DATA_DIR"] = str(tmp_path / "data")
    alembic = Path(sys.executable).with_name("alembic.exe")
    cmd = [str(alembic) if alembic.is_file() else "alembic", "-c", str(root / "alembic.ini")]
    up = subprocess.run([*cmd, "upgrade", "head"], cwd=str(root), env=env, capture_output=True, text=True, timeout=180)
    assert up.returncode == 0, up.stdout + up.stderr
    down = subprocess.run([*cmd, "downgrade", "base"], cwd=str(root), env=env, capture_output=True, text=True, timeout=180)
    assert down.returncode == 0, down.stdout + down.stderr
