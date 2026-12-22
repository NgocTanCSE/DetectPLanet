#!/usr/bin/env python3
"""Download curated public Hugging Face datasets into the DATA_ROOT layout.

All selected datasets are public and NOT gated — no Hugging Face / Kaggle
account or token is required. Images are saved locally as JPEG in canonical
class folders so `build_manifest.py` can consume them:

$DATA_ROOT/
  paddy_doctor/      bacterial_blight, blast, brown_spot, tungro, healthy
  vn_rice_extra/     bacterial_blight, blast, brown_spot, healthy
  rice_leaf_hf/      bacterial_blight, blast, brown_spot, tungro

Curated repos:
  paddy_doctor   anthony2261/paddy-disease-classification (10,407 images, 10 classes)
  vn_rice_extra  minhhungg/rice-disease-dataset           (Vietnamese, subset)
  rice_leaf_hf   Project-AgML/rice_leaf_disease_classification_india (5,932 images)
                 NOTE: parquet has no original capture-group filenames; prefer
                 uploading your local benh_lua.zip to keep grouped splits honest.

Examples:
    python ml/scripts/download_hf.py --config ml/configs/rice.yaml \
        --datasets paddy_doctor

    python ml/scripts/download_hf.py --config ml/configs/rice.yaml \
        --datasets paddy_doctor vn_rice_extra

    # quick smoke run: only 50 images per class
    python ml/scripts/download_hf.py --datasets paddy_doctor --max-per-class 50
"""
from __future__ import annotations

import argparse
import os
import sys
from collections import Counter
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import load_config, write_json  # noqa: E402

# Canonical target classes used by configs/rice.yaml.
CURATED: dict[str, dict[str, Any]] = {
    "paddy_doctor": {
        "repo": "anthony2261/paddy-disease-classification",
        "out_subdir": "paddy_doctor",
        "parts": [
            {
                "split": "train",
                "label_map": {
                    "bacterial_leaf_blight": "bacterial_blight",
                    "blast": "blast",
                    "brown_spot": "brown_spot",
                    "tungro": "tungro",
                    "normal": "healthy",
                },
            }
        ],
        "note": "Paddy Doctor mirror on HF; mapped 5 rice classes incl. healthy.",
    },
    "vn_rice_extra": {
        "repo": "minhhungg/rice-disease-dataset",
        "out_subdir": "vn_rice_extra",
        "parts": [
            {
                "split": "diseases",
                "label_map": {
                    "Bacterial Leaf Blight": "bacterial_blight",
                    "Blast": "blast",
                    "Brown Spot": "brown_spot",
                },
            },
            {
                "split": "healthy",
                "label_map": {
                    "Healthy": "healthy",
                },
            },
        ],
        "note": "Vietnamese field images; only target classes are saved.",
    },
    "rice_leaf_hf": {
        "repo": "Project-AgML/rice_leaf_disease_classification_india",
        "out_subdir": "rice_leaf_hf",
        "parts": [
            {
                "split": "train",
                "label_map": {
                    "Bacterialblight": "bacterial_blight",
                    "Blast": "blast",
                    "Brownspot": "brown_spot",
                    "Tungro": "tungro",
                },
            }
        ],
        "note": "HF parquet copy of the 5932-image dataset; no capture-group filenames.",
    },
}


def resolve_data_root(args, config: dict[str, Any]) -> Path:
    if args.data_root:
        return Path(os.path.expanduser(args.data_root)).resolve()
    env_root = os.environ.get("DATA_ROOT", "").strip()
    if env_root:
        return Path(os.path.expanduser(env_root)).resolve()
    # Try deriving from the config's rice_leaf root parent.
    sources = config.get("sources") or {}
    for key in ("rice_leaf", "paddy_doctor", "vn_rice_extra"):
        cfg = sources.get(key) or {}
        root = str(cfg.get("root", "")).strip()
        if root and "$" not in root and Path(root).name:
            return Path(root).expanduser().resolve().parent
    raise SystemExit("DATA_ROOT is not set. Run: export DATA_ROOT=/content/drive/MyDrive/agriscan_data")


def raw_label(ds, row: dict[str, Any], label_column: str) -> str:
    value = row[label_column]
    feature = ds.features[label_column]
    if isinstance(value, int) and hasattr(feature, "int2str"):
        return str(feature.int2str(value))
    if isinstance(value, int) and hasattr(feature, "names"):
        names = feature.names
        if 0 <= value < len(names):
            return str(names[value])
    return str(value)


def download_one(
    name: str,
    spec: dict[str, Any],
    data_root: Path,
    max_per_class: int,
    overwrite: bool,
) -> dict[str, Any]:
    from datasets import load_dataset
    from tqdm import tqdm

    print(f"\n=== {name}: {spec['repo']} ===")
    if spec.get("note"):
        print(f"note: {spec['note']}")
    out_base = data_root / spec["out_subdir"]
    out_base.mkdir(parents=True, exist_ok=True)
    counts: Counter[str] = Counter()
    skipped_unmapped: Counter[str] = Counter()
    written = 0
    existing = 0

    for part in spec["parts"]:
        split = part["split"]
        label_map: dict[str, str] = part["label_map"]
        print(f"loading split={split!r} ...")
        try:
            ds = load_dataset(spec["repo"], split=split)
        except Exception as exc:  # noqa: BLE001
            raise SystemExit(
                f"Could not load {spec['repo']} (split={split}): {exc}\n"
                "No account should be needed for these public datasets. "
                "Check network/Colab internet and that `datasets` is installed."
            ) from exc
        print(f"  rows={len(ds)}")

        for idx, row in enumerate(tqdm(ds, desc=f"{name}/{split}")):
            raw = raw_label(ds, row, "label")
            canonical = label_map.get(raw)
            if canonical is None:
                skipped_unmapped[raw] += 1
                continue
            if max_per_class and counts[canonical] >= max_per_class:
                continue
            target_dir = out_base / canonical
            target_dir.mkdir(parents=True, exist_ok=True)
            target = target_dir / f"{split}_{idx:06d}.jpg"
            counts[canonical] += 1
            if target.exists() and not overwrite:
                existing += 1
                continue
            image = row["image"]
            image = image.convert("RGB")
            image.save(target, format="JPEG", quality=95)
            written += 1

    summary = {
        "dataset": name,
        "repo": spec["repo"],
        "out_dir": str(out_base),
        "written": written,
        "existing": existing,
        "counts": dict(counts),
        "skipped_unmapped": dict(skipped_unmapped),
        "note": spec.get("note", ""),
    }
    print(
        f"saved {written} new / {existing} already present -> {out_base} "
        f"{dict(counts)}"
    )
    if skipped_unmapped:
        print(f"skipped unmapped labels: {dict(skipped_unmapped)}")
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default="ml/configs/rice.yaml")
    parser.add_argument("--datasets", nargs="+", default=["paddy_doctor"])
    parser.add_argument("--data-root", default=None)
    parser.add_argument("--max-per-class", type=int, default=0)
    parser.add_argument("--overwrite", action="store_true")
    parser.add_argument(
        "--summary-out",
        default="ml/data/manifests/hf_download_summary.json",
    )
    args = parser.parse_args()

    config = load_config(args.config)
    data_root = resolve_data_root(args, config)
    print(f"DATA_ROOT = {data_root}")

    unknown = [name for name in args.datasets if name not in CURATED]
    if unknown:
        raise SystemExit(
            f"unknown dataset(s): {unknown}. Choose from: {', '.join(CURATED)}"
        )

    summaries = []
    for name in args.datasets:
        summaries.append(
            download_one(
                name,
                CURATED[name],
                data_root,
                max_per_class=max(0, args.max_per_class),
                overwrite=args.overwrite,
            )
        )

    if args.summary_out:
        write_json(
            Path(args.summary_out),
            {"data_root": str(data_root), "datasets": summaries},
        )
        print(f"wrote {args.summary_out}")


if __name__ == "__main__":
    main()
