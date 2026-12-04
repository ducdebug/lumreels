// Tiện ích Human-in-the-loop trên Terminal cho cli.mjs:
//  - Copy Unicode (đủ dấu tiếng Việt) vào clipboard Windows / macOS / Linux
//  - Mở nhanh file (preview.jpg, PROMPT.md…) bằng trình mặc định của HĐH
//  - Vòng hỏi đáp tương tác 2 chặng: Duyệt Prompt → Duyệt Preview & Sửa cảnh → Render MP4
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import {
  readJob, jobPaths, readPrompt, approvePrompt, runJob, setUserNote, promptEditedByHand,
  previewAndHold, reviseJob, renderJob, resolveMode, MODES,
} from './jobs.mjs';
import { formatIssueLines } from './hitl.mjs';
import { writeHandoff, collectHandoff } from './handoff.mjs';
import { MODEL_CHOICES } from './config.mjs';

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
