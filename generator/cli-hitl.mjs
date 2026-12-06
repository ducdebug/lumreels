// Tiện ích Human-in-the-loop trên Terminal cho cli.mjs:
//  - Copy Unicode (đủ dấu tiếng Việt) vào clipboard Windows / macOS / Linux
//  - Mở nhanh file (preview.jpg, PROMPT.md…) bằng trình mặc định của HĐH
//  - Vòng hỏi đáp tương tác 2 chặng: Duyệt Prompt → Duyệt Preview & Sửa cảnh → Render MP4
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import {
  readJob, jobPaths, jobDir, readPrompt, approvePrompt, runJob, setUserNote, promptEditedByHand,
  previewAndHold, reviseJob, renderJob, resolveMode, MODES,
} from './jobs.mjs';
import { formatIssueLines } from './hitl.mjs';
import { writeHandoff, collectHandoff } from './handoff.mjs';
import { MODEL_CHOICES } from './config.mjs';
import { planStart, planStep, planFinalize, planResearchInit, planResearchCollect, rankStyleCandidates, extractGuidanceForScripting } from './plan.mjs';
import { defaultResearchFactors } from './research.mjs';
import { readJobContext } from './prompt.mjs';
import { resolveRewriteEngine, runTextAi } from './rewrite.mjs';
import { detectLang } from '../engine/audio/voice.mjs';
import { audioOptions, styleFromGuidance, VIENEU_VOICES, KOKORO_VOICES } from '../engine/audio/prefs.mjs';
import { readGuidance } from '../packs/registry.mjs';

export { writeExternalPromptFile, writeExternalReviseFile } from './handoff.mjs';

/** Chép chuỗi vào clipboard hệ thống (Windows clip.exe nhận UTF-16LE có BOM để giữ nguyên dấu tiếng Việt). */
export function copyClipboard(text) {
  try {
    if (process.platform === 'win32') {
      const buf = Buffer.from('\uFEFF' + String(text), 'utf16le');
      const r = spawnSync('clip.exe', [], { input: buf, windowsHide: true });
      return r.status === 0;
    }
    if (process.platform === 'darwin') {
      const r = spawnSync('pbcopy', [], { input: Buffer.from(String(text), 'utf8') });
      return r.status === 0;
    }
    for (const [bin, args] of [['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']], ['wl-copy', []]]) {
      const r = spawnSync(bin, args, { input: Buffer.from(String(text), 'utf8') });
      if (r.status === 0) return true;
    }
  } catch { /* bỏ qua nếu máy headless không có clipboard */ }
  return false;
}

/** Mở file bằng ứng dụng mặc định trên máy (ảnh preview.jpg, trình soạn thảo…). */
export function openInOs(file) {
  const f = path.resolve(file);
  if (!fs.existsSync(f)) return false;
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', f], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [f], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [f], { detached: true, stdio: 'ignore' }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

/** Thụt lề 2 ô cho hướng dẫn bàn giao khi in trong menu tương tác. */
const indentGuide = (g) => ['', ...g.split(/\r?\n/)].map((l) => (l ? '  ' + l : l)).join('\n');

function lineCount(txt) { return txt ? txt.split(/\r?\n/).length : 0; }

/** Chờ người dùng mang kết quả bàn giao về (file câu trả lời hoặc agent ngoài ghi thẳng scene/) rồi nộp + chụp preview. */
async function collectExternalSubmission(rl, id, defaultReplyFile) {
  for (;;) {
    const ans = (await rl.question(`  Xong thì bấm Enter (đọc ${defaultReplyFile} hoặc scene/index.html agent vừa ghi), gõ đường dẫn file khác, hoặc "b" để quay lại: `)).trim();
    if (ans.toLowerCase() === 'b') return null;
    let res;
    try {
      res = await collectHandoff(id, { file: ans ? ans.replace(/^"(.*)"$/, '$1') : null });
    } catch (e) {
      console.log(`  ! ${e.message}`);
      continue;
    }
    if (!res.ok) {
      console.log(res.source ? '  ! Cảnh bị engine từ chối (kiểm tĩnh), dán các lỗi này lại cho AI bên kia sửa:' : '  ! Chưa nộp được:');
      for (const err of res.errors || []) console.log('    - ' + err);
      continue;
    }
    for (const w of res.warnings || []) console.log('  Cảnh báo kiểm tĩnh: ' + w);
    if (res.audioWarning) console.log('  Cảnh báo âm thanh: ' + res.audioWarning);
    console.log(`  ✓ Đã nhận cảnh (${res.source === 'reply' ? 'từ file câu trả lời' : 'agent ngoài ghi thẳng scene/'}) và chụp preview 16 khung.`);
    return res.job;
  }
}

/**
 * Chạy vòng tương tác trên terminal cho 1 job.
 * - stopPrompt: dừng hỏi ở bước Prompt (nếu job chưa có scene hoặc đang ở waiting_prompt)
 * - stopPreview: dừng hỏi ở bước Preview trước khi render MP4
 */
export async function interactiveHitl(id, { stopPrompt = true, stopPreview = true } = {}) {
  let job = readJob(id);
  if (!job) throw new Error('Không thấy job ' + id);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const p = jobPaths(id);
    const hasSceneInitially = fs.existsSync(p.sceneHtml);

    // ==================== CHẶNG 1: DUYỆT PROMPT ====================
    if (stopPrompt && (job.status === 'waiting_prompt' || (!hasSceneInitially && ['queued', 'waiting_agent'].includes(job.status)))) {
      for (;;) {
        job = readJob(id);
        const pr = readPrompt(id);
        const effEngine = resolveMode(job.mode === 'manual' ? 'auto' : job.mode);
        const aiDesc = effEngine === 'manual'
          ? 'chưa cấu hình API/Claude Code trên máy (dùng lựa chọn [3] chatbot / agent khác)'
          : `${effEngine} · model ${job.model?.alias || 'auto'}`;

        console.log(`\n── BƯỚC 1: DUYỆT PROMPT · job ${job.id} (mẫu ${job.templateId} "${job.templateTitle}" · ${job.durationS}s · ${job.aspect || '9:16'}) ──`);
        console.log(`  Prompt gốc  : ${p.prompt}  (${lineCount(pr.prompt)} dòng)`);
        if (job.userNote) console.log(`  Dặn thêm    : "${job.userNote}"`);
        if (pr.hasRef) console.log(`  Ảnh mẫu gốc : ${path.join(p.dir, 'ref-sheet.jpg')}`);
        console.log(`  AI hệ thống : ${aiDesc}`);
        console.log('');
        console.log('  [1] Gửi prompt này cho AI hệ thống chạy');
        console.log('  [2] Tự sửa PROMPT.md (mở file / chờ bạn sửa xong rồi nạp lại)');
        console.log('  [3] Tự chạy ở chatbot / agent khác (xuất prompt + hướng dẫn từng bước, copy clipboard → mang kết quả về)');
        console.log('  [4] Thêm / đổi lời dặn bổ sung cho AI (dựng lại PROMPT.md)');
        console.log('  [5] Đổi chế độ AI / model (api | claude · auto | opus | sonnet | haiku)');
        console.log(`  [q] Dừng tại đây (chạy tiếp sau: node cli.mjs hitl ${job.id})`);

        const pick = ((await rl.question('Chọn [1/2/3/4/5/q] (Enter = 1): ')).trim() || '1').toLowerCase();

        if (pick === 'q') {
          console.log(`Đã giữ job ở trạng thái ${job.status}. Tiếp tục bất cứ lúc nào: node cli.mjs hitl ${job.id}`);
          return readJob(id);
        }
        if (pick === '2') {
          openInOs(p.prompt);
          await rl.question(`  Hãy chỉnh sửa và lưu file ${p.prompt}, xong bấm Enter… `);
          const updated = fs.readFileSync(p.prompt, 'utf8');
          console.log(`  ✓ Đã đọc lại PROMPT.md (${lineCount(updated)} dòng, ${updated.length} ký tự).`);
          continue;
        }
        if (pick === '4') {
          const note = (await rl.question(`  Nhập lời dặn bổ sung (bỏ trống để xoá lời dặn cũ): `)).trim();
          let force = false;
          if (promptEditedByHand(id)) {
            const a = ((await rl.question('  ! PROMPT.md đã được sửa tay, dựng lại sẽ mất phần sửa đó. Vẫn dựng lại? [y/n] (Enter = n): ')).trim() || 'n').toLowerCase();
            if (a !== 'y' && a !== 'c') continue;
            force = true;
          }
          try { setUserNote(id, note, { force }); } catch (e) { console.log('  ! ' + e.message); continue; }
          console.log('  ✓ Đã dựng lại PROMPT.md kèm lời dặn mới.');
          continue;
        }
        if (pick === '5') {
          const m = (await rl.question(`  Chế độ AI (auto | api | claude, Enter giữ "${job.mode === 'manual' ? 'auto' : job.mode}"): `)).trim().toLowerCase();
          const md = (await rl.question(`  Model (auto | opus | sonnet | haiku, Enter giữ "${job.model?.choice || 'auto'}"): `)).trim().toLowerCase();
          if (m && !MODES.includes(m)) { console.log('  ! Chế độ không hợp lệ.'); continue; }
          if (md && !MODEL_CHOICES.includes(md) && !/^claude-[\w.-]+$/.test(md)) { console.log('  ! Model không hợp lệ.'); continue; }
          approvePrompt(id, { mode: m || (job.mode === 'manual' ? 'auto' : job.mode), model: md || undefined, hitlPreview: stopPreview });
          // giữ lại waiting_prompt để người dùng xem lại rồi bấm [1]
          const f = path.join(p.dir, 'job.json');
          const cur = JSON.parse(fs.readFileSync(f, 'utf8'));
          cur.status = 'waiting_prompt';
          fs.writeFileSync(f, JSON.stringify(cur, null, 2));
          continue;
        }
        if (pick === '3') {
          const h = writeHandoff(id, { stage: 'create', copy: copyClipboard });
          console.log(indentGuide(h.guide));
          console.log(`  (Hướng dẫn này đã lưu ở ${h.guideFile})`);
          const after = await collectExternalSubmission(rl, id, h.replyFile);
          if (!after) continue; // người dùng chọn "b" quay lại
          job = after;
          break;
        }
        if (pick === '1') {
          const useMode = job.mode === 'manual' ? 'auto' : job.mode;
          if (resolveMode(useMode) === 'manual') {
            console.log('  ! Máy chưa cấu hình ANTHROPIC_API_KEY (.env) hoặc Claude Code CLI. Hãy chọn [3] để tự chạy ở chatbot / agent khác.');
            continue;
          }
          approvePrompt(id, { mode: useMode, hitlPreview: stopPreview });
          console.log(`\n  → Đang gửi prompt cho AI (${resolveMode(useMode)})…`);
          job = await runJob(id, { force: true });
          if (job.status === 'error') {
            console.log(`  ! Lỗi khi sinh cảnh: ${job.error}`);
            const retry = ((await rl.question('  Quay lại menu Prompt để sửa/thử lại? [y/n] (Enter = y): ')).trim() || 'y').toLowerCase();
            if (retry === 'y' || retry === 'c') continue;
            return job;
          }
          break;
        }
        console.log('  ! Lựa chọn không hợp lệ.');
      }
    }

    // Nếu không dừng duyệt preview (hoặc job đã render xong luôn), kết thúc
    job = readJob(id);
    if (!stopPreview && job.status === 'done') return job;

    // Nếu job đã có scene/index.html nhưng chưa có preview waiting_review (vd gọi `cli hitl <id>` trên job cũ)
    if (fs.existsSync(p.sceneHtml) && job.status !== 'waiting_review' && stopPreview) {
      console.log('  → Đang chụp preview.jpg + kiểm font…');
      job = await previewAndHold(id);
    }

    // ==================== CHẶNG 2: DUYỆT PREVIEW & SỬA CẢNH ====================
    while (job && (job.status === 'waiting_review' || fs.existsSync(p.sceneHtml))) {
      job = readJob(id);
      const hasAudio = fs.existsSync(path.join(p.scene, 'audio.json'));
      const issues = formatIssueLines(job.previewFonts || [], job.previewErrors || []);

      console.log(`\n── BƯỚC 2: DUYỆT PREVIEW 16 KHUNG · job ${job.id} ──`);
      console.log(`  Preview 16 khung : ${fs.existsSync(p.preview) ? p.preview : '(chưa chụp được)'}`);
      console.log(`  Cảnh HTML        : ${p.sceneHtml}`);
      console.log(`  Âm thanh         : ${hasAudio ? path.join(p.scene, 'audio.json') : '(chưa có audio.json — sẽ dùng nhạc mẫu mặc định)'}`);
      if (job.reviseError) console.log(`  ! Lần sửa vừa rồi lỗi: ${job.reviseError}`);
      if (issues.length) {
        console.log(`  ! Cảnh báo kỹ thuật (${issues.length}):`);
        for (const l of issues) console.log('   ' + l);
      } else {
        console.log('  Kiểm font/shader : OK (0 cảnh báo)');
      }
      console.log('');
      console.log('  [1] Duyệt → Render MP4 ngay');
      console.log('  [2] Gõ lời góp ý để AI hệ thống sửa lại cảnh (rồi chụp lại preview)');
      console.log('  [3] Sửa bằng chatbot / agent khác (xuất prompt sửa + hướng dẫn từng bước → mang bản sửa về)');
      console.log('  [4] Mở xem ảnh preview.jpg trên máy');
      console.log('  [5] Đã tự sửa tay scene/index.html → Chụp lại preview.jpg');
      console.log(`  [q] Dừng tại đây (render sau: node cli.mjs render ${job.id} · mở lại: node cli.mjs hitl ${job.id})`);

      const pick = ((await rl.question('Chọn [1/2/3/4/5/q] (Enter = 1): ')).trim() || '1').toLowerCase();

      if (pick === 'q') {
        console.log(`Đã giữ job ở trạng thái ${job.status}. Render bất cứ lúc nào: node cli.mjs render ${job.id}`);
        return readJob(id);
      }
      if (pick === '4') {
        if (!openInOs(p.preview)) console.log(`  ! Không mở tự động được, hãy mở file: ${p.preview}`);
        else console.log(`  ✓ Đã mở ${p.preview}`);
        continue;
      }
      if (pick === '5') {
        console.log('  → Đang chụp lại preview.jpg + kiểm font…');
        job = await previewAndHold(id, { revision: { by: 'user', note: 'Sửa tay scene/index.html' } });
        continue;
      }
      if (pick === '2') {
        const eff = resolveMode(job.mode === 'manual' ? 'auto' : job.mode);
        if (eff === 'manual') {
          console.log('  ! Máy chưa cấu hình ANTHROPIC_API_KEY hoặc Claude Code. Hãy chọn [3] để sửa bằng chatbot / agent khác.');
          continue;
        }
        const fb = (await rl.question('  Lời góp ý sửa cảnh (Enter rỗng = huỷ): ')).trim();
        if (!fb) continue;
        console.log(`  → Nhờ AI (${eff}) sửa cảnh và chụp lại preview…`);
        job = await reviseJob(id, { feedback: fb });
        continue;
      }
      if (pick === '3') {
        const fb = (await rl.question('  Lời góp ý cần sửa (Enter = chỉ sửa các cảnh báo kỹ thuật nếu có): ')).trim();
        const h = writeHandoff(id, { stage: 'revise', feedback: fb, copy: copyClipboard });
        console.log(indentGuide(h.guide));
        console.log(`  (Hướng dẫn này đã lưu ở ${h.guideFile})`);
        const after = await collectExternalSubmission(rl, id, h.replyFile);
        if (after) job = after;
        continue;
      }
      if (pick === '1') {
        console.log('\n  → Đang render MP4…');
        job = await renderJob(id);
        return job;
      }
      console.log('  ! Lựa chọn không hợp lệ.');
    }
    return readJob(id);
  } finally {
    rl.close();
  }
}

function parseJsonBlock(text) {
  const m = String(text || '').match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = m ? m[1] : String(text || '');
  const s = raw.indexOf('{');
  const a = raw.indexOf('[');
  const start = s >= 0 && (a < 0 || s < a) ? s : a;
  if (start < 0) return null;
  try { return JSON.parse(raw.slice(start)); } catch { return null; }
}

async function suggestTopStyles(topic, candidates, { ratio, durationS } = {}) {
  const fallback = candidates.slice(0, 3).map((c) => ({
    id: c.id,
    kind: c.kind || (c.id === 'stick-scene' ? 'stick-scene' : 'template'),
    name: c.name,
    aspect: ratio || c.aspect || '9:16',
    durationS: durationS || (c.kind === 'stick-scene' ? 15 : Math.max(c.durationS || 8, 12)),
    angle: c.blurb || (c.fit && c.fit[0]) || `Trình bày chủ đề "${topic.slice(0, 60)}" theo phong cách ${c.name}`,
  }));
  if (!resolveRewriteEngine('auto')) return fallback;
  try {
    const pool = candidates.slice(0, 15).map((c) => ({
      id: c.id, kind: c.kind, name: c.name, genre: c.genre, aspect: c.aspect, durationS: c.durationS,
      fit: c.fit, notFit: c.notFit,
    }));
    const prompt = `Chọn ra ĐÚNG 3 style hợp nhất cho chủ đề video: "${topic}".
Tránh mẫu có mục notFit xung đột với chủ đề. Sắp xếp từ hợp nhất (#1 = Mặc định) xuống #3.
Ứng viên:
${JSON.stringify(pool, null, 2)}

Trả về CHỈ 1 mảng JSON gồm 3 phần tử dạng:
[{"id":"008","kind":"template","aspect":"9:16","durationS":16,"angle":"1 câu ngắn giải thích ý tưởng hình ảnh cho chủ đề này"}]`;
    const r = await runTextAi(prompt);
    const parsed = parseJsonBlock(r.text);
    if (!Array.isArray(parsed) || !parsed.length) return fallback;
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const picked = [];
    for (const item of parsed) {
      const c = byId.get(String(item.id || '').trim());
      if (!c || picked.some((x) => x.id === c.id)) continue;
      picked.push({
        id: c.id,
        kind: c.kind,
        name: c.name,
        aspect: ratio || item.aspect || c.aspect || '9:16',
        durationS: durationS || Number(item.durationS) || c.durationS || 12,
        angle: String(item.angle || c.blurb || '').trim(),
      });
      if (picked.length === 3) break;
    }
    return picked.length >= 2 ? picked : fallback;
  } catch {
    return fallback;
  }
}

async function draftScript(topic, style, guidanceSections, feedback = '', prevScript = null) {
  const dur = style.durationS || 12;
  const half = Math.max(3, Math.round(dur / 2));
  const lang = detectLang(topic);
  const fallback = {
    durationS: dur,
    lang,
    scenes: [
      {
        scene: 1,
        fromS: 0,
        toS: half,
        visual: `${style.angle || style.templateTitle}: mở đầu gây tò mò cho chủ đề "${topic}"`,
        slots: { tieu_de: topic.slice(0, 36).toUpperCase() },
        narration: lang === 'en' ? `Ever wondered about ${topic}?` : `Bạn đã bao giờ tự hỏi về ${topic} chưa?`,
      },
      {
        scene: 2,
        fromS: half,
        toS: dur,
        visual: feedback
          ? `Giải thích cốt lõi + bổ sung theo góp ý: ${feedback}`
          : `Giải thích cơ chế / điểm bất ngờ nhất của "${topic}" kèm khung kết rõ ràng`,
        slots: { ket_luan: feedback ? feedback.slice(0, 42) : 'ĐIỂM MẤU CHỐT CẦN NHỚ' },
        narration: feedback
          ? `${lang === 'en' ? 'Key takeaway:' : 'Điểm quan trọng cần nhớ:'} ${feedback}`
          : (lang === 'en' ? `Here is how ${topic} really works!` : `Đó chính là cách ${topic} thật sự hoạt động!`),
      },
    ],
    assumptions: [],
  };
  if (!resolveRewriteEngine('auto')) return fallback;
  try {
    const prompt = `Lên kịch bản chia cảnh ngắn cho video về chủ đề: "${topic}".
Style đã chọn: ${style.kind === 'stick-scene' ? 'stick-scene' : `mẫu ${style.templateId}`} "${style.templateTitle}" (${style.aspect}, ~${dur}s).
Góc tiếp cận: ${style.angle || '(tự chọn hợp nhất)'}${style.styleNote ? `\nLưu ý hình ảnh: ${style.styleNote}` : ''}
${prevScript ? `\nKịch bản trước đó:\n${JSON.stringify(prevScript, null, 2)}` : ''}
${feedback ? `\nYêu cầu chỉnh sửa của người dùng (BẮT BUỘC cập nhật đúng ý này): "${feedback}"` : ''}

Guidance (§1–§3):
${String(guidanceSections || '').slice(0, 4000)}

Trả về CHỈ 1 object JSON đúng cấu trúc:
{"durationS": ${dur}, "lang": "${lang}", "scenes": [{"scene": 1, "fromS": 0, "toS": ${half}, "visual": "...", "slots": {"ten_o": "gia_tri"}, "narration": "..."}], "assumptions": []}`;
    const r = await runTextAi(prompt);
    const parsed = parseJsonBlock(r.text);
    if (parsed && Array.isArray(parsed.scenes) && parsed.scenes.length) {
      return {
        durationS: Number(parsed.durationS) || dur,
        lang: parsed.lang === 'en' || parsed.lang === 'vi' ? parsed.lang : lang,
        scenes: parsed.scenes,
        assumptions: Array.isArray(parsed.assumptions) ? parsed.assumptions : [],
      };
    }
  } catch { /* dùng fallback */ }
  return fallback;
}

function buildCliAudioChoices(job, script, audioCatalog) {
  const lang = script.lang || 'vi';
  const recMusic = audioCatalog?.recommendedMusic || 'playful';
  const presets = audioCatalog?.voices?.preset || [];
  const defaultPool = lang === 'en' ? KOKORO_VOICES : VIENEU_VOICES;
  const primaryVoice = presets.find((v) => v.id === 'Trúc Ly' || v.id === 'af_heart') || presets[0] || defaultPool[0];
  const altVoice = presets.find((v) => v.id !== primaryVoice?.id && v.gender !== primaryVoice?.gender)
    || presets.find((v) => v.id !== primaryVoice?.id)
    || defaultPool.find((v) => v.id !== primaryVoice?.id)
    || primaryVoice;
  const cues = [
    { when: 'Mở đầu tiêu đề / chủ thể xuất hiện', sfx: 'pop' },
    { when: 'Chuyển cảnh / nhấn mạnh cơ chế chính', sfx: 'whoosh' },
    { when: 'Điểm chốt / lưu ý cuối video', sfx: 'ding' },
  ];
  return [
    {
      label: `Giọng ${primaryVoice?.id || 'Trúc Ly'} + Nhạc "${recMusic}" + SFX (pop, whoosh, ding)`,
      data: {
        music: { style: recMusic, gain: -9 },
        voice: { id: primaryVoice?.id || (lang === 'en' ? 'af_heart' : 'Trúc Ly') },
        sfx: { enabled: true, cues },
        usedDefault: true,
      },
    },
    {
      label: `Giọng ${altVoice?.id || 'Hải Đăng'} + Nhạc "chill" + SFX`,
      data: {
        music: { style: 'chill', gain: -9 },
        voice: { id: altVoice?.id || (lang === 'en' ? 'am_michael' : 'Hải Đăng') },
        sfx: { enabled: true, cues },
        usedDefault: false,
      },
    },
    {
      label: `Tắt giọng đọc, chỉ để chữ + Nhạc "${recMusic}" + SFX`,
      data: {
        music: { style: recMusic, gain: -6 },
        voice: null,
        sfx: { enabled: true, cues },
        usedDefault: false,
      },
    },
  ];
}

/**
 * Luồng đồng quyết định từng bước trên Terminal (Spec 01 §5) khi chạy `node cli.mjs make --content "..."` không có `--template`,
 * hoặc khi tiếp tục 1 job đang ở trạng thái `planning` (`node cli.mjs hitl <jobId>`).
 */
export async function interactivePlan({ jobId: existingId, topic, name, category, ratio, durationS, mode, model } = {}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let jobId = existingId;
  let stepToken;
  let candidates;
  let currentStep;
  let guidanceSections = '';
  let audioCatalog = null;

  try {
    if (!jobId) {
      const started = planStart({ topic, name, category, ratio, durationS, source: 'cli' });
      jobId = started.jobId;
      stepToken = started.stepToken;
      candidates = started.candidates || [];
      currentStep = started.currentStep || 'research';
      console.log(`\n✓ Đã tạo job "${jobId}" (${started.contextFile})`);
    } else {
      const existing = readJob(jobId);
      if (!existing) throw new Error('Không thấy job ' + jobId);
      if (!existing.plan) return await interactiveHitl(jobId, { stopPrompt: true, stopPreview: true });
      topic = existing.plan.topic || existing.content;
      stepToken = existing.plan.gate?.token;
      currentStep = existing.plan.currentStep || 'style';
      candidates = rankStyleCandidates({ topic, category: existing.plan.category, ratio: existing.plan.requestedRatio || undefined }).candidates;
      console.log(`\n→ Tiếp tục phiên planning job "${jobId}" (đang ở bước: ${currentStep})`);
    }

    while (currentStep !== 'done') {
      const job = readJob(jobId);
      const ctx = readJobContext(jobDir(jobId));
      stepToken = job?.plan?.gate?.token || stepToken;

      // ---------- BƯỚC 0: RESEARCH NGOÀI ----------
      if (currentStep === 'research') {
        console.log(`\n── BƯỚC 0: RESEARCH NGOÀI · job "${jobId}" ──`);
        const state = job?.plan?.researchState || 'pending';
        if (state === 'pending') {
          console.log('  [1 - Mặc định] Tạo bộ prompt + khung JSON research (pacing, visual, audio) để đi research bên ngoài');
          console.log('  [2] Bỏ qua research, sang bước chọn Style luôn');
          const raw = (await rl.question('Chọn [1/2] (Enter / ok = 1 Mặc định): ')).trim().toLowerCase();
          if (raw === '2' || raw === 'skip') {
            const unlocked = planResearchCollect({ jobId, skip: true });
            stepToken = unlocked.stepToken;
            candidates = unlocked.candidates || candidates;
            currentStep = 'style';
            continue;
          }
          const ri = planResearchInit({ jobId, goal: topic, factors: defaultResearchFactors(topic, job) });
          console.log(`\n✓ Đã tạo bộ prompt & khung JSON tại: ${ri.researchDir}`);
          for (const f of ri.factors) {
            console.log(`  • ${f.key.padEnd(10)} prompt: ${f.promptFile}`);
            console.log(`    ${''.padEnd(10)} nộp JSON: ${f.dataFile}`);
          }
          console.log(`\nDán kết quả JSON vào từng file rồi chạy lại: node cli.mjs hitl ${jobId}`);
          return readJob(jobId);
        }
        const checked = planResearchCollect({ jobId });
        if (checked.allFinished) {
          console.log(`✓ Đã thu xong research (${checked.done.join(', ') || 'đã bỏ qua'}) → mở khoá bước Style!`);
          stepToken = checked.stepToken;
          candidates = checked.candidates || candidates;
          currentStep = 'style';
          continue;
        }
        console.log(`Đã nộp: [${checked.done.join(', ') || 'chưa có'}] · Còn chờ: [${checked.pending.join(', ')}]`);
        for (const e of checked.errors) console.log(`  ✗ ${e.key}: ${e.error}`);
        const ans = (await rl.question('Gõ "s" để bỏ qua phần còn lại và đi tiếp, hoặc Enter để dừng đợi bạn điền nốt JSON: ')).trim().toLowerCase();
        if (ans === 's' || ans === 'skip') {
          let last = checked;
          for (const k of checked.pending) last = planResearchCollect({ jobId, part: k, skip: true });
          stepToken = last.stepToken;
          candidates = last.candidates || candidates;
          currentStep = 'style';
          continue;
        }
        return readJob(jobId);
      }

      // ---------- BƯỚC 1: STYLE ----------
      if (currentStep === 'style') {
        console.log(`\n── BƯỚC 1/3: CHỌN STYLE · chủ đề "${topic}" ──`);
        const picks = await suggestTopStyles(topic, candidates, { ratio, durationS });
        picks.forEach((p, idx) => {
          const tag = idx === 0 ? '[1 - Mặc định]' : `[${idx + 1}]`;
          console.log(`  ${tag} ${p.id} — ${p.name} (${p.aspect} · ~${p.durationS}s)`);
          console.log(`       ${p.angle}`);
        });
        console.log(`  [q] Dừng tại đây (tiếp tục sau: node cli.mjs hitl ${jobId})`);
        const raw = (await rl.question('Chọn [1/2/3], gõ mã mẫu (vd 008 hoặc stick-scene), hoặc góp ý (Enter / ok = 1 Mặc định): ')).trim();
        const low = raw.toLowerCase();
        if (low === 'q') {
          console.log(`Đã lưu tại jobs/${jobId}/context/. Chạy lại bất cứ lúc nào: node cli.mjs hitl ${jobId}`);
          return readJob(jobId);
        }
        let chosen = picks[0];
        let usedDefault = false;
        let styleNote = '';
        if (!raw || low === 'ok' || low === '1') {
          chosen = picks[0];
          usedDefault = true;
        } else if (low === '2' || low === '3') {
          chosen = picks[Number(low) - 1] || picks[0];
        } else if (low === 'stick-scene' || /^\d{1,3}$/.test(raw) || /^[a-z0-9-]+\.[a-z0-9-]+\/[a-z0-9-]+$/.test(raw)) {
          const ref = /^\d{1,3}$/.test(raw) ? raw.padStart(3, '0') : raw;
          chosen = {
            id: ref,
            kind: ref === 'stick-scene' ? 'stick-scene' : 'template',
            aspect: ratio || (ref === 'stick-scene' ? '16:9' : '9:16'),
            durationS: durationS || (ref === 'stick-scene' ? 15 : 12),
            angle: `Áp dụng style ${ref} cho chủ đề "${topic}"`,
          };
        } else {
          chosen = picks[0];
          styleNote = raw;
        }
        try {
          const res = planStep({
            jobId,
            step: 'style',
            stepToken,
            userConfirmed: true,
            userReply: raw || 'ok (Mặc định)',
            bypassTurnDelay: true,
            data: {
              kind: chosen.kind,
              templateId: chosen.kind === 'stick-scene' ? null : chosen.id,
              aspect: chosen.aspect,
              durationS: chosen.durationS,
              angle: chosen.angle,
              styleNote,
              pickedFrom: picks.map((p) => p.id),
              usedDefault,
            },
          });
          stepToken = res.stepToken;
          guidanceSections = res.guidance?.sections || '';
          console.log(`  ✓ Đã lưu ${res.savedFile}`);
          currentStep = 'script';
        } catch (e) {
          console.log(`  ! ${e.message}`);
        }
        continue;
      }

      // ---------- BƯỚC 2: KỊCH BẢN ----------
      if (currentStep === 'script') {
        if (!guidanceSections && ctx.style?.kind === 'template' && ctx.style.templateId) {
          guidanceSections = extractGuidanceForScripting(ctx.style.templateId).sections;
        }
        let draft = await draftScript(topic, ctx.style, guidanceSections, '', ctx.script);
        let usedDefault = true;
        for (;;) {
          console.log(`\n── BƯỚC 2/3: DUYỆT KỊCH BẢN (${draft.durationS}s · ${draft.scenes.length} cảnh) ──`);
          for (const sc of draft.scenes) {
            console.log(`  Cảnh ${sc.scene} (${sc.fromS}–${sc.toS}s): ${sc.visual}`);
            if (sc.slots && Object.keys(sc.slots).length) console.log(`    Chữ: ${JSON.stringify(sc.slots)}`);
            if (sc.narration) console.log(`    Lời đọc: "${sc.narration}"`);
          }
          console.log('  [Mặc định: Duyệt kịch bản này] · gõ lời góp ý để sửa · [b] đổi lại Style · [q] dừng');
          const raw = (await rl.question('Chọn (Enter / ok = Duyệt Mặc định): ')).trim();
          const low = raw.toLowerCase();
          if (low === 'q') {
            console.log(`Đã lưu tại jobs/${jobId}/context/. Chạy lại bất cứ lúc nào: node cli.mjs hitl ${jobId}`);
            return readJob(jobId);
          }
          if (low === 'b') {
            currentStep = 'style';
            break;
          }
          if (!raw || low === 'ok' || low === '1') {
            const res = planStep({
              jobId,
              step: 'script',
              stepToken,
              userConfirmed: true,
              userReply: raw || 'ok (Mặc định)',
              bypassTurnDelay: true,
              data: { ...draft, usedDefault },
            });
            stepToken = res.stepToken;
            audioCatalog = res.audioCatalog;
            console.log(`  ✓ Đã lưu ${res.savedFile} (+ brief.json)`);
            currentStep = 'audio';
            break;
          }
          // Người dùng nhập lời góp ý chỉnh sửa → cập nhật kịch bản rồi hiển thị lại để duyệt
          console.log('  → Đang cập nhật kịch bản theo góp ý…');
          draft = await draftScript(topic, ctx.style, guidanceSections, raw, draft);
          usedDefault = false;
        }
        continue;
      }

      // ---------- BƯỚC 3: ÂM THANH ----------
      if (currentStep === 'audio') {
        if (!audioCatalog) {
          const g = job.kind === 'template' && job.templateId ? readGuidance(job.templateId) : null;
          audioCatalog = { recommendedMusic: g ? styleFromGuidance(g) : 'playful', voices: { preset: audioOptions().voices.filter((v) => v.engine && !v.mine) } };
        }
        const choices = buildCliAudioChoices(job, ctx.script, audioCatalog);
        console.log(`\n── BƯỚC 3/3: CHỌN GIỌNG ĐỌC & NHẠC NỀN ──`);
        choices.forEach((c, idx) => {
          const tag = idx === 0 ? '[1 - Mặc định]' : `[${idx + 1}]`;
          console.log(`  ${tag} ${c.label}`);
        });
        console.log('  [b] Sửa lại kịch bản · [s] Đổi lại style · [q] Dừng');
        const raw = (await rl.question('Chọn [1/2/3/b/s/q] (Enter / ok = 1 Mặc định): ')).trim();
        const low = raw.toLowerCase();
        if (low === 'q') {
          console.log(`Đã lưu tại jobs/${jobId}/context/. Chạy lại bất cứ lúc nào: node cli.mjs hitl ${jobId}`);
          return readJob(jobId);
        }
        if (low === 'b') { currentStep = 'script'; continue; }
        if (low === 's') { currentStep = 'style'; continue; }
        const idx = (!raw || low === 'ok' || low === '1') ? 0 : (low === '2' ? 1 : (low === '3' ? 2 : -1));
        if (idx < 0) { console.log('  ! Lựa chọn không hợp lệ (chọn 1, 2, 3, b, s hoặc q).'); continue; }
        const res = planStep({
          jobId,
          step: 'audio',
          stepToken,
          userConfirmed: true,
          userReply: raw || 'ok (Mặc định)',
          bypassTurnDelay: true,
          data: choices[idx].data,
        });
        console.log(`  ✓ Đã lưu ${res.savedFile} — ĐỦ CONTEXT!`);
        currentStep = 'done';
      }
    }

    // Biên dịch brief.json + PROMPT.md + scene/audio.json
    const wantMode = mode || 'auto';
    const fin = planFinalize({ jobId, mode: wantMode, model, includePrompt: false });
    console.log(`\n✓ Đã khoá context và sinh PROMPT.md + brief.json + scene/audio.json (${fin.files.prompt})`);
  } finally {
    rl.close();
  }

  // Tiếp sang dựng cảnh → preview.jpg → hỏi duyệt xuất MP4
  const eff = resolveMode(mode || 'auto');
  if (eff !== 'manual') {
    approvePrompt(jobId, { mode: mode || 'auto', model, hitlPreview: true });
    console.log(`\n→ Đang dựng cảnh bằng AI (${eff}) và chụp preview.jpg…`);
    const built = await runJob(jobId, { force: true });
    if (built.status === 'error') {
      console.log(`! Lỗi khi dựng cảnh: ${built.error}`);
      return built;
    }
    return await interactiveHitl(jobId, { stopPrompt: false, stopPreview: true });
  }
  return await interactiveHitl(jobId, { stopPrompt: true, stopPreview: true });
}
