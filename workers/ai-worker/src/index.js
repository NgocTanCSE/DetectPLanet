/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Cloudflare Worker (replaces FastAPI AI service)
 *
 * Provides three endpoints:
 *   POST /predict — Diagnose plant leaf disease from image (vision model)
 *   POST /chat    — AI chat for disease Q&A / agronomic advice (text model)
 *   GET  /health  — Health check for Docker compose dependency checks
 *
 * Security:
 *  - Fail-closed: nếu AI_SHARED_SECRET chưa đặt, /predict và /chat bị 401.
 *    Chỉ dev mới mở được bằng cách đặt rõ ràng ALLOW_INSECURE_AUTH="true".
 *  - imageUri bị tắt mặc định; chỉ nhận host trong IMAGE_URI_ALLOWLIST
 *    (https, không redirect, content-type image/*, tối đa 10MB).
 *  - Client không được gửi role "system"; server luôn prepend system prompt.
 *  - Giới hạn số message, độ dài content, kích thước ảnh và số vùng/topk.
 *
 * @see https://developers.cloudflare.com/workers-ai/
 */

import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_BASE64_CHARS,
  MAX_JSON_RESPONSE_CHARS,
  DEFAULT_VISION_MODEL,
  DEFAULT_CHAT_MODEL,
  truncateText,
  clampNumber,
  isAuthorized,
  parseLLMJson,
  normalizePrediction,
  buildChatMessages,
  fetchImageAsDataUrl,
} from './helpers.js';

const PREDICT_PROMPT = `Bạn là chuyên gia bệnh học thực vật. Phân tích hình ảnh lá cây bên dưới.

Trước tiên nhận diện loài cây (crop), sau đó chẩn đoán bệnh và đưa ra lời khuyên điều trị.

Trả về KẾT QUẢ TRONG ĐỊNH DẠNG JSON SAU ĐÂY, không được thêm bất kỳ giải thích nào khác:

{
  "crop": "tên khoa học của cây (ví dụ: rice, tomato, corn, bean, cassava, cotton, soybean...)",
  "crop_label": "tên cây bằng tiếng Việt (ví dụ: Lúa nước, Cà chua, Đậu đũa...)",
  "disease": "tên bệnh bằng tiếng Anh (ví dụ: Brown Spot, Leaf Blast, Early Blight, Leaf Rust...) — nếu lá khỏe thì để 'None'",
  "disease_label": "tên bệnh bằng tiếng Việt (ví dụ: Bệnh Đốm Nâu, Bệnh Vàng Lá, Bệnh Rùa...) — nếu lá khỏe thì để 'Không có bệnh'",
  "pathogen": "gây ra bởi (ví dụ: Bipolaris oryzae, Fusarium, Magnaporthe oryzae, Colletotrichum — để trống nếu không xác định được)",
  "severity": "healthy | warning | danger",
  "confidence": số thực từ 0 đến 100 (độ tin cậy dự đoán),
  "recommendation": "lời khuyên chăm sóc bằng tiếng Việt (phun thuốc, bón phân, tưới nước, cắt lá bệnh, đất, ánh sáng...)",
  "regions": [
    {"top": "32%", "left": "38%", "confidence": số từ 0 đến 100, "severity": "healthy | warning | danger"}
  ],
  "topk": [
    {"label": "tên bệnh", "display_label": "tên hiển thị", "score": số từ 0 đến 100},
    {"label": "tên bệnh 2", "display_label": "tên hiển thị 2", "score": số từ 0 đến 100}
  ]
}

Về "regions": xác định vị trí ƯỚC TÍNH các vùng bất thường trên lá (đốm bệnh, vàng lá, cháy lá...) và biểu diễn bằng toạ độ phần trăm relative đến ảnh. Nếu lá khỏe hoặc không thấy vùng bất thường rõ ràng thì "regions": [] (mảng rỗng — KHÔNG ĐƯỢC bịa vị trí).

Hỗ trợ nhận diện mọi loài cây: lúa, cà chua, đậu, khoai tây, bắp, ngô, cây công nghiệp, chè, cà phê, chuối, xoài, dưa chuột, dâu, dưa hấu, và các cây trồng khác.

Nếu lá khỏe mạnh (healthy): confidence = 100, severity = "healthy", disease = "None", regions = [], recommendation = "Cây khỏe, không cần điều trị."`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/+|\/+$/g, '');

    // CORS headers (worker is called server-side from PHP)
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
      'Content-Type': 'application/json; charset=utf-8',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const visionModel = env.VISION_MODEL || DEFAULT_VISION_MODEL;
    const chatModel = env.CHAT_MODEL || DEFAULT_CHAT_MODEL;

    // ── Health check (open — used by Docker healthchecks / uptime probes) ──
    if (path === 'health' || path === 'api/health') {
      return Response.json({ status: 'ok', timestamp: new Date().toISOString() }, { headers: corsHeaders });
    }

    // ── POST /predict — plant disease diagnosis from leaf image ───────
    if (path === 'predict' || path === 'api/predict') {
      if (!isAuthorized(request, env)) {
        return Response.json(
          { error: 'Unauthorized', message: 'Missing or invalid Authorization bearer token.' },
          { status: 401, headers: corsHeaders }
        );
      }

      const parsedBody = await request.json().catch(() => null);
      const body = parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)
        ? parsedBody
        : {};

      // Accept either base64 image data or allowlisted image URL
      let imageData = body.image || body.base64 || '';
      const imageUri = body.imageUri || '';
      if (typeof imageData !== 'string' || typeof imageUri !== 'string') {
        return Response.json({ error: 'Invalid image payload' }, { status: 400, headers: corsHeaders });
      }

      // Workers AI vision model expects a data URL (data:image/jpeg;base64,...).
      if (imageData && !imageData.startsWith('data:image/')) {
        imageData = `data:image/jpeg;base64,${imageData}`;
      }
      if (imageData.length > MAX_IMAGE_BASE64_CHARS) {
        return Response.json({ error: 'Image too large', maxBytes: MAX_IMAGE_BYTES }, { status: 413, headers: corsHeaders });
      }

      if (!imageData && imageUri) {
        try {
          imageData = await fetchImageAsDataUrl(imageUri, env);
        } catch (e) {
          return Response.json(
            { error: 'Could not load image', message: truncateText(e.message, 160) },
            { status: 400, headers: corsHeaders }
          );
        }
      }

      if (!imageData) {
        return Response.json(
          { error: 'No image provided', message: 'Please provide base64 image data or imageUri.' },
          { status: 400, headers: corsHeaders }
        );
      }

      // Prompt override (chỉ PHP có secret gửi, vd kèm cropHint) — luôn cap độ dài
      // và clamp max_tokens/temperature để giới hạn chi phí.
      const prompt = typeof body.prompt === 'string' && body.prompt.trim()
        ? body.prompt.trim().slice(0, 8000)
        : PREDICT_PROMPT;
      const predictMaxTokens = Math.round(clampNumber(body.max_tokens, 2048, 256, 2048));
      const predictTemperature = clampNumber(body.temperature, 0.3, 0, 1);

      // Call Workers AI vision model
      let aiResponse;
      try {
        aiResponse = await env.AI.run(visionModel, {
          prompt,
          image: imageData,
          max_tokens: predictMaxTokens,
          temperature: predictTemperature,
        });
      } catch (e) {
        console.error('[predict] AI inference failed:', e && e.message);
        return Response.json({ error: 'AI inference failed' }, { status: 502, headers: corsHeaders });
      }

      const llmOutput = aiResponse?.response || '';

      // Vision model may return a parsed object or a text string — handle both.
      let result;
      if (typeof llmOutput === 'object' && llmOutput !== null && !Array.isArray(llmOutput)
          && (llmOutput.crop !== undefined || llmOutput.disease !== undefined)) {
        result = llmOutput;
      } else {
        result = parseLLMJson(llmOutput);
      }

      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        const rawSnippet = typeof llmOutput === 'string'
          ? llmOutput.slice(0, MAX_JSON_RESPONSE_CHARS)
          : JSON.stringify(llmOutput).slice(0, MAX_JSON_RESPONSE_CHARS);
        return Response.json(
          { error: 'Could not parse AI response', raw_output: rawSnippet },
          { status: 503, headers: corsHeaders }
        );
      }

      return Response.json(normalizePrediction(result), { headers: corsHeaders });
    }

    // ── POST /chat — AI chat for disease Q&A ──────────────────────────
    if (path === 'chat' || path === 'api/chat') {
      if (!isAuthorized(request, env)) {
        return Response.json(
          { error: 'Unauthorized', message: 'Missing or invalid Authorization bearer token.' },
          { status: 401, headers: corsHeaders }
        );
      }

      const parsedBody = await request.json().catch(() => null);
      const body = parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)
        ? parsedBody
        : {};
      const rawMessages = body.messages;
      if (!Array.isArray(rawMessages) || !rawMessages.length) {
        return Response.json(
          { error: 'No messages provided. Expected: { messages: [{role, content}] }' },
          { status: 400, headers: corsHeaders }
        );
      }

      // Server LUÔN tự prepend system prompt; bỏ mọi role system từ client.
      const messages = buildChatMessages(rawMessages);
      if (!messages.length) {
        return Response.json(
          { error: 'No valid user/assistant messages provided.' },
          { status: 400, headers: corsHeaders }
        );
      }

      const chatMaxTokens = Math.round(clampNumber(body.max_tokens, 1024, 128, 1024));
      const chatTemperature = clampNumber(body.temperature, 0.7, 0, 1);
      const chatTopP = clampNumber(body.top_p, 0.9, 0, 1);

      let aiResponse;
      try {
        aiResponse = await env.AI.run(chatModel, {
          messages,
          max_tokens: chatMaxTokens,
          temperature: chatTemperature,
          top_p: chatTopP,
        });
      } catch (e) {
        console.error('[chat] AI inference failed:', e && e.message);
        return Response.json({ error: 'AI chat inference failed' }, { status: 502, headers: corsHeaders });
      }

      const responseRaw = aiResponse?.response || '';
      const response = typeof responseRaw === 'string' ? responseRaw : JSON.stringify(responseRaw);

      return Response.json({
        role: 'assistant',
        content: response,
        timestamp: new Date().toISOString(),
      }, { headers: corsHeaders });
    }

    // ── 404 ───────────────────────────────────────────────────────────
    return Response.json({ error: 'Not found' }, { headers: corsHeaders });
  },
};
