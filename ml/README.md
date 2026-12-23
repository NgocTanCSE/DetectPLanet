# DetectPLanet ML — Phase 1 (rice) training pipeline

Thư mục này là phần chuẩn bị để **train lại model mạnh hơn** cho `DetectPLanet`,
chạy trên **Google Colab** (GPU T4 miễn phí) hoặc local. Chưa sửa `api/` /
`frontend/` — chỉ tạo pipeline dữ liệu, train, đánh giá, export ONNX và baseline
Cloudflare để so sánh.

## Không cần tài khoản Kaggle / Hugging Face

- Colab chỉ cần **tài khoản Google** (miễn phí, không cần thẻ thanh toán).
- Các dataset HF dùng trong script đều **public, không gated** → không cần đăng
  nhập HF, không cần token.
- Bộ 5.932 ảnh gốc và 74 ảnh test Việt Nam đã có sẵn trong repo:
  `DetectPLanet/ml/data/raw/` (`benh_lua.zip`, `dsvn_dl.zip`, đã gitignore).
  Chỉ cần upload 2 zip lên Google Drive một lần, không cần Kaggle.
- Pretrained model DINOv2/ConvNeXt được `timm` tải tự động từ HF public, không
  cần token.

## Quickstart Colab bằng Google Drive (không cần GitHub/Kaggle/HF account)

1. Trên máy local, tạo zip code (không gồm dữ liệu nặng):

```bash
cd /home/ngoctan/Downloads/DetectPLanet
zip -qr detectplanet_ml_code.zip ml -x 'ml/data/raw/*' 'ml/outputs/*'
```

2. Upload 3 file lên Google Drive `MyDrive/`:

```text
MyDrive/detectplanet_ml_code.zip
MyDrive/benh_lua.zip        # copy sẵn ở DetectPLanet/ml/data/raw/
MyDrive/dsvn_dl.zip         # copy sẵn ở DetectPLanet/ml/data/raw/
```

3. Mở `ml/notebooks/colab_train.ipynb` trên Colab, chọn T4 GPU, rồi chạy
   lần lượt các cell: GPU check → mount Drive → cell lấy repo (tự giải nén
   `detectplanet_ml_code.zip` vào `/content/DetectPLanet`) → set `DATA_ROOT`
   → giải nén 2 zip dữ liệu + `download_hf.py --datasets paddy_doctor` →
   build manifest/splits → train → evaluate → export ONNX → zip kết quả về Drive.

## Dataset chọn trên HF

| Nguồn | Repo HF | Nội dung / lớp map | License | Vai trò |
|---|---|---|---|---|
| `paddy_doctor` | `anthony2261/paddy-disease-classification` | 10.407 ảnh; map `bacterial_leaf_blight → bacterial_blight`, `blast`, `brown_spot`, `tungro`, `normal → healthy`; 5 lớp khác bị bỏ qua | Card HF chưa ghi license; kiểm tra điều kiện Paddy Doctor trước khi công bố | **Chính để có lớp healthy + ruộng thật** |
| `vn_rice_extra` | `minhhungg/rice-disease-dataset` | Ảnh lúa Việt Nam; chỉ tải split `diseases` + `healthy`; map `Bacterial Leaf Blight`, `Blast`, `Brown Spot`, `Healthy` → 4 lớp mục tiêu | Apache-2.0 | Tuỳ chọn, tăng đa dạng Việt Nam (~1,4 GB) |
| `rice_leaf_hf` | `Project-AgML/rice_leaf_disease_classification_india` | Đúng 5.932 ảnh, 4 lớp `Bacterialblight`, `Blast`, `Brownspot`, `Tungro` | cc-by-4.0 | Phương án dự phòng nếu không upload được `benh_lua.zip`; **mất tên nhóm chụp gốc** nên grouped split kém chính xác hơn |
| `vn_external` (local) | không cần HF | `dsvn_dl.zip` → 53 ảnh bệnh + 21 ảnh khỏe Việt Nam | — | **Test khóa cứng**, không train |

> Không trộn nhiều bản copy của cùng một bộ ảnh. `build_manifest.py` lọc trùng
> `sha256` toàn cục, nhưng vẫn nên chỉ dùng 1 nguồn chính cho bộ 5.932 ảnh.
> `minhhungg` là ảnh Việt Nam khác nguồn với 74 ảnh external; vẫn phải kiểm tra
> trùng/ gần trùng (manifest đã lưu `phash`) trước khi tin kết quả external.

## Chuẩn bị dữ liệu

### Cách khuyến nghị (giữ group chụp gốc + có healthy)

1. Upload 2 file này từ máy lên Google Drive (MyDrive) — bản copy đã nằm ở
   `DetectPLanet/ml/data/raw/` (gitignored):
   - `DetectPLanet/ml/data/raw/benh_lua.zip`
   - `DetectPLanet/ml/data/raw/dsvn_dl.zip`
2. Trên Colab, notebook sẽ giải nén đúng layout:

```text
$DATA_ROOT/
  rice_leaf/      # từ benh_lua.zip -> "Rice Leaf Disease Images/*"
  vn_external/    # từ dsvn_dl.zip -> "test_VN/*"
  paddy_doctor/   # tải bằng download_hf.py
  vn_rice_extra/  # (tuỳ chọn) tải bằng download_hf.py
```

### Tải HF trong Colab (không cần đăng nhập)

```bash
# cài thư viện (notebook đã tự cài)
pip install -r ml/requirements.txt

export DATA_ROOT=/content/drive/MyDrive/detectplanet_data

# Bắt buộc để có healthy: tải Paddy Doctor (public, no login/token)
python ml/scripts/download_hf.py --config ml/configs/rice.yaml --datasets paddy_doctor

# Tuỳ chọn: thêm ảnh lúa Việt Nam (~1,4 GB)
python ml/scripts/download_hf.py --config ml/configs/rice.yaml --datasets vn_rice_extra

# Thử nhanh 50 ảnh/lớp nếu muốn test pipeline:
python ml/scripts/download_hf.py --config ml/configs/rice.yaml \
  --datasets paddy_doctor --max-per-class 50
```

Script tự map về folder chuẩn `bacterial_blight / blast / brown_spot / tungro /
healthy` và in ra `counts` từng lớp + nhãn nào bị bỏ qua. Nếu chạy lại, ảnh đã
tải sẽ được giữ (resume), trừ khi thêm `--overwrite`.

**Nếu không upload được `benh_lua.zip`** → dùng all-HF cho bộ 5.932 ảnh:

```bash
python ml/scripts/download_hf.py --config ml/configs/rice.yaml --datasets rice_leaf_hf
```

rồi trong `ml/configs/rice.yaml` đặt `rice_leaf.enabled: false` và
`rice_leaf_hf.enabled: true`. Cảnh báo: parquet HF không lưu tên file như
`BLAST1_001.jpg`, nên `group_from: none` (mỗi ảnh một nhóm) sẽ làm grouped
split lạc quan hơn thực tế; chỉ dùng khi không còn cách khác.

## Cấu trúc code

```text
ml/
  configs/rice.yaml          # nguồn dữ liệu, class map, model, hyperparam
  data/
    manifests/               # sinh bởi build_manifest.py / download_hf.py (gitignore)
    splits/                  # sinh bởi make_splits.py (gitignore)
  scripts/
    common.py                # config, metrics, calibration, ECE, threshold
    dataset.py               # Dataset + transforms
    modeling.py              # timm model / load checkpoint
    download_hf.py           # tải public HF datasets -> DATA_ROOT (no login)
    build_manifest.py        # gom dataset -> manifest CSV, dedupe sha256/phash
    make_splits.py           # grouped / random / external splits
    train.py                 # linear_probe hoặc finetune
    evaluate.py              # đánh giá checkpoint trên grouped/external
    export_onnx.py           # xuất ONNX + parity test với onnxruntime
    eval_cloudflare.py       # baseline Cloudflare Workers AI (cần token, optional)
  notebooks/
    colab_train.ipynb        # notebook chạy trên Colab
  outputs/                   # runs/checkpoints/metrics (gitignore)
```

## Quy trình Colab chi tiết

Mở `ml/notebooks/colab_train.ipynb` trên Colab. Chọn
**Runtime → Change runtime type → T4 GPU**. Chạy cell theo thứ tự:

1. **Kiểm tra GPU:** `nvidia-smi`, `torch.cuda.is_available()` → cần `True`.
2. **Mount Drive:** `drive.mount('/content/drive')`.
3. **Lấy repo + cài thư viện:**
   - Clone GitHub: `!git clone https://github.com/<user>/DetectPLanet.git /content/DetectPLanet`
     (hoặc upload zip repo lên Drive rồi giải nén).
   - `pip install -r ml/requirements.txt`.
4. **Set DATA_ROOT:** `%env DATA_ROOT=/content/drive/MyDrive/detectplanet_data`.
5. **Copy dữ liệu + tải HF:** cell đã có sẵn lệnh giải nén `benh_lua.zip`,
   `dsvn_dl.zip` và `download_hf.py --datasets paddy_doctor`.
6. **Tạo manifest + split:**

```bash
python ml/scripts/build_manifest.py \
  --config ml/configs/rice.yaml \
  --out ml/data/manifests/rice.csv

python ml/scripts/make_splits.py \
  --config ml/configs/rice.yaml \
  --manifest ml/data/manifests/rice.csv \
  --out-dir ml/data/splits
```

Cần thấy:
- `by_label` có đủ 5 lớp, `healthy` > 0.
- `external rows` = 74.
- `grouped train classes` và `grouped test classes` đều có đủ 5 lớp.
- Nếu báo thiếu `healthy`: chưa tải `paddy_doctor` hoặc `vn_rice_extra`.
- Nếu báo không chia được grouped: thiếu nhóm chụp cho một lớp → thêm dữ liệu,
  không được đưa `vn_external` vào train.

7. **Train baseline DINOv2 ViT-S/14 linear probe:**

```bash
python ml/scripts/train.py \
  --config ml/configs/rice.yaml \
  --manifest ml/data/manifests/rice.csv \
  --split-dir ml/data/splits \
  --arch vit_small_patch14_dinov2.lvd142m \
  --mode linear_probe \
  --epochs 30 \
  --run-name dinov2_vits14_linear
```

8. **(Tuỳ chọn) ConvNeXt-Tiny finetune:**

```bash
python ml/scripts/train.py \
  --config ml/configs/rice.yaml \
  --manifest ml/data/manifests/rice.csv \
  --split-dir ml/data/splits \
  --arch convnext_tiny.fb_in22k_ft_in1k \
  --mode finetune \
  --epochs 15 --batch-size 32 --lr 0.001 --backbone-lr 0.00002 \
  --run-name convnext_tiny_ft
```

9. **Đánh giá grouped test + external VN:**

```bash
RUN=dinov2_vits14_linear

python ml/scripts/evaluate.py \
  --checkpoint ml/outputs/runs/$RUN/best.pt \
  --manifest ml/data/manifests/rice.csv \
  --split-json ml/data/splits/grouped.json \
  --out ml/outputs/runs/$RUN/eval_grouped.json \
  --predictions-csv ml/outputs/runs/$RUN/eval_grouped.csv

python ml/scripts/evaluate.py \
  --checkpoint ml/outputs/runs/$RUN/best.pt \
  --manifest ml/data/manifests/rice.csv \
  --split-json ml/data/splits/external.json \
  --out ml/outputs/runs/$RUN/eval_external.json \
  --predictions-csv ml/outputs/runs/$RUN/eval_external.csv
```

10. **Xuất ONNX + lưu về Drive:**

```bash
python ml/scripts/export_onnx.py \
  --checkpoint ml/outputs/runs/$RUN/best.pt \
  --out-dir ml/outputs/export/$RUN

zip -qr /content/drive/MyDrive/detectplanet_ml_$RUN.zip \
  ml/outputs ml/data/splits ml/data/manifests
```

## Model đã train (ConvNeXt-Tiny)

> **Lưu ý:** file `model.onnx` **không được lưu trong git** (tránh commit binary lớn / giới
> hạn GitHub). Bản backup của `model.onnx` (INT8 ~28 MB), `model_fp32.onnx` (~107 MB) và
> `best.pt` (~107 MB) nằm ở GitHub Release
> [`ml-convnext-tiny-v1`](https://github.com/NgocTanCSE/DetectPlanet/releases/tag/ml-convnext-tiny-v1).
> Tải về đúng đường dẫn:
>
> ```bash
> mkdir -p ml/outputs/export/convnext_tiny_ft ml/outputs/runs/convnext_tiny_ft
> BASE=https://github.com/NgocTanCSE/DetectPlanet/releases/download/ml-convnext-tiny-v1
> curl -L -o ml/outputs/export/convnext_tiny_ft/model.onnx      "$BASE/model.onnx"
> curl -L -o ml/outputs/export/convnext_tiny_ft/model_fp32.onnx "$BASE/model_fp32.onnx"
> curl -L -o ml/outputs/runs/convnext_tiny_ft/best.pt           "$BASE/best.pt"
> ```
>
> Hoặc export lại từ `best.pt` bằng `ml/scripts/export_onnx.py`. Repo chỉ lưu metadata,
> báo cáo và kết quả đánh giá. Dữ liệu train (`ml/data/raw/*.zip`) cũng nằm trong Release
> trên (asset `benh_lua.zip`, `dsvn_dl.zip`).

Các artifact có trong repo:

- `ml/outputs/export/convnext_tiny_ft/model_meta.json`, `onnx_parity.json`,
  `quantization_report.json`.
- `ml/outputs/runs/convnext_tiny_ft/` — `metrics.json`, `history.json`,
  `eval_grouped.json`, `eval_external.json`, `eval_grouped.csv`,
  `eval_external.csv`, `test_predictions.npz`.
- File model local (không commit): `ml/outputs/export/convnext_tiny_ft/model.onnx`
  (INT8, ~28 MB; nếu export FP32 thì 111 MB) và `model_fp32.onnx`/`best.pt`
  (~107 MB mỗi file) chỉ giữ local.

Lưu ý: model chưa được nối vào luồng `/analyze`; app hiện vẫn dùng Cloudflare
Workers AI cho tất cả loại cây.

## Đọc kết quả

- `ml/outputs/runs/<run>/metrics.json`: accuracy, balanced accuracy, macro-F1,
  per-class precision/recall/F1, confusion matrix, ECE trước/sau temperature
  scaling, ngưỡng abstain, coverage/selective accuracy.
- `test_predictions.npz`: logits, xác suất đã calibrate, nhãn đúng, đường dẫn ảnh.
- `best.pt`: checkpoint PyTorch (arch, classes, temperature, threshold).
- `export/.../model.onnx` + `model_meta.json`: sẵn sàng cho `onnxruntime` / service local.
- `eval_external.json`: kết quả trên 53 ảnh bệnh + 21 ảnh khỏe Việt Nam.

Gửi lại các file nhỏ sau để mình phân tích: `metrics.json`, `eval_grouped.json`,
`eval_external.json`, `model_meta.json`, `onnx_parity.json`, `eval_external.csv`.
Không cần gửi checkpoint/ảnh.

## Gate trước khi tích hợp vào app

- Macro-F1 grouped test > baseline Cloudflare trên cùng tập.
- External VN cải thiện rõ rệt; `healthy` recall ≥ 0.90, không lặp lại 21/21 lá
  khỏe bị gán bệnh.
- ECE sau calibration ≤ 0.10 trên validation; báo cả ECE external.
- Có ngưỡng abstain: max prob < threshold → `uncertain` / fallback Cloudflare.
- ONNX parity: top-1 agreement 1.0, max abs prob diff < 1e-4 (hoặc ghi rõ nếu lệch).

Chưa tích hợp local model vào app. Khi đạt gate mới làm tiếp: `model_service/`
(FastAPI + ONNX Runtime) và sửa `ScanController.php` gọi local model trước,
fallback Cloudflare khi `uncertain`/crop chưa hỗ trợ/lỗi service; đồng thời
bỏ/đổi `loss 15–30%` và sửa `normalizeConfidence()`.

## Baseline Cloudflare (tuỳ chọn)

```bash
export CLOUDFLARE_ACCOUNT_ID=...
export CLOUDFLARE_API_TOKEN=...
python ml/scripts/eval_cloudflare.py \
  --config ml/configs/rice.yaml \
  --manifest ml/data/manifests/rice.csv \
  --split-json ml/data/splits/external.json \
  --out ml/outputs/metrics/cloudflare_external.json \
  --predictions-csv ml/outputs/metrics/cloudflare_external.csv
```

Script gửi ảnh lên Cloudflare và tốn quota; thử `--max-images 10` trước.

## Lỗi thường gặp

| Lỗi | Cách xử lý |
|---|---|
| `DATA_ROOT is not set` | Chạy `%env DATA_ROOT=/content/drive/MyDrive/detectplanet_data` |
| `missing directory .../rice_leaf` | Chưa giải nén `benh_lua.zip` đúng layout hoặc dùng `rice_leaf_hf` |
| `No module named datasets` | Chạy lại `pip install -r ml/requirements.txt`, restart runtime |
| Hugging Face lỗi mạng/401 | Các dataset này public; kiểm tra internet Colab, không dán token |
| Hết dung lượng Drive khi tải `vn_rice_extra` | Bỏ `vn_rice_extra`, chỉ dùng `paddy_doctor` (nhẹ hơn) |
| `cannot place every class on both sides` | Thiếu nhóm chụp/lớp; thêm Paddy Doctor hoặc kiểm tra `class_map` |
| `image not found` khi evaluate | Manifest tạo ở máy/đường dẫn khác → tạo lại manifest trên Colab |
| CUDA OOM | `--batch-size 16`; giữ `--image-size 224`; Colab T4 |
| ONNX export lỗi | Dùng ConvNeXt/MobileNet hoặc bỏ qua export lúc này |
