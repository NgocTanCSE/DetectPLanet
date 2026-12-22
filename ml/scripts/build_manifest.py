#!/usr/bin/env python3
"""Build a unified manifest CSV from the configured datasets.

Manifest columns:
    image_id, path, label, crop, source, external, group_id,
    sha256, phash, width, height, duplicate_of, keep

Rules:
  * Only folders mapped in config `class_map` and labels in config `classes`
    are loaded. Unknown folders are reported and skipped.
  * Exact duplicates are detected by sha256 and marked `duplicate_of` + keep=0.
  * `group_id` comes from filename prefix, folder name or image_id depending on
    the source's `group_from` setting. Grouping is what prevents augmented
    copies of one capture leaking across train/test later.

Example:
    DATA_ROOT=/content/drive/MyDrive/agriscan_data \
    python ml/scripts/build_manifest.py \
        --config ml/configs/rice.yaml \
        --out ml/data/manifests/rice.csv
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import os
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import load_config, parse_bool, write_json  # noqa: E402

try:
    import imagehash
except Exception:  # pragma: no cover - phash is optional if library missing
    imagehash = None

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
FIELDS = [
    "image_id",
    "path",
    "label",
    "crop",
    "source",
    "external",
    "group_id",
    "sha256",
    "phash",
    "width",
    "height",
    "duplicate_of",
    "keep",
]


def group_from_filename(filename: str) -> str:
    """BLAST1_001.jpg -> BLAST1; falls back to the basename."""
    base = os.path.splitext(os.path.basename(filename))[0]
    match = re.match(r"^(.*?)[_-]?\d+$", base)
    return match.group(1) if match else base


def stable_image_id(source: str, rel_path: str, used: set[str]) -> str:
    digest = hashlib.sha1(f"{source}/{rel_path}".encode("utf-8")).hexdigest()[:12]
    image_id = f"{source}_{digest}"
    suffix = 1
    while image_id in used:
        suffix += 1
        image_id = f"{source}_{digest}_{suffix}"
    used.add(image_id)
    return image_id


def open_image_info(path: Path) -> tuple[int, int, str] | None:
    try:
        with Image.open(path) as img:
            img = ImageOps.exif_transpose(img)
            width, height = img.size
            phash = str(imagehash.phash(img.convert("RGB"))) if imagehash is not None else ""
            return width, height, phash
    except Exception as exc:
        print(f"[skip] unreadable image {path}: {exc}", file=sys.stderr)
        return None


def iter_source(source_name: str, cfg: dict[str, Any], config: dict[str, Any]):
    root = Path(str(cfg.get("root", "")).strip())
    optional = bool(cfg.get("optional", False))
    if not str(root) or not root.is_dir():
        if optional:
            print(f"[skip] optional source {source_name}: missing dir {root}")
            return
        raise SystemExit(
            f"source {source_name}: missing directory {root}\n"
            "Set DATA_ROOT or edit the root in the config file."
        )

    class_map = {str(k).strip(): str(v).strip() for k, v in (cfg.get("class_map") or {}).items()}
    classes = list(config["classes"])
    source_slug = str(cfg.get("source") or source_name)
    crop = str(cfg.get("crop") or config.get("project", {}).get("crop", "rice"))
    external = parse_bool(cfg.get("external", False))
    group_from = str(cfg.get("group_from") or "filename_prefix").lower()

    used_ids: set[str] = set()
    skipped_folders: Counter[str] = Counter()
    skipped_labels: Counter[str] = Counter()

    for folder in sorted(p for p in root.iterdir() if p.is_dir()):
        label = class_map.get(folder.name)
        if label is None:
            skipped_folders[folder.name] += 1
            continue
        if label not in classes:
            skipped_labels[label] += 1
            continue
        for path in sorted(folder.iterdir()):
            if not path.is_file() or path.suffix.lower() not in IMAGE_EXTS:
                continue
            info = open_image_info(path)
            if info is None:
                continue
            width, height, phash = info
            raw = path.read_bytes()
            sha = hashlib.sha256(raw).hexdigest()
            rel = path.relative_to(root).as_posix()
            image_id = stable_image_id(source_slug, rel, used_ids)
            if group_from == "filename_prefix":
                group_id = group_from_filename(path.name)
            elif group_from == "folder":
                group_id = folder.name
            else:
                group_id = image_id
            yield {
                "image_id": image_id,
                "path": str(path.resolve()),
                "label": label,
                "crop": crop,
                "source": source_slug,
                "external": "1" if external else "0",
                "group_id": group_id,
                "sha256": sha,
                "phash": phash,
                "width": width,
                "height": height,
                "duplicate_of": "",
                "keep": "1",
            }

    if skipped_folders:
        names = ", ".join(sorted(skipped_folders))
        print(f"[warn] {source_name}: ignored unmapped folders: {names}")
    if skipped_labels:
        print(f"[warn] {source_name}: ignored labels not in config: {dict(skipped_labels)}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument(
        "--only",
        action="append",
        default=None,
        help="only load these source names (repeatable); default = all enabled",
    )
    args = parser.parse_args()

    config = load_config(args.config)
    rows: list[dict[str, str]] = []
    used_sources: list[str] = []

    for source_name, source_cfg in (config.get("sources") or {}).items():
        if args.only and source_name not in args.only:
            continue
        if not parse_bool(source_cfg.get("enabled", True)):
            continue
        used_sources.append(source_name)
        rows.extend(iter_source(source_name, source_cfg, config))

    if not rows:
        raise SystemExit("no images found — check DATA_ROOT and class_map in the config")

    # Exact duplicate pass across all sources (train sources are iterated first
    # in the config so a duplicate landing in external is dropped, not trained).
    seen: dict[str, str] = {}
    duplicates = 0
    for row in rows:
        sha = row["sha256"]
        if sha in seen:
            row["duplicate_of"] = seen[sha]
            row["keep"] = "0"
            duplicates += 1
        else:
            seen[sha] = row["image_id"]

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)

    summary = {
        "manifest": str(out_path),
        "sources": used_sources,
        "total_rows": len(rows),
        "kept_rows": sum(1 for r in rows if r["keep"] == "1"),
        "duplicate_rows": duplicates,
        "by_label": dict(Counter(r["label"] for r in rows if r["keep"] == "1")),
        "by_source": dict(Counter(r["source"] for r in rows if r["keep"] == "1")),
        "by_source_label": {
            source: dict(
                Counter(
                    r["label"]
                    for r in rows
                    if r["keep"] == "1" and r["source"] == source
                )
            )
            for source in sorted({r["source"] for r in rows})
        },
        "external_rows": sum(
            1 for r in rows if r["keep"] == "1" and parse_bool(r["external"])
        ),
    }
    write_json(out_path.with_suffix(".summary.json"), summary)

    print(f"wrote {out_path}: {summary['kept_rows']} kept / {len(rows)} rows")
    print(f"  duplicates dropped: {duplicates}")
    print(f"  by_source: {summary['by_source']}")
    print(f"  by_label: {summary['by_label']}")
    print(f"  external rows: {summary['external_rows']}")


if __name__ == "__main__":
    main()
