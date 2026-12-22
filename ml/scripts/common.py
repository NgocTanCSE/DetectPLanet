"""Shared helpers for the DetectPLanet ML pipeline.

Keep this module dependency-light: standard library + numpy/sklearn/scipy are
imported lazily where needed. Training/eval scripts run on Google Colab.
"""
from __future__ import annotations

import csv
import json
import math
import os
import random
from pathlib import Path
from typing import Any

import numpy as np
import yaml


# ---------------------------------------------------------------------------
# Config / IO
# ---------------------------------------------------------------------------

def _expand_env(value: Any) -> Any:
    if isinstance(value, str):
        return os.path.expanduser(os.path.expandvars(value))
    if isinstance(value, list):
        return [_expand_env(v) for v in value]
    if isinstance(value, dict):
        return {k: _expand_env(v) for k, v in value.items()}
    return value


def load_config(path: str | os.PathLike) -> dict[str, Any]:
    with open(path, encoding="utf-8") as f:
        cfg = yaml.safe_load(f)
    if not isinstance(cfg, dict):
        raise SystemExit(f"invalid config (expected mapping): {path}")
    return _expand_env(cfg)


def read_manifest(path: str | os.PathLike) -> list[dict[str, str]]:
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def write_json(path: str | os.PathLike, payload: Any) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


def load_json(path: str | os.PathLike) -> Any:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def parse_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "y"}


def seed_everything(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    os.environ.setdefault("PYTHONHASHSEED", str(seed))
    try:
        import torch

        torch.manual_seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Metrics / calibration
# ---------------------------------------------------------------------------

def softmax_np(logits: np.ndarray, temperature: float = 1.0) -> np.ndarray:
    z = np.asarray(logits, dtype=np.float64) / max(float(temperature), 1e-6)
    z = z - z.max(axis=1, keepdims=True)
    exp = np.exp(z)
    return exp / exp.sum(axis=1, keepdims=True)


def per_class_metrics(
    y_true: np.ndarray, probs: np.ndarray, class_names: list[str]
) -> dict[str, Any]:
    from sklearn.metrics import classification_report, confusion_matrix

    y_true = np.asarray(y_true, dtype=np.int64)
    probs = np.asarray(probs, dtype=np.float64)
    y_pred = probs.argmax(axis=1)
    labels = list(range(len(class_names)))
    report = classification_report(
        y_true,
        y_pred,
        labels=labels,
        target_names=class_names,
        output_dict=True,
        zero_division=0,
    )
    return {
        "n": int(len(y_true)),
        "accuracy": float((y_pred == y_true).mean()) if len(y_true) else 0.0,
        "balanced_accuracy": float(report["macro avg"]["recall"]),
        "macro_f1": float(report["macro avg"]["f1-score"]),
        "confusion_matrix": confusion_matrix(y_true, y_pred, labels=labels).tolist(),
        "per_class": report,
    }


def ece_score(probs: np.ndarray, y_true: np.ndarray, bins: int = 15) -> float:
    probs = np.asarray(probs, dtype=np.float64)
    y_true = np.asarray(y_true, dtype=np.int64)
    if len(y_true) == 0:
        return 0.0
    conf = probs.max(axis=1)
    pred = probs.argmax(axis=1)
    correct = (pred == y_true).astype(np.float64)
    ece = 0.0
    for m in range(bins):
        lo, hi = m / bins, (m + 1) / bins
        mask = (conf > lo) & (conf <= hi)
        if mask.sum() == 0:
            continue
        ece += float(mask.mean()) * abs(float(correct[mask].mean()) - float(conf[mask].mean()))
    return float(ece)


def fit_temperature(logits: np.ndarray, y_true: np.ndarray) -> float:
    """Temperature scaling on validation logits (minimise NLL)."""
    from scipy.optimize import minimize_scalar

    logits = np.asarray(logits, dtype=np.float64)
    y_true = np.asarray(y_true, dtype=np.int64)
    if len(y_true) == 0:
        return 1.0

    def objective(log_t: float) -> float:
        probs = softmax_np(logits, math.exp(log_t))
        p = probs[np.arange(len(y_true)), y_true]
        return float(-np.mean(np.log(np.clip(p, 1e-12, 1.0))))

    result = minimize_scalar(objective, bounds=(-3.0, 3.0), method="bounded")
    if not result.success:
        return 1.0
    return float(math.exp(float(result.x)))


def choose_threshold(
    probs: np.ndarray,
    y_true: np.ndarray,
    min_selective_accuracy: float = 0.90,
) -> float:
    """Pick the highest-coverage threshold whose accepted predictions hit target accuracy."""
    probs = np.asarray(probs, dtype=np.float64)
    y_true = np.asarray(y_true, dtype=np.int64)
    if len(y_true) == 0:
        return 0.99
    conf = probs.max(axis=1)
    pred = probs.argmax(axis=1)
    best: tuple[float, float] | None = None
    for threshold in np.linspace(0.5, 0.995, 100):
        selected = conf >= threshold
        if selected.sum() == 0:
            continue
        selective_acc = float((pred[selected] == y_true[selected]).mean())
        coverage = float(selected.mean())
        if selective_acc >= min_selective_accuracy:
            if best is None or coverage > best[1]:
                best = (float(threshold), coverage)
    return best[0] if best is not None else 0.99


def selective_report(probs: np.ndarray, y_true: np.ndarray, threshold: float) -> dict[str, Any]:
    probs = np.asarray(probs, dtype=np.float64)
    y_true = np.asarray(y_true, dtype=np.int64)
    conf = probs.max(axis=1)
    pred = probs.argmax(axis=1)
    selected = conf >= threshold
    n = int(len(y_true))
    coverage = float(selected.mean()) if n else 0.0
    return {
        "threshold": float(threshold),
        "n": n,
        "n_selected": int(selected.sum()),
        "n_abstain": int((~selected).sum()),
        "coverage": coverage,
        "abstain_rate": 1.0 - coverage,
        "selective_accuracy": (
            float((pred[selected] == y_true[selected]).mean()) if selected.any() else None
        ),
    }


def mcnemar_test(y_true: np.ndarray, pred_a: np.ndarray, pred_b: np.ndarray) -> dict[str, Any]:
    from scipy.stats import binomtest

    y_true = np.asarray(y_true)
    ca = np.asarray(pred_a) == y_true
    cb = np.asarray(pred_b) == y_true
    n01 = int(np.sum(ca & ~cb))
    n10 = int(np.sum(~ca & cb))
    if n01 + n10 == 0:
        p_value = 1.0
    else:
        p_value = float(binomtest(min(n01, n10), n01 + n10, 0.5).pvalue)
    return {"a_correct_b_wrong": n01, "b_correct_a_wrong": n10, "p_exact": p_value}


def wilson_ci(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n <= 0:
        return (0.0, 1.0)
    p = k / n
    den = 1.0 + z * z / n
    centre = (p + z * z / (2.0 * n)) / den
    half = z * math.sqrt(p * (1.0 - p) / n + z * z / (4.0 * n * n)) / den
    return (max(0.0, centre - half), min(1.0, centre + half))
