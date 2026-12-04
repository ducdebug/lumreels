// Human-in-the-loop (HITL) cho job dựng video từ mẫu:
//  1) Điểm dừng trước khi gửi prompt (waiting_prompt): xem/sửa PROMPT.md, xuất bản prompt cho model ngoài
//     (ChatGPT / Gemini / Claude Web / Local LLM), bóc tách câu trả lời dán về (brief.json + audio.json + index.html).
//  2) Điểm dừng sau khi chụp preview 16 khung (waiting_review): xem preview.jpg + cảnh báo font/shader,
//     gõ lời góp ý để AI hệ thống (api / claude) sửa cảnh, hoặc xuất prompt sửa cho model ngoài.
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { config, costOf, resolveModel } from './config.mjs';
import { runClaude } from './claude.mjs';
import { lintScene, syncLib } from '../engine/lib.mjs';
import { validateAudioSpec } from '../engine/audio/mix.mjs';
import { dimsOf } from '../engine/ratio.mjs';

export function normalizeHitl(v) {
  if (!v || typeof v !== 'object') return { prompt: false, preview: false };
  return { prompt: !!v.prompt, preview: !!v.preview };
}

/** Gỡ cặp ```lang … ``` bọc ngoài nếu người dùng dán nguyên cả fence vào ô riêng. */
function stripOuterFence(s) {
  const t = String(s || '').trim();
  const m = /^```[\w-]*\s*\r?\n([\s\S]*?)(?:\r?\n```\s*)?$/.exec(t);
  return m ? m[1].trim() : t;
}

/** Rút mọi khối ```lang … ``` trong văn bản LLM trả về. */
function extractCodeBlocks(text) {
  const src = String(text || '');
  const out = [];
  const re = /```([\w-]*)\s*\r?\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    out.push({ lang: (m[1] || '').toLowerCase(), code: m[2].trim() });
  }
  return out;
}

function classifyJson(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const hasAudioKey = 'sfx' in obj || 'music' in obj || 'voice' in obj;
  const hasBriefKey = 'slots' in obj || 'templateId' in obj || 'calc' in obj || 'scenes' in obj;
  if (hasAudioKey && !hasBriefKey) return 'audio';
  if (hasBriefKey && !hasAudioKey) return 'brief';
  if (hasAudioKey) return 'audio';
  return 'brief';
}

/**
 * Bóc tách câu trả lời từ model ngoài (hoặc các ô html/audio/brief riêng).
 * Nhận chuỗi raw hoặc { raw?, html?, audio?, brief? }.
 * Trả { html: string|null, audio: object|null, brief: object|string|null, audioWarning?: string }.
 * Nếu người dùng nhập tay vào ô audio mà sai JSON/luật → ném Error rõ ràng; nếu khối audio tự rút từ raw bị sai nhẹ → trả audioWarning.
 */
export function parseExternalOutput(input) {
  const inp = typeof input === 'string' ? { raw: input } : (input || {});
  const raw = String(inp.raw || '').trim();
  let html = inp.html != null && String(inp.html).trim() ? stripOuterFence(inp.html) : null;
  let audio = null;
  let brief = null;
  let audioWarning = null;

  // 1) Ô riêng audio / brief (người dùng chủ động điền → kiểm chặt)
  if (inp.audio !== undefined && inp.audio !== null && String(inp.audio).trim() !== '') {
    let parsed;
    try {
      parsed = typeof inp.audio === 'object' ? inp.audio : JSON.parse(stripOuterFence(inp.audio));
    } catch (e) {
      throw new Error(`audio.json không phải JSON hợp lệ: ${e.message}`);
    }
    audio = validateAudioSpec(parsed);
  }
  if (inp.brief !== undefined && inp.brief !== null && String(inp.brief).trim() !== '') {
    if (typeof inp.brief === 'object') brief = inp.brief;
    else {
      const bTxt = stripOuterFence(inp.brief);
      try { brief = JSON.parse(bTxt); } catch { brief = bTxt; }
    }
  }

  // 2) Rút từ raw (câu trả lời nguyên văn của ChatGPT / Gemini / Claude Web…)
  if (raw) {
    const blocks = extractCodeBlocks(raw);
    if (!html) {
      const hb = blocks.find((b) => b.lang === 'html' || /^<!doctype\s+html|^<html\b/i.test(b.code));
      if (hb) html = hb.code;
      else {
        // Khối ```html cuối bị cắt mất dấu đóng ``` hoặc người dùng dán thẳng HTML trần
        const fenceIdx = raw.search(/```html\s*\r?\n/i);
        if (fenceIdx >= 0) {
          html = raw.slice(raw.indexOf('\n', fenceIdx) + 1).replace(/\r?\n```\s*$/, '').trim();
        } else {
          const docIdx = raw.search(/<!doctype\s+html|<html\b/i);
          if (docIdx >= 0) {
            const endIdx = raw.toLowerCase().lastIndexOf('</html>');
            html = (endIdx > docIdx ? raw.slice(docIdx, endIdx + 7) : raw.slice(docIdx)).trim();
          }
        }
      }
    }
    for (const b of blocks) {
      if (b.lang && b.lang !== 'json' && b.lang !== 'jsonc') continue;
      let obj;
      try { obj = JSON.parse(b.code); } catch { continue; }
      const kind = classifyJson(obj);
      if (kind === 'audio' && !audio) {
        try { audio = validateAudioSpec(obj); } catch (e) { audioWarning = e.message; }
      } else if (kind === 'brief' && !brief) {
        brief = obj;
      }
    }
  }

  return { html: html || null, audio, brief, ...(audioWarning ? { audioWarning } : {}) };
}

/**
 * Ghép bản prompt dành riêng cho Model Ngoài (chat web không có Bash/Write tool).
 * Vẫn dùng nguyên nội dung PROMPT.md (kể cả phần người dùng vừa sửa tay), nối thêm chỉ dẫn định dạng đầu ra ở cuối.
 */
export function buildExternalPrompt(job, promptText) {
  const refHint = job?.hasRef
    ? '\n- Nếu người dùng đính kèm ảnh `ref-sheet.jpg`: đó là lưới 4×4 khung của video mẫu gốc (đọc trái→phải, trên→dưới) để bám đúng bảng màu, bố cục và chất liệu.'
    : '';
  return `${String(promptText || '').trimEnd()}

---
# Chế độ Model Ngoài (ChatGPT / Gemini / Claude Web / Local LLM — ĐỌC KỸ, THAY CHO BƯỚC 4–7 Ở TRÊN)
Bạn đang chạy trong môi trường chat, KHÔNG có Bash/terminal và KHÔNG tự ghi file được. Người dùng sẽ dán câu trả lời của bạn về LumReels để engine tự kiểm tĩnh, chụp lưới 16 khung \`preview.jpg\` và kiểm font.${refHint}

Hãy tự rà kỹ code theo §12 "Tự kiểm" của guidance và toàn bộ luật AUTHORING (đặc biệt: mọi khung là hàm thuần của \`t\`, đúng kích thước khung, chỉ dùng 25 font trong AUTHORING §4, chỉ nạp \`./lib/...\`, tuyệt đối không gọi mạng \`http(s)://\`), rồi **trả lời ĐÚNG 3 khối code theo thứ tự sau** (không giải thích dài dòng):

1. Khối \`brief.json\`:
\`\`\`json
{ "templateId": "${job?.templateId || ''}", "durationS": ${job?.durationS || 8}, "slots": {}, "calc": {}, "notes": "" }
\`\`\`

2. Khối \`scene/audio.json\` (nhạc nền + 6–15 sfx khớp đúng mốc \`t\` trong \`render(t)\` + \`voice\` theo AUTHORING §9):
\`\`\`json
{ "music": { "style": "upbeat", "gain": -8 }, "sfx": [{ "t": 0.4, "name": "pop", "gain": -9 }], "voice": null }
\`\`\`

3. Khối \`scene/index.html\` (TOÀN BỘ file HTML tự chứa, từ \`<!doctype html>\` tới \`</html>\`, không viết tắt \`...\`):
\`\`\`html
<!doctype html>
...
</html>
\`\`\`
`;
}

export function formatIssueLines(fontIssues = [], previewErrors = []) {
  const lines = [];
  for (const e of previewErrors || []) if (e) lines.push(`- [LỖI PREVIEW] ${e}`);
  for (const f of fontIssues || []) {
    if (!f) continue;
    const at = f.t != null ? ` (t=${f.t}s)` : '';
    const txt = f.text ? ` "${String(f.text).slice(0, 50)}"` : '';
    const fn = f.font ? ` [font: ${f.font}${f.weight ? ' ' + f.weight : ''}]` : '';
    lines.push(`- [${f.kind || 'FONT'}]${at}${txt}${fn}: ${f.why || 'lỗi hiển thị chữ'}`);
  }
  return lines;
}

/**
 * Dựng prompt sửa cảnh cho Model Ngoài khi đang ở bước duyệt preview (hoặc sửa lại cảnh đã dựng).
 */
export function buildExternalRevisePrompt(job, { feedback = '', html = '', audio = null, promptText = '', fontIssues = [], previewErrors = [] } = {}) {
  const issues = formatIssueLines(fontIssues, previewErrors);
  const { width, height } = dimsOf(job?.aspect || '9:16');
  const audioTxt = audio ? (typeof audio === 'string' ? audio : JSON.stringify(audio, null, 2)) : '';
  return `# Việc: Sửa lại cảnh video mẫu ${job?.templateId || ''} "${job?.templateTitle || ''}" (${width}×${height}, ${job?.durationS || 8}s)

Người dùng vừa xem ảnh lưới 4×4 \`preview.jpg\` của cảnh hiện tại (đính kèm nếu có${job?.hasRef ? ', cùng `ref-sheet.jpg` của mẫu gốc' : ''}) và yêu cầu sửa như sau:

## Yêu cầu sửa của người dùng (ƯU TIÊN SỐ 1)
"""
${String(feedback || '').trim() || '(Sửa các lỗi kỹ thuật / bố cục nhìn thấy trên preview.jpg và đối chiếu lại §12 Tự kiểm)'}
"""
${issues.length ? `\n## Cảnh báo kỹ thuật từ Engine (cần xử lý luôn)\n${issues.join('\n')}\n` : ''}
## Cảnh hiện tại (\`scene/index.html\`)
\`\`\`html
${String(html || '').trim()}
\`\`\`
${audioTxt ? `\n## Âm thanh hiện tại (\`scene/audio.json\`)\n\`\`\`json\n${audioTxt.trim()}\n\`\`\`\n` : ''}
## Đầu ra bắt buộc
- Giữ nguyên contract kỹ thuật AUTHORING: khung ${width}×${height}, thời lượng ${job?.durationS || 8}s, mọi khung là hàm thuần của \`t\`, chỉ dùng 25 font trong bảng AUTHORING §4, chỉ dùng \`./lib/...\`, không gọi mạng, không viết tắt \`/* ... giữ nguyên ... */\`.
- Nếu mốc thời gian chuyển động hoặc lời đọc thay đổi, trả kèm khối \`\`\`json cho \`scene/audio.json\` đã cập nhật; nếu giữ nguyên âm thanh thì chỉ cần trả khối HTML.
- Trả ĐẦY ĐỦ TOÀN BỘ file \`scene/index.html\` mới trong 1 khối \`\`\`html … \`\`\`.
${promptText ? `\n---\n# Đề gốc (GUIDANCE + AUTHORING để tra cứu)\n${promptText}` : ''}
`;
}

function imgBlock(file) {
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: fs.readFileSync(file).toString('base64') } };
}
function textOfMsg(msg) {
  return (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

/**
 * Nhờ AI hệ thống (`api` hoặc `claude`) sửa cảnh hiện có theo lời góp ý của người dùng.
 * Không tự render MP4: chỉ cập nhật `scene/index.html` (+ `scene/audio.json` nếu đổi); hàm gọi bên ngoài sẽ chụp lại preview.jpg.
 */
export async function reviseSceneWithAi(job, dir, { feedback, engine, model, restricted = true, timeoutMs = 15 * 60 * 1000 }, log, saveUsage = () => {}) {
  const sceneDir = path.join(dir, 'scene');
  const htmlPath = path.join(sceneDir, 'index.html');
  if (!fs.existsSync(htmlPath)) return { ok: false, error: 'Chưa có scene/index.html để sửa' };
  const prevHtml = fs.readFileSync(htmlPath, 'utf8');
  const audioPath = path.join(sceneDir, 'audio.json');
  const prevAudio = fs.existsSync(audioPath) ? fs.readFileSync(audioPath, 'utf8') : '';
  const promptPath = path.join(dir, 'PROMPT.md');
  const promptText = fs.existsSync(promptPath) ? fs.readFileSync(promptPath, 'utf8') : '';
  const issues = formatIssueLines(job.previewFonts || [], job.previewErrors || []);
  const note = String(feedback || '').trim();
  if (!note) return { ok: false, error: 'Nhập lời góp ý cần sửa trước khi gửi AI' };

  const chosen = model ? resolveModel(model, []) : (job.model || { alias: 'opus', id: config.reviewModel() });

  if (engine === 'claude') {
    const claudePrompt = `# Việc: Sửa cảnh video theo góp ý của người dùng (job \`${job.id}\`)

Người dùng đã xem \`preview.jpg\` và yêu cầu sửa như sau:
"""
${note}
"""
${issues.length ? `\n## Cảnh báo từ Engine trên bản hiện tại (sửa luôn)\n${issues.join('\n')}\n` : ''}
## Các bước (làm gọn, ít lượt gọi tool)
1. Đọc \`./scene/index.html\`${prevAudio ? ', `./scene/audio.json`' : ''}${fs.existsSync(path.join(dir, 'preview.jpg')) ? ' và mở `./preview.jpg`' : ''}${job.hasRef && fs.existsSync(path.join(dir, 'ref-sheet.jpg')) ? ' cùng `./ref-sheet.jpg`' : ''}.
2. Sửa \`./scene/index.html\` theo đúng yêu cầu của người dùng ở trên, đồng thời giữ chặt mọi luật trong đề gốc bên dưới (khung ${job.width || 1080}×${job.height || 1920}, ${job.durationS}s, hàm thuần của \`t\`, font hợp lệ AUTHORING §4, không gọi mạng). Nếu mốc chuyển động hoặc lời đọc đổi thì cập nhật luôn \`./scene/audio.json\`.
3. Chạy bằng Bash: \`node ../../engine/preview.mjs scene -o preview.jpg\`, mở lại \`./preview.jpg\` kiểm tra đã đúng ý người dùng và sạch lỗi chưa. Nếu còn lỗi thì sửa thêm tối đa 1 lần.
4. Kết thúc ngắn gọn 3–5 dòng nêu những gì đã sửa.

Chỉ được đọc/ghi/sửa file TRONG thư mục job này (\`./…\`) và chạy đúng lệnh preview ở bước 3.

---
# Đề gốc (GUIDANCE + AUTHORING)
${promptText}`;

    const r = await runClaude(dir, claudePrompt, log, { timeoutMs, model: chosen.alias || chosen.id, restricted });
    if (!r.ok) {
      fs.writeFileSync(htmlPath, prevHtml);
      return { ok: false, error: r.error };
    }
    syncLib(sceneDir);
    const lint = lintScene(sceneDir, { restricted, expect: dimsOf(job.aspect || '9:16') });
    if (lint.errors.length) {
      fs.writeFileSync(htmlPath, prevHtml);
      return { ok: false, error: 'Bản AI vừa sửa lỗi kiểm tĩnh (đã giữ bản trước): ' + lint.errors.join('; ') };
    }
    return { ok: true, model: chosen.alias || chosen.id };
  }

  // ---- engine === 'api' (Anthropic SDK) ----
  if (!config.hasApiKey()) return { ok: false, error: 'Thiếu ANTHROPIC_API_KEY trong .env' };
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 });
  const baseUsage = job.usage && typeof job.usage === 'object'
    ? { calls: [...(job.usage.calls || [])], inputTokens: job.usage.inputTokens || 0, outputTokens: job.usage.outputTokens || 0, costUSD: job.usage.costUSD || 0 }
    : { calls: [], inputTokens: 0, outputTokens: 0, costUSD: 0 };

  const record = (mId, purpose, u) => {
    const c = costOf(mId, u);
    baseUsage.calls.push({
      model: mId, purpose, input_tokens: u.input_tokens, output_tokens: u.output_tokens,
      cache_read_input_tokens: u.cache_read_input_tokens || 0, cache_creation_input_tokens: u.cache_creation_input_tokens || 0, costUSD: +c.toFixed(5),
    });
    baseUsage.inputTokens += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    baseUsage.outputTokens += u.output_tokens || 0;
    baseUsage.costUSD = +(baseUsage.costUSD + c).toFixed(5);
    saveUsage(baseUsage);
    log(`api ${purpose}: ${mId} in ${u.input_tokens}+${u.cache_read_input_tokens || 0}c out ${u.output_tokens} ≈ $${c.toFixed(4)} (tổng $${baseUsage.costUSD.toFixed(4)})`);
  };

  const call = async (mId, purpose, content) => {
    const msg = await client.messages.stream({ model: mId, max_tokens: 64000, messages: [{ role: 'user', content }] }).finalMessage();
    record(mId, purpose, msg.usage);
    if (msg.stop_reason === 'refusal') throw new Error(`${mId} từ chối (${msg.stop_details?.category || 'không rõ'})`);
    return textOfMsg(msg);
  };

  try {
    const modelId = chosen.id || config.reviewModel();
    const pvFile = path.join(dir, 'preview.jpg');
    const refFile = path.join(dir, 'ref-sheet.jpg');
    const content = [];
    if (fs.existsSync(pvFile)) {
      content.push({ type: 'text', text: 'ẢNH 1: preview.jpg — lưới 4×4 khung của cảnh hiện tại.' }, imgBlock(pvFile));
    }
    if (job.hasRef && fs.existsSync(refFile)) {
      content.push({ type: 'text', text: 'ẢNH 2: ref-sheet.jpg — lưới 4×4 khung của video mẫu gốc.' }, imgBlock(refFile));
    }
    content.push({
      type: 'text',
      text: buildExternalRevisePrompt(job, {
        feedback: note, html: prevHtml, audio: prevAudio, promptText,
        fontIssues: job.previewFonts || [], previewErrors: job.previewErrors || [],
      }),
    });

    log(`api: sửa cảnh theo góp ý bằng ${modelId}`);
    let resp = await call(modelId, 'sửa theo góp ý', content);
    let parsed = parseExternalOutput(resp);
    if (!parsed.html) return { ok: false, error: 'AI không trả khối ```html đã sửa', usage: baseUsage };

    fs.writeFileSync(htmlPath, parsed.html);
    syncLib(sceneDir);
    let lint = lintScene(sceneDir, { restricted, expect: dimsOf(job.aspect || '9:16') });
    if (lint.errors.length) {
      log('api: bản sửa lỗi kiểm tĩnh → nhờ sửa lại 1 lần: ' + lint.errors.join('; '));
      resp = await call(modelId, 'sửa lỗi kiểm tĩnh', [{
        type: 'text',
        text: `Bản HTML mày vừa sửa bị engine từ chối vì lỗi kiểm tĩnh:\n- ${lint.errors.join('\n- ')}\n\nBản vừa viết:\n\`\`\`html\n${parsed.html}\n\`\`\`\n\nHãy sửa hết lỗi kiểm tĩnh trên, giữ đúng yêu cầu của người dùng ("${note}") và trả lại TOÀN BỘ file trong 1 khối \`\`\`html.`,
      }]);
      const retry = parseExternalOutput(resp);
      if (retry.html) {
        fs.writeFileSync(htmlPath, retry.html);
        syncLib(sceneDir);
        lint = lintScene(sceneDir, { restricted, expect: dimsOf(job.aspect || '9:16') });
      }
      if (lint.errors.length) {
        fs.writeFileSync(htmlPath, prevHtml);
        return { ok: false, error: 'Bản AI sửa vẫn lỗi kiểm tĩnh (đã giữ bản trước): ' + lint.errors.join('; '), usage: baseUsage };
      }
      if (retry.audio && !parsed.audio) parsed.audio = retry.audio;
    }

    if (parsed.audio) {
      fs.writeFileSync(audioPath, JSON.stringify(parsed.audio, null, 2));
      log('api: cập nhật kèm scene/audio.json');
    } else if (parsed.audioWarning) {
      log('api: bỏ qua audio.json mới vì chưa hợp lệ: ' + parsed.audioWarning);
    }
    return { ok: true, usage: baseUsage, model: modelId };
  } catch (e) {
    fs.writeFileSync(htmlPath, prevHtml);
    const msg = e instanceof Anthropic.APIError ? `API ${e.status ?? ''} ${e.name}: ${String(e.message).slice(0, 300)}` : e.message;
    return { ok: false, error: msg, usage: baseUsage };
  }
}
