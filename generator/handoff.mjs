// Bàn giao (handoff): người dùng tự cầm prompt sang chatbot (ChatGPT / Gemini / Claude.ai / model chạy máy)
// hoặc agent ngoài (Claude Code / Codex / Cursor… ở cửa sổ khác) rồi mang kết quả về.
//  - writeHandoff: xuất prompt + HANDOFF.md (hướng dẫn từng bước, đường dẫn đầy đủ) cho bước dựng cảnh hoặc sửa cảnh.
//  - collectHandoff: tự tìm kết quả (external-reply.txt có nội dung, hoặc scene/index.html vừa được agent ngoài ghi mới),
//    kiểm tĩnh, chụp preview.jpg rồi dừng ở waiting_review.
// Dùng chung cho CLI (cli.mjs, cli-hitl.mjs) và MCP (mcp/server.mjs).
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, readJob, jobDir, jobPaths, readPrompt, readSceneBundle, submitScene, submitExternalScene, previewAndHold, markHandoff, closeHandoff, jobActive, logTo,
} from './jobs.mjs';
import { validateAudioSpec } from '../engine/audio/mix.mjs';

const REPLY = 'external-reply.txt';

/** Ghi PROMPT.external.md (bản cho chatbot không có quyền ghi file) + tạo sẵn file trống để dán câu trả lời. */
export function writeExternalPromptFile(id) {
  const dir = jobDir(id);
  const { externalPrompt, hasRef } = readPrompt(id);
  const outFile = path.join(dir, 'PROMPT.external.md');
  fs.writeFileSync(outFile, externalPrompt);
  const replyFile = path.join(dir, REPLY);
  if (!fs.existsSync(replyFile)) fs.writeFileSync(replyFile, '');
  return { outFile, replyFile, externalPrompt, hasRef, refFile: hasRef ? path.join(dir, 'ref-sheet.jpg') : null };
}

/** Ghi REVISE.external.md (prompt sửa cảnh hiện tại theo góp ý) + file trống để dán câu trả lời. */
export function writeExternalReviseFile(id, feedback = '') {
  const dir = jobDir(id);
  const b = readSceneBundle(id, { feedback });
  const outFile = path.join(dir, 'REVISE.external.md');
  fs.writeFileSync(outFile, b.externalRevisePrompt);
  const replyFile = path.join(dir, REPLY);
  if (!fs.existsSync(replyFile)) fs.writeFileSync(replyFile, '');
  return {
    outFile, replyFile, prompt: b.externalRevisePrompt,
    previewFile: b.hasPreview ? path.join(dir, 'preview.jpg') : null,
    refFile: b.hasRef ? path.join(dir, 'ref-sheet.jpg') : null,
  };
}

const kb = (s) => `~${Math.max(1, Math.round(Buffer.byteLength(String(s), 'utf8') / 1024))} KB`;
const q = (p) => `\`${p}\``;

/** stage 'auto': đã có cảnh → sửa cảnh, chưa có → dựng cảnh. */
function resolveStage(id, stage) {
  if (stage === 'create' || stage === 'revise') return stage;
  return fs.existsSync(jobPaths(id).sceneHtml) ? 'revise' : 'create';
}

/** Nội dung HANDOFF.md: 2 cách chạy (chatbot / agent ghi file), chỗ đặt file, cách mang về, bước sau. */
function buildGuide(job, stage, f) {
  const id = job.id;
  const dir = jobDir(id);
  const revise = stage === 'revise';
  const cli = `node "${path.join(ROOT, 'cli.mjs')}"`;
  const L = [];
  L.push(`# Bàn giao job ${id}: ${revise ? 'sửa cảnh' : 'dựng cảnh'} bằng AI bên ngoài`, '');
  L.push(`Mẫu ${job.templateId} "${job.templateTitle}" · ${job.durationS}s · khung ${job.aspect || '9:16'}${revise && f.feedback ? ` · góp ý: "${f.feedback}"` : ''}`);
  L.push(`Thư mục job: ${q(dir)}`, '');
  L.push('Chọn MỘT trong hai cách dưới đây.', '');

  L.push('## Cách A: Chatbot (ChatGPT, Gemini, Claude.ai, model chạy trên máy…)', '');
  L.push(`1. Mở file prompt ${q(f.promptFile)} (${f.size}), copy TOÀN BỘ rồi dán vào khung chat${f.copied ? ' (đã copy sẵn vào clipboard, chỉ cần dán)' : ''}.`);
  L.push('   Chatbot báo quá dài thì đính kèm nguyên file thay vì dán.');
  const imgs = [];
  if (revise && f.previewFile) imgs.push(`${q(f.previewFile)} (cảnh hiện tại, lưới 16 khung)`);
  if (f.refFile) imgs.push(`${q(f.refFile)} (video mẫu gốc, để AI bắt đúng màu và bố cục)`);
  if (imgs.length) L.push(`2. Đính kèm ảnh: ${imgs.join(' và ')}.`);
  else L.push('2. Mẫu này không có ảnh tham chiếu, bỏ qua bước đính kèm.');
  L.push(revise
    ? '3. Gửi. AI sẽ trả về 1 khối ```html (toàn bộ scene/index.html mới), có thể kèm 1 khối ```json (audio.json).'
    : '3. Gửi. AI sẽ trả về 3 khối code: ```json (brief.json), ```json (audio.json), ```html (scene/index.html).');
  L.push('   Câu trả lời bị cắt giữa chừng thì nhắn: "Viết lại TOÀN BỘ khối html, không giải thích".');
  L.push(`4. Copy NGUYÊN câu trả lời (cả chữ lẫn code, không cần tự tách) dán vào ${q(f.replyFile)} rồi lưu file.`);
  L.push('   LumReels tự tách từng khối và đặt vào đúng chỗ. Hoặc dán thẳng câu trả lời vào cuộc chat với AI của LumReels cũng được.', '');

  L.push('## Cách B: AI agent tự ghi được file (Claude Code, Codex CLI, Cursor, Gemini CLI… ở cửa sổ khác)', '');
  L.push(`1. Mở terminal ở thư mục job: \`cd "${dir}"\` rồi chạy agent (vd \`claude\`).`);
  L.push(revise
    ? '2. Gõ cho agent: "Đọc REVISE.external.md. Đừng trả code trong chat: sửa trực tiếp scene/index.html (và scene/audio.json nếu mốc thời gian đổi), rồi chạy `node ../../engine/preview.mjs scene -o preview.jpg` để tự kiểm."'
    : '2. Gõ cho agent: "Đọc PROMPT.md và làm đúng theo các bước trong đó."');
  L.push('3. Agent tự ghi file vào đúng chỗ (tự chép tay từ nơi khác thì cũng đặt đúng các đường dẫn này):');
  if (!revise) L.push(`   - brief.json → ${q(path.join(dir, 'brief.json'))}`);
  L.push(`   - index.html → ${q(path.join(dir, 'scene', 'index.html'))}`);
  L.push(`   - audio.json → ${q(path.join(dir, 'scene', 'audio.json'))}${revise ? ' (chỉ khi đổi âm thanh)' : ''}`, '');

  L.push('## Xong thì mang kết quả về', '');
  L.push(`- Trong cuộc chat với AI của LumReels: nói "xong rồi" (hoặc "nộp job ${id}"), AI sẽ gọi tool \`collect_handoff\`.`);
  L.push(`- Hoặc tự chạy: \`${cli} submit ${id}\``);
  L.push(`LumReels tự tìm kết quả (${REPLY} có nội dung, hoặc scene/index.html vừa ghi mới), kiểm tĩnh, chụp preview.jpg 16 khung và kiểm font.`);
  L.push('Bị từ chối thì bạn nhận danh sách lỗi: dán danh sách đó lại cho AI bên kia sửa, rồi nộp lại.', '');

  L.push('## Sau khi có preview', '');
  L.push(`- Ưng ý: nói "render" (hoặc \`${cli} render ${id}\`) → ra ${q(path.join(dir, 'out.mp4'))}`);
  L.push(`- Muốn sửa tiếp: nói góp ý cho AI của LumReels sửa, hoặc lấy hướng dẫn bàn giao vòng sửa: \`${cli} handoff ${id} --revise "góp ý"\``);
  return L.join('\n') + '\n';
}

/**
 * Xuất prompt + HANDOFF.md cho 1 job. stage: 'auto' | 'create' | 'revise'. copy: hàm chép clipboard (CLI/MCP truyền vào) hoặc null.
 * Trả { stage, guide, guideFile, promptFile, replyFile, refFile, previewFile, copied }.
 */
export function writeHandoff(id, { stage = 'auto', feedback = '', copy = null } = {}) {
  const job = readJob(id);
  if (!job) throw new Error('Không thấy job ' + id);
  const st = resolveStage(id, stage);
  if (st === 'revise' && !fs.existsSync(jobPaths(id).sceneHtml)) throw new Error('Job chưa có scene/index.html để sửa: bàn giao bước dựng cảnh trước');
  const fb = String(feedback || '').trim().slice(0, 3000);
  const ext = st === 'revise' ? writeExternalReviseFile(id, fb) : writeExternalPromptFile(id);
  const promptText = st === 'revise' ? ext.prompt : ext.externalPrompt;
  const copied = typeof copy === 'function' ? !!copy(promptText) : false;
  const updated = markHandoff(id, { stage: st });
  const info = {
    stage: st, feedback: fb, promptFile: ext.outFile, replyFile: ext.replyFile, refFile: ext.refFile || null,
    previewFile: ext.previewFile || null, size: kb(promptText), copied,
  };
  const guide = buildGuide(updated, st, info);
  const guideFile = path.join(jobDir(id), 'HANDOFF.md');
  fs.writeFileSync(guideFile, guide);
  return { jobId: id, ...info, guide, guideFile };
}

/** Agent ngoài đã ghi thẳng scene/: kiểm tĩnh index.html (+ audio.json nếu có) tại chỗ. */
function checkInPlace(id) {
  const dir = jobDir(id);
  const html = fs.readFileSync(path.join(dir, 'scene', 'index.html'), 'utf8');
  const r = submitScene(id, html); // ghi lại chính nó: chép ./lib + kiểm tĩnh như engine (brief.json agent ghi sẵn thì giữ nguyên)
  if (!r.ok) return r;
  let audioWarning = null;
  const af = path.join(dir, 'scene', 'audio.json');
  if (fs.existsSync(af)) {
    try { validateAudioSpec(JSON.parse(fs.readFileSync(af, 'utf8'))); } catch (e) { audioWarning = `scene/audio.json lỗi (${e.message}): render sẽ dùng nhạc mặc định của mẫu`; }
  } else {
    audioWarning = 'chưa có scene/audio.json: render sẽ dùng nhạc mặc định của mẫu, không có sfx';
  }
  return { ...r, audioSaved: fs.existsSync(af) && !audioWarning, audioWarning };
}

/**
 * Nhận kết quả bàn giao về. file: đường dẫn file câu trả lời (mặc định jobs/<id>/external-reply.txt).
 * Thứ tự: file câu trả lời có nội dung → tách + kiểm; không thì scene/index.html mới hơn lúc bàn giao → kiểm tại chỗ.
 * Thành công → chụp preview.jpg, dừng ở waiting_review. Trả { ok, source, errors?, warnings?, audioWarning?, job? }.
 */
export async function collectHandoff(id, { file = null, preview = true } = {}) {
  const job = readJob(id);
  if (!job) throw new Error('Không thấy job ' + id);
  if (jobActive(id)) throw new Error('Job đang chạy, chờ xong rồi nộp lại');
  const dir = jobDir(id);
  const defReply = path.join(dir, REPLY);
  const replyFile = file ? path.resolve(file) : defReply;
  if (file && !fs.existsSync(replyFile)) throw new Error('Không thấy file ' + replyFile);
  const raw = fs.existsSync(replyFile) ? fs.readFileSync(replyFile, 'utf8') : '';
  const html = jobPaths(id).sceneHtml;
  let source = null;
  let r;
  if (raw.trim()) {
    source = 'reply';
    r = submitExternalScene(id, { raw });
    if (r.ok && replyFile === defReply) fs.writeFileSync(defReply, ''); // đã nhận: xoá để vòng sửa sau không nộp nhầm bản cũ
  } else if (fs.existsSync(html) && fs.statSync(html).mtimeMs > (job.handoff?.sceneMtime || 0)) {
    source = 'in_place';
    r = checkInPlace(id);
  }
  if (!source) {
    return {
      ok: false, source: null,
      errors: [`Chưa thấy kết quả: ${replyFile} đang trống và scene/index.html chưa được ghi mới kể từ lúc bàn giao.`],
      hint: `Dán câu trả lời của chatbot vào ${replyFile} rồi lưu, hoặc để agent ngoài ghi ${html}.`,
    };
  }
  if (!r.ok) {
    logTo(job)(`nộp kết quả bàn giao bị từ chối (${r.errors?.length || 0} lỗi)`);
    return { ...r, source, replyFile };
  }
  closeHandoff(id);
  const out = { ok: true, source, warnings: r.warnings || [], audioSaved: !!r.audioSaved, audioWarning: r.audioWarning || null };
  if (!preview) return { ...out, job: readJob(id) };
  const done = await previewAndHold(id, {
    revision: { by: 'external', note: source === 'reply' ? 'Nộp câu trả lời của chatbot ngoài' : 'Agent ngoài ghi thẳng scene/' },
  });
  return { ...out, job: done };
}
