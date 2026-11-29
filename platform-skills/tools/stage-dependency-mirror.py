#!/usr/bin/env python3
"""Stage public, pinned dependencies from release lockfiles for the Trelio mirror."""

import argparse
import base64
import concurrent.futures
from dataclasses import asdict, dataclass
import hashlib
from html import escape
import json
import os
from pathlib import Path
import re
import ssl
import tempfile
import time
import tomllib
from urllib.error import URLError
from urllib.parse import quote, unquote, urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, ProxyHandler, build_opener


ORIGINS = {"registry.npmjs.org", "files.pythonhosted.org", "download.pytorch.org", "download-r2.pytorch.org"}
FILE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+-]+")
PYTHON_NAME = re.compile(r"[a-z0-9]+(?:[-_.][a-z0-9]+)*")


def allowed_url(address):
    url = urlsplit(address)
    if url.scheme != "https" or url.netloc not in ORIGINS or url.query or url.fragment:
        raise ValueError(f"unexpected dependency source: {url.hostname}")
    return url


class PublicRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        allowed_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


@dataclass(frozen=True)
class Artifact:
    kind: str
    url: str
    algorithm: str
    digest: str
    size: int | None = None

    @property
    def filename(self):
        filename = unquote(allowed_url(self.url).path.rsplit("/", 1)[-1])
        if not FILE_NAME.fullmatch(filename):
            raise ValueError("unexpected artifact filename")
        return filename

    @property
    def path(self):
        return f"{self.kind}/{self.algorithm}/{self.digest}/{self.filename}"


def from_npm(path):
    payload = json.loads(path.read_text())
    if payload["lockfileVersion"] != 3:
        raise ValueError("npm lockfile version must be 3")
    for name, package in payload["packages"].items():
        if not name:
            continue
        kind, encoded = package["integrity"].split("-", 1)
        digest = base64.b64decode(encoded, validate=True)
        address = package["resolved"]
        if kind != "sha512" or len(digest) != 64 or allowed_url(address).hostname != "registry.npmjs.org":
            raise ValueError("npm artifact must be SRI-pinned to the public registry")
        yield Artifact("npm", address, kind, digest.hex())


def python_artifact(url, digest, size):
    if not re.fullmatch(r"[a-f0-9]{64}", digest) or (size is not None and size <= 0) or allowed_url(url).hostname == "registry.npmjs.org":
        raise ValueError("invalid Python artifact")
    return Artifact("python", url, "sha256", digest, size)


def from_uv(path):
    for package in tomllib.loads(path.read_text())["package"]:
        for row in ([package["sdist"]] if "sdist" in package else []) + package.get("wheels", []):
            algorithm, digest = row["hash"].split(":", 1)
            if algorithm != "sha256":
                raise ValueError("Python lock must use sha256")
            yield python_artifact(row["url"], digest, row.get("size"))


def from_index(path):
    payload = json.loads(path.read_text())
    for name, files in payload.items():
        if not PYTHON_NAME.fullmatch(name):
            raise ValueError("invalid Python index name")
        yield name, [python_artifact(row["url"], row["sha256"], row["size"]) for row in files]


def verify(existing, artifact):
    if artifact.size is not None and existing.stat().st_size != artifact.size:
        return False
    with existing.open("rb") as source:
        return hashlib.file_digest(source, artifact.algorithm).hexdigest() == artifact.digest


def stage(root, artifact):
    target = root / artifact.path
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        if not verify(target, artifact):
            raise ValueError(f"staged file has different bytes: {artifact.filename}")
        return
    for attempt in range(3):
        handle, name = tempfile.mkstemp(dir=target.parent)
        temporary = Path(name)
        try:
            opener = build_opener(ProxyHandler({}), PublicRedirects(), HTTPSHandler(context=ssl.create_default_context()))
            with os.fdopen(handle, "wb") as output, opener.open(artifact.url, timeout=20) as response:
                # Hash the complete file before it gets its public name. A
                # stalled or overlong origin cannot silently fill the disk.
                codec = hashlib.new(artifact.algorithm)
                size, limit = 0, artifact.size or 1024**3
                while chunk := response.read(1024**2):
                    size += len(chunk)
                    if size > limit:
                        raise ValueError(f"too many bytes: {artifact.filename}")
                    output.write(chunk)
                    codec.update(chunk)
            if (artifact.size is not None and size != artifact.size) or codec.hexdigest() != artifact.digest:
                raise ValueError(f"digest mismatch: {artifact.filename}")
            os.chmod(temporary, 0o644)
            os.link(temporary, target)
            return
        except (TimeoutError, ConnectionError, URLError):
            if attempt == 2:
                raise
            time.sleep(1 << attempt)
        finally:
            temporary.unlink(missing_ok=True)


def write_index(root, profile, entries):
    if not re.fullmatch(r"[a-z][a-z0-9-]+", profile):
        raise ValueError("invalid immutable profile name")
    index = root / "pypi" / profile / "simple"
    index.mkdir(parents=True, exist_ok=True)
    for name, files in entries:
        package = index / re.sub(r"[-_.]+", "-", name)
        package.mkdir(exist_ok=True)
        # Simple API pages are static lists of pinned links. Only the
        # publisher reads registries. No client request can refresh a page.
        links = [f'<a href="../../../../{quote(a.path)}#sha256={a.digest}">{escape(a.filename)}</a>' for a in files]
        (package / "index.html").write_text("<!DOCTYPE html>\n" + "\n".join(links) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--npm-lock", action="append", type=Path, default=[])
    parser.add_argument("--uv-lock", action="append", type=Path, default=[])
    parser.add_argument("--python-index", action="append", type=Path, default=[])
    parser.add_argument("--plan", action="store_true", help="print inventory without downloading")
    args = parser.parse_args()
    indexes = [(path.stem, list(from_index(path))) for path in args.python_index]
    files = {artifact.path: artifact for artifact in [
        *(a for path in args.npm_lock for a in from_npm(path)),
        *(a for path in args.uv_lock for a in from_uv(path)),
        *(a for _, entries in indexes for _, artifacts in entries for a in artifacts),
    ]}
    print(json.dumps({"count": len(files), "knownBytes": sum(a.size or 0 for a in files.values())}), flush=True)
    if args.plan:
        return
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        work = {pool.submit(stage, args.output, a): a for a in files.values()}
        failures = []
        for future in concurrent.futures.as_completed(work):
            try:
                future.result()
            except Exception as error:
                failures.append(f"{work[future].filename}: {type(error).__name__}: {error}")
        if failures:
            raise SystemExit("\n".join(failures))
    for profile, entries in indexes:
        write_index(args.output, profile, entries)
    (args.output / "inventory.json").write_text(json.dumps([
        asdict(a) | {"path": a.path, "size": (args.output / a.path).stat().st_size}
        for a in sorted(files.values(), key=lambda item: item.path)
    ], indent=2) + "\n")


if __name__ == "__main__":
    main()
