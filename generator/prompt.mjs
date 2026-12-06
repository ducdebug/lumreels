// Dựng prompt cho AI sinh cảnh: guidance của mẫu + AUTHORING + nội dung người dùng.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectLang, voiceLang, DEFAULT_VOICE_EN } from '../engine/audio/voice.mjs';
import { isCloneVoice } from '../engine/audio/voice-store.mjs';
import crypto from 'node:crypto';
import { readGuidanceLang, wrapUntrusted } from '../packs/registry.mjs';
import { normRatio, dimsOf, safeArea } from '../engine/ratio.mjs';
import { readJobResearch } from './research.mjs';

/**
 * Luật khung khi job KHÔNG phải 9:16: guidance (143 mẫu) và AUTHORING viết cho khung dọc 1080×1920 — không sửa từng file,
 * thay vào đó 1 khối luật chung: thay cỡ khung, đổi toạ độ, cỡ chữ theo cạnh ngắn, vùng an toàn, cách xếp lại bố cục.
 */
export function ratioRule(aspect) {
  const r = normRatio(aspect);
  if (r === '9:16') return '';
  const { width: W, height: H } = dimsOf(r);
  const sa = safeArea(r);
  const L = Math.round(sa.x0 * W); const T = Math.round(sa.y0 * H); const B = Math.round((1 - sa.y1) * H);
  const land = W > H;
  const layout = land ? `- **Xếp lại bố cục cho khung ngang** (guidance xếp mọi thứ chồng theo chiều dọc; khung này thấp ${H}px và rộng ${W}px):
  - Khối chồng dọc (tiêu đề trên → hình/chủ thể giữa → số/chữ dưới) → **xếp thành cột**: chủ thể/hình minh hoạ một bên (~45–55% bề ngang), chữ + số bên kia, canh giữa theo chiều dọc. Hoặc: tiêu đề chạy ngang trên cùng, bên dưới chia 2 cột.
  - Danh sách / thẻ / bước xếp dọc nhiều dòng → lưới 2–3 cột hoặc 1 hàng ngang; tối đa 3–4 dòng mỗi cột.
  - Biểu đồ cột/đường/thanh tiến độ: trải theo bề ngang, cao ≤ 55% khung; nhãn trục không dưới 28px.
  - Chủ thể tròn/vuông (đồng hồ, vòng, heo đất, mô hình 3D): giữ đúng tỉ lệ, KHÔNG kéo giãn theo bề ngang; cạnh lớn nhất ≤ 70% chiều cao khung. Three.js: \`camera.aspect = ${W}/${H}\`, renderer.setSize(${W}, ${H}); camera đặt sao cho chủ thể vẫn nằm trọn trong khung thấp.
  - Chuyển động trượt dọc dài (cuộn, rơi) → rút quãng đường theo chiều cao mới; có thể đổi thành trượt ngang nếu hợp chất mẫu.` : `- **Khung thấp hơn 9:16** (${H}px thay vì 1920): giữ bố cục dọc của guidance nhưng nén khoảng trống — mọi mốc y ×${(H / 1920).toFixed(2)}; khối cao (biểu đồ, danh sách) thu khoảng đệm trước, chưa đủ thì thu khối ≤ 15%; KHÔNG thu chữ dưới mức tối thiểu, bớt dòng phụ nếu chật.`;
  return `
## Khung ${r} = ${W}×${H} (guidance + AUTHORING viết cho khung dọc 1080×1920 — áp luật dưới, luật này thắng)
- **Cỡ khung**: mọi chỗ ghi 1080×1920 (khung mẫu HTML, \`<meta viewport>\`, html/body/#root, \`data-width\`/\`data-height\`, \`VideoScene.define({ width, height })\`, thuộc tính width/height của canvas, renderer WebGL) → **${W}×${H}**. Engine từ chối cảnh nếu #root sai cỡ.
- **Toạ độ px** trong guidance tính trên khung 1080 rộng × 1920 cao: vị trí ngang ×${(W / 1080).toFixed(3)}, vị trí dọc ×${(H / 1920).toFixed(3)}; với phần tử không được méo (chữ, hình tròn, ảnh, chủ thể) thì chỉ dời tâm, giữ nguyên cỡ.
- **Cỡ chữ theo cạnh ngắn**: cạnh ngắn vẫn là ${Math.min(W, H)}px nên cỡ chữ px của guidance giữ nguyên; chỉ thu khi khối chữ không vừa chỗ, không dưới 28px (chữ chính ≥ 40px, số/tiêu đề chính ≥ 72px). Dòng chữ dài thì xuống dòng hoặc rút gọn cho vừa vùng an toàn.
- **Vùng an toàn**: chữ và phần tử chính nằm trong lề trái/phải ≥ ${L}px, trên ≥ ${T}px, dưới ≥ ${B}px. Nền, hoạ tiết full-bleed phải phủ hết ${W}×${H} (tính lại số ô lưới/hạt/sọc theo cả W lẫn H, không để mép trống).
${layout}
- \`ref-sheet.jpg\` (nếu có) là khung dọc: chỉ lấy chất liệu, màu, kiểu chữ, nhịp; KHÔNG chép bố cục dọc của nó.
- **Tự kiểm thêm** (preview.jpg là lưới 4×4 khung ${W}×${H}): không chữ nào bị cắt mép hay tràn khung, không phần tử đè nhau, không vùng trống lớn (> 40% khung) kéo dài, chủ thể không bị méo.
`;
}

const fmt = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const STICK_SCENE_GUIDANCE = `---
id: "stick-scene"
title: Stick Scene — Hoạt hình người que giải thích
category: faceless
genre: hoạt hình người que / giải thích trực quan
technique: [svg, dom]
difficulty: 2
aspect: "16:9"
duration_s: 15
narration: true
---

## 1. Một câu
Hoạt hình người que nét mực trên nền giấy kem ấm (#FAF6EE), dùng nhân vật người que biểu cảm + đạo cụ nét tay tối giản + ẩn dụ hình ảnh trực quan để giải thích một ý tưởng, cơ chế hoặc câu chuyện đời thường một cách hóm hỉnh, dễ hiểu.

## 4. Phong cách hình
- Nền giấy kem ấm \`#FAF6EE\` (hoặc vân giấy rất nhẹ), nét vẽ chính mực than đậm \`#1C1917\` dày 4–6px (\`stroke-linecap: round; stroke-linejoin: round\`), điểm nhấn màu ấm (đỏ san hô \`#E11D48\`, vàng nghệ \`#EAB308\`, xanh dương \`#2563EB\`, xanh lá \`#16A34A\`) dùng tiết chế cho chi tiết quan trọng.
- Nhân vật người que: đầu tròn rõ biểu cảm (mắt, lông mày, miệng đổi theo cảm xúc), thân + khớp vai/khuỷu/hông/gối có thể gập tự nhiên, bàn chân chạm sàn vững không trượt; nét hơi rung nhẹ kiểu vẽ tay (wobble nhẹ hoặc path cong tự nhiên).
- Chữ trên màn: font vẽ tay/tròn rõ dấu tiếng Việt ('Patrick Hand', 'Mali', 'Nunito', 'Baloo 2' trong AUTHORING §4), tương phản cao trên nền kem; tiêu đề trên cùng, phụ đề gọn dưới đáy trong vùng an toàn.

## 7. Luật chuyển động
- Mọi cử động đều có chuẩn bị (anticipation) và giữ nhịp (hold) rõ ràng để người xem đọc kịp ẩn dụ.
- Giữa các cảnh chuyển mượt bằng trượt đạo cụ / phóng to / chuyển tư thế nhân vật; không cắt đen đột ngột.
- Giữ tỷ lệ người que cân đối, không để tay chân xuyên mặt hay chồng chữ.

## 9. Âm thanh (đề xuất)
Giọng đọc tự nhiên, hóm hỉnh; nhạc nền playful hoặc chill nhẹ; tiếng động pop, whoosh, ding, tick đúng lúc đạo cụ/biểu cảm đổi.

## 12. Tự kiểm
- Nền giấy kem ấm, nét mực đậm sắc nét, không méo tỉ lệ khung?
- Người que có tư thế rõ ràng, biểu cảm đổi theo từng cảnh, không đè chữ?
- Chữ tiếng Việt đủ dấu, dễ đọc, nằm gọn trong vùng an toàn?
- Mốc thời gian các cảnh và lời thoại khớp đúng kịch bản đã chốt?`;

function readJsonSafe(file) {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { return null; }
}

/** Đọc bộ file context đã chốt trong jobs/<jobId>/context/ (00-topic.md, 01-style.json, 02-script.json, 03-audio.json). */
export function readJobContext(dir) {
  const ctxDir = path.join(dir, 'context');
  if (!fs.existsSync(ctxDir)) return { topic: null, style: null, script: null, audio: null, hasAny: false, isComplete: false };
  const topicFile = path.join(ctxDir, '00-topic.md');
  const topic = fs.existsSync(topicFile) ? fs.readFileSync(topicFile, 'utf8').trim() : null;
  const style = readJsonSafe(path.join(ctxDir, '01-style.json'));
  const script = readJsonSafe(path.join(ctxDir, '02-script.json'));
  const audio = readJsonSafe(path.join(ctxDir, '03-audio.json'));
  const hasAny = !!(topic || style || script || audio);
  const isComplete = !!(style && script && audio);
  return { topic, style, script, audio, hasAny, isComplete };
}

/** Khối đề bài khoá chặt theo các file trong jobs/<id>/context/ mà người dùng đã duyệt từng bước. */
export function planContextRule(ctx) {
  if (!ctx || (!ctx.style && !ctx.script && !ctx.audio)) return '';
  const parts = ['\n## Quyết định đã được người dùng chốt trong `context/` (BẮT BUỘC BÁM ĐÚNG 100%, KHÔNG TỰ Ý ĐỔI KỊCH BẢN)'];
  if (ctx.style) {
    const s = ctx.style;
    parts.push(
      `### 1. Style & Góc tiếp cận (\`context/01-style.json\`)`,
      `- Loại: \`${s.kind || 'template'}\`${s.templateId ? ` · Mẫu \`${s.templateId}\` (${s.templateTitle || ''})` : ''} · Khung: \`${s.aspect || '9:16'}\` · Thời lượng: \`${s.durationS || 8}s\``,
      ...(s.angle ? [`- Góc tiếp cận đã chốt: ${s.angle}`] : []),
      ...(s.pacing ? [`- Nhịp độ riêng của video: ${s.pacing}`] : []),
      ...(s.background ? [`- Bối cảnh / Background riêng: ${s.background}`] : []),
      ...(s.cameraStyle ? [`- Phong cách góc máy: ${s.cameraStyle}`] : []),
      ...(s.mood ? [`- Tông cảm xúc: ${s.mood}`] : []),
      ...(s.styleNote ? [`- Lưu ý hình ảnh / tông màu từ người dùng: ${s.styleNote}`] : []),
    );
  }
  if (ctx.script) {
    const sc = ctx.script;
    parts.push(`### 2. Kịch bản chia cảnh & Lời thoại (\`context/02-script.json\`, ngôn ngữ \`${sc.lang || 'vi'}\`, tổng \`${sc.durationS}s\`)`);
    parts.push('- Thể hiện ĐÚNG các cảnh, mốc giây `fromS → toS`, mô tả hình ảnh, chữ trên màn (`slots`) và lời đọc (`narration`) dưới đây. KHÔNG tự sáng tác lệch ý hay bỏ bớt câu đã duyệt:');
    for (const item of sc.scenes || []) {
      const camStr = item.camera ? ` | Góc máy: ${item.camera}` : '';
      const empStr = item.emphasis ? ` | Điểm nhấn: ${item.emphasis}` : '';
      const slotsStr = item.slots && Object.keys(item.slots).length ? ` | Chữ trên màn: ${JSON.stringify(item.slots)}` : '';
      const narStr = item.narration ? ` | Lời đọc: "${item.narration}"` : '';
      parts.push(`  - **Cảnh ${item.scene ?? ''} (${item.fromS}s → ${item.toS}s):** ${item.visual || ''}${camStr}${empStr}${slotsStr}${narStr}`);
    }
    if (Array.isArray(sc.assumptions) && sc.assumptions.length) {
      parts.push(`- Giả định đã ghi nhận: ${sc.assumptions.join('; ')}`);
    }
  }
  if (ctx.audio) {
    const a = ctx.audio;
    parts.push('### 3. Kế hoạch Âm thanh (`context/03-audio.json`)');
    parts.push(`- Nhạc nền: ${a.music ? `style \`"${a.music.style}"\`, gain \`${a.music.gain ?? -9}\`` : 'KHÔNG nhạc nền (`"music": null`)'}`);
    parts.push(`- Giọng đọc: ${a.voice ? `\`"${a.voice.id}"\` (engine: \`${a.voice.engine || 'auto'}\`, lang: \`${a.voice.lang || 'vi'}\`${a.voice.speed ? `, speed: \`${a.voice.speed}x\`` : ''}) — dùng ĐÚNG các câu \`narration\` ở mục 2 làm \`voice.lines\` trong \`scene/audio.json\`${a.voice.speed ? ` kèm \`"speed": ${a.voice.speed}\`` : ''}` : 'KHÔNG lời đọc (`"voice": null`)'}`);
    if (a.sfx?.enabled === false) {
      parts.push('- Tiếng động (SFX): TẮT (`"sfx": []`)');
    } else if (Array.isArray(a.sfx?.cues) && a.sfx.cues.length) {
      parts.push('- Kế hoạch SFX (đặt đúng mốc giây `t` khớp thời điểm hành động xảy ra trong `render(t)`):');
      for (const c of a.sfx.cues) {
        parts.push(`  - \`${c.sfx}\`${typeof c.t === 'number' ? ` (~${c.t}s)` : ''}: ${c.when}`);
      }
    }
  }
  parts.push('');
  return parts.join('\n');
}

/** Khối kết quả Research riêng của video trong jobs/<id>/research/*.json (ưu tiên áp dụng cho nhịp, bối cảnh, góc máy, âm thanh). */
export function researchContextRule(research) {
  if (!research?.hasAny || !research.items?.length) return '';
  const parts = [
    '\n## Kết quả Research riêng của video này (`research/*.json` — ƯU TIÊN ÁP DỤNG, thắng nhịp/bối cảnh mặc định của guidance khi vẫn giữ contract AUTHORING)',
  ];
  for (const item of research.items) {
    parts.push(`### ${item.title} (\`research/${item.key}.json\`)`);
    parts.push('```json\n' + JSON.stringify(item.data, null, 2) + '\n```');
  }
  parts.push('');
  return parts.join('\n');
}
function audioRule(a, content = '') {
  if (!a || typeof a !== 'object') return '';
  const r = [];
  // ngôn ngữ lời đọc: giọng cụ thể → theo giọng; "auto" → đoán từ nội dung (có dấu tiếng Việt → vi, không thì en)
  const lang = a.voice && a.voice !== 'auto' && a.voice !== 'none' ? voiceLang(a.voice) : detectLang(content);
  if (a.music === 'none') r.push('KHÔNG nhạc nền: `"music": null`');
  else if (a.music && a.music !== 'auto') r.push(`nhạc nền dùng đúng \`"style": "${a.music}"\``);
  if (a.sfx === false) r.push('KHÔNG tiếng động: `"sfx": []`');
  if (a.voice === 'none') r.push('KHÔNG lời đọc: `"voice": null` (kể cả mẫu có narration)');
  else if (a.voice && a.voice !== 'auto') r.push(`CÓ lời đọc (kể cả mẫu không có narration), \`"speaker": "${a.voice}"\`: 1–3 câu ngắn bám nội dung trên màn hình, câu cuối nói tên thương hiệu/CTA nếu có`);
  if (isCloneVoice(a.voice)) r.push('lời đọc viết bằng TIẾNG VIỆT (giọng nhân bản của người dùng chỉ đọc tiếng Việt), kể cả khi nội dung là tiếng Anh');
  else if (a.voice !== 'none' && lang === 'en') r.push(`lời đọc (nếu có) viết bằng TIẾNG ANH, ~2,7 từ/giây${a.voice === 'auto' || !a.voice ? `, \`"speaker": "${DEFAULT_VOICE_EN}"\`` : ''}`);
  return r.length ? `  - Người dùng đã chọn âm thanh: ${r.join('; ')}.
` : '';
}

// ---- gọt đề cho gọn (ít token): chỉ giữ phần liên quan tới mẫu đang dựng ----
// Tắt bằng LUMREELS_FULL_PROMPT=1 (nạp nguyên AUTHORING + guidance như cũ).
const THREE_ONLY = ['10.1', '10.2', '10.3', '10.4', '10.7', '10.9', '10.10', '10.11'];

/** Tách markdown theo tiêu đề ##/### → [{ head, body }] (phần trước tiêu đề đầu tiên có head = ''). */
function sections(md) {
  const out = [];
  let cur = { head: '', body: '' };
  for (const line of md.split(/\r?\n/)) {
    if (/^#{2,3} /.test(line)) { out.push(cur); cur = { head: line, body: '' }; } else cur.body += line + '\n';
  }
  out.push(cur);
  return out;
}
const join = (secs) => secs.map((s) => (s.head ? s.head + '\n' : '') + s.body).join('').replace(/\n{3,}/g, '\n\n');

export function techniquesOf(guidance) {
  const m = guidance.match(/^technique:\s*\[?([^\]\n]*)\]?/m);
  return m ? m[1].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean) : [];
}

/** Bảng "Guidance gọi X → dùng Y": chỉ giữ dòng có font guidance này nhắc tới. */
function slimFontMap(body, guidance) {
  const g = guidance.toLowerCase();
  const lines = body.split('\n');
  const kept = lines.filter((l) => {
    if (!/^\|/.test(l) || /^\|\s*(Guidance ghi|---)/.test(l)) return true;
    const names = l.split('|')[1].split(',').map((s) => s.replace(/\(.*?\)/g, '').trim().toLowerCase()).filter(Boolean);
    return names.some((n) => g.includes(n));
  });
  return kept.filter((l) => /^\|/.test(l)).length > 2 ? kept.join('\n') : body;
}

export function slimAuthoring(authoring, guidance) {
  const tech = techniquesOf(guidance);
  const gl = tech.some((t) => /three|webgl|shader/i.test(t));
  return join(sections(authoring).filter((s) => {
    if (/^## 7\. Quy trình/.test(s.head)) return false; // trùng các bước trong đề
    const sub = s.head.match(/^### (10\.\d+)/);
    if (sub && THREE_ONLY.includes(sub[1]) && !gl) return false;
    return true;
  }).map((s) => (/^### Guidance gọi X/.test(s.head) ? { ...s, body: slimFontMap(s.body, guidance) } : s)));
}

export function slimGuidance(guidance, D) {
  // lọc theo SỐ mục (bản Việt "## 2. Hợp với nội dung…", bản Anh "## 2. Fits which content") — GUIDANCE-SPEC giữ đúng thứ tự mục
  return join(sections(guidance).filter((s) => {
    if (/^## 2\.\s/.test(s.head)) return false; // chỉ dùng lúc chọn mẫu
    if (/^## 10\.\s/.test(s.head) && D <= 8) return false; // chỉ cần khi video dài hơn 8 giây
    return true;
  }));
}

/** Ngôn ngữ chữ trên màn = ngôn ngữ nội dung người dùng (có dấu tiếng Việt → vi, còn lại en). Độc lập với giọng đọc. */
export function screenLang(job) {
  return detectLang(job?.content);
}

/** Lựa chọn bản guidance của người dùng: auto (theo ngôn ngữ nội dung) | vi | en. Job cũ không có trường → auto. */
export const GUIDANCE_LANGS = ['auto', 'vi', 'en'];
export function normGuidanceLang(v) {
  const s = String(v ?? 'auto').trim().toLowerCase() || 'auto';
  if (!GUIDANCE_LANGS.includes(s)) throw new Error(`guidanceLang không hợp lệ: ${v} (auto|vi|en)`);
  return s;
}

/**
 * Guidance cho job: {md, lang: ngôn ngữ bản guidance thực nạp, want: bản người dùng muốn, screen: ngôn ngữ chữ trên màn} | null.
 * Chữ trên màn LUÔN theo ngôn ngữ nội dung; job.guidanceLang chỉ đổi bản guidance AI đọc (en mà mẫu chưa dịch → bản Việt).
 */
export function pickGuidance(job) {
  const screen = screenLang(job);
  if (job?.kind === 'stick-scene' || job?.templateId === 'stick-scene') {
    return { md: STICK_SCENE_GUIDANCE, lang: 'vi', want: 'vi', screen };
  }
  const pref = GUIDANCE_LANGS.includes(job?.guidanceLang) ? job.guidanceLang : 'auto';
  const want = pref === 'auto' ? screen : pref;
  const g = readGuidanceLang(job.templateId, want);
  return g ? { ...g, want, screen } : null;
}

/** Câu soát chữ ở bước Tự kiểm / vòng duyệt (api.mjs). */
export function screenTextCheck(lang) {
  return lang === 'en'
    ? 'mọi chữ trên màn là TIẾNG ANH (không còn chữ tiếng Việt nào, kể cả nhãn cố định), không bị cắt'
    : 'chữ tiếng Việt đủ dấu không bị cắt';
}

/** Luật ngôn ngữ chữ trên màn khi nó khác bản guidance (hoặc nội dung tiếng Anh). guidanceLang 'vi' + screen 'en' = đường dự phòng. */
export function screenLangRule(screen, guidanceLang) {
  if (screen !== 'en') {
    return guidanceLang === 'en' ? `
## Ngôn ngữ chữ trên màn: TIẾNG VIỆT (luật này thắng mọi chỗ khác trong đề)
- Guidance dưới là bản tiếng Anh (người dùng chọn) chỉ để lấy PHONG CÁCH, bố cục, nhịp. Nội dung người dùng là tiếng Việt → MỌI chữ trên màn viết tiếng Việt đủ dấu, kể cả nhãn cố định (đếm ngược, huy hiệu, nút). Chữ ví dụ tiếng Anh trong guidance KHÔNG lên video; tên ô (key) trong \`brief.json\` giữ đúng như §3.
` : '';
  }
  return `
## Ngôn ngữ chữ trên màn: TIẾNG ANH (luật này thắng mọi chỗ khác trong đề)
- Nội dung người dùng viết bằng tiếng Anh → MỌI chữ trên màn hình viết bằng TIẾNG ANH tự nhiên, kiểu người bản xứ: giá trị các ô §3, nhãn cố định (đếm ngược, huy hiệu, nút, chú thích, đơn vị), chữ vẽ trong canvas/SVG/3D. KHÔNG dịch sang tiếng Việt, không để sót chữ Việt nào.
- Giá trị ô trong \`brief.json\` cũng bằng tiếng Anh; tên ô (key) giữ đúng như §3. Tên thương hiệu, tiền tệ và cách viết số giữ như người dùng viết (\`$59\`, \`€20\`, \`40%\`), không đổi sang "K"/"đ".${guidanceLang === 'vi' ? `
- Guidance của mẫu này chưa có bản tiếng Anh: dùng nó để lấy PHONG CÁCH, bố cục, nhịp. Chữ tiếng Việt trong guidance (ví dụ §3, nhãn cố định ở §5–§6 như "CÒN", "GIỜ VÀNG", "MUA NGAY", "GIẢM") KHÔNG được lên video — thay bằng cụm tiếng Anh tương đương, cùng độ dài/vai trò. Giới hạn ký tự §3 vẫn áp.` : ''}
`;
}

export function buildPrompt(job) {
  const full = process.env.LUMREELS_FULL_PROMPT === '1';
  const picked = pickGuidance(job);
  if (picked === null) throw new Error(`Không đọc được guidance của mẫu ${job.templateId}`);
  const guidanceRaw = picked.md;
  const lang = picked.screen;
  // L5: mẫu không phải gốc → guidance là DỮ LIỆU của người lạ, bọc bằng mã nonce, đặt TRƯỚC luật của đề
  const untrusted = !!job.templateSource && job.templateSource !== 'builtin';
  const authoringRaw = fs.readFileSync(path.join(ROOT, 'engine', 'AUTHORING.md'), 'utf8');
  const guidance = full ? guidanceRaw : slimGuidance(guidanceRaw, job.durationS);
  const authoring = full ? authoringRaw : slimAuthoring(authoringRaw, guidanceRaw);
  const D = job.durationS;
  const { width: FW, height: FH } = dimsOf(normRatio(job.aspect));
  const scaleNote = D === 8
    ? 'Thời lượng 8 giây: bám đúng bảng §6 Dòng thời gian của guidance.'
    : `Thời lượng ${D} giây (guidance viết cho 8 giây): nếu ${D} < 8 thì co các mốc §6 theo tỉ lệ ${D}/8; nếu ${D} > 8 thì làm theo §10 "Khi nội dung dài hơn 8 giây".`;
  const planCtx = job?.id ? readJobContext(path.join(ROOT, 'jobs', job.id)) : null;
  const research = job?.id ? readJobResearch(path.join(ROOT, 'jobs', job.id)) : null;
  const hasCustomPacing = !!(planCtx?.script?.scenes?.length || research?.hasAny);
  const scenes = Math.max(2, Math.round(D / 8));
  const sceneSplitLine = hasCustomPacing
    ? '- Chia cảnh và độ dài từng cảnh BÁM ĐÚNG theo kịch bản trong `context/02-script.json` và/hoặc kết quả trong `research/*.json` (không gò cứng vào mốc 6–10 giây/cảnh). Ghi danh sách cảnh vào `brief.json` trường `scenes`.'
    : `- Chia nội dung thành nhiều cảnh nối nhau (tham khảo khoảng ${scenes} cảnh, linh hoạt độ dài từng cảnh theo nhịp nội dung: cảnh hook mở đầu có thể ngắn 2–4s, cảnh giải thích/điểm nhấn 4–9s). Ghi danh sách cảnh vào \`brief.json\` trường \`scenes\`: \`[{ "from": 0, "to": …, "y": "ý chính", "slots": {…} }, …]\`; mỗi cảnh có ô nội dung riêng theo §3.`;
  const longNote = D > 12 ? `

## Video dài ${D} giây (${fmt(D)}): nhiều cảnh nối nhau
Guidance viết cho 1 màn 8 giây. Với ${D} giây, làm theo §10 "Khi nội dung dài hơn 8 giây" của guidance (ưu tiên nhịp/bối cảnh riêng trong \`context/\` và \`research/\` nếu có):
${sceneSplitLine}
- Giữ phần tử xuyên suốt §10 nêu (khung nền, nhãn kênh, băng chạy…) trôi liên tục qua mọi cảnh; chỉ phần nội dung đổi. Chuyển cảnh theo cách §10 mô tả (nếu §10 không nói thì quét/xoá ≤ 0,4s, cùng chất mẫu). CTA/thẻ kết chỉ ở cảnh cuối.
- Mỗi khung là HÀM THUẦN của t: tính cảnh hiện tại bằng \`i = cảnh chứa t\`, \`p = (t − from_i)/(to_i − from_i)\`; dựng lại trạng thái từ đầu theo t, KHÔNG cộng dồn biến qua các khung, không phụ thuộc khung trước (engine seek nhảy cóc).
- Hiệu năng: mỗi lần \`render(t)\` phải xong < 1 giây kể cả ở giây cuối. Không tạo phần tử DOM/mesh mới trong render(t) (dựng sẵn 1 lần, chỉ đổi thuộc tính), không vòng lặp tỉ lệ với t, ẩn (display:none / visible=false) phần tử của cảnh không hiện.
- Âm thanh: đặt sfx khớp đúng mốc chuyển động/điểm nhấn (mật độ & sắc thái theo \`context/03-audio.json\` hoặc \`research/\` nếu có); nhạc nền phủ đủ ${D} giây.` : '';
  const guidanceBlock = untrusted
    ? `---
${wrapUntrusted(guidance, crypto.randomBytes(8).toString('hex'), `GUIDANCE mẫu ${job.templateId}`)}
`
    : '';
  const extraNote = String(job.userNote || '').trim();
  const noteBlock = extraNote ? `
## Yêu cầu bổ sung của người dùng (ưu tiên áp dụng cho bố cục/màu/nhịp/chủ thể, vẫn giữ nguyên contract kỹ thuật AUTHORING)
"""
${extraNote}
"""
` : '';
  const contextBlock = planContextRule(planCtx);
  const researchBlock = researchContextRule(research);
  const styleLabel = job.kind === 'stick-scene'
    ? `stick-scene "${job.templateTitle || 'Stick Scene — Hoạt hình người que giải thích'}"`
    : `mẫu ${job.templateId} "${job.templateTitle}"`;
  return `# Việc: dựng 1 cảnh video từ ${styleLabel}

Mày là AI dựng cảnh. Thư mục làm việc hiện tại là thư mục job \`${job.id}\`.
Đầu ra: \`brief.json\`, \`scene/index.html\` (${FW}×${FH}${FW !== 1080 || FH !== 1920 ? ` — khung ${job.aspect}, xem mục "Khung" bên dưới` : ''}, ${D}s, 30fps) và \`scene/audio.json\` (nhạc + tiếng động), cùng phong cách mẫu, nội dung của người dùng.

## Nội dung người dùng (nguyên văn)
"""
${job.content}
"""
${screenLangRule(lang, picked.lang)}${noteBlock}${researchBlock}${contextBlock}
## Các bước (làm đúng thứ tự)
1. Đọc kỹ GUIDANCE (dưới) và AUTHORING (dưới).
2. Rút "ô nội dung" theo §3 của guidance từ nội dung người dùng. ${lang === 'en' ? 'Viết TIẾNG ANH (xem mục "Ngôn ngữ chữ trên màn").' : 'Viết tiếng Việt đủ dấu.'} Ô nào cần số thì TÍNH THẬT (ghi công thức + giả định). Ghi \`brief.json\`:
   \`{ "templateId": "${job.templateId}", "durationS": ${D}, "slots": { <tên ô>: <giá trị> }, "calc": { "formula": "...", "assumptions": "...", "checks": "..." }, "notes": "chỗ phải rút gọn/đoán" }\`
   Nội dung thiếu ô bắt buộc thì tự đặt hợp lý và ghi vào notes. Không bịa số liệu thực tế (giá, lãi suất thật) — dùng đúng số người dùng đưa, còn lại ghi "giả định".
3. Viết \`scene/index.html\` theo AUTHORING (khung bắt buộc, mọi khung là hàm của t, chỉ dùng ./lib, không gọi mạng) và GUIDANCE §4–§8. ${scaleNote}
4. Chạy bằng Bash (không dùng PowerShell): \`node ../../engine/preview.mjs scene -o preview.jpg\`
5. ${job.hasRef ? 'Mở `preview.jpg` và `ref-sheet.jpg` (video tham chiếu, cùng dạng lưới 4×4) đặt cạnh nhau.' : 'Mở `preview.jpg` (mẫu này không kèm ảnh tham chiếu: đối chiếu với mô tả §4–§7 của guidance).'} Trả lời từng câu §12 "Tự kiểm" (có/không) + soát: ${screenTextCheck(lang)}, số liệu khớp brief, không phần tử tràn khung, không chép chữ ví dụ của §3 vào video.
6. Câu nào "không" thì sửa rồi chạy lại bước 4. Tối đa ${full ? 2 : 1} vòng sửa.
7. Không cần render MP4 (hệ thống tự render sau khi mày xong). Kết thúc bằng 5–8 dòng: kết quả Tự kiểm vòng cuối, chỗ còn lệch.
${full ? '' : `
## Làm gọn (mỗi lượt gọi công cụ tốn token: càng ít lượt càng tốt)
- Mọi thứ cần đã có trong đề này${job.hasRef ? ' và `ref-sheet.jpg`' : ''}. KHÔNG ls / cat / glob / đọc file khác (scene.js, job.json, log…).
- Ghi \`brief.json\`, \`scene/index.html\`, \`scene/audio.json\` bằng 3 lệnh Write gửi CÙNG MỘT lượt.
- Sửa: gom MỌI chỗ sửa vào một lượt (nhiều Edit gửi cùng lúc; sửa quá 6 chỗ thì Write lại cả file), rồi preview lại 1 lần. Không chụp thêm khung lẻ trừ khi phải soát chữ nhỏ.
- Không viết lời giải thích dài giữa các bước.
`}
${guidanceBlock}
## Luật chung (áp cho mọi mẫu)
- **Không chép ví dụ**: cột ví dụ ở §3 của guidance chỉ cho biết dạng ô. Mọi chữ, tên, số trên video lấy từ nội dung người dùng; thiếu thì tự đặt theo nội dung đó, không dùng chữ ví dụ.
- **Thẻ kết thương hiệu**: nội dung có tên thương hiệu/kênh hoặc CTA mà §3 của guidance không có ô cho nó → đặt 1 dòng nhỏ trong ~1,5 giây cuối, dùng đúng kiểu chữ và bảng màu của mẫu, ở chỗ trống không che phần tử chính, không phá bố cục. Có ô sẵn (nhan_kenh, cta…) thì dùng ô đó, không thêm dòng.
- **Đổi chủ thể**: người dùng có thể đổi nhân vật/đồ vật của mẫu (cây → heo đất, mèo → chó…). Giữ nguyên chất liệu, bảng màu nền, bố cục, nhịp và SỐ trạng thái của chủ thể như mẫu. Màu riêng của chủ thể được đổi cho hợp, nhưng độ tương phản giữa các trạng thái (vd khoẻ/héo, đầy/rỗng) phải rõ như mẫu.
- **Đúng kỹ thuật**: frontmatter \`technique\` của guidance có \`three\` hoặc \`webgl-shader\` thì PHẢI dựng phần đó bằng Three.js / shader WebGL thật (./lib/vendor/three.module.js), không hạ xuống 2D phẳng. Chỉ được đổi nếu ghi rõ lý do trong brief.json (trường \`technique_note\`).
- Font: chỉ dùng font trong AUTHORING §4, theo bảng ánh xạ ở đó.
- **Âm thanh (bắt buộc)**: ghi kèm \`scene/audio.json\` theo AUTHORING §9 — thiếu file này video ra không tiếng. Chọn \`music.style\` hợp §9 "Âm thanh" của guidance; 6–15 sfx cho 8 giây (video dài hơn thì tăng theo tỉ lệ) đặt \`t\` đúng các mốc chuyển động mày vừa viết trong \`render(t)\`; \`voice\` chỉ khi frontmatter guidance có \`narration: true\`, mỗi câu ngắn, đọc xong trước mốc câu sau. Hệ thống tự trộn và ghép lúc render.
${audioRule(job.audio, job.content)}${ratioRule(job.aspect)}
Chỉ được: đọc/ghi/sửa file TRONG thư mục job này (đường dẫn tương đối \`./…\`), chạy đúng lệnh preview ở bước 4 (đối số chỉ trỏ vào \`scene\` và file trong thư mục job). Không đọc file ngoài thư mục job, không cài gì, không gọi mạng.${longNote}

${untrusted ? '' : `---
# GUIDANCE ${styleLabel}
${guidance}

`}---
# AUTHORING
${authoring}
`;
}

/**
 * Lọc guidance lấy phần mỹ thuật/nhịp/âm thanh thuần (loại bỏ §2 chọn mẫu, §3 bảng ô brief, §8 code nội bộ, §12 tự kiểm preview.jpg)
 * và dọn các tham chiếu nội bộ tới AUTHORING / ./lib / brief.json để dùng làm prompt độc lập bên ngoài.
 */
function cleanGuidanceForRaw(guidance, D) {
  const kept = sections(guidance).filter((s) => {
    if (!s.head) return false; // bỏ YAML frontmatter
    if (/^## (2|3|8|12)\.\s/.test(s.head)) return false;
    if (/^## 10\.\s/.test(s.head) && D <= 8) return false;
    return true;
  });
  return join(kept)
    .replace(/\s*\(AUTHORING\s*§[\d.]+\)/gi, '')
    .replace(/trong\s+AUTHORING\s*§[\d.]+/gi, '')
    .replace(/theo\s+AUTHORING\s*§[\d.]+/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Dựng PROMPT_RAW.md — prompt ĐỘC LẬP để dán thẳng vào các chat/video model bên ngoài tạo 1 video hoàn chỉnh.
 * Hoàn toàn KHÔNG chứa luật nội bộ của LumReels (AUTHORING, VideoScene, ./lib, brief.json…)
 * và KHÔNG BAO GIỜ được LumReels đọc hay áp dụng khi dựng/render cảnh.
 */
export function buildRawPrompt(job) {
  const picked = pickGuidance(job);
  const D = job.durationS || 8;
  const aspect = normRatio(job.aspect);
  const { width: FW, height: FH } = dimsOf(aspect);
  const lang = picked?.screen || screenLang(job);
  const planCtx = job?.id ? readJobContext(path.join(ROOT, 'jobs', job.id)) : null;
  const research = job?.id ? readJobResearch(path.join(ROOT, 'jobs', job.id)) : null;

  const lines = [
    `Hãy tạo một video hoàn chỉnh (${aspect}, ${FW}×${FH}, ${D} giây, 30fps) theo đúng bản thiết kế chi tiết dưới đây.`,
    '',
    '## 1. Chủ đề & Mục tiêu nội dung',
    String(job.content || '').trim(),
    '',
    '## 2. Thông số xuất video',
    `- **Tỉ lệ khung hình & độ phân giải:** ${aspect} (${FW}×${FH})`,
    `- **Thời lượng tổng:** ${D} giây (${fmt(D)}) · **FPS:** 30fps`,
    `- **Ngôn ngữ hiển thị & lời thoại:** ${lang === 'en' ? 'Tiếng Anh tự nhiên (English — mọi chữ trên màn và nhãn cố định đều bằng tiếng Anh)' : 'Tiếng Việt có dấu chuẩn xác (mọi chữ trên màn, tiêu đề, phụ đề đều bằng tiếng Việt rõ dấu)'}`,
    aspect === '9:16'
      ? '- **Vùng an toàn khung dọc (TikTok/Reels/Shorts):** giữ chữ và chi tiết chính trong khoảng 8%–82% chiều cao, chừa lề trái/phải ≥ 5% và tránh góc phải bên dưới để không bị nút giao diện che.'
      : '- **Vùng an toàn:** chừa lề đều các cạnh, không để chữ hoặc chủ thể chính bị cắt mép.',
  ];

  // Hướng phong cách riêng từ 01-style.json + userNote
  const styleBullets = [];
  if (job.templateTitle) styleBullets.push(`- **Phong cách tham chiếu:** ${job.templateTitle}`);
  if (planCtx?.style) {
    const s = planCtx.style;
    if (s.angle) styleBullets.push(`- **Góc tiếp cận:** ${s.angle}`);
    if (s.pacing) styleBullets.push(`- **Nhịp độ (Pacing):** ${s.pacing}`);
    if (s.background) styleBullets.push(`- **Bối cảnh / Background:** ${s.background}`);
    if (s.cameraStyle) styleBullets.push(`- **Phong cách góc máy:** ${s.cameraStyle}`);
    if (s.mood) styleBullets.push(`- **Tông cảm xúc:** ${s.mood}`);
    if (s.styleNote) styleBullets.push(`- **Lưu ý hình ảnh & màu sắc:** ${s.styleNote}`);
  }
  if (job.userNote && job.userNote !== planCtx?.style?.styleNote) {
    styleBullets.push(`- **Yêu cầu bổ sung:** ${String(job.userNote).trim()}`);
  }
  if (styleBullets.length) {
    lines.push('', '## 3. Định hướng mỹ thuật & đạo diễn', ...styleBullets);
  }

  // Kết quả research riêng (nếu người dùng đã nộp)
  if (research?.hasAny && research.items?.length) {
    lines.push('', '## 4. Thông số & định hướng chuyên sâu đã nghiên cứu riêng cho video này');
    for (const item of research.items) {
      lines.push(`### ${item.title}`, '```json', JSON.stringify(item.data, null, 2), '```');
    }
  }

  // Kịch bản phân cảnh chi tiết (nếu có 02-script.json)
  if (planCtx?.script?.scenes?.length) {
    lines.push('', `## Kịch bản phân cảnh chi tiết (tổng ${planCtx.script.durationS || D} giây)`);
    for (const sc of planCtx.script.scenes) {
      lines.push(`### Cảnh ${sc.scene ?? ''} (${sc.fromS}s → ${sc.toS}s)`);
      if (sc.visual) lines.push(`- **Hình ảnh & chuyển động:** ${sc.visual}`);
      if (sc.camera) lines.push(`- **Góc máy:** ${sc.camera}`);
      if (sc.emphasis) lines.push(`- **Điểm nhấn:** ${sc.emphasis}`);
      if (sc.slots && Object.keys(sc.slots).length) {
        const textLines = Object.entries(sc.slots).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' · ');
        lines.push(`- **Chữ hiển thị trên màn hình:** ${textLines}`);
      }
      if (sc.narration) lines.push(`- **Lời thoại (Voiceover):** "${sc.narration}"`);
    }
  }

  // Thiết kế âm thanh
  lines.push('', '## Âm thanh (Voiceover, Nhạc nền & SFX)');
  if (planCtx?.audio) {
    const a = planCtx.audio;
    lines.push(`- **Nhạc nền:** ${a.music ? `phong cách ${a.music.style} (âm lượng nền nhẹ hơn giọng đọc, tự hạ khi có thoại)` : 'Không dùng nhạc nền'}`);
    lines.push(`- **Giọng đọc:** ${a.voice ? `${a.voice.id} (${a.voice.lang === 'en' ? 'tiếng Anh' : 'tiếng Việt'}${a.voice.speed ? `, tốc độ đọc ${a.voice.speed}x` : ''}), khớp đúng các câu lời thoại ở từng cảnh` : 'Không có giọng đọc'}`);
    if (a.sfx?.enabled === false) {
      lines.push('- **Hiệu ứng tiếng động (SFX):** Tắt');
    } else if (Array.isArray(a.sfx?.cues) && a.sfx.cues.length) {
      lines.push('- **Hiệu ứng tiếng động (SFX) theo mốc chuyển động:**');
      for (const c of a.sfx.cues) {
        lines.push(`  - ${typeof c.t === 'number' ? `${c.t}s` : 'Đúng mốc'}: \`${c.sfx}\` — ${c.when}`);
      }
    }
  } else {
    const a = job.audio || {};
    lines.push(`- **Nhạc nền:** ${a.music === 'none' ? 'Không dùng nhạc nền' : (a.music && a.music !== 'auto' ? `phong cách ${a.music}` : 'Chọn nhạc nền phù hợp phong cách và nhịp video')}`);
    lines.push(`- **Giọng đọc:** ${a.voice === 'none' ? 'Không có giọng đọc' : (a.voice && a.voice !== 'auto' ? `Giọng ${a.voice}, rõ ràng và khớp nhịp hình` : 'Giọng đọc tự nhiên khớp nhịp hình (nếu phong cách có lời thoại)')}`);
    lines.push(`- **Hiệu ứng tiếng động (SFX):** ${a.sfx === false ? 'Không dùng SFX' : 'Chèn SFX đúng các mốc chuyển cảnh, hiện chữ và điểm nhấn hành động'}`);
  }

  // Tinh hoa phong cách từ guidance (đã lọc sạch phần kỹ thuật nội bộ)
  if (picked?.md) {
    const cleaned = cleanGuidanceForRaw(picked.md, D);
    if (cleaned) {
      lines.push('', '## Tham chiếu phong cách hình ảnh, bố cục & chuyển động', cleaned);
    }
  }

  lines.push(
    '',
    '## Yêu cầu hoàn thiện',
    '- Bắt đầu có điểm thu hút thị giác ngay từ giây 0.0 (không mở đầu bằng màn hình đen/trống).',
    '- Giữ đồng nhất phong cách hình ảnh, ánh sáng, màu sắc và kiểu chữ xuyên suốt toàn bộ video.',
    '- Mọi chữ trên màn hình phải rõ nét, đủ độ tương phản, không bị cắt mép hay đè lên chủ thể chính.',
    '- Đồng bộ chặt chẽ giữa hình ảnh chuyển động, chữ hiển thị, lời thoại và hiệu ứng âm thanh.',
    '',
  );

  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

