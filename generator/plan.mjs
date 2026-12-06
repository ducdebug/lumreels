// Quản lý luồng lập kế hoạch từng bước (Spec 01):
//   00-topic.md → 01-style.json → 02-script.json (+ brief.json) → 03-audio.json → PROMPT.md + scene/audio.json
// Dùng chung cho MCP server (plan_start / plan_step / plan_finalize) và CLI (node cli.mjs make --content "...").
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  JOBS, jobDir, jobPaths, readJob, writeJob, logTo, parseDuration, parseRunAt,
  refSheetPath, resolveMode, writeSystemPrompt, makeJobSlug, MODES,
} from './jobs.mjs';
import { resolveModel } from './config.mjs';
import { readJobContext } from './prompt.mjs';
import { researchInit, researchCollect, readJobResearch } from './research.mjs';
import { resolveTemplate, listTemplates, readGuidance, wrapUntrusted } from '../packs/registry.mjs';
import { normRatio, dimsOf } from '../engine/ratio.mjs';
import { isRestrictedSource } from '../engine/sandbox.mjs';
import { MUSIC_STYLES, MUSIC_LIST } from '../engine/audio/music.mjs';
import { SFX_NAMES, SFX_LIST } from '../engine/audio/sfx.mjs';
import { normalizeAudioPrefs, audioOptions, styleFromGuidance, voiceEngine, VIENEU_VOICES, KOKORO_VOICES } from '../engine/audio/prefs.mjs';
import { detectLang, normSpeed } from '../engine/audio/voice.mjs';
import { validateAudioSpec } from '../engine/audio/mix.mjs';
import { listClones, cloneView } from '../engine/audio/voice-store.mjs';
import {
  STYLE_INDEX_FILE, STICK_SCENE_ENTRY, extractStyleEntry, writeStyleIndex,
} from '../scripts/build-style-index.mjs';

export const PLAN_STEPS = ['style', 'script', 'audio'];

/** Thời gian tối thiểu (ms) giữa hai chặng để chặn AI Agent gọi dồn nhiều bước trong 1 lượt mà chưa hỏi người dùng. */
export function getMinTurnMs() {
  const raw = process.env.LUMREELS_PLAN_MIN_TURN_MS;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 2500;
}

export function contextFiles(jobId) {
  const dir = jobPaths(jobId).contextDir;
  return {
    dir,
    topic: path.join(dir, '00-topic.md'),
    style: path.join(dir, '01-style.json'),
    script: path.join(dir, '02-script.json'),
    audio: path.join(dir, '03-audio.json'),
  };
}

/** Đọc chỉ mục style từ templates/style-index.json (tự sinh nếu chưa có) + gộp thêm mẫu gói đã cài. */
export function loadStyleIndex() {
  let base;
  if (fs.existsSync(STYLE_INDEX_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STYLE_INDEX_FILE, 'utf8'));
      base = Array.isArray(parsed.items) ? parsed.items : [];
    } catch {
      base = writeStyleIndex().items;
    }
  } else {
    base = writeStyleIndex().items;
  }
  const items = [...base];
  for (const t of listTemplates()) {
    if (t.source === 'builtin' || !t.hasGuidance) continue;
    const md = readGuidance(t.ref);
    if (!md) continue;
    items.push(extractStyleEntry(t, md));
  }
  return items;
}

function normText(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP_WORDS = new Set([
  'muon', 'lam', 'mot', 'video', 've', 'cua', 'cho', 'voi', 'cac', 'nhung', 'hay', 'la', 'gi', 'nao',
  'duoc', 'trong', 'ngoai', 'tren', 'duoi', 'khi', 'thi', 'ma', 'va', 'hoac', 'nhu', 'the', 'nay',
  'kia', 'toi', 'minh', 'ban', 'em', 'anh', 'chi', 'nguoi', 'co', 'khong', 'dang', 'se', 'da',
  'a', 'an', 'the', 'about', 'make', 'create', 'for', 'with', 'and', 'or', 'of', 'to', 'in', 'on',
]);

// Mở rộng ngữ nghĩa nhẹ cho chủ đề tiếng Việt phổ biến để xếp hạng ứng viên chính xác hơn
const TOPIC_HINTS = [
  { match: /\b(vi sao|tai sao|co che|hoat dong|nguyen ly|khoa hoc|lo vi song|tu lanh|dien|nuoc|song|phan tu|co the|dong vat|thien nhien|vu tru)\b/, boost: ['khoa hoc', 'giai thich', 'kinh lup', 'nguoi que', 'neu nhu', 'hien tuong', 'thieu nhi', 'doi thuong'] },
  { match: /\b(neu nhu|gia su|chuyen gi xay ra|dieu gi xay ra|what if)\b/, boost: ['neu nhu', 'gia dinh', 'vu tru', 'khoa hoc'] },
  { match: /\b(tien|luong|tiet kiem|dau tu|lai suat|tai chinh|chi tieu|ngan sach|chung khoan|vang|gia)\b/, boost: ['tai chinh', 'so lieu', 'bieu do', 'so sanh', 'tiet kiem'] },
  { match: /\b(quang cao|ban hang|san pham|giam gia|khuyen mai|flash sale|mua ngay|thuong hieu|shop|tra sua|ca phe|my pham)\b/, boost: ['ads', 'quang cao', 'san pham', 'khuyen mai', 'uu dai'] },
  { match: /\b(lich su|chien tranh|co dai|vua|trieu dai|viet nam|ha noi|sai gon|van hoa|am thuc)\b/, boost: ['lich su', 'ban do', 'viet nam', 'van hoa'] },
  { match: /\b(meo|tips|bi quyet|huong dan|cach|top |buoc|sai lam|tranh)\b/, boost: ['meo', 'huong dan', 'danh sach', 'so sanh', 'nguoi que'] },
  { match: /\b(bi an|vu an|ma|kinh di|rung ron|su that)\b/, boost: ['bi an', 'ho so', 'dem bao', 'vu an'] },
  { match: /\b(hai|meme|pov|doi thuong|di lam|van phong|deadline)\b/, boost: ['hai', 'meme', 'pov', 'nguoi que', 'hoat hinh'] },
];

/**
 * Xếp hạng và lọc ứng viên style theo chủ đề, danh mục, tỉ lệ khung.
 * Trả top `limit` ứng viên đủ chi tiết (`fit`, `notFit`, `slotsSummary`) + tóm tắt 1 dòng cho các mẫu còn lại.
 */
export function rankStyleCandidates({ topic, category, ratio, limit = 25 } = {}) {
  const all = loadStyleIndex();
  const pool = category ? all.filter((x) => x.category === category || x.kind === 'stick-scene') : all;
  const normTopic = normText(topic);
  const tokens = normTopic.split(' ').filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  const bigrams = [];
  for (let i = 0; i < tokens.length - 1; i++) bigrams.push(`${tokens[i]} ${tokens[i + 1]}`);

  const boostedTerms = [];
  for (const h of TOPIC_HINTS) {
    if (h.match.test(normTopic)) boostedTerms.push(...h.boost);
  }

  const wantRatio = ratio ? normRatio(ratio) : null;
  const scored = pool.map((item) => {
    let score = 0;
    const fitText = normText((item.fit || []).join(' '));
    const notFitText = normText((item.notFit || []).join(' '));
    const metaText = normText(`${item.name} ${item.genre} ${item.blurb} ${item.oneLine} ${item.category}`);

    for (const bg of bigrams) {
      if (fitText.includes(bg)) score += 7;
      if (metaText.includes(bg)) score += 6;
      if (notFitText.includes(bg)) score -= 6;
    }
    for (const tok of tokens) {
      if (fitText.includes(tok)) score += 3;
      if (metaText.includes(tok)) score += 2.5;
      if (notFitText.includes(tok)) score -= 3;
    }
    for (const term of boostedTerms) {
      if (fitText.includes(term)) score += 4;
      if (metaText.includes(term)) score += 3.5;
      if (item.category === term) score += 3;
      if (notFitText.includes(term)) score -= 4;
    }
    if (wantRatio) {
      const supports = item.aspect === wantRatio || (Array.isArray(item.supportedAspects) && item.supportedAspects.includes(wantRatio));
      if (supports) score += 2;
    }
    if (category && item.category === category) score += 4;
    // Giữ stick-scene luôn nổi bật với chủ đề giải thích / đời thường
    if (item.kind === 'stick-scene') score += 2.5;
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score || String(a.item.id).localeCompare(String(b.item.id)));

  // Lấy top `limit` ứng viên, đảm bảo luôn có stick-scene (trừ khi user lọc riêng ads)
  const top = scored.slice(0, limit).map((s) => s.item);
  if (category !== 'ads' && !top.some((x) => x.kind === 'stick-scene')) {
    const stick = pool.find((x) => x.kind === 'stick-scene');
    if (stick) {
      top.pop();
      top.push(stick);
    }
  }
  const topIds = new Set(top.map((x) => x.id));
  const otherStylesSummary = scored
    .filter((s) => !topIds.has(s.item.id))
    .map(({ item }) => `${item.id}: ${item.name} [${item.category}${item.genre ? ' · ' + item.genre : ''}]`);

  return {
    total: pool.length,
    candidates: top.map((x) => ({
      id: x.id,
      kind: x.kind,
      name: x.name,
      category: x.category,
      genre: x.genre,
      aspect: x.aspect,
      ...(x.supportedAspects ? { supportedAspects: x.supportedAspects } : {}),
      durationS: x.durationS,
      narration: x.narration,
      blurb: x.blurb,
      fit: x.fit,
      notFit: x.notFit,
      slotsSummary: x.slotsSummary,
      musicStyle: x.musicStyle,
    })),
    otherStylesSummary,
  };
}

function issueGate(step) {
  return {
    step,
    token: crypto.randomBytes(8).toString('hex'),
    issuedAt: Date.now(),
  };
}

function verifyGate(job, { step, stepToken, userConfirmed, userReply, bypassTurnDelay = false }) {
  const gate = job?.plan?.gate;
  if (!gate?.token) {
    const err = new Error('Job này không có Step Gate đang mở. Hãy bắt đầu bằng plan_start.');
    err.code = 'STEP_GATE_MISSING';
    throw err;
  }
  if (!stepToken || String(stepToken).trim() !== gate.token) {
    const err = new Error('Step Gate: stepToken không hợp lệ hoặc đã sử dụng. Chỉ gọi plan_step sau khi trình bày lựa chọn và nhận phản hồi từ người dùng.');
    err.code = 'STEP_GATE_TOKEN';
    throw err;
  }
  if (userConfirmed !== true) {
    const err = new Error('Step Gate: thiếu xác nhận người dùng (userConfirmed=true). Bạn PHẢI trình bày phương án kèm [1 - Mặc định] và DỪNG ĐỢI người dùng trả lời trước khi gọi plan_step.');
    err.code = 'STEP_GATE_CONFIRM';
    throw err;
  }
  const reply = String(userReply || '').trim();
  if (!reply) {
    const err = new Error('Step Gate: thiếu userReply (tóm tắt phản hồi của người dùng, vd "ok", "1", "thêm ý đừng bỏ giấy bạc"). Không được tự chốt bước thay người dùng.');
    err.code = 'STEP_GATE_REPLY';
    throw err;
  }
  const minMs = bypassTurnDelay ? 0 : getMinTurnMs();
  const elapsed = Date.now() - Number(gate.issuedAt || 0);
  if (minMs > 0 && elapsed < minMs) {
    const err = new Error(`Step Gate chặn gọi dồn trong cùng 1 lượt (${elapsed}ms < ${minMs}ms cho bước "${step}"). Hãy trình bày lựa chọn (kèm [1 - Mặc định]) cho người dùng và DỪNG ĐỢI phản hồi ở lượt tiếp theo.`);
    err.code = 'STEP_GATE_TOO_FAST';
    throw err;
  }
  return reply;
}

/** Ghi dấu thời điểm preview.jpg được trả cho người dùng (dùng cho Step Gate của render_job trên job planning). */
export function recordPreviewShown(jobId) {
  const job = readJob(jobId);
  if (!job?.plan) return job;
  job.plan.previewShownAt = Date.now();
  if (job.status === 'waiting_agent' || job.status === 'previewing') job.status = 'waiting_review';
  return writeJob(job);
}

/** Kiểm tra Step Gate trước khi gọi render_job trên job đi từ luồng planning. */
export function assertPreviewGate(job, { bypassTurnDelay = false } = {}) {
  if (!job?.plan) return;
  if (job.status === 'planning') {
    const err = new Error('Job đang ở bước planning — cần hoàn tất Style/Kịch bản/Âm thanh, gọi plan_finalize, dựng cảnh và preview_job trước khi render_job.');
    err.code = 'PLAN_INCOMPLETE';
    throw err;
  }
  const pv = jobPaths(job.id).preview;
  if (!fs.existsSync(pv) || !job.plan.previewShownAt) {
    const err = new Error('Step Gate: chưa qua bước xem preview.jpg. Hãy gọi preview_job, trình bày ảnh preview (kèm [Mặc định: Xuất MP4 luôn]) và chờ người dùng chốt trước khi gọi render_job.');
    err.code = 'PREVIEW_GATE_MISSING';
    throw err;
  }
  const minMs = bypassTurnDelay ? 0 : getMinTurnMs();
  const elapsed = Date.now() - Number(job.plan.previewShownAt || 0);
  if (minMs > 0 && elapsed < minMs) {
    const err = new Error(`Step Gate chặn gọi dồn preview_job → render_job trong cùng 1 lượt (${elapsed}ms < ${minMs}ms). Hãy cho người dùng xem preview.jpg và DỪNG ĐỢI họ xác nhận trước khi gọi render_job.`);
    err.code = 'PREVIEW_GATE_TOO_FAST';
    throw err;
  }
}

/** Rút mục §1, §2, §3, §9, §10 của guidance mẫu để Agent lên kịch bản chuẩn ô nội dung. */
export function extractGuidanceForScripting(templateId) {
  const t = resolveTemplate(templateId);
  if (!t?.file) throw new Error(`Mẫu ${templateId} không có hoặc chưa có guidance`);
  const md = readGuidance(t.ref);
  const parts = String(md).replace(/\r\n/g, '\n').split(/^(?=## )/m);
  const keep = parts.filter((p) => /^##\s*(1|2|3|9|10)\.\s/.test(p)).map((p) => p.trim()).join('\n\n');
  const body = t.source === 'builtin'
    ? keep
    : wrapUntrusted(keep, crypto.randomBytes(8).toString('hex'), `Guidance mẫu ${t.ref} (§1–§3, §9–§10)`);
  return {
    templateId: t.ref,
    templateTitle: t.meta.name,
    source: t.source,
    narration: !!t.meta.narration,
    musicStyle: styleFromGuidance(md),
    sections: body,
  };
}

const STICK_SCENE_SCRIPT_GUIDE = [
  '## Hướng dẫn lên kịch bản cho Stick Scene (Hoạt hình người que)',
  '- Chia thành 2–4 cảnh ngắn (tổng 12–20s), mỗi cảnh có 1 ẩn dụ hình ảnh trực quan rõ ràng cho nhân vật người que.',
  '- Mỗi cảnh ghi rõ: `fromS`, `toS`, `visual` (hành động của người que + đạo cụ + biến đổi), `slots` (`tieu_de`, `chu_thich` ngắn gọn), và `narration` (lời đọc tự nhiên, ~2,5–3 từ/giây).',
  '- Khung mặc định 16:9 (YouTube) hoặc 9:16 (Reels/Shorts/TikTok).',
].join('\n');

/**
 * Bước 0: Khởi tạo job ở trạng thái `planning`, ghi `context/00-topic.md`, trả ứng viên style + `stepToken`.
 */
export function planStart({ topic, name, category, ratio, durationS, skipResearch = false, source = 'mcp' } = {}) {
  const cleanTopic = String(topic || '').trim();
  if (cleanTopic.length < 3) throw new Error('Chủ đề (topic) quá ngắn (tối thiểu 3 ký tự)');
  if (cleanTopic.length > 4000) throw new Error('Chủ đề (topic) quá dài (tối đa 4000 ký tự)');
  const aspect = ratio ? normRatio(ratio) : '9:16';
  const { width, height } = dimsOf(aspect);
  const dur = durationS !== undefined && durationS !== null && durationS !== '' ? parseDuration(durationS) : 8;

  const id = makeJobSlug(cleanTopic, { name, fallback: 'plan' });
  const dir = path.join(JOBS, id);
  fs.mkdirSync(path.join(dir, 'scene'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'context'), { recursive: true });

  const files = contextFiles(id);
  fs.writeFileSync(files.topic, `# Chủ đề / Yêu cầu gốc\n\n${cleanTopic}\n`);

  const gate = skipResearch ? issueGate('style') : null;
  const currentStep = skipResearch ? 'style' : 'research';
  const researchState = skipResearch ? 'skipped' : 'pending';
  const job = {
    id,
    kind: 'template',
    templateId: null,
    templateTitle: null,
    templateSource: 'builtin',
    restricted: false,
    content: cleanTopic,
    durationS: dur,
    aspect,
    width,
    height,
    mode: source === 'cli' ? 'auto' : 'manual',
    hasRef: false,
    audio: { music: 'auto', voice: 'auto', sfx: true },
    guidanceLang: 'auto',
    hitl: { prompt: false, preview: true },
    status: 'planning',
    runAt: null,
    source,
    createdAt: new Date().toISOString(),
    plan: {
      topic: cleanTopic,
      category: category || null,
      requestedRatio: ratio ? aspect : null,
      requestedDurationS: durationS !== undefined && durationS !== null && durationS !== '' ? dur : null,
      currentStep,
      researchState,
      completedSteps: [],
      staleSteps: [],
      gate,
    },
  };
  writeJob(job);
  logTo(job)(`khởi tạo phiên planning (${source}, step=${currentStep}): "${cleanTopic.slice(0, 160)}"`);

  if (!skipResearch) {
    return {
      jobId: id,
      status: 'planning',
      contextFile: files.topic,
      currentStep: 'research',
      researchRequired: true,
      next: `BƯỚC TIẾP THEO BẮT BUỘC (trước khi chọn Style): Phân tích riêng cho video "${cleanTopic.slice(0, 120)}" 2–4 yếu tố quan trọng nhất cần research (vd: pacing/hook, visual/background, audio/voice speed, hoặc yếu tố đặc thù của chủ đề — mỗi video 1 bộ riêng, không cứng nhắc), rồi GỌI NGAY research_init({ jobId: "${id}", goal, factors }) để tạo các file <phan>.prompt.md + khung <phan>.json trong jobs/${id}/research/. Sau khi gọi research_init, liệt kê rõ các file prompt để người dùng đi research bên ngoài + file JSON để nộp, nhắc câu báo xong ("phần <ten> của job ${id} đã hoàn thành") rồi DỪNG ĐỢI. (Chỉ bỏ qua nếu người dùng chủ động bảo bỏ qua research → khi đó gọi research_collect({ jobId: "${id}", skip: true })).`,
    };
  }

  const ranked = rankStyleCandidates({ topic: cleanTopic, category, ratio: ratio || undefined });
  return {
    jobId: id,
    status: 'planning',
    contextFile: files.topic,
    currentStep: 'style',
    stepToken: gate.token,
    totalStyles: ranked.total,
    candidates: ranked.candidates,
    otherStylesSummary: ranked.otherStylesSummary,
    next: 'CHƯA gọi plan_step ngay trong lượt này! Hãy tự lọc ra 3–4 style hợp nhất từ candidates (chú ý cả mục notFit để loại mẫu kỵ), đánh dấu phương án tốt nhất là [1 - Mặc định], trình bày ngắn gọn cho người dùng (nhắc gõ ok / 1 / Enter để chốt Mặc định hoặc chọn số/góp ý) rồi DỪNG ĐỢI phản hồi.',
  };
}

/**
 * Wrapper cho researchInit gắn với Step Gate của phiên planning (chuyển researchState → waiting_user).
 */
export function planResearchInit(opts = {}) {
  const res = researchInit(opts);
  const job = readJob(res.jobId);
  if (job?.plan) {
    job.plan.researchState = 'waiting_user';
    if (!job.plan.completedSteps?.includes('style')) job.plan.currentStep = 'research';
    writeJob(job);
  }
  return res;
}

/**
 * Wrapper cho researchCollect gắn với Step Gate: khi toàn bộ research đã xong (hoặc được skip),
 * tự mở khoá bước `style` (cấp stepToken + trả danh sách candidates để AI đề xuất Style bám sát kết quả research).
 */
export function planResearchCollect(opts = {}) {
  const res = researchCollect(opts);
  const job = readJob(res.jobId);
  if (!job?.plan) return res;

  if (res.allFinished) {
    job.plan.researchState = res.done.length ? 'done' : 'skipped';
    if (job.plan.currentStep === 'research') {
      const gate = issueGate('style');
      job.plan.currentStep = 'style';
      job.plan.gate = gate;
      writeJob(job);
      const ranked = rankStyleCandidates({
        topic: job.plan.topic || job.content,
        category: job.plan.category || undefined,
        ratio: job.plan.requestedRatio || undefined,
      });
      const research = readJobResearch(jobDir(job.id));
      return {
        ...res,
        unlockedStep: 'style',
        stepToken: gate.token,
        totalStyles: ranked.total,
        candidates: ranked.candidates,
        otherStylesSummary: ranked.otherStylesSummary,
        researchSummary: research.items,
        next: res.done.length
          ? `Đã hoàn tất research cho job "${job.id}" và mở khoá bước Style! Hãy tóm tắt ngắn các điểm chính rút ra từ research, lọc 3–4 style hợp nhất từ candidates (đánh dấu [1 - Mặc định], lồng luôn hướng nhịp/background/góc máy từ research) rồi DỪNG ĐỢI người dùng chọn trước khi gọi plan_step(step="style").`
          : `Đã bỏ qua research và mở khoá bước Style cho job "${job.id}"! Hãy lọc 3–4 style hợp nhất từ candidates (đánh dấu [1 - Mặc định]), trình bày ngắn gọn cho người dùng và DỪNG ĐỢI phản hồi trước khi gọi plan_step(step="style").`,
      };
    }
    writeJob(job);
  }
  return res;
}

function buildBriefFromContext(style, script, audio = null) {
  const scenes = (script.scenes || []).map((s, i) => ({
    scene: s.scene ?? (i + 1),
    from: s.fromS,
    to: s.toS,
    visual: s.visual || '',
    slots: s.slots || {},
    ...(s.narration ? { narration: s.narration } : {}),
  }));
  // Gộp slots toàn cục từ các cảnh để tương thích với các kiểm tra đọc brief.slots
  const mergedSlots = {};
  for (const sc of scenes) {
    for (const [k, v] of Object.entries(sc.slots || {})) {
      if (mergedSlots[k] === undefined) mergedSlots[k] = v;
    }
  }
  return {
    templateId: style.kind === 'stick-scene' ? 'stick-scene' : style.templateId,
    kind: style.kind || 'template',
    durationS: script.durationS || style.durationS || 8,
    lang: script.lang || 'vi',
    angle: style.angle || '',
    ...(style.styleNote ? { styleNote: style.styleNote } : {}),
    slots: mergedSlots,
    scenes,
    assumptions: Array.isArray(script.assumptions) ? script.assumptions : [],
    ...(audio ? { audioPlan: { music: audio.music?.style || null, voice: audio.voice?.id || null, sfxEnabled: audio.sfx?.enabled !== false } } : {}),
    notes: 'Sinh tự động từ context/01-style.json + context/02-script.json (người dùng đã duyệt từng bước)',
  };
}

function buildAudioSkeleton(script, audio) {
  const durationS = Number(script.durationS) || 8;
  const spec = {
    music: audio.music ? { style: audio.music.style, gain: typeof audio.music.gain === 'number' ? audio.music.gain : (audio.voice ? -12 : -9) } : null,
    sfx: [],
    voice: null,
  };
  if (audio.voice && audio.voice.id && audio.voice.id !== 'none') {
    const lines = (script.scenes || [])
      .filter((s) => String(s.narration || '').trim())
      .map((s) => ({ t: Math.max(0, Number(s.fromS) || 0), text: String(s.narration).trim() }));
    if (lines.length) {
      const ve = voiceEngine(audio.voice.id);
      const speed = audio.voice.speed !== undefined ? normSpeed(audio.voice.speed) : 1;
      spec.voice = {
        speaker: ve.speaker,
        engine: ve.engine,
        ...(Math.abs(speed - 1) >= 0.01 ? { speed } : {}),
        gain: 0,
        lines,
      };
    }
  }
  if (audio.sfx?.enabled !== false && Array.isArray(audio.sfx?.cues) && audio.sfx.cues.length) {
    const cues = audio.sfx.cues;
    spec.sfx = cues.map((c, idx) => {
      const autoT = cues.length === 1
        ? +(Math.min(1, durationS * 0.2)).toFixed(2)
        : +(0.3 + ((Math.max(1, durationS - 0.8)) * idx) / cues.length).toFixed(2);
      return {
        t: typeof c.t === 'number' && c.t >= 0 && c.t < durationS ? c.t : autoT,
        name: c.sfx,
        gain: -6,
      };
    });
  }
  return validateAudioSpec(spec);
}

function buildAudioCatalogForJob(job, script) {
  const o = audioOptions();
  const g = job.kind === 'template' && job.templateId ? readGuidance(job.templateId) : null;
  const recommendedMusic = g ? styleFromGuidance(g) : 'playful';
  const hasNarration = (script.scenes || []).some((s) => String(s.narration || '').trim().length > 0);
  const lang = script.lang || 'vi';
  let preset = o.voices
    .filter((v) => v.engine && !v.mine && v.lang === lang)
    .map((v) => ({ id: v.id, name: v.name, gender: v.gender, region: v.region, style: v.style, engine: v.engine, lang: v.lang }));
  if (!preset.length) {
    const fallbackList = lang === 'en' ? KOKORO_VOICES : VIENEU_VOICES;
    preset = fallbackList.slice(0, 8).map((v) => ({ id: v.id, name: v.name, gender: v.gender, region: v.region, style: v.style, engine: v.engine, lang: v.lang }));
  }
  const mine = listClones().filter((c) => c.status === 'ready').map((c) => {
    const v = cloneView(c);
    return { id: v.id, name: v.name, engine: 'vieneu', lang: 'vi', mine: true };
  });
  return {
    recommendedMusic,
    hasNarration,
    lang,
    musicStyles: MUSIC_LIST.map((m) => ({ id: m.name, desc: m.desc })),
    voices: { mine, preset },
    sfxList: SFX_LIST.map((s) => ({ name: s.name, desc: s.desc })),
    hint: o.hint,
  };
}

/**
 * Lưu 1 chặng quyết định của người dùng (`style` | `script` | `audio`) vào `jobs/<jobId>/context/01..03`.
 * Hỗ trợ lùi bước (quay lại sửa style hoặc script bất kỳ lúc nào → tự đánh dấu bước sau cần duyệt lại).
 */
export function planStep({ jobId, step, stepToken, userConfirmed, userReply, data = {}, bypassTurnDelay = false } = {}) {
  const job = readJob(jobId);
  if (!job) throw new Error('Không thấy job ' + jobId);
  if (!job.plan) throw new Error(`Job ${jobId} không phải phiên planning (tạo bằng create_video).`);
  if (job.plan.currentStep === 'research' || (job.plan.researchState && !['done', 'skipped'].includes(job.plan.researchState))) {
    throw new Error(`Chặng Research của job "${jobId}" chưa hoàn tất (đang ở trạng thái: ${job.plan.researchState || 'pending'}). Hãy gọi research_init({ jobId, factors }) để tạo prompt research cho người dùng và thu kết quả bằng research_collect (hoặc gọi research_collect({ jobId, skip: true }) nếu người dùng chủ động yêu cầu bỏ qua research).`);
  }
  if (!PLAN_STEPS.includes(step)) throw new Error(`Bước không hợp lệ: "${step}" (chỉ nhận: ${PLAN_STEPS.join(' | ')})`);

  const reply = verifyGate(job, { step, stepToken, userConfirmed, userReply, bypassTurnDelay });
  const files = contextFiles(jobId);
  const ctx = readJobContext(jobDir(jobId));
  const log = logTo(job);

  // ==================== BƯỚC 1: STYLE ====================
  if (step === 'style') {
    const rawKind = String(data.kind || '').trim().toLowerCase();
    const rawTpl = data.templateId !== undefined && data.templateId !== null ? String(data.templateId).trim() : '';
    const isStick = rawKind === 'stick-scene' || rawTpl === 'stick-scene';
    const kind = isStick ? 'stick-scene' : 'template';

    let templateId = null;
    let templateTitle = STICK_SCENE_ENTRY.name;
    let templateSource = 'builtin';
    let packId = undefined;
    let restricted = false;
    let technique = STICK_SCENE_ENTRY.technique;
    let hasRef = false;

    if (kind === 'template') {
      if (!rawTpl) throw new Error('Thiếu data.templateId (vd "008" hoặc mã gói, hoặc chọn kind="stick-scene").');
      const t = resolveTemplate(rawTpl);
      if (!t) throw new Error(`Không có mẫu "${rawTpl}" trong kho LumReels.`);
      if (!t.file) throw new Error(`Mẫu "${t.ref}" chưa có guidance.`);
      templateId = t.ref;
      templateTitle = data.templateTitle || t.meta.name;
      templateSource = t.source;
      packId = t.packId;
      restricted = isRestrictedSource(t.source);
      technique = t.meta.technique || [];
      const sheet = t.source === 'builtin' ? refSheetPath(templateId) : null;
      hasRef = !!sheet && fs.existsSync(sheet);
      if (hasRef) fs.copyFileSync(sheet, path.join(jobDir(jobId), 'ref-sheet.jpg'));
    }

    const aspect = normRatio(data.aspect ?? data.ratio ?? job.plan.requestedRatio ?? (isStick ? '16:9' : '9:16'));
    const { width, height } = dimsOf(aspect);
    const defaultDur = job.plan.requestedDurationS ?? (isStick ? 15 : 8);
    const durationS = parseDuration(data.durationS, defaultDur);
    const styleDoc = {
      kind,
      templateId,
      templateTitle,
      aspect,
      durationS,
      angle: String(data.angle || '').trim(),
      styleNote: String(data.styleNote || '').trim(),
      ...(data.pacing ? { pacing: String(data.pacing).trim() } : {}),
      ...(data.background ? { background: String(data.background).trim() } : {}),
      ...(data.cameraStyle ? { cameraStyle: String(data.cameraStyle).trim() } : {}),
      ...(data.mood ? { mood: String(data.mood).trim() } : {}),
      pickedFrom: Array.isArray(data.pickedFrom) ? data.pickedFrom.map(String) : [],
      usedDefault: !!data.usedDefault,
      decidedAt: new Date().toISOString(),
    };
    fs.writeFileSync(files.style, JSON.stringify(styleDoc, null, 2) + '\n');

    const completed = new Set(job.plan.completedSteps || []);
    const stale = new Set(job.plan.staleSteps || []);
    const revising = completed.has('script');
    completed.add('style');
    if (revising) {
      stale.add('script');
      if (completed.has('audio')) stale.add('audio');
    }

    const nextGate = issueGate('script');
    job.kind = kind;
    job.templateId = templateId;
    job.templateTitle = templateTitle;
    job.templateSource = templateSource;
    if (packId) job.packId = packId; else delete job.packId;
    job.restricted = restricted;
    job.aspect = aspect;
    job.width = width;
    job.height = height;
    job.durationS = durationS;
    job.hasRef = hasRef;
    job.model = resolveModel(data.model || 'auto', technique);
    if (styleDoc.styleNote) job.userNote = styleDoc.styleNote;
    job.status = 'planning';
    job.plan.currentStep = 'script';
    job.plan.completedSteps = [...completed];
    job.plan.staleSteps = [...stale];
    job.plan.gate = nextGate;
    writeJob(job);

    log(`chốt 01-style.json (${kind}${templateId ? ' ' + templateId : ''} "${templateTitle}", ${aspect}, ${durationS}s${styleDoc.usedDefault ? ', Mặc định' : ''}) — phản hồi: "${reply.slice(0, 120)}"`);

    const guidance = kind === 'template'
      ? extractGuidanceForScripting(templateId)
      : { templateId: null, templateTitle, source: 'builtin', narration: true, musicStyle: 'playful', sections: STICK_SCENE_SCRIPT_GUIDE };

    return {
      ok: true,
      jobId,
      step: 'style',
      savedFile: files.style,
      style: styleDoc,
      nextStep: 'script',
      stepToken: nextGate.token,
      staleSteps: job.plan.staleSteps,
      guidance,
      ...(revising && ctx.script ? { previousScript: ctx.script } : {}),
      next: revising
        ? 'Đã cập nhật 01-style.json sang style mới (02-script.json cũ đã được đánh dấu cần duyệt lại). Hãy viết đề xuất kịch bản mới khớp §3 ô nội dung của style mới, đánh dấu [Mặc định: Duyệt kịch bản này], trình bày cho người dùng và DỪNG ĐỢI phản hồi trước khi gọi plan_step(step="script").'
        : 'Đã lưu context/01-style.json. CHƯA gọi plan_step(step="script") trong lượt này! Hãy đọc mục §3 Ô nội dung ở guidance trên, lên đề xuất kịch bản chia cảnh + chữ trên màn + lời đọc, đánh dấu [Mặc định: Duyệt kịch bản này], trình bày ngắn gọn cho người dùng và DỪNG ĐỢI phản hồi.',
    };
  }

  // ==================== BƯỚC 2: SCRIPT ====================
  if (step === 'script') {
    if (!ctx.style) throw new Error('Thiếu context/01-style.json — hãy chốt Style trước khi sang bước Kịch bản.');
    const rawScenes = Array.isArray(data.scenes) ? data.scenes : [];
    if (!rawScenes.length) throw new Error('Thiếu data.scenes (mảng ít nhất 1 cảnh gồm fromS, toS, visual, slots, narration).');

    const scenes = rawScenes.map((s, i) => {
      const fromS = Number(s.fromS ?? s.from ?? 0);
      const toS = Number(s.toS ?? s.to ?? 0);
      if (!Number.isFinite(fromS) || !Number.isFinite(toS) || fromS < 0 || toS <= fromS) {
        throw new Error(`Cảnh ${i + 1}: mốc thời gian không hợp lệ (fromS=${s.fromS}, toS=${s.toS}; cần 0 <= fromS < toS).`);
      }
      const visual = String(s.visual || '').trim();
      const slots = s.slots && typeof s.slots === 'object' && !Array.isArray(s.slots) ? s.slots : {};
      const narration = String(s.narration || '').trim();
      if (!visual && !Object.keys(slots).length) {
        throw new Error(`Cảnh ${i + 1}: cần ít nhất visual (mô tả hình ảnh) hoặc slots (chữ trên màn).`);
      }
      return {
        scene: Number(s.scene) || (i + 1),
        fromS: +fromS.toFixed(2),
        toS: +toS.toFixed(2),
        visual,
        ...(s.camera ? { camera: String(s.camera).trim() } : {}),
        ...(s.emphasis ? { emphasis: String(s.emphasis).trim() } : {}),
        slots,
        narration,
      };
    });

    const maxToS = Math.max(...scenes.map((s) => s.toS));
    const durationS = parseDuration(data.durationS ?? maxToS ?? ctx.style.durationS, ctx.style.durationS || 8);
    const sampleText = scenes.map((s) => `${s.narration} ${Object.values(s.slots || {}).join(' ')} ${s.visual}`).join(' ');
    const lang = data.lang === 'en' || data.lang === 'vi' ? data.lang : detectLang(sampleText || job.content);

    const scriptDoc = {
      durationS,
      lang,
      scenes,
      assumptions: Array.isArray(data.assumptions) ? data.assumptions.map(String) : [],
      usedDefault: !!data.usedDefault,
      decidedAt: new Date().toISOString(),
    };
    fs.writeFileSync(files.script, JSON.stringify(scriptDoc, null, 2) + '\n');

    // Tự động sinh brief.json từ 01-style + 02-script
    const brief = buildBriefFromContext(ctx.style, scriptDoc, ctx.audio);
    const briefFile = jobPaths(jobId).brief;
    fs.writeFileSync(briefFile, JSON.stringify(brief, null, 2) + '\n');

    const completed = new Set(job.plan.completedSteps || []);
    const stale = new Set(job.plan.staleSteps || []);
    const hadAudio = completed.has('audio');
    completed.add('script');
    stale.delete('script');
    if (hadAudio) stale.add('audio');

    const nextGate = issueGate('audio');
    job.durationS = durationS;
    job.status = 'planning';
    job.plan.currentStep = 'audio';
    job.plan.completedSteps = [...completed];
    job.plan.staleSteps = [...stale];
    job.plan.gate = nextGate;
    writeJob(job);

    log(`chốt 02-script.json + brief.json (${scenes.length} cảnh, ${durationS}s, lang=${lang}${scriptDoc.usedDefault ? ', Mặc định' : ''}) — phản hồi: "${reply.slice(0, 120)}"`);

    const audioCatalog = buildAudioCatalogForJob(job, scriptDoc);
    return {
      ok: true,
      jobId,
      step: 'script',
      savedFile: files.script,
      briefFile,
      script: scriptDoc,
      nextStep: 'audio',
      stepToken: nextGate.token,
      staleSteps: job.plan.staleSteps,
      audioCatalog,
      ...(hadAudio && ctx.audio ? { previousAudio: ctx.audio } : {}),
      next: 'Đã lưu context/02-script.json (+ brief.json). CHƯA gọi plan_step(step="audio") trong lượt này! Hãy chọn phương án [1 - Mặc định] (giọng đọc + nhạc nền + các tiếng động SFX khớp các cảnh từ audioCatalog) kèm 1–2 phương án thay thế ngắn gọn, trình bày cho người dùng và DỪNG ĐỢI phản hồi.',
    };
  }

  // ==================== BƯỚC 3: AUDIO ====================
  if (!ctx.style) throw new Error('Thiếu context/01-style.json — hãy chốt Style trước.');
  if (!ctx.script) throw new Error('Thiếu context/02-script.json — hãy chốt Kịch bản trước.');
  if ((job.plan.staleSteps || []).includes('script')) {
    throw new Error('context/02-script.json đang cần duyệt lại sau khi đổi Style. Hãy gọi plan_step(step="script") trước khi sang bước Âm thanh.');
  }

  const g = job.kind === 'template' && job.templateId ? readGuidance(job.templateId) : null;
  const fallbackMusic = g ? styleFromGuidance(g) : 'playful';

  // Chuẩn hoá music
  let musicDoc = null;
  if (data.music !== null && data.music !== undefined && data.music !== 'none') {
    const rawStyle = typeof data.music === 'string' ? data.music.trim() : String(data.music.style || '').trim();
    if (rawStyle && rawStyle !== 'none') {
      const resolvedStyle = rawStyle === 'auto' ? fallbackMusic : rawStyle;
      if (!MUSIC_STYLES.includes(resolvedStyle)) {
        throw new Error(`music.style "${resolvedStyle}" không hợp lệ (có: none | auto | ${MUSIC_STYLES.join(' | ')})`);
      }
      const gain = typeof data.music === 'object' && typeof data.music.gain === 'number' ? data.music.gain : -9;
      musicDoc = { style: resolvedStyle, gain };
    }
  }

  // Chuẩn hoá voice
  let voiceDoc = null;
  if (data.voice !== null && data.voice !== undefined && data.voice !== 'none') {
    const rawId = typeof data.voice === 'string' ? data.voice.trim() : String(data.voice.id || data.voice.speaker || '').trim();
    const rawSpeed = typeof data.voice === 'object' ? data.voice.speed : undefined;
    const speed = rawSpeed !== undefined && rawSpeed !== null && rawSpeed !== '' ? normSpeed(rawSpeed) : 1;
    if (rawId && rawId !== 'none') {
      const prefs = normalizeAudioPrefs({ voice: rawId });
      if (prefs.voice === 'auto') {
        const defaultId = (ctx.script.lang || 'vi') === 'en' ? 'af_heart' : 'Trúc Ly';
        const ve = voiceEngine(defaultId);
        voiceDoc = { id: defaultId, engine: ve.engine, lang: ve.lang, ...(Math.abs(speed - 1) >= 0.01 ? { speed } : {}) };
      } else {
        const ve = voiceEngine(prefs.voice);
        voiceDoc = { id: prefs.voice, engine: ve.engine, lang: ve.lang, ...(Math.abs(speed - 1) >= 0.01 ? { speed } : {}) };
      }
    }
  }

  // Chuẩn hoá sfx
  const rawSfx = data.sfx;
  let sfxEnabled = true;
  let rawCues = [];
  if (typeof rawSfx === 'boolean') {
    sfxEnabled = rawSfx;
  } else if (rawSfx && typeof rawSfx === 'object') {
    sfxEnabled = rawSfx.enabled !== false;
    rawCues = Array.isArray(rawSfx.cues) ? rawSfx.cues : [];
  }
  const cues = [];
  if (sfxEnabled) {
    for (const [i, c] of rawCues.entries()) {
      const name = String(c?.sfx || c?.name || '').trim();
      if (!SFX_NAMES.includes(name)) {
        throw new Error(`sfx.cues[${i}].sfx "${name}" không có (có: ${SFX_NAMES.join(', ')})`);
      }
      const when = String(c?.when || '').trim() || `Mốc ${i + 1}`;
      const cue = { when, sfx: name };
      if (typeof c?.t === 'number' && Number.isFinite(c.t) && c.t >= 0) cue.t = +c.t.toFixed(2);
      cues.push(cue);
    }
  }

  const audioDoc = {
    music: musicDoc,
    voice: voiceDoc,
    sfx: { enabled: sfxEnabled, cues },
    usedDefault: !!data.usedDefault,
    decidedAt: new Date().toISOString(),
  };
  fs.writeFileSync(files.audio, JSON.stringify(audioDoc, null, 2) + '\n');

  const completed = new Set(job.plan.completedSteps || []);
  const stale = new Set(job.plan.staleSteps || []);
  completed.add('audio');
  stale.delete('audio');

  const nextGate = issueGate('ready');
  job.audio = normalizeAudioPrefs({
    music: musicDoc ? musicDoc.style : 'none',
    voice: voiceDoc ? voiceDoc.id : 'none',
    sfx: sfxEnabled,
  });
  job.plan.currentStep = 'ready';
  job.plan.completedSteps = [...completed];
  job.plan.staleSteps = [...stale];
  job.plan.gate = nextGate;
  writeJob(job);

  log(`chốt 03-audio.json (nhạc=${musicDoc?.style || 'none'}, giọng=${voiceDoc?.id || 'none'}, sfx=${sfxEnabled ? cues.length + ' cue' : 'tắt'}${audioDoc.usedDefault ? ', Mặc định' : ''}) — phản hồi: "${reply.slice(0, 120)}"`);

  return {
    ok: true,
    jobId,
    step: 'audio',
    savedFile: files.audio,
    audio: audioDoc,
    readyToFinalize: true,
    stepToken: nextGate.token,
    next: 'ĐỦ CONTEXT (00-topic + 01-style + 02-script + 03-audio)! Gọi plan_finalize({ jobId }) ngay để biên dịch brief.json + PROMPT.md + scene/audio.json khung sườn và chuyển sang dựng cảnh → chụp preview.jpg → dừng đợi người dùng duyệt trước khi render_job.',
  };
}

/**
 * Kiểm tra đủ 3 file context/01..03 (không bị stale) và biên dịch thành brief.json + PROMPT.md + scene/audio.json.
 */
export function planFinalize({ jobId, mode, model, runAt, includePrompt = true } = {}) {
  const job = readJob(jobId);
  if (!job) throw new Error('Không thấy job ' + jobId);
  const dir = jobDir(jobId);
  const ctx = readJobContext(dir);
  const stale = new Set(job.plan?.staleSteps || []);

  if (!ctx.style) {
    throw new Error('Thiếu context/01-style.json — hãy đề xuất 3–4 style (kèm [1 - Mặc định]) và chờ người dùng chốt trước.');
  }
  if (!ctx.script || stale.has('script')) {
    throw new Error(stale.has('script')
      ? 'context/02-script.json cần duyệt lại vì Style vừa đổi — hãy đề xuất kịch bản khớp style mới (kèm [Mặc định]) và chờ người dùng chốt.'
      : 'Thiếu context/02-script.json — hãy đề xuất kịch bản (kèm [Mặc định]) và chờ người dùng chốt trước.');
  }
  if (!ctx.audio || stale.has('audio')) {
    throw new Error(stale.has('audio')
      ? 'context/03-audio.json cần duyệt lại vì Kịch bản vừa đổi — hãy xác nhận giọng đọc & nhạc nền (kèm [Mặc định]) và chờ người dùng chốt.'
      : 'Thiếu context/03-audio.json — hãy đề xuất Giọng đọc & Nhạc nền (kèm [Mặc định]) và chờ người dùng chốt trước.');
  }

  const p = jobPaths(jobId);
  // 1. Ghi brief.json hoàn chỉnh
  const brief = buildBriefFromContext(ctx.style, ctx.script, ctx.audio);
  fs.writeFileSync(p.brief, JSON.stringify(brief, null, 2) + '\n');

  // 2. Ghi scene/audio.json khung sườn chuẩn validateAudioSpec
  fs.mkdirSync(p.scene, { recursive: true });
  const audioSpec = buildAudioSkeleton(ctx.script, ctx.audio);
  fs.writeFileSync(p.audioSpec, JSON.stringify(audioSpec, null, 2) + '\n');

  // 3. Cập nhật job.json + dựng PROMPT.md khoá chặt context
  let nextMode = job.mode || 'manual';
  if (mode !== undefined && mode !== null && mode !== '') {
    nextMode = mode === 'agent' ? 'manual' : String(mode);
    if (!MODES.includes(nextMode)) throw new Error(`Chế độ không hợp lệ: ${mode} (agent|auto|api|claude|manual)`);
  }
  if (model !== undefined && model !== null && model !== '') {
    const tpl = job.templateId ? resolveTemplate(job.templateId) : null;
    job.model = resolveModel(model, tpl?.meta?.technique || []);
  }
  if (runAt !== undefined) job.runAt = parseRunAt(runAt);

  job.mode = nextMode;
  job.durationS = ctx.script.durationS || ctx.style.durationS || job.durationS;
  job.aspect = ctx.style.aspect || job.aspect || '9:16';
  const dims = dimsOf(job.aspect);
  job.width = dims.width;
  job.height = dims.height;
  job.hitl = { prompt: false, preview: true };
  job.promptSha = writeSystemPrompt(job);

  const effEngine = resolveMode(nextMode);
  if (effEngine === 'manual') job.status = 'waiting_agent';
  else if (job.runAt && new Date(job.runAt) > new Date()) job.status = 'scheduled';
  else job.status = 'waiting_prompt';

  if (job.plan) {
    job.plan.finalizedAt = new Date().toISOString();
    job.plan.currentStep = 'ready';
    job.plan.staleSteps = [];
  }
  writeJob(job);

  logTo(job)(`plan_finalize: đã biên dịch brief.json + PROMPT.md + PROMPT_RAW.md (tham khảo ngoài) + scene/audio.json (status → ${job.status}, mode=${nextMode})`);

  const promptText = fs.readFileSync(p.prompt, 'utf8');
  const systemAiAvailable = resolveMode('auto') !== 'manual';
  return {
    ok: true,
    jobId,
    status: job.status,
    kind: job.kind || 'template',
    templateId: job.templateId,
    templateTitle: job.templateTitle,
    aspect: job.aspect,
    durationS: job.durationS,
    mode: nextMode,
    systemAiAvailable,
    files: {
      contextDir: p.contextDir,
      brief: p.brief,
      prompt: p.prompt,
      promptRaw: p.promptRaw,
      audioSpec: p.audioSpec,
      sceneHtml: p.sceneHtml,
    },
    ...(includePrompt ? { promptText } : {}),
    next: effEngine === 'manual'
      ? 'Đã mở khoá dựng cảnh! Hãy viết scene/index.html bám 100% PROMPT.md + context đã chốt (và chỉnh mốc giây t trong scene/audio.json nếu cần), gọi submit_scene({ jobId, html, audio? }), rồi gọi preview_job({ jobId }) để chụp preview.jpg và DỪNG ĐỢI người dùng duyệt [Mặc định: Xuất MP4 luôn] trước khi gọi render_job.'
      : 'Đã mở khoá dựng cảnh! Bạn có thể tự viết cảnh (submit_scene) HOẶC gọi approve_and_run({ jobId, pause_preview: true }) để AI hệ thống dựng cảnh + chụp preview.jpg rồi dừng đợi người dùng duyệt trước khi render_job.',
  };
}
