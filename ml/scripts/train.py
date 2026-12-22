#!/usr/bin/env python3
"""Train a rice-leaf disease classifier on grouped splits.

Two modes:
  * linear_probe : freeze a pretrained timm backbone, cache features, train the
                   classifier head only. Fast, works well on Colab T4 with DINOv2.
  * finetune     : unfreeze the whole model with a small backbone LR.

The test split from `grouped.json` is only used for the final report; validation
is carved out of the train groups for temperature scaling / abstention threshold.

Example (Colab):
    python ml/scripts/train.py \
        --config ml/configs/rice.yaml \
        --manifest ml/data/manifests/rice.csv \
        --split-dir ml/data/splits \
        --arch vit_small_patch14_dinov2.lvd142m \
        --mode linear_probe \
        --epochs 30 \
        --run-name dinov2_linear_probe

    python ml/scripts/train.py \
        --config ml/configs/rice.yaml \
        --manifest ml/data/manifests/rice.csv \
        --split-dir ml/data/splits \
        --arch convnext_tiny.fb_in22k_ft_in1k \
        --mode finetune \
        --epochs 15 --lr 0.001 --backbone-lr 0.00002 \
        --run-name convnext_tiny_ft
"""
from __future__ import annotations

import argparse
import copy
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, TensorDataset

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (  # noqa: E402
    choose_threshold,
    ece_score,
    fit_temperature,
    load_config,
    load_json,
    per_class_metrics,
    read_manifest,
    seed_everything,
    selective_report,
    softmax_np,
    write_json,
)
from dataset import LeafDataset, rows_for_split  # noqa: E402
from modeling import collect_outputs, create_model  # noqa: E402


def group_key(row: dict[str, Any]) -> str:
    return f"{row.get('source', '')}:{row.get('group_id', 'unknown') or 'unknown'}"


def split_train_val(
    train_rows: list[dict[str, Any]],
    classes: list[str],
    val_size: float,
    seed: int,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str]:
    from sklearn.model_selection import GroupShuffleSplit, StratifiedShuffleSplit

    if len(train_rows) < 10 or val_size <= 0:
        return train_rows, train_rows[:1], "none"

    class_to_idx = {c: i for i, c in enumerate(classes)}
    y = np.asarray([class_to_idx[r["label"]] for r in train_rows], dtype=np.int64)
    groups = np.asarray([group_key(r) for r in train_rows])
    labels = set(y.tolist())

    for s in range(200):
        gss = GroupShuffleSplit(n_splits=1, test_size=val_size, random_state=seed + s)
        tr, va = next(gss.split(np.zeros(len(y)), y, groups))
        if set(y[tr].tolist()) == labels and set(y[va].tolist()) == labels:
            return (
                [train_rows[i] for i in tr],
                [train_rows[i] for i in va],
                f"grouped(seed={seed + s})",
            )

    # Fallback: stratified split for calibration/val only. Test remains grouped.
    sss = StratifiedShuffleSplit(n_splits=1, test_size=val_size, random_state=seed)
    tr, va = next(sss.split(np.zeros(len(y)), y))
    print(
        "[warn] could not build a group-aware val split with all classes; "
        "using stratified val (test is still grouped/unseen groups)."
    )
    return [train_rows[i] for i in tr], [train_rows[i] for i in va], "stratified_fallback"


def evaluate_model_loss(
    model: nn.Module,
    loader: DataLoader,
    device: torch.device,
    criterion: nn.Module,
    use_amp: bool,
) -> tuple[float, np.ndarray, np.ndarray]:
    model.eval()
    total_loss = 0.0
    total = 0
    logits_list, labels_list = [], []
    device_type = "cuda" if device.type == "cuda" else "cpu"
    with torch.no_grad():
        for images, labels, _paths in loader:
            images = images.to(device, non_blocking=True)
            labels = labels.to(device, non_blocking=True)
            with torch.amp.autocast(device_type, enabled=use_amp):
                logits = model(images)
                loss = criterion(logits, labels)
            total_loss += float(loss.item()) * len(labels)
            total += len(labels)
            logits_list.append(logits.float().cpu().numpy())
            labels_list.append(labels.cpu().numpy())
    logits_np = np.concatenate(logits_list) if logits_list else np.zeros((0, 0))
    labels_np = np.concatenate(labels_list) if labels_list else np.asarray([], dtype=np.int64)
    return (total_loss / total if total else 0.0), logits_np, labels_np


def extract_features(
    model: nn.Module,
    loader: DataLoader,
    device: torch.device,
    use_amp: bool,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Pooled pre-logit features + labels for linear_probe mode."""
    model.eval()
    feats_list, labels_list = [], []
    device_type = "cuda" if device.type == "cuda" else "cpu"
    with torch.no_grad():
        for images, labels, _paths in loader:
            images = images.to(device, non_blocking=True)
            with torch.amp.autocast(device_type, enabled=use_amp):
                features = model.forward_head(model.forward_features(images), pre_logits=True)
            feats_list.append(features.float().cpu())
            labels_list.append(labels.long().cpu())
    if not feats_list:
        return torch.empty(0), torch.empty(0, dtype=torch.long)
    return torch.cat(feats_list), torch.cat(labels_list)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--split-dir", required=True)
    parser.add_argument("--split", default="grouped")
    parser.add_argument("--arch", default=None)
    parser.add_argument("--mode", choices=["linear_probe", "finetune"], default=None)
    parser.add_argument("--image-size", type=int, default=None)
    parser.add_argument("--epochs", type=int, default=None)
    parser.add_argument("--batch-size", type=int, default=None)
    parser.add_argument("--lr", type=float, default=None)
    parser.add_argument("--backbone-lr", type=float, default=None)
    parser.add_argument("--weight-decay", type=float, default=None)
    parser.add_argument("--label-smoothing", type=float, default=None)
    parser.add_argument("--workers", type=int, default=None)
    parser.add_argument("--seed", type=int, default=None)
    parser.add_argument("--run-name", default=None)
    parser.add_argument("--out-dir", default=None)
    parser.add_argument("--no-amp", action="store_true")
    parser.add_argument("--min-selective-accuracy", type=float, default=None)
    args = parser.parse_args()

    config = load_config(args.config)
    classes = list(config["classes"])
    class_to_idx = {c: i for i, c in enumerate(classes)}
    seed = args.seed if args.seed is not None else int(config.get("project", {}).get("seed", 0))
    seed_everything(seed)

    model_cfg = config.get("model") or {}
    train_cfg = config.get("training") or {}
    split_cfg = config.get("splits") or {}
    arch = args.arch or model_cfg.get("default_arch")
    mode = args.mode or model_cfg.get("default_mode", "linear_probe")
    image_size = args.image_size or int(model_cfg.get("image_size", 224))
    epochs = args.epochs or int(train_cfg.get("epochs", 30))
    batch_size = args.batch_size or int(train_cfg.get("batch_size", 32))
    lr = args.lr if args.lr is not None else float(train_cfg.get("lr", 1e-3))
    backbone_lr = (
        args.backbone_lr
        if args.backbone_lr is not None
        else float(train_cfg.get("backbone_lr", 2e-5))
    )
    weight_decay = (
        args.weight_decay
        if args.weight_decay is not None
        else float(train_cfg.get("weight_decay", 1e-4))
    )
    label_smoothing = (
        args.label_smoothing
        if args.label_smoothing is not None
        else float(train_cfg.get("label_smoothing", 0.05))
    )
    workers = args.workers if args.workers is not None else int(train_cfg.get("num_workers", 2))
    val_size = float(split_cfg.get("val_size", 0.15))
    min_selective_acc = (
        args.min_selective_accuracy
        if args.min_selective_accuracy is not None
        else float(train_cfg.get("min_selective_accuracy", 0.90))
    )
    mean = tuple(model_cfg.get("mean", [0.485, 0.456, 0.406]))
    std = tuple(model_cfg.get("std", [0.229, 0.224, 0.225]))

    manifest_rows = read_manifest(args.manifest)
    split_payload = load_json(Path(args.split_dir) / f"{args.split}.json")
    train_all_rows = rows_for_split(manifest_rows, split_payload, "train")
    test_rows = rows_for_split(manifest_rows, split_payload, "test")
    if not train_all_rows or not test_rows:
        raise SystemExit("train/test split is empty — run make_splits.py first")

    train_rows, val_rows, val_kind = split_train_val(train_all_rows, classes, val_size, seed)

    train_ds = LeafDataset(train_rows, class_to_idx, image_size, True, mean, std)
    val_ds = LeafDataset(val_rows, class_to_idx, image_size, False, mean, std)
    test_ds = LeafDataset(test_rows, class_to_idx, image_size, False, mean, std)
    loader_kwargs = dict(num_workers=max(0, workers), pin_memory=torch.cuda.is_available())
    train_loader = DataLoader(train_ds, batch_size=batch_size, shuffle=True, **loader_kwargs)
    train_eval_loader = DataLoader(train_ds, batch_size=batch_size, shuffle=False, **loader_kwargs)
    val_loader = DataLoader(val_ds, batch_size=batch_size, shuffle=False, **loader_kwargs)
    test_loader = DataLoader(test_ds, batch_size=batch_size, shuffle=False, **loader_kwargs)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_amp = device.type == "cuda" and not args.no_amp
    print(f"device={device} arch={arch} mode={mode} image_size={image_size}")
    print(f"train={len(train_rows)} val={len(val_rows)} ({val_kind}) test={len(test_rows)}")

    model = create_model(arch, len(classes), image_size, pretrained=True).to(device)
    head = model.get_classifier()
    device_type = "cuda" if device.type == "cuda" else "cpu"

    # Class weights for imbalance (Tungro / healthy often minority).
    y_train_np = np.asarray([class_to_idx[r["label"]] for r in train_rows], dtype=np.int64)
    from sklearn.utils.class_weight import compute_class_weight

    present = np.unique(y_train_np)
    raw_weights = compute_class_weight("balanced", classes=present, y=y_train_np)
    weights = np.ones(len(classes), dtype=np.float32)
    for label_idx, weight in zip(present.tolist(), raw_weights.tolist()):
        weights[int(label_idx)] = float(weight)
    class_weights = torch.tensor(weights, dtype=torch.float32, device=device)
    criterion = nn.CrossEntropyLoss(weight=class_weights, label_smoothing=label_smoothing)

    run_name = args.run_name or (
        f"{arch.split('.')[0]}_{mode}_{datetime.now(timezone.utc):%Y%m%d_%H%M%S}"
    )
    out_root = Path(args.out_dir) if args.out_dir else Path("ml/outputs/runs")
    run_dir = out_root / run_name
    run_dir.mkdir(parents=True, exist_ok=True)

    history: list[dict[str, Any]] = []
    best_state: dict[str, Any] | None = None
    best_val_f1 = -1.0
    started = time.time()

    if mode == "linear_probe":
        for param in model.parameters():
            param.requires_grad = False
        for param in head.parameters():
            param.requires_grad = True

        print("[linear_probe] extracting train/val features ...")
        train_feats, train_targets = extract_features(model, train_loader, device, use_amp)
        val_feats, val_targets = extract_features(model, val_loader, device, use_amp)
        feature_loader = DataLoader(
            TensorDataset(train_feats, train_targets),
            batch_size=max(256, batch_size),
            shuffle=True,
        )
        val_feature_loader = DataLoader(
            TensorDataset(val_feats, val_targets),
            batch_size=max(256, batch_size),
            shuffle=False,
        )
        optimizer = torch.optim.AdamW(head.parameters(), lr=lr, weight_decay=weight_decay)
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, epochs))
        scaler = None

        for epoch in range(1, epochs + 1):
            model.eval()  # keep backbone deterministic; head still trains
            for param in head.parameters():
                param.requires_grad = True
            running_loss = 0.0
            total = 0
            for feats, labels in feature_loader:
                feats = feats.to(device)
                labels = labels.to(device)
                optimizer.zero_grad(set_to_none=True)
                logits = head(feats)
                loss = criterion(logits, labels)
                loss.backward()
                optimizer.step()
                running_loss += float(loss.item()) * len(labels)
                total += len(labels)
            scheduler.step()

            # Validate on cached features (head only).
            head.eval()
            with torch.no_grad():
                val_logits_cpu = []
                for feats, _labels in val_feature_loader:
                    val_logits_cpu.append(head(feats.to(device)).float().cpu().numpy())
            val_logits_np = (
                np.concatenate(val_logits_cpu) if val_logits_cpu else np.zeros((0, len(classes)))
            )
            y_val_np = val_targets.numpy()
            val_probs = softmax_np(val_logits_np, 1.0)
            val_metrics = per_class_metrics(y_val_np, val_probs, classes)
            row = {
                "epoch": epoch,
                "train_loss": running_loss / max(1, total),
                "val_accuracy": val_metrics["accuracy"],
                "val_macro_f1": val_metrics["macro_f1"],
            }
            history.append(row)
            if val_metrics["macro_f1"] > best_val_f1:
                best_val_f1 = val_metrics["macro_f1"]
                best_state = copy.deepcopy(model.state_dict())
            if epoch == 1 or epoch % max(1, min(5, epochs // 6 or 1)) == 0 or epoch == epochs:
                print(
                    f"epoch {epoch:03d} train_loss={row['train_loss']:.4f} "
                    f"val_acc={row['val_accuracy']:.4f} val_macro_f1={row['val_macro_f1']:.4f}"
                )
    else:
        for param in model.parameters():
            param.requires_grad = True
        head_ids = {id(p) for p in head.parameters()}
        backbone_params = [p for p in model.parameters() if id(p) not in head_ids]
        optimizer = torch.optim.AdamW(
            [
                {"params": backbone_params, "lr": backbone_lr},
                {"params": head.parameters(), "lr": lr},
            ],
            weight_decay=weight_decay,
        )
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, epochs))
        scaler = torch.amp.GradScaler("cuda", enabled=use_amp) if use_amp else None

        for epoch in range(1, epochs + 1):
            model.train()
            running_loss = 0.0
            total = 0
            for images, labels, _paths in train_loader:
                images = images.to(device, non_blocking=True)
                labels = labels.to(device, non_blocking=True)
                optimizer.zero_grad(set_to_none=True)
                with torch.amp.autocast(device_type, enabled=use_amp):
                    logits = model(images)
                    loss = criterion(logits, labels)
                if scaler is not None:
                    scaler.scale(loss).backward()
                    scaler.step(optimizer)
                    scaler.update()
                else:
                    loss.backward()
                    optimizer.step()
                running_loss += float(loss.item()) * len(labels)
                total += len(labels)
            scheduler.step()
            val_loss, val_logits_np, y_val_np = evaluate_model_loss(
                model, val_loader, device, criterion, use_amp
            )
            val_probs = softmax_np(val_logits_np, 1.0)
            val_metrics = per_class_metrics(y_val_np, val_probs, classes)
            row = {
                "epoch": epoch,
                "train_loss": running_loss / max(1, total),
                "val_loss": float(val_loss),
                "val_accuracy": val_metrics["accuracy"],
                "val_macro_f1": val_metrics["macro_f1"],
            }
            history.append(row)
            if val_metrics["macro_f1"] > best_val_f1:
                best_val_f1 = val_metrics["macro_f1"]
                best_state = copy.deepcopy(model.state_dict())
            if epoch == 1 or epoch % max(1, min(5, epochs // 6 or 1)) == 0 or epoch == epochs:
                print(
                    f"epoch {epoch:03d} train_loss={row['train_loss']:.4f} "
                    f"val_loss={row['val_loss']:.4f} val_acc={row['val_accuracy']:.4f} "
                    f"val_macro_f1={row['val_macro_f1']:.4f}"
                )

    if best_state is not None:
        model.load_state_dict(best_state)
    model.eval()

    print("[eval] collecting val/test logits ...")
    _, val_logits, y_val = evaluate_model_loss(model, val_loader, device, criterion, use_amp)
    test_loss, test_logits, y_test = evaluate_model_loss(model, test_loader, device, criterion, use_amp)
    test_paths = [row["path"] for row in test_rows]

    temperature = fit_temperature(val_logits, y_val)
    val_probs = softmax_np(val_logits, temperature)
    test_probs_uncal = softmax_np(test_logits, 1.0)
    test_probs = softmax_np(test_logits, temperature)
    threshold = choose_threshold(val_probs, y_val, min_selective_acc)

    metrics_val_uncal = per_class_metrics(y_val, softmax_np(val_logits, 1.0), classes)
    metrics_val = per_class_metrics(y_val, val_probs, classes)
    metrics_test = per_class_metrics(y_test, test_probs, classes)
    metrics_test_uncal = per_class_metrics(y_test, test_probs_uncal, classes)

    report = {
        "arch": arch,
        "mode": mode,
        "classes": classes,
        "image_size": image_size,
        "seed": seed,
        "split": args.split,
        "n_train": len(train_rows),
        "n_val": len(val_rows),
        "n_test": len(test_rows),
        "val_split": val_kind,
        "epochs": epochs,
        "batch_size": batch_size,
        "lr": lr,
        "backbone_lr": backbone_lr if mode == "finetune" else None,
        "class_weights": {c: float(w) for c, w in zip(classes, weights.tolist())},
        "temperature": temperature,
        "threshold": threshold,
        "val": {
            "loss": float(evaluate_model_loss(model, val_loader, device, criterion, use_amp)[0]),
            "metrics_before_calibration": metrics_val_uncal,
            "metrics": metrics_val,
            "ece_before": ece_score(softmax_np(val_logits, 1.0), y_val),
            "ece_after": ece_score(val_probs, y_val),
            "selective": selective_report(val_probs, y_val, threshold),
        },
        "test": {
            "loss": float(test_loss),
            "metrics_before_calibration": metrics_test_uncal,
            "metrics": metrics_test,
            "ece_before": ece_score(test_probs_uncal, y_test),
            "ece_after": ece_score(test_probs, y_test),
            "selective": selective_report(test_probs, y_test, threshold),
        },
        "elapsed_seconds": time.time() - started,
        "trained_at": datetime.now(timezone.utc).isoformat(),
    }
    write_json(run_dir / "metrics.json", report)
    write_json(run_dir / "history.json", history)
    np.savez_compressed(
        run_dir / "test_predictions.npz",
        logits=test_logits,
        probs_calibrated=test_probs,
        y_true=y_test,
        paths=np.asarray(test_paths),
    )

    checkpoint = {
        "arch": arch,
        "classes": classes,
        "image_size": image_size,
        "mode": mode,
        "state_dict": model.state_dict(),
        "temperature": temperature,
        "threshold": threshold,
        "mean": list(mean),
        "std": list(std),
        "metrics": {"val": metrics_val, "test": metrics_test},
        "trained_at": report["trained_at"],
        "run_name": run_name,
    }
    torch.save(checkpoint, run_dir / "best.pt")

    print(f"\nsaved run: {run_dir}")
    print(f"  temperature={temperature:.4f} threshold={threshold:.3f}")
    print(f"  TEST acc={metrics_test['accuracy']:.4f} macroF1={metrics_test['macro_f1']:.4f} "
          f"balancedAcc={metrics_test['balanced_accuracy']:.4f}")
    print(f"  TEST ECE before={report['test']['ece_before']:.4f} "
          f"after={report['test']['ece_after']:.4f}")
    print(f"  TEST selective: {report['test']['selective']}")
    print(f"  per-class recall/f1:")
    for c in classes:
        m = metrics_test["per_class"].get(c, {})
        print(
            f"    {c:18s} precision={m.get('precision', 0):.3f} "
            f"recall={m.get('recall', 0):.3f} f1={m.get('f1-score', 0):.3f} "
            f"support={int(m.get('support', 0))}"
        )


if __name__ == "__main__":
    main()
