"""Read only a closed list of signed instruction files, before credential IO."""
import hashlib
import json
import pathlib


def get_instruction_guides():
    # No caller path, identity, key store, browser, import of provider SDK or
    # external request belongs in this route. Host admission remains upstream.
    directory = pathlib.Path(__file__).resolve().parent
    # The host and the value-free CLI test share the same signed inventory.
    profile = json.loads((directory / "trelio-instruction-guides.json").read_bytes())
    guides = []
    for relative_path in profile["files"]:
        path = directory / relative_path
        content = path.read_bytes()
        guides.append({"path": str(path), "sizeBytes": len(content),
                       "sha256": hashlib.sha256(content).hexdigest()})
    return {"schemaVersion": 1, "requiredBeforeWork": "all_in_order", "guides": guides}
