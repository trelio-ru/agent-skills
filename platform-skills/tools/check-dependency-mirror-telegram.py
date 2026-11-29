"""Build Telegram's actual SDK environment without an account or a package cache."""

import importlib.util
from pathlib import Path
import subprocess
import sys
import venv


parent, proxy = sys.argv[1:]
source = Path(__file__).resolve().parents[1] / "telegram-mtproto" / "scripts" / "trelio-telegram.py"
sys.path.insert(0, str(source.parent))
spec = importlib.util.spec_from_file_location("mirror_telegram", source)
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)

root = Path(parent) / "telegram"
assert not root.exists()
venv.EnvBuilder(with_pip=True).create(root)
python = root / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
indexes = []


def run(argv, env, **options):
    # The provider passes only native environment values into pip. Inject the
    # test transport here, so production keeps rejecting ambient proxy config.
    indexes.append(argv[-1])
    result = subprocess.run(argv, env={**env, "HTTPS_PROXY": proxy, "HTTP_PROXY": proxy, "NO_PROXY": "trelio.ru"}, **options)
    if result.returncode and argv[-1] == module.RUNTIME_PYPI_MIRROR:
        print(result.stderr[-3500:], file=sys.stderr)
    return result


module.install_runtime_dependencies(python, run=run)
assert indexes == [module.RUNTIME_PYPI, module.RUNTIME_PYPI_MIRROR, module.RUNTIME_PYPI_MIRROR]
subprocess.run([python, "-I", "-c", "import telethon, qrcode, PIL, tzdata; from zoneinfo import ZoneInfo; ZoneInfo('Europe/Moscow')"], check=True)
print("Telegram installed and imported Telethon, Pillow and IANA timezone data with PyPI blocked.")
