"""Build both signed packages from one Audio2TXT checkout. Uses the reviewed Windows graph generator."""
import argparse
import ast
import gzip
import hashlib
import json
from pathlib import Path
import re
import runpy
import subprocess
import tempfile
import textwrap

SKILL = Path(__file__).resolve().parents[1]
OTHER = SKILL.with_name("audio2txt")
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("checkout", type=Path, nargs="?")
parser.add_argument("--check", action="store_true")
args = parser.parse_args()


def put(path, content):
    if not isinstance(content, bytes):
        content = content.encode()
    if args.check:
        if path.read_bytes() != content:
            raise SystemExit(f"Audio2TXT differs: {path}")
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)


def formatted(data):
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def sync(root):
    shared = root / "shared/transcription"
    engine = shared / "portable-engine"
    mac = root / "macos/Resources"
    target = SKILL / "engine/audio2txt"
    sherpa = (shared / "sherpa.version").read_text().strip()
    for package in ("sherpa-onnx", "sherpa-onnx-core"):
        if f'"{package}=={sherpa}"' not in (SKILL / "engine/v4/pyproject.toml").read_text():
            raise SystemExit(f"Pin {package}=={sherpa} and refresh engine/v4/uv.lock first")

    # Keep the two workers intact except for browser-only module paths.
    # The adapter provides the same local MessagePorts as the desktop host.
    for name in ["pcm.js", "model-cache-v2.js", "worker-pcm-v3.js", "diarizer/worker-pcm-v3.js",
                 "diarizer/nemotron-diarization-web.LICENSE.txt", "diarizer/onnxruntime.LICENSE"]:
        data = (engine / name).read_bytes()
        if name == "diarizer/worker-pcm-v3.js":
            for dep in (b"pcm.js", b"model-cache-v2.js"):
                data = data.replace(b'import"/audio/local-assets/' + dep, b'import"../' + dep)
            name = "diarizer/worker.mjs"
        put(target / name, data)
    put(target / "joined-cues.mjs", (shared / "joined-cues.mjs").read_bytes())
    put(target / "LICENSE", (root / "LICENSE").read_bytes())
    put(target / "MODELS.md", (shared / "MODELS.md").read_bytes())

    # Import the actual desktop coordinator, including the second ASR pass.
    # Only the webview-specific I/O primitives are supplied by the Node host.
    host = (mac / "EngineHost/host.js").read_text()
    flow = host[host.index("async function recognize("):host.index("window.runAudio2TXT =")].rstrip()
    put(target / "recognize.mjs", "// Generated from Audio2TXT EngineHost/host.js by sync-engine.py.\n"
        'export function engine({Worker, request, once}) {\n  const assets = "";\n' + textwrap.indent(flow, "  ") + "\n  return recognize;\n}\n")

    # Generate the very same portable FP32 projections as the Windows build.
    # The original int8 file supplies only external tensors. Running its
    # dynamic-quantization graph instead changes words even on public speech.
    # Use the reviewed local Audio2TXT checkout and the Windows ONNX toolchain.
    import onnx
    if onnx.__version__ != "1.19.1":
        raise SystemExit("Use the Audio2TXT Windows build dependency onnx==1.19.1")
    folder = root / "macos/NativeInference/graphs"
    graphs = {}
    for line in (folder / "sha256.txt").read_text().splitlines():
        expected, name = line.split()
        source = folder / name
        content = source.read_bytes()
        if hashlib.sha256(content).hexdigest() != expected:
            raise SystemExit(f"Broken graph: {source}")
        graphs[source.relative_to(root).as_posix()] = content
    build = runpy.run_path(str(root / "windows/windows_graphs.py"))["build_graphs"]
    with tempfile.TemporaryDirectory() as tmp:
        build(graphs, Path(tmp))
        for graph in Path(tmp).glob("*.onnx"):
            # Compare the graph itself: gzip headers differ across Python builds.
            dest = target / (graph.name + ".gz")
            if dest.exists() and gzip.decompress(dest.read_bytes()) == graph.read_bytes():
                continue
            put(dest, gzip.compress(graph.read_bytes(), compresslevel=9, mtime=0))

    # Read literals without executing any updater or downloading model data.
    fields = {n.targets[0].id: ast.literal_eval(n.value) for n in ast.parse((mac / "offline.py").read_text()).body
              if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name) and n.targets[0].id in {
                  "ASR", "MODEL_FILES", "PORTABLE_DIAR", "PORTABLE_DIAR_FILES", "PORTABLE_DIAR_MODEL",
                  "PORTABLE_OVERLAP_MODEL", "PORTABLE_OVERLAP_URL", "PORTABLE_OVERLAP_SHA"}}
    sizes = dict(re.findall(r'\["([^"]+)", (\d+)\]', (engine / "model-cache-v2.js").read_text()))
    android = (root / "android/app/src/main/java/ru/audio2txt/android/Models.kt").read_text()
    sizes["convtasnet_16k.onnx"] = re.search(r'convtasnet_16k.onnx",(\d+),', android)[1]

    def artifact(base, mirror, path, sha):
        name = Path(path).name
        if name == "tokens.txt":
            # The upstream Git blob ID maps to these reviewed SHA-256 bytes.
            sha = {"70ed28ed3cf7fa3eafebce34b3e0b24db20270bc":
                   "4af4f59269ff664ea6a55838b12fa0cb5e07bd5e019202b4d38b3fbc9275e923"}[sha]
        return dict(name=name, url=f"{base}/{path}", bytes=int(sizes[name]), sha256=sha,
                    fallbackUrls=[f"https://audio2txt.ru/audio/local-assets/model/{mirror}/{name}"])

    revision = fields["ASR"].split("/resolve/")[1].split("/")[0]
    put(SKILL / "scripts/gigaam-v4-artifacts.json", formatted(dict(schemaVersion=1, model="v4_rnnt",
        revision=revision, sherpa=sherpa, models=[artifact(fields["ASR"], revision[:7], path, sha)
                                                for path, sha in fields["MODEL_FILES"].items()])))
    voices = [artifact(fields["PORTABLE_DIAR"], fields["PORTABLE_DIAR_MODEL"], path, sha)
              for path, sha in fields["PORTABLE_DIAR_FILES"].items()]
    base, name = fields["PORTABLE_OVERLAP_URL"].rsplit("/", 1)
    voices.append(artifact(base, fields["PORTABLE_OVERLAP_MODEL"], name, fields["PORTABLE_OVERLAP_SHA"]))
    put(SKILL / "scripts/nemotron-artifacts.json", formatted(dict(model="nemotron-3",
        revision=fields["PORTABLE_DIAR"].split("/")[-1], runtimeVersion=fields["PORTABLE_OVERLAP_MODEL"], models=voices)))
    revision = subprocess.check_output(["git", "-C", root, "rev-parse", "HEAD"], text=True).strip()
    put(SKILL / "development/engine-origin.json", formatted(dict(
        repository="https://github.com/ivaschru/audio2txt", revision=revision, sherpa=sherpa,
        files={str(p.relative_to(target)): hashlib.sha256(p.read_bytes()).hexdigest()
               for p in sorted(target.rglob("*")) if p.is_file()})))


if args.checkout:
    sync(args.checkout.resolve())

# A release has to be self-contained. Only the signed local runtime is shared.
# Keep OAuth, catalog metadata, routing and service-specific guides independent.
runtime = json.loads((SKILL / "release.json").read_text())["runtime"]
other = json.loads((OTHER / "release.json").read_text())["runtime"]
shared_paths = {f["path"] for f in runtime["files"]}
if runtime["version"] != other["version"] or runtime["files"] != [
        f for f in other["files"] if f["path"] in shared_paths]:
    raise SystemExit("Different Audio2TXT runtime manifests")
for file in runtime["files"]:
    if file["path"] == "trelio-instruction-guides.json":
        continue  # Audio2TXT also lists its own account guide.
    put(OTHER / file["source"], (SKILL / file["source"]).read_bytes())
