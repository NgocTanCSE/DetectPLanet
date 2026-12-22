#!/usr/bin/env python3
"""Create leak-aware splits from a manifest.

Outputs (in --out-dir):
  grouped.json   main split: GroupShuffleSplit by source:group_id, unseen groups
  random.json    stratified random split — leakage comparison only, never main
  external.json  all rows marked external=1 (e.g. 53 VN disease + 21 healthy)
  split_summary.json

Rules:
  * Only `keep=1` rows whose label is in config classes are used.
  * External rows are excluded from both grouped and random train/test.
  * Grouped split retries seeds until every class appears in train AND test;
    it exits with an error if that is impossible (don't silently make a bad
    split).
"""
from __future__ import annotations

import argparse
import csv
import sys
from collections import Counter
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import load_config, parse_bool, read_manifest, write_json  # noqa: E402


def group_key(row: dict[str, str]) -> str:
    return f"{row.get('source', '')}:{row.get('group_id', 'unknown') or 'unknown'}"


def split_stats(rows: list[dict[str, str]], indices: list[int], classes: list[str]) -> dict[str, Any]:
    labels = Counter(rows[i]["label"] for i in indices)
    return {
        "n": len(indices),
        "class_counts": {c: int(labels.get(c, 0)) for c in classes},
        "labels_present": sorted(labels),
        "groups": len({group_key(rows[i]) for i in indices}),
    }


def write_csv(out_dir: Path, name: str, rows: list[dict[str, str]], train_idx, test_idx) -> None:
    train_set, test_set = set(train_idx), set(test_idx)
    with open(out_dir / name, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(
            ["image_id", "split", "label", "source", "group_id", "external", "path"]
        )
        for i, row in enumerate(rows):
            if i in train_set:
                split = "train"
            elif i in test_set:
                split = "test"
            else:
                continue
            writer.writerow(
                [
                    row["image_id"],
                    split,
                    row["label"],
                    row.get("source", ""),
                    row.get("group_id", ""),
                    row.get("external", "0"),
                    row.get("path", ""),
                ]
            )


def choose_grouped(rows, y, groups, test_size: float, max_tries: int):
    from sklearn.model_selection import GroupShuffleSplit

    labels = set(np.unique(y).tolist())
    best = None
    for seed in range(max_tries):
        splitter = GroupShuffleSplit(n_splits=1, test_size=test_size, random_state=seed)
        train_idx, test_idx = next(splitter.split(np.zeros(len(y)), y, groups))
        train_labels = set(y[train_idx].tolist())
        test_labels = set(y[test_idx].tolist())
        score = (len(train_labels) == len(labels)) + (len(test_labels) == len(labels))
        if best is None or score > best[0]:
            best = (score, seed, train_idx, test_idx, train_labels, test_labels)
        if train_labels == labels and test_labels == labels:
            return seed, train_idx, test_idx, True
    _, seed, train_idx, test_idx, train_labels, test_labels = best
    return seed, train_idx, test_idx, False


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--seed", type=int, default=None)
    parser.add_argument("--test-size", type=float, default=None)
    parser.add_argument("--max-seed-tries", type=int, default=None)
    args = parser.parse_args()

    config = load_config(args.config)
    classes = list(config["classes"])
    split_cfg = config.get("splits") or {}
    seed = args.seed if args.seed is not None else int(split_cfg.get("seed", 0))
    test_size = (
        args.test_size if args.test_size is not None else float(split_cfg.get("test_size", 0.2))
    )
    max_tries = (
        args.max_seed_tries
        if args.max_seed_tries is not None
        else int(split_cfg.get("max_seed_tries", 200))
    )

    all_rows = read_manifest(args.manifest)
    rows = [
        r
        for r in all_rows
        if r.get("keep", "1") == "1" and r.get("label") in classes
    ]
    if not rows:
        raise SystemExit("no usable rows in manifest (check keep/label/classes)")

    external_rows = [r for r in rows if parse_bool(r.get("external", "0"))]
    train_pool = [r for r in rows if not parse_bool(r.get("external", "0"))]
    if not train_pool:
        raise SystemExit("no non-external rows to split")

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    class_to_idx = {c: i for i, c in enumerate(classes)}
    y = np.asarray([class_to_idx[r["label"]] for r in train_pool], dtype=np.int64)
    groups = np.asarray([group_key(r) for r in train_pool])

    # ---- grouped 80/20 (main) --------------------------------------------
    g_seed, g_train, g_test, all_classes = choose_grouped(
        train_pool, y, groups, test_size, max_tries
    )
    if not all_classes:
        train_labels = sorted({classes[i] for i in y[g_train]})
        test_labels = sorted({classes[i] for i in y[g_test]})
        raise SystemExit(
            "grouped split cannot place every class on both sides: "
            f"train={train_labels}, test={test_labels}. "
            "Need more capture groups per class (e.g. add Paddy Doctor / orchard data)."
        )

    grouped_payload = {
        "kind": "grouped",
        "seed": int(g_seed),
        "test_size": test_size,
        "train": [train_pool[i]["image_id"] for i in g_train],
        "test": [train_pool[i]["image_id"] for i in g_test],
        "train_stats": split_stats(train_pool, g_train.tolist(), classes),
        "test_stats": split_stats(train_pool, g_test.tolist(), classes),
        "note": "Main split: groups are unseen in test. Never tune on external test.",
    }
    write_json(out_dir / "grouped.json", grouped_payload)
    write_csv(out_dir, "grouped.csv", train_pool, g_train.tolist(), g_test.tolist())

    # ---- random 80/20 (leakage comparison only) --------------------------
    from sklearn.model_selection import StratifiedShuffleSplit

    rng = StratifiedShuffleSplit(n_splits=1, test_size=test_size, random_state=seed)
    r_train, r_test = next(rng.split(np.zeros(len(y)), y))
    random_payload = {
        "kind": "random",
        "seed": int(seed),
        "test_size": test_size,
        "train": [train_pool[i]["image_id"] for i in r_train],
        "test": [train_pool[i]["image_id"] for i in r_test],
        "train_stats": split_stats(train_pool, r_train.tolist(), classes),
        "test_stats": split_stats(train_pool, r_test.tolist(), classes),
        "note": "Leakage comparison only: augmented copies of same capture can cross sides.",
    }
    write_json(out_dir / "random.json", random_payload)
    write_csv(out_dir, "random.csv", train_pool, r_train.tolist(), r_test.tolist())

    # ---- external (locked) ----------------------------------------------
    external_payload = {
        "kind": "external",
        "test": [r["image_id"] for r in external_rows],
        "test_stats": split_stats(external_rows, list(range(len(external_rows))), classes),
        "note": "Locked external test set; never use for training or hyperparameter tuning.",
    }
    write_json(out_dir / "external.json", external_payload)

    summary = {
        "manifest": args.manifest,
        "classes": classes,
        "grouped_seed": int(g_seed),
        "grouped": {"train": grouped_payload["train_stats"], "test": grouped_payload["test_stats"]},
        "random": {"train": random_payload["train_stats"], "test": random_payload["test_stats"]},
        "external": external_payload["test_stats"],
    }
    write_json(out_dir / "split_summary.json", summary)

    print(f"wrote splits to {out_dir}")
    print(f"  grouped seed={g_seed}: train={grouped_payload['train_stats']['n']} "
          f"(groups={grouped_payload['train_stats']['groups']}) / "
          f"test={grouped_payload['test_stats']['n']} "
          f"(groups={grouped_payload['test_stats']['groups']})")
    print(f"  grouped train classes: {grouped_payload['train_stats']['class_counts']}")
    print(f"  grouped test classes:  {grouped_payload['test_stats']['class_counts']}")
    print(f"  random: train={random_payload['train_stats']['n']} / test={random_payload['test_stats']['n']}")
    print(f"  external: {external_payload['test_stats']['n']} images "
          f"{external_payload['test_stats']['class_counts']}")
    if external_payload["test_stats"]["n"] == 0:
        print("[warn] no external rows found — set vn_external root to evaluate external VN")


if __name__ == "__main__":
    main()
