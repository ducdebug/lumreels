#!/usr/bin/env node
// CLI cho người và AI agent.
//   node cli.mjs make --template 009[,045,062] --content <file|chuỗi> [--duration 8] [--ratio 9:16|16:9|4:3|3:4] [--mode manual|agent|claude|api|auto] [--at 2026-11-28T07:00] [--json]
//   node cli.mjs rewrite --template 009 --content <file|chuỗi> [--duration 30] [--engine auto|api|claude] [--json]
//   node cli.mjs run-due            (chạy các job hẹn giờ đã tới giờ — cho Windows Task Scheduler)
//   node cli.mjs render <jobId> [--quality draft|looks|delivery] [--audio file]
//   node cli.mjs audio <jobId> [--export]   (trộn + ghép tiếng theo scene/audio.json, không render lại hình)
//   node cli.mjs list [--json]
//   node cli.mjs show <jobId>
//   node cli.mjs templates [--json]
//   node cli.mjs edit <video> --style <id> [--music file] [--content "dặn thêm"] [--names "Lumfin, …"] [--target 45] [--draft] [--llm off] [--json]
//   node cli.mjs edit-revise <editId> "<lời sửa>" [--file f]   ·   edit-show <editId>   ·   edit-run <editId>   ·   edit-rm <editId>
//   node cli.mjs pack inspect|install|list|rm|export …   (gói mẫu .lumpack, xem: node cli.mjs pack)
//   node cli.mjs learn <video> --kind template --consent [--name "…"] [--from 0] [--note "…"] [--no-test] [--json]
//   node cli.mjs drafts [--json]  ·  draft-show <id>  ·  draft-save <id> --slug <slug> --name "…"  ·  draft-rm <id>
//   node cli.mjs voices [--json]   ·   voice-add <file> --name "Tên" --consent [--text "lời đoạn mẫu"]   ·   voice-rename <id> "Tên"   ·   voice-rm <id>
import fs from 'node:fs';
import path from 'node:path';
import {
  createJob, createJobs, parseTemplateIds, MAX_BATCH, runJob, renderJob, runDue, listJobs, readJob, readLog, jobPaths,
  loadCatalog, hasGuidance, approvePrompt, previewAndHold, reviseJob, deleteJob, readPrompt, setUserNote,
} from './generator/jobs.mjs';
import { parseArgs } from './engine/lib.mjs';
import { rewriteScript } from './generator/rewrite.mjs';
import { formatIssueLines } from './generator/hitl.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const { pos, opt } = parseArgs(rest);
const out = (o) => console.log(opt.json ? JSON.stringify(o, null, 2) : o);
/** --music <style|auto|none> --voice <tên|auto|none> --no-sfx → {music, voice, sfx}; trường không truyền = undefined (giữ như cũ). */
const audioOpts = () => ({ music: opt.music === true ? undefined : opt.music, voice: opt.voice === true ? undefined : opt.voice, sfx: opt['no-sfx'] ? false : opt.sfx ? true : undefined });

function usage() {
  console.log(`LumReels CLI
  make [--template <id>[,<id>…]] --content <file|chuỗi> [--name <slug>] [--category faceless|ads|multi-style|viet-nam] [--note "dặn thêm"] [--duration 8] [--ratio 9:16] [--mode manual|claude|api|auto] [--model auto|opus|sonnet|haiku] [--guidance-lang auto|vi|en] [--hitl | --handoff | --pause-prompt | --pause-preview] [--at <giờ>] [--json]
       --name <slug>          : đặt tên thư mục job ngắn gọn dễ gõ (vd: --name the-nfc → jobs/the-nfc/). Bỏ trống = tự rút slug ngắn từ chủ đề.
       Không truyền --template : vào luồng đồng quyết định từng bước trên terminal (gợi ý 3 style với Enter = 1 Mặc định
                                → lưu context/00..03 → dựng cảnh → duyệt preview.jpg → xuất MP4).
       --template 009,045,062 : nhiều mẫu (tối đa ${MAX_BATCH}) → 1 job mỗi mẫu, cùng nội dung + tuỳ chọn, chạy lần lượt.
                                Kiểm hết trước: 1 id sai / chưa có guidance thì không tạo job nào.
       --note <file|chuỗi>    : lời dặn bổ sung riêng cho video này (màu, bố cục, chủ thể…) chèn vào PROMPT.md
       --hitl (hoặc -i)       : chế độ Human-in-the-loop tương tác ngay trên terminal (duyệt/sửa prompt hoặc chạy model ngoài
                                → chụp preview.jpg kiểm font → gõ lời nhờ AI sửa hoặc duyệt render MP4)
       --handoff              : tự chạy prompt ở chatbot (ChatGPT, Gemini, Claude.ai…) hoặc agent khác: xuất prompt + HANDOFF.md
                                (hướng dẫn từng bước: dán gì, đặt file ở đâu, nộp về bằng lệnh nào). Thêm --copy để chép clipboard
       --pause-prompt         : chỉ sinh PROMPT.md (+ PROMPT.external.md) và dừng ở waiting_prompt (thêm --copy để chép clipboard)
       --pause-preview        : AI viết cảnh + chụp preview.jpg rồi dừng ở waiting_review để kiểm trước khi render MP4
       --music <style|auto|none> --voice <tên giọng|vc-…|auto|none> --no-sfx : âm thanh (mặc định auto, auto, có sfx)
                                vc-xxxxxxxx = giọng nhân bản của bạn (xem: node cli.mjs voices), chỉ đọc tiếng Việt
       --duration: 3 giây → 10 phút, số giây (90) hoặc phút:giây (1:30, 10:00). Mặc định 8.
       --ratio: tỉ lệ khung 9:16 (1080×1920, mặc định) · 16:9 (1920×1080) · 4:3 (1440×1080) · 3:4 (1080×1440)
       --guidance-lang: bản hướng dẫn mẫu AI đọc. auto (mặc định) = theo ngôn ngữ nội dung; en mà mẫu chưa dịch → bản Việt.
                        Chữ trên video luôn theo ngôn ngữ nội dung.
       manual (mặc định khi không bật --hitl): ghi jobs/<id>/PROMPT.md, dừng ở waiting_agent (agent viết
                        jobs/<id>/brief.json + scene/index.html rồi gọi: node cli.mjs render <id>).
       claude: chạy Claude Code headless sinh cảnh, rồi tự render.
       api: gọi Anthropic API (ANTHROPIC_API_KEY trong .env). auto: api → claude → manual.
       --at 2026-11-28T07:00 : hẹn giờ (giờ máy). Job ở trạng thái scheduled; server đang bật tự chạy,
                              hoặc Task Scheduler gọi: node cli.mjs run-due
  hitl <jobId>         mở menu tương tác trên terminal cho job bất kỳ (duyệt prompt / nộp cảnh ngoài / duyệt & sửa preview)
  research <jobId> [--parts pacing,visual,audio] [--goal "…"] [--force] [--json]
                       tạo jobs/<jobId>/research/ gồm <phan>.prompt.md (copy đi research) + <phan>.json (khung nộp kết quả)
  research-check <jobId> [phan] [--skip] [--json]
                       đọc & kiểm tra kết quả JSON đã dán trong jobs/<jobId>/research/ (--skip: đánh dấu bỏ qua phần đó)
  handoff <jobId> [--revise ["góp ý"]] [--copy] [--open]   bàn giao job cho chatbot / agent khác: xuất prompt + in hướng dẫn từng bước (HANDOFF.md)
                       chưa có cảnh → bước dựng cảnh; --revise (hoặc đã có cảnh) → bước sửa cảnh kèm preview.jpg
  prompt <jobId> [--raw] [--copy] [--note "dặn mới" [--force]]  in PROMPT.md (--raw: in PROMPT_RAW.md tham khảo ngoài; --copy: chép clipboard;
                       --note: đổi lời dặn rồi dựng lại PROMPT.md + PROMPT_RAW.md, PROMPT.md đã sửa tay cần --force)
  submit <jobId> [file] [--no-preview]                      nộp kết quả bàn giao: tự tìm external-reply.txt (câu trả lời chatbot, tự tách
                       brief.json + audio.json + index.html) hoặc scene/index.html agent ngoài vừa ghi → kiểm tĩnh + chụp preview.jpg
  preview <jobId> [--open]                                  chụp lại preview.jpg (16 khung + kiểm font) và dừng ở waiting_review
  revise <jobId> "<lời sửa>" [--file <f>] [--mode api|claude] [--model opus|sonnet|haiku] [--external] [--copy] [--render]
                       nhờ AI hệ thống sửa cảnh theo lời góp ý rồi chụp lại preview.jpg (--render: xuất MP4 luôn; --external: như handoff --revise)
  rm <jobId>           xoá hẳn 1 job (thư mục jobs/<jobId>)
  rewrite --template <id> --content <file|chuỗi> [--duration 8] [--engine auto|api|claude] [--guidance-lang auto|vi|en] [--json]
                       viết lại nội dung thành kịch bản hợp mẫu + thời lượng (in ra, không tạo job)
  run-due              chạy mọi job hẹn giờ đã tới giờ
  run <jobId> [--mode auto|api|claude] [--model auto|opus|sonnet|haiku] [--pause-preview]
                       duyệt prompt & chạy 1 job (bỏ qua giờ hẹn; --pause-preview: dừng ở waiting_review trước khi render MP4)
  render <jobId> [--quality draft|looks|delivery] [--audio file]   preview.jpg + out.mp4
                       (có scene/audio.json thì tự trộn nhạc + sfx + lời và ghép vào out.mp4)
  audio <jobId> [--music <style|auto|none>] [--voice <tên|auto|none>] [--no-sfx] [--export] [--json]
                       trộn tiếng mới theo scene/audio.json (+ tuỳ chọn) và ghép vào hình đã dựng, KHÔNG render lại hình.
                       out.mp4 = bản mới nhất, bản cũ → versions/out-<n>.mp4, hình không tiếng: out.silent.mp4.
                       Chọn giọng mà chưa có lời đọc → AI viết lời ngắn. --export: chép ra OUTPUT_DIR
  audio-options [--json]   style nhạc + giọng đọc có trên máy
  list [--json]        danh sách job
  show <jobId>         trạng thái + log + đường dẫn
  templates [--json]   mẫu nào đã có guidance (gốc + gói đã cài; cột nguồn)
  pack inspect <file.lumpack> [--json]             kiểm gói, in báo cáo, không cài
  pack install <file.lumpack> [--yes] [--replace]  cài (không --yes thì in báo cáo rồi hỏi)
  pack list [--json]  ·  pack rm <packId>
  pack export --id <tac-gia.ten-goi> --name "…" --author "…" [--license CC-BY-4.0] [--version 1.0.0]
              [--provenance original|own-video|style-study] [--description "…"]
              --items <ref,ref…> | --all-templates | --all-styles | --mine   -o <file.lumpack>
                       ref: 009 · sach-gon · tac-gia.ten-goi/slug (ghi rõ template:… / style:… nếu trùng)
                       Gói lạ chạy ở chế độ khoá: AI chỉ đọc/ghi trong thư mục job. Mẫu gói dùng: make --template tac-gia.ten-goi/slug
  edit <video> --style <id> [--ratio 9:16|16:9|4:3|3:4] [--music file] [--content "dặn thêm"] [--names "tên riêng, …"] [--target 45] [--draft] [--llm off] [--json]
                       dựng lại video tự quay theo thẻ kiểu edit (edit-styles/<id>.md) → edits/<id>/out.mp4
                       cắt ngập ngừng/nói lại (LLM), phụ đề tiếng Việt, zoom, reframe theo mặt về khung --ratio (mặc định 9:16;
                       clip ngang + 16:9 thì giữ nguyên khung), nhạc tự hạ, sfx, −14 LUFS.
                       --draft: phụ đề PIL vẽ thẳng (nhanh), mặc định phụ đề HyperFrames. Cài trước: node edit/setup.mjs
                       --target 45: clip dài (5–20 phút) → LLM chọn đoạn hay nhất (hook … kết) thành short ≈ 45 s
  edit-revise <editId> "<lời>" | --file <f>   sửa bằng lời ("bỏ 3 giây đầu", "zoom ít lại") rồi render lại, không phân tích lại
  edit-show <editId> [--json]     trạng thái, tiến độ, chữ LLM đã sửa, log
  edit-run <editId>               chạy 1 edit đã tạo (MCP/REST dùng)
  edit-rm <editId>                xoá hẳn 1 edit (thư mục edits/<id>)
  edit-styles [--json]            các kiểu edit (edit-styles/<id>.md): id, tên, độ dài mặc định, có ảnh minh hoạ chưa
  voices [--json]                 liệt kê giọng có sẵn + "Giọng của tôi" (giọng nhân bản, id vc-…)
  voice-add <file> --name "Tên" --consent [--text "lời đoạn mẫu"] [--json]
                                  nhân bản giọng từ 1 file (wav/mp3/m4a/ogg/webm, 10 giây – 3 phút, ≤ 30 MB).
                                  --consent: xác nhận đây là giọng của bạn, hoặc bạn được người đó cho phép dùng.
                                  Lưu ở ~/.lumreels/voices/<id>/ (đổi bằng LUMREELS_VOICES_DIR). Dùng: make … --voice <id>
  voice-rename <id> "Tên"  ·  voice-rm <id>
  learn <video> --kind template --consent [--name "Tên mẫu"] [--from 0] [--note "đây là video gì"] [--category faceless|ads|multi-style|viet-nam] [--no-test] [--json]
                       tạo mẫu dựng từ 1 video trên máy (mp4/mov/webm, 4 giây – 3 phút, ≤ 200 MB): đo → AI viết guidance
                       → dựng thử 1 lần (chạy khoá) → so với gốc → sửa 1 vòng → nháp. Học PHONG CÁCH, không chép chữ/logo/nhân vật.
                       --consent: xác nhận video này của bạn, hoặc bạn chỉ dùng để học phong cách dựng.
                       --from: giây bắt đầu đoạn 8 giây được học (mặc định 0). --no-test: bỏ dựng thử (tự chịu rủi ro).
                       Nháp ở ~/.lumreels/drafts/<id>/ (đổi bằng LUMREELS_HOME); video tham khảo không bao giờ vào gói.
  drafts [--json]      danh sách nháp  ·  draft-show <id> [--json] [--text]  (in guidance nháp với --text)
  draft-save <id> --slug <ten-ma> --name "Tên"   lưu thành mẫu "Của tôi": make --template local.mine/<ten-ma>
  draft-rm <id>        bỏ nháp (xoá video tham khảo + bản nháp)`);
}

async function learnCmd() {
  const D = await import('./packs/drafts.mjs');
  const fmtS = (ms) => `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}`;
  const summary = (v) => {
    console.log(`Nháp ${v.id}  ${v.status}${v.error ? '  — ' + v.error : ''}`);
    for (const k of v.stepOrder) { const s = v.steps[k]; if (s) console.log(`  ${k.padEnd(10)} ${fmtS(s.ms).padStart(6)}  $${(s.costUSD || 0).toFixed(3)}${s.engine ? `  ${s.engine}/${s.model}` : ''}${s.note ? '  ' + s.note : ''}`); }
    console.log(`  tổng       ${fmtS(v.totals.ms).padStart(6)}  $${v.totals.costUSD.toFixed(3)}${v.tested === false ? '  (chưa dựng thử)' : ''}`);
    if (v.compare) for (const r of v.compare.rows) console.log(`  ${r.off ? '≠' : '='} ${r.label}: gốc ${r.ref ?? '-'} · thử ${r.test ?? '-'}${r.dev != null ? ` (lệch ${Math.round(r.dev * 100)}%)` : ''}`);
    if (v.review?.diffs?.length) console.log('  điểm lệch AI thấy:\n' + v.review.diffs.map((x) => '   - ' + x).join('\n'));
    if (v.lint) { for (const e of v.lint.errors) console.log('  LỖI: ' + e); for (const w of v.lint.warnings) console.log('  Cảnh báo: ' + w); }
    if (v.testJobId) console.log(`  dựng thử: jobs/${v.testJobId}/out.mp4`);
    if (v.savedAs) console.log(`  đã lưu: ${v.savedAs} "${v.savedName}"  (make --template ${v.savedAs})`);
  };
  if (cmd === 'learn') {
    if (!pos[0]) { usage(); process.exit(2); }
    if (opt.kind && opt.kind !== 'template') { console.error('Bản này chỉ có --kind template (cách dựng Edit làm sau)'); process.exit(2); }
    if (!opt.consent) { console.error(`Cần --consent: "${D.CONSENT_TEXT}"`); process.exit(2); }
    const src = path.resolve(pos[0]);
    const d = await D.prepareDraft({ src, filename: path.basename(src), consent: true, name: typeof opt.name === 'string' ? opt.name : undefined, from: opt.from, note: typeof opt.note === 'string' ? opt.note : undefined, category: opt.category, skipTest: !!opt['no-test'] });
    if (!opt.json) console.log(`Nháp ${d.id} — ${D.draftDir(d.id)}`);
    const r = await D.runDraft(d.id, { log: (l) => { if (!opt.json) console.log('  ' + l); } });
    const v = D.draftView(r);
    if (opt.json) out(v); else { summary(v); if (r.status === 'ready') console.log(`Xem guidance: node cli.mjs draft-show ${r.id} --text · Lưu: node cli.mjs draft-save ${r.id} --slug <ten-ma> --name "Tên"`); }
    process.exit(r.status === 'ready' ? 0 : 1);
  }
  if (cmd === 'drafts') {
    const list = D.listDrafts().map((d) => D.draftView(d));
    if (opt.json) return out(list);
    if (!list.length) console.log('(chưa có nháp nào)');
    for (const v of list) console.log(`${v.id}  ${v.status.padEnd(10)} ${fmtS(v.totals.ms).padStart(6)}  $${v.totals.costUSD.toFixed(3)}  ${v.savedAs || v.name || v.video?.filename || ''}`);
    return;
  }
  const v = D.draftView(D.readDraft(pos[0] || ''), { withText: !!opt.text || opt.json, withLog: !!opt.json });
  if (!v) { console.error('Không thấy nháp'); process.exit(1); }
  if (cmd === 'draft-show') { if (opt.json) out(v); else { summary(v); if (opt.text) console.log('\n' + (v.guidance || '(không có guidance)')); } return; }
  if (cmd === 'draft-save') {
    const r = D.saveDraft(v.id, { slug: opt.slug, name: typeof opt.name === 'string' ? opt.name : undefined });
    if (opt.json) out(r); else console.log(`Đã lưu vào Của tôi: ${r.ref} "${r.name}"${r.thumb ? ` (ảnh từ job ${r.thumbFrom})` : ''}. Dựng: node cli.mjs make --template ${r.ref} --content "…"`);
    return;
  }
  if (cmd === 'draft-rm') { D.discardDraft(v.id); console.log(`Đã bỏ nháp ${v.id} (xoá video tham khảo + bản nháp)`); }
}

async function packCmd() {
  const P = await import('./packs/pack.mjs');
  const R = await import('./packs/registry.mjs');
  const sub = pos[0];
  const printReport = (pk) => {
    const m = pk.manifest;
    if (m) {
      console.log(`Gói: ${m.id} ${m.version} — ${m.name}`);
      console.log(`Tác giả: ${m.author?.name || '?'}${m.author?.contact ? ' (' + m.author.contact + ')' : ''} · giấy phép ${m.license} · nguồn ${m.provenance} · cần LumReels ≥ ${m.engine?.min}`);
      const k = (kind) => pk.items.filter((x) => x.kind === kind).length;
      console.log(`Mục: ${k('template')} mẫu dựng, ${k('edit-style')} cách dựng · sha256 file ${pk.fileSha256}`);
    }
    for (const e of pk.report.errors.slice(0, 30)) console.log('LỖI: ' + e);
    if (pk.report.errors.length > 30) console.log(`… và ${pk.report.errors.length - 30} lỗi nữa`);
    for (const w of pk.report.warnings.slice(0, 30)) console.log('Cảnh báo: ' + w);
    console.log(pk.report.errors.length ? `TỪ CHỐI (${pk.report.errors.length} lỗi)` : 'QUA KIỂM — mẫu cộng đồng chạy ở chế độ khoá: AI chỉ đọc/ghi trong thư mục của video này');
  };
  if (sub === 'inspect' || sub === 'install') {
    if (!pos[1]) { usage(); process.exit(2); }
    const pk = P.readPack(pos[1], { source: 'file' });
    if (opt.json && sub === 'inspect') out({ manifest: pk.manifest, fileSha256: pk.fileSha256, report: pk.report, items: pk.items.map((x) => ({ kind: x.kind, slug: x.slug, warnings: x.warnings })) });
    else if (!opt.json) printReport(pk);
    if (sub === 'inspect') process.exit(pk.report.errors.length ? 1 : 0);
    if (pk.report.errors.length) { if (opt.json) out({ ok: false, errors: pk.report.errors }); process.exit(1); }
    if (!opt.yes) {
      if (!process.stdin.isTTY) { console.error('Thêm --yes để cài (không có bàn phím để hỏi)'); process.exit(2); }
      const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
      const a = (await rl.question('Cài gói này? (c/k) ')).trim().toLowerCase(); rl.close();
      if (!['c', 'co', 'có', 'y', 'yes'].includes(a)) { console.log('Huỷ.'); process.exit(0); }
    }
    const m = P.installPack(pk, { source: 'file', replace: !!opt.replace });
    if (opt.json) out(m); else console.log(`Đã cài ${m.id} ${m.version} vào ${R.packDir(m.id)}`);
    process.exit(0);
  }
  if (sub === 'list') {
    const list = R.listPacks();
    if (opt.json) return out(list.map(({ id, version, name, author, license, items, source, verified, installedAt }) => ({ id, version, name, author, license, items: items.length, source, verified, installedAt })));
    if (!list.length) console.log(`(chưa cài gói nào) — ${R.packsDir()}`);
    for (const m of list) console.log(`${m.id.padEnd(30)} ${m.version.padEnd(8)} ${String(m.items.length).padStart(3)} mục  ${m.license.padEnd(12)} ${m.name}`);
    return;
  }
  if (sub === 'rm') {
    if (!pos[1]) { usage(); process.exit(2); }
    P.uninstallPack(pos[1]);
    console.log('đã gỡ gói ' + pos[1]);
    return;
  }
  if (sub === 'export') {
    const str = (k) => (typeof opt[k] === 'string' ? opt[k] : undefined);
    let items = [];
    if (str('items')) items.push(...str('items').split(',').map((x) => x.trim()).filter(Boolean));
    if (opt['all-templates']) items.push(...loadCatalog().filter((t) => hasGuidance(t.id)).map((t) => 'template:' + t.id));
    if (opt['all-styles']) items.push(...R.BUILTIN_STYLES.map((x) => 'style:' + x));
    if (opt.mine) items.push(...P.mineRefs());
    items = [...new Set(items)];
    const file = str('o') || str('out');
    if (!str('id') || !str('name') || !str('author') || !file || !items.length) { usage(); process.exit(2); }
    const r = P.exportPack({ id: str('id'), version: str('version') || '1.0.0', name: str('name'), nameEn: str('name-en'), description: str('description'),
      author: { name: str('author'), ...(str('contact') ? { contact: str('contact') } : {}) }, license: str('license') || 'CC-BY-4.0', provenance: str('provenance') || 'original', items });
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, r.buffer);
    if (opt.json) out({ file: path.resolve(file), bytes: r.buffer.length, fileSha256: r.fileSha256, items: r.manifest.items.length, warnings: r.report.warnings.length });
    else console.log(`Đã xuất ${r.manifest.items.length} mục → ${path.resolve(file)} (${(r.buffer.length / 1024 / 1024).toFixed(2)} MB, sha256 ${r.fileSha256}, ${r.report.warnings.length} cảnh báo chữ)`);
    return;
  }
  usage(); process.exit(2);
}

const readContent = (c) => (fs.existsSync(c) && fs.statSync(c).isFile() ? fs.readFileSync(c, 'utf8') : c);

try {
  if (cmd === 'rewrite') {
    if (!opt.template || !opt.content) { usage(); process.exit(2); }
    const r = await rewriteScript({ templateId: String(opt.template), content: readContent(String(opt.content)), durationS: opt.duration === true ? undefined : opt.duration, engine: typeof opt.engine === 'string' ? opt.engine : undefined, guidanceLang: typeof opt['guidance-lang'] === 'string' ? opt['guidance-lang'] : undefined });
    if (opt.json) out(r);
    else {
      console.log(r.script + (r.notes ? `\n\n--- ghi chú ---\n${r.notes}` : ''));
      console.error(`\n(engine ${r.engine}${r.fallbackFrom ? ', sau khi ' + r.fallbackFrom : ''}${r.usage ? `, ${r.usage.inputTokens} token vào / ${r.usage.outputTokens} ra${r.usage.costUSD != null ? ` ≈ $${r.usage.costUSD}` : ''}` : ''})`);
    }
    process.exit(0);
  } else if (cmd === 'make') {
    if (!opt.content || opt.content === true) { usage(); process.exit(2); }
    const content = readContent(String(opt.content));
    // Không truyền --template → vào luồng đồng quyết định từng bước (Spec 01 §5)
    if (!opt.template || opt.template === true) {
      if (process.stdin.isTTY && !opt.json) {
        const H = await import('./generator/cli-hitl.mjs');
        const done = await H.interactivePlan({
          topic: content,
          name: typeof opt.name === 'string' ? opt.name : undefined,
          category: typeof opt.category === 'string' ? opt.category : undefined,
          ratio: typeof opt.ratio === 'string' ? opt.ratio : undefined,
          durationS: opt.duration === true ? undefined : opt.duration,
          mode: typeof opt.mode === 'string' ? opt.mode : undefined,
          model: typeof opt.model === 'string' ? opt.model : undefined,
        });
        const p = jobPaths(done.id);
        if (done?.status === 'done') console.log(`Xong! MP4: ${p.mp4}\nPreview: ${p.preview}`);
        process.exit(done?.status === 'error' ? 1 : 0);
      } else {
        const { planStart } = await import('./generator/plan.mjs');
        const started = planStart({
          topic: content,
          name: typeof opt.name === 'string' ? opt.name : undefined,
          category: typeof opt.category === 'string' ? opt.category : undefined,
          ratio: typeof opt.ratio === 'string' ? opt.ratio : undefined,
          durationS: opt.duration === true ? undefined : opt.duration,
          source: 'cli',
        });
        if (opt.json) out(started);
        else {
          console.log(`job: ${started.jobId}  trạng thái: planning (bước: ${started.currentStep})\nContext: ${started.contextFile}`);
          if (started.currentStep === 'research') {
            console.log(`Tạo bộ prompt research: node cli.mjs research ${started.jobId}`);
            console.log(`Hoặc tiếp tục tương tác: node cli.mjs hitl ${started.jobId}`);
          } else {
            console.log('Top 3 style gợi ý:');
            (started.candidates || []).slice(0, 3).forEach((c, i) => console.log(`  ${i === 0 ? '[1 - Mặc định]' : `[${i + 1}]`} ${c.id} — ${c.name} (${c.aspect})`));
            console.log(`Tiếp tục tương tác trên terminal: node cli.mjs hitl ${started.jobId}`);
          }
        }
        process.exit(0);
      }
    }
    const userNote = typeof opt.note === 'string' ? readContent(opt.note) : undefined;
    const isInteractive = !!(opt.hitl || opt.i);
    const isHandoff = !!opt.handoff && !isInteractive;
    const stopPrompt = isInteractive || isHandoff || !!opt['pause-prompt'];
    const stopPreview = isInteractive || isHandoff || !!opt['pause-preview'];
    const mode = opt.mode || process.env.VIDEOAI_CLI_MODE || ((isInteractive || opt['pause-preview']) ? 'auto' : 'manual');
    const ids = parseTemplateIds(String(opt.template));
    const input = {
      content, name: typeof opt.name === 'string' ? opt.name : undefined, userNote, hitl: { prompt: stopPrompt, preview: stopPreview },
      durationS: opt.duration === true ? undefined : opt.duration, aspect: typeof opt.ratio === 'string' ? opt.ratio : undefined,
      mode, model: typeof opt.model === 'string' ? opt.model : undefined, runAt: opt.at, source: 'cli',
      guidanceLang: typeof opt['guidance-lang'] === 'string' ? opt['guidance-lang'] : undefined,
      audio: (({ music, voice, sfx }) => ({ music: music ?? 'auto', voice: voice ?? 'auto', sfx: sfx ?? true }))(audioOpts()),
    };
    // 1 mẫu: như cũ. Nhiều mẫu: kiểm cả lô rồi tạo hết, sau đó chạy lần lượt từng job.
    const jobs = ids.length > 1 ? createJobs({ ...input, templateIds: ids }) : [createJob({ ...input, templateId: ids[0] || String(opt.template) })];
    const H = (isInteractive || stopPrompt) ? await import('./generator/cli-hitl.mjs') : null;
    const HO = isHandoff ? await import('./generator/handoff.mjs') : null;
    const results = [];
    for (const [i, job] of jobs.entries()) {
      const p = jobPaths(job.id);
      if (!opt.json && jobs.length > 1) console.log(`\n[${i + 1}/${jobs.length}] mẫu ${job.templateId}`);
      let done;
      if (isInteractive && process.stdin.isTTY && !opt.json) {
        done = await H.interactiveHitl(job.id, { stopPrompt: true, stopPreview: true });
      } else if (isHandoff) {
        const h = HO.writeHandoff(job.id, { stage: 'create', copy: opt.copy && i === 0 ? H.copyClipboard : null });
        results.push({ ...readJob(job.id), paths: p, handoff: { guideFile: h.guideFile, promptFile: h.promptFile, replyFile: h.replyFile, copied: h.copied } });
        if (!opt.json) console.log(`${h.guide}\n(Hướng dẫn đã lưu ở ${h.guideFile})`);
        continue;
      } else {
        done = await runJob(job.id);
      }
      results.push({ ...done, paths: p });
      if (opt.json) continue;
      console.log(`job: ${job.id}  trạng thái: ${done.status}`);
      if (done.status === 'scheduled') console.log(`Hẹn chạy lúc: ${new Date(done.runAt).toLocaleString('vi-VN')} — server đang bật sẽ tự chạy, hoặc: node cli.mjs run-due`);
      else if (done.status === 'waiting_prompt') {
        const copied = opt.copy ? H.copyClipboard(readPrompt(job.id).prompt) : false;
        console.log(`Prompt: ${p.prompt}${copied ? ' (đã copy clipboard)' : ''}`);
        console.log(`Tiếp theo:\n  • Tương tác trực tiếp      : node cli.mjs hitl ${job.id}\n  • Gửi AI hệ thống          : node cli.mjs run ${job.id} --pause-preview\n  • Tự chạy ở chatbot/agent : node cli.mjs handoff ${job.id}`);
      } else if (done.status === 'waiting_review') {
        const issues = formatIssueLines(done.previewFonts || [], done.previewErrors || []);
        console.log(`Preview 16 khung: ${p.preview}`);
        if (issues.length) console.log(`Cảnh báo (${issues.length}):\n` + issues.map((x) => '  ' + x).join('\n'));
        else console.log('Kiểm font/shader: OK (0 cảnh báo)');
        console.log(`Tiếp theo:\n  • Tương tác trực tiếp : node cli.mjs hitl ${job.id}\n  • Nhờ AI sửa cảnh     : node cli.mjs revise ${job.id} "<lời góp ý>"\n  • Duyệt & xuất MP4    : node cli.mjs render ${job.id}`);
      } else if (done.status === 'waiting_agent') {
        console.log(`Prompt: ${p.prompt}\nViết: ${p.scene}\\index.html (+ brief.json)\nRồi chạy: node cli.mjs render ${job.id}`);
      } else if (done.status === 'done') console.log(`MP4: ${p.mp4}\nPreview: ${p.preview}`);
      else if (done.error) console.log('Lỗi: ' + done.error);
    }
    if (opt.json) out(jobs.length > 1 ? { jobs: results } : results[0]);
    process.exit(results.some((d) => d.status === 'error') ? 1 : 0);
  } else if (['edit', 'edit-run', 'edit-revise', 'edit-show', 'edit-rm'].includes(cmd)) {
    const E = await import('./edit/jobs.mjs');
    const log = opt.json ? () => {} : console.log;
    let r;
    if (cmd === 'edit-rm') {
      if (!pos[0]) { usage(); process.exit(2); }
      E.deleteEdit(pos[0]);
      console.log('đã xoá edit ' + pos[0]);
      process.exit(0);
    }
    if (cmd === 'edit-show') {
      const v = pos[0] && E.editView(pos[0]);
      if (!v) { console.error('không thấy edit ' + (pos[0] || '')); process.exit(1); }
      if (opt.json) out(v);
      else {
        console.log(`${v.id} · ${v.status}${v.step ? ` · ${v.step} ${v.pct}%` : ''}`);
        console.log(`MP4: ${v.files.out || '-'}`);
        if (v.fixes.length) console.log('Chữ LLM sửa: ' + v.fixes.map((f) => `${f.heard} → ${f.text || '(ẩn)'}`).join(', '));
        if (v.checks?.figures?.length) console.log('Số không chắc (không in lên đồ hoạ): ' + v.checks.figures.map((f) => `${f.text}: ${f.why}`).join('; '));
        console.log((v.log || []).slice(-8).join('\n'));
      }
      process.exit(0);
    }
    if (cmd === 'edit') {
      if (!pos[0]) { usage(); process.exit(2); }
      const job = await E.createEdit({ video: pos[0], style: typeof opt.style === 'string' ? opt.style : 'sach-gon', ratio: typeof opt.ratio === 'string' ? opt.ratio : undefined, music: typeof opt.music === 'string' ? opt.music : undefined,
        content: typeof opt.content === 'string' ? readContent(opt.content) : undefined, names: typeof opt.names === 'string' ? opt.names : undefined,
        draft: !!opt.draft, llm: opt.llm === 'off' ? 'off' : 'on', target: opt.target === undefined || opt.target === true ? undefined : opt.target });
      r = await E.runEditJob(job.id, { log });
    } else if (cmd === 'edit-run') {
      if (!pos[0]) { usage(); process.exit(2); }
      r = await E.runEditJob(pos[0], { log });
    } else {
      // lời sửa: đối số, hoặc --file <đường dẫn> (MCP dùng: lời bắt đầu bằng "--" không bị hiểu nhầm thành cờ)
      const text = typeof opt.file === 'string' ? fs.readFileSync(opt.file, 'utf8') : pos.slice(1).join(' ');
      if (!pos[0] || !text.trim()) { usage(); process.exit(2); }
      r = await E.reviseEditJob(pos[0], text, { log });
    }
    if (opt.json) out(E.editView(r.id));
    else {
      console.log(r.ok ? [`edit: ${r.id}`, `MP4: ${r.out}`, `EDL: ${r.edl}`, `Xem trước: ${path.join(r.dir, 'preview.jpg')}`].join('\n') : 'Lỗi: ' + r.error);
      for (const f of r.checks?.figures || []) console.log(`Số không chắc, không in lên đồ hoạ: ${f.text} — ${f.why}`);
      for (const w of (r.warnings || []).filter((x) => x.startsWith('còn lẹm chữ'))) console.log(w);
    }
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'render') {
    if (!pos[0]) { usage(); process.exit(2); }
    const done = await renderJob(pos[0], { quality: opt.quality || 'looks', audio: opt.audio });
    const p = jobPaths(pos[0]);
    if (opt.json) out({ ...done, paths: p });
    else {
      console.log(`job: ${done.id}  trạng thái: ${done.status}${done.error ? '  lỗi: ' + done.error : ''}`);
      if (done.status === 'done') console.log(`MP4: ${p.mp4}\nPreview: ${p.preview}`);
    }
    process.exit(done.status === 'done' ? 0 : 1);
  } else if (cmd === 'audio') {
    // Trộn tiếng mới + ghép vào hình đã dựng, KHÔNG render lại hình. Bản cũ (nếu có tiếng) → versions/out-<n>.mp4.
    if (!pos[0]) { usage(); process.exit(2); }
    const { reAudio } = await import('./generator/audio-job.mjs');
    const res = await reAudio(pos[0], audioOpts(), { log: (l) => console.log(l), exportOut: !!opt.export });
    if (opt.json) out(res);
    else console.log(`MP4: ${jobPaths(pos[0]).mp4} (bản ${res.version})${res.warnings.length ? `
${res.warnings.length} cảnh báo âm thanh (xem trên)` : ''}`);
    process.exit(0);
  } else if (cmd === 'audio-options') {
    const { audioOptions } = await import('./engine/audio/prefs.mjs');
    const o = audioOptions();
    if (opt.json) out(o);
    else {
      console.log('Nhạc: ' + o.music.map((m) => m.id).join(', '));
      console.log('Giọng: ' + o.voices.map((v) => v.id).join(', '));
      if (o.hint) console.log(o.hint);
    }
  } else if (['voices', 'voice-add', 'voice-rm', 'voice-rename'].includes(cmd)) {
    const S = await import('./engine/audio/voice-store.mjs');
    if (cmd === 'voices') {
      const { audioOptions } = await import('./engine/audio/prefs.mjs');
      const mine = S.listClones().map(S.cloneView);
      const preset = audioOptions().voices.filter((v) => v.engine && !v.mine);
      if (opt.json) out({ mine, preset: preset.map((v) => ({ id: v.id, name: v.name, engine: v.engine, lang: v.lang })) });
      else {
        console.log(`Giọng của tôi (${mine.length}) — lưu ở ${S.VOICES_DIR}`);
        for (const c of mine) console.log(`  ${c.id}  ${c.status.padEnd(10)} ${c.name}${c.refText ? `  · mẫu: "${c.refText.slice(0, 60)}"` : ''}${c.error ? '  · lỗi: ' + c.error : ''}`);
        if (!mine.length) console.log('  (chưa có) — node cli.mjs voice-add <file> --name "Tên" --consent');
        console.log('Giọng có sẵn: ' + preset.map((v) => v.id).join(', '));
      }
    } else if (cmd === 'voice-add') {
      if (!pos[0] || typeof opt.name !== 'string') { usage(); process.exit(2); }
      if (!opt.consent) { console.error('Lỗi: thêm --consent để xác nhận đây là giọng của bạn, hoặc bạn được người đó cho phép dùng'); process.exit(2); }
      const C = await import('./engine/audio/voice-clone.mjs');
      if (!C.cloneSupport().vieneu) { console.error('Lỗi: máy chưa có VieNeu-TTS (pip install vieneu)'); process.exit(1); }
      const log = opt.json ? () => {} : console.log;
      const meta = await C.prepareClone({ src: pos[0], filename: pos[0], name: opt.name, consent: true, refText: typeof opt.text === 'string' ? opt.text : undefined });
      log(`giọng ${meta.id}: đoạn mẫu ${meta.ref.durS}s từ giây ${meta.ref.startS} (file ${meta.source.durS}s). Đang chép lời + mã hoá + đọc câu nghe thử…`);
      const done = await C.finishClone(meta.id, { log });
      const v = S.cloneView(done);
      if (opt.json) out({ ...v, dir: S.cloneDir(meta.id) });
      else console.log(done?.status === 'ready' ? `Xong: ${v.id} "${v.name}"\nNghe thử: ${path.join(S.cloneDir(v.id), 'sample.wav')}\nDùng: node cli.mjs make --template <id> --content … --voice ${v.id}` : 'Lỗi: ' + (done?.error || 'không rõ'));
      process.exit(done?.status === 'ready' ? 0 : 1);
    } else if (cmd === 'voice-rename') {
      if (!pos[0] || !pos[1]) { usage(); process.exit(2); }
      const m = S.renameClone(pos[0], pos.slice(1).join(' '));
      console.log(`đã đổi tên ${m.id} → ${m.name}`);
    } else {
      if (!pos[0]) { usage(); process.exit(2); }
      S.deleteClone(pos[0]);
      console.log('đã xoá giọng ' + pos[0]);
    }
    process.exit(0);
  } else if (cmd === 'hitl') {
    if (!pos[0]) { usage(); process.exit(2); }
    const H = await import('./generator/cli-hitl.mjs');
    const cur = readJob(pos[0]);
    const done = cur?.status === 'planning'
      ? await H.interactivePlan({ jobId: pos[0] })
      : await H.interactiveHitl(pos[0], { stopPrompt: true, stopPreview: true });
    const p = jobPaths(pos[0]);
    if (opt.json) out({ ...done, paths: p });
    else if (done?.status === 'done') console.log(`Xong! MP4: ${p.mp4}\nPreview: ${p.preview}`);
    process.exit(done?.status === 'error' ? 1 : 0);
  } else if (cmd === 'prompt') {
    if (!pos[0]) { usage(); process.exit(2); }
    const id = pos[0];
    if (!readJob(id)) { console.error('Không thấy job ' + id); process.exit(1); }
    if (opt.external) { console.error(`Dùng: node cli.mjs handoff ${id}  (xuất prompt + hướng dẫn từng bước cho chatbot / agent khác)`); process.exit(2); }
    if (typeof opt.note === 'string') setUserNote(id, readContent(opt.note), { force: !!opt.force });
    const H = await import('./generator/cli-hitl.mjs');
    if (opt.raw) {
      const p = jobPaths(id);
      if (!fs.existsSync(p.promptRaw)) { console.error(`Job "${id}" chưa có PROMPT_RAW.md`); process.exit(1); }
      const rawText = fs.readFileSync(p.promptRaw, 'utf8');
      const copied = opt.copy ? H.copyClipboard(rawText) : false;
      if (opt.json) out({ jobId: id, file: p.promptRaw, copied, promptRaw: rawText });
      else if (opt.copy && !opt.print) console.log(`Đã copy ${p.promptRaw} vào clipboard (${rawText.length} ký tự).`);
      else console.log(rawText);
      process.exit(0);
    }
    const pr = readPrompt(id);
    const copied = opt.copy ? H.copyClipboard(pr.prompt) : false;
    if (opt.json) out({ jobId: id, file: jobPaths(id).prompt, promptRawFile: jobPaths(id).promptRaw, copied, prompt: pr.prompt });
    else if (opt.copy && !opt.print) console.log(`Đã copy ${jobPaths(id).prompt} vào clipboard (${pr.prompt.length} ký tự).`);
    else console.log(pr.prompt);
  } else if (cmd === 'handoff') {
    if (!pos[0]) { usage(); process.exit(2); }
    const id = pos[0];
    const H = await import('./generator/cli-hitl.mjs');
    const { writeHandoff } = await import('./generator/handoff.mjs');
    const feedback = typeof opt.revise === 'string' ? opt.revise : pos.slice(1).join(' ');
    const h = writeHandoff(id, { stage: opt.revise ? 'revise' : 'auto', feedback, copy: opt.copy ? H.copyClipboard : null });
    if (opt.open) H.openInOs(h.guideFile);
    if (opt.json) out({ jobId: id, stage: h.stage, guideFile: h.guideFile, promptFile: h.promptFile, replyFile: h.replyFile, refFile: h.refFile, previewFile: h.previewFile, copied: h.copied });
    else console.log(`${h.guide}\n(Hướng dẫn đã lưu ở ${h.guideFile})`);
  } else if (cmd === 'submit') {
    if (!pos[0]) { usage(); process.exit(2); }
    const id = pos[0];
    const { collectHandoff } = await import('./generator/handoff.mjs');
    const r = await collectHandoff(id, { file: pos[1] || null, preview: !opt['no-preview'] });
    if (!r.ok) {
      if (opt.json) out(r);
      else {
        console.error(r.source ? 'Cảnh bị từ chối (kiểm tĩnh). Dán các lỗi này lại cho AI bên kia sửa rồi nộp lại:' : 'Chưa nộp được:');
        for (const e of r.errors || []) console.error('- ' + e);
        if (r.hint) console.error(r.hint);
      }
      process.exit(1);
    }
    const from = r.source === 'reply' ? 'câu trả lời chatbot' : 'agent ngoài ghi thẳng scene/';
    if (opt['no-preview']) {
      if (opt.json) out(r);
      else console.log(`Đã nhận cảnh (${from}). Chạy tiếp: node cli.mjs preview ${id} hoặc node cli.mjs render ${id}`);
      process.exit(0);
    }
    const done = r.job;
    const p = jobPaths(id);
    const issues = formatIssueLines(done.previewFonts || [], done.previewErrors || []);
    if (opt.json) out({ ...r, paths: p });
    else {
      for (const w of r.warnings || []) console.log('Cảnh báo kiểm tĩnh: ' + w);
      if (r.audioWarning) console.log('Cảnh báo âm thanh: ' + r.audioWarning);
      console.log(`Đã nhận cảnh (${from}).\nPreview 16 khung: ${p.preview}`);
      console.log(issues.length ? `Cảnh báo (${issues.length}):\n` + issues.map((x) => '  ' + x).join('\n') : 'Kiểm font/shader: OK (0 cảnh báo)');
      console.log(`Tiếp theo:\n  • Ưng ý, xuất MP4   : node cli.mjs render ${id}\n  • Nhờ AI sửa cảnh   : node cli.mjs revise ${id} "<lời góp ý>"\n  • Sửa ở nơi khác    : node cli.mjs handoff ${id} --revise "<lời góp ý>"`);
    }
    process.exit(done.previewErrors?.length ? 1 : 0);
  } else if (cmd === 'preview') {
    if (!pos[0]) { usage(); process.exit(2); }
    const id = pos[0];
    const done = await previewAndHold(id);
    const p = jobPaths(id);
    if (opt.open) (await import('./generator/cli-hitl.mjs')).openInOs(p.preview);
    const issues = formatIssueLines(done.previewFonts || [], done.previewErrors || []);
    if (opt.json) out({ ...done, paths: p });
    else {
      console.log(`job: ${done.id}  trạng thái: ${done.status}\nPreview: ${p.preview}`);
      console.log(issues.length ? `Cảnh báo (${issues.length}):\n` + issues.map((x) => '  ' + x).join('\n') : 'Kiểm font/shader: OK (0 cảnh báo)');
    }
    process.exit(done.previewErrors?.length ? 1 : 0);
  } else if (cmd === 'revise') {
    const id = pos[0];
    const text = typeof opt.file === 'string' ? fs.readFileSync(opt.file, 'utf8') : pos.slice(1).join(' ');
    if (!id || (!text.trim() && !opt.external)) { usage(); process.exit(2); }
    if (opt.external) {
      const H = await import('./generator/cli-hitl.mjs');
      const { writeHandoff } = await import('./generator/handoff.mjs');
      const h = writeHandoff(id, { stage: 'revise', feedback: text, copy: opt.copy ? H.copyClipboard : null });
      if (opt.json) out({ jobId: id, stage: h.stage, guideFile: h.guideFile, promptFile: h.promptFile, replyFile: h.replyFile, previewFile: h.previewFile, copied: h.copied });
      else console.log(`${h.guide}\n(Hướng dẫn đã lưu ở ${h.guideFile})`);
      process.exit(0);
    }
    let done = await reviseJob(id, { feedback: text, mode: typeof opt.mode === 'string' ? opt.mode : undefined, model: typeof opt.model === 'string' ? opt.model : undefined });
    if (!done.reviseError && !done.error && opt.render) done = await renderJob(id);
    const p = jobPaths(id);
    const issues = formatIssueLines(done.previewFonts || [], done.previewErrors || []);
    if (opt.json) out({ ...done, paths: p });
    else if (done.reviseError || done.error) {
      console.error('Sửa cảnh lỗi: ' + (done.reviseError || done.error));
    } else if (done.status === 'done') {
      console.log(`Đã sửa & render xong!\nMP4: ${p.mp4}\nPreview: ${p.preview}`);
    } else {
      console.log(`Đã sửa cảnh! Preview mới: ${p.preview}`);
      console.log(issues.length ? `Cảnh báo (${issues.length}):\n` + issues.map((x) => '  ' + x).join('\n') : 'Kiểm font/shader: OK (0 cảnh báo)');
      console.log(`Duyệt & xuất MP4: node cli.mjs render ${id}`);
    }
    process.exit((done.reviseError || done.error) ? 1 : 0);
  } else if (cmd === 'research') {
    if (!pos[0]) { usage(); process.exit(2); }
    const { planResearchInit } = await import('./generator/plan.mjs');
    const { defaultResearchFactors } = await import('./generator/research.mjs');
    const job = readJob(pos[0]);
    if (!job) { console.error('Không thấy job ' + pos[0]); process.exit(1); }
    const goal = typeof opt.goal === 'string' ? readContent(opt.goal) : (job.plan?.topic || job.content);
    const partKeys = typeof opt.parts === 'string' ? opt.parts.split(/[\s,;]+/).filter(Boolean) : ['pacing', 'visual', 'audio'];
    const r = planResearchInit({ jobId: job.id, goal, factors: defaultResearchFactors(goal, job, partKeys), force: !!opt.force });
    if (opt.json) out(r);
    else {
      console.log(`Đã tạo bộ research cho job "${job.id}" tại: ${r.researchDir}`);
      for (const f of r.factors) {
        console.log(`  • ${f.key.padEnd(12)} [${f.status.toUpperCase()}]  prompt: ${f.promptFile}`);
        console.log(`    ${''.padEnd(12)}           nộp JSON: ${f.dataFile}`);
      }
      console.log(`Xong phần nào dán JSON vào file tương ứng rồi kiểm: node cli.mjs research-check ${job.id} <phan>`);
    }
    process.exit(0);
  } else if (cmd === 'research-check') {
    if (!pos[0]) { usage(); process.exit(2); }
    const { planResearchCollect } = await import('./generator/plan.mjs');
    const r = planResearchCollect({ jobId: pos[0], part: pos[1], skip: !!opt.skip });
    if (opt.json) out(r);
    else {
      console.log(`Research job "${r.jobId}": done=[${r.done.join(', ')}]  pending=[${r.pending.join(', ')}]${r.skipped.length ? `  skipped=[${r.skipped.join(', ')}]` : ''}`);
      for (const c of r.collected) console.log(`  ✓ ${c.key}: ${c.status}`);
      for (const e of r.errors) console.log(`  ✗ ${e.key}: ${e.error}`);
      if (r.allFinished) console.log('Đã xong toàn bộ research! Kết quả sẽ tự động được nhúng vào PROMPT.md.');
    }
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'rm') {
    if (!pos[0]) { usage(); process.exit(2); }
    if (!deleteJob(pos[0])) { console.error('Không thấy job ' + pos[0]); process.exit(1); }
    console.log('đã xoá job ' + pos[0]);
    process.exit(0);
  } else if (cmd === 'run') {
    // Chạy trọn 1 job (hoặc dừng ở waiting_review nếu --pause-preview). MCP dùng lệnh này ở tiến trình tách riêng.
    if (!pos[0]) { usage(); process.exit(2); }
    if (opt.mode || opt.model || opt['pause-preview'] || readJob(pos[0])?.status === 'waiting_prompt') {
      approvePrompt(pos[0], {
        mode: typeof opt.mode === 'string' ? opt.mode : undefined,
        model: typeof opt.model === 'string' ? opt.model : undefined,
        hitlPreview: opt['pause-preview'] ? true : undefined,
      });
    }
    const done = await runJob(pos[0], { force: true });
    const p = jobPaths(pos[0]);
    if (opt.json) out(done);
    else {
      console.log(`job: ${done.id}  trạng thái: ${done.status}${done.error ? '  lỗi: ' + done.error : ''}`);
      if (done.status === 'waiting_review') console.log(`Preview 16 khung: ${p.preview}\nTiếp theo: node cli.mjs revise ${done.id} "<lời sửa>"  hoặc  node cli.mjs render ${done.id}`);
      else if (done.status === 'done') console.log(`MP4: ${p.mp4}\nPreview: ${p.preview}`);
    }
    process.exit(done.status === 'error' ? 1 : 0);
  } else if (cmd === 'run-due') {
    const res = await runDue({ log: (l) => console.log(l) });
    if (opt.json) out(res); else if (!res.length) console.log('Không có job hẹn giờ nào tới giờ.'); else for (const r of res) console.log(`${r.id}  ${r.status}${r.error ? '  ' + r.error : ''}`);
    process.exit(res.some((r) => r.status === 'error') ? 1 : 0);
  } else if (cmd === 'list') {
    const jobs = listJobs();
    if (opt.json) out(jobs);
    else for (const j of jobs) console.log(`${j.id}  ${j.status.padEnd(15)} ${String(j.templateId || j.kind || '(plan)').padEnd(11)} ${String(j.content || '').slice(0, 50).replace(/\s+/g, ' ')}`);
  } else if (cmd === 'show') {
    const j = readJob(pos[0] || '');
    if (!j) { console.error('Không thấy job'); process.exit(1); }
    out({ ...j, paths: jobPaths(j.id), log: readLog(j.id, 40) });
  } else if (cmd === 'pack') {
    await packCmd();
  } else if (['learn', 'drafts', 'draft-show', 'draft-save', 'draft-rm'].includes(cmd)) {
    await learnCmd();
  } else if (cmd === 'edit-styles') {
    const { editStyles } = await import('./edit/jobs.mjs');
    const list = editStyles();
    if (opt.json) out(list);
    else for (const s of list) console.log(`${String(s.order).padStart(2)} ${s.id.padEnd(20)} ${(s.source === 'builtin' ? 'gốc' : s.source === 'local' ? 'tự tạo' : 'cộng đồng').padEnd(9)} ${s.thumb ? '▣' : '·'} ${s.target ? `${s.target} s` : '   -'}  ${s.name} · ${s.summary}`);
  } else if (cmd === 'templates') {
    const { listTemplates } = await import('./packs/registry.mjs');
    const list = listTemplates().map((t) => ({ id: t.ref, name: t.name, category: t.category, genre: t.genre, technique: t.technique, difficulty: t.difficulty, guidance: t.hasGuidance, source: t.source, ...(t.packId ? { packId: t.packId } : {}), restricted: t.restricted }));
    const label = { builtin: 'Gốc', local: 'Tự tạo', pack: 'Cộng đồng' };
    if (opt.json) out(list);
    else for (const t of list) console.log(`${t.id} ${t.guidance ? '✓' : ' '} ${(label[t.source] || t.source).padEnd(9)} [${t.category}] ${t.name}`);
  } else usage();
} catch (e) {
  console.error('Lỗi: ' + e.message);
  process.exit(1);
}
