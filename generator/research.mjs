// Luồng Research-in-the-loop (nhập mục tiêu → AI chỉ ra yếu tố cần research + tạo khung JSON → người dùng research ngoài & nộp ngược).
// Lưu trong jobs/<jobId>/research/:
//   index.json           ← danh sách các phần + trạng thái (pending | done | skipped)
//   README.md            ← bảng tóm tắt nhanh cách nộp
//   <key>.prompt.md      ← prompt hoàn chỉnh copy-paste sang ChatGPT / Gemini / Perplexity
//   <key>.json           ← khung JSON sẵn để người dùng dán kết quả trả về
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { jobDir, jobPaths, readJob, logTo, slugify } from './jobs.mjs';
import { SFX_NAMES } from '../engine/audio/sfx.mjs';
import { MUSIC_STYLES } from '../engine/audio/music.mjs';

const sha1 = (s) => crypto.createHash('sha1').update(String(s || '')).digest('hex').slice(0, 12);

function readJsonSafe(file) {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { return null; }
}

/** Chuẩn hoá mã phần research (vd "Voice Speed" → "voice-speed"). */
export function normPartKey(raw) {
  const cleaned = String(raw || '').replace(/\.(json|prompt\.md|md|txt)$/i, '');
  const key = slugify(cleaned, 32);
  if (!key || key === 'index' || key === 'readme') throw new Error(`Tên phần research không hợp lệ: "${raw}"`);
  return key;
}

/** Khung JSON mẫu gợi ý cho vài nhóm phổ biến (khi caller không tự truyền schema riêng). */
function starterTemplateFor(key) {
  if (/pacing|hook|nhip|story|cau-truc/.test(key)) {
    return {
      platform: '',
      targetDurationS: null,
      hookStrategy: {
        firstSeconds: null,
        visualHook: '',
        openingLine: '',
      },
      scenePacing: {
        avgSceneSec: null,
        rhythmNotes: '',
        highlightMoments: [
          { moment: '', recommendedSec: null, whyItWorks: '' },
        ],
      },
      retentionTips: [''],
      avoid: [''],
    };
  }
  if (/visual|bg|background|hinh|camera|color|mau/.test(key)) {
    return {
      moodAndPalette: {
        backgroundStyle: '',
        lighting: '',
        primaryColors: [''],
        accentColors: [''],
        contrastNotes: '',
      },
      cameraAndFraming: {
        shotVariety: [''],
        transitions: '',
      },
      visualDetails: [''],
      typographyAndHud: '',
      avoid: [''],
    };
  }
  if (/audio|voice|sound|sfx|nhac|giong/.test(key)) {
    return {
      voice: {
        tone: '',
        speed: null,
        pacingNotes: '',
      },
      music: {
        style: '',
        energy: '',
        gainNote: '',
      },
      sfxStrategy: {
        density: '',
        keyCues: [
          { moment: '', sfxHint: '', vibe: '' },
        ],
      },
      avoid: [''],
    };
  }
  return {
    summary: '',
    recommendations: [''],
    concreteParams: {},
    avoid: [''],
    notes: '',
  };
}

/** Bộ yếu tố mặc định gọn nhẹ cho lệnh CLI `node cli.mjs research <jobId>` (khi chưa có AI tự phân tích). */
export function defaultResearchFactors(goal, job, partKeys = ['pacing', 'visual', 'audio']) {
  const aspect = job?.aspect || '9:16';
  const dur = job?.durationS ? `${job.durationS}s` : 'chưa chốt';
  const presets = {
    pacing: {
      key: 'pacing',
      title: 'Nhịp độ, Hook mở đầu & Khoảnh khắc giữ chân (Pacing)',
      why: 'Xác định độ dài cảnh, cách mở đầu 2–3 giây đầu không bị lướt qua và những chi tiết đắt giá nên dành thêm thời gian.',
      questions: [
        `Với mục tiêu "${goal}" (khung ${aspect}, thời lượng dự kiến ${dur}), 2–3 giây đầu nên mở bằng hình ảnh + câu hỏi/tình huống gì để giữ người xem ngay lập tức?`,
        'Độ dài trung bình mỗi cảnh/nhịp chuyển ý nên là bao nhiêu giây để vừa đủ hiểu vừa không bị lê thê?',
        'Có khoảnh khắc thực tế/twist/điểm nhấn nào đắt giá nên dành riêng nhiều thời gian hơn các đoạn khác?',
      ],
      template: starterTemplateFor('pacing'),
    },
    visual: {
      key: 'visual',
      title: 'Bối cảnh, Background, Ánh sáng & Góc máy (Visual)',
      why: 'Tránh nền phẳng/basic và góc máy đứng im; tìm bố cục, độ sâu nền, độ tương phản chủ thể và biến hoá góc quay phù hợp đúng chủ đề.',
      questions: [
        `Với chủ đề "${goal}", bối cảnh/background nào tạo chiều sâu và bắt mắt mà không làm rối chữ trên màn hình?`,
        'Bảng màu, ánh sáng (rim light, spotlight, tương phản chủ thể – nền) nên phối ra sao để chủ thể nổi bật?',
        'Nên thay đổi góc máy (toàn cảnh, cận cảnh macro, góc thấp, hiệu ứng minh hoạ/HUD) ở những đoạn nào để video sống động?',
      ],
      template: starterTemplateFor('visual'),
    },
    audio: {
      key: 'audio',
      title: 'Tốc độ giọng đọc, Sắc thái nhạc & SFX (Audio)',
      why: 'Chọn tốc độ thoại (voice.speed), tông đọc, dòng nhạc nền và kiểu SFX (nghiêm túc hay nhấn mạnh/hài hước) khớp đúng phong cách video.',
      questions: [
        `Với chủ đề "${goal}", tốc độ giọng đọc (voice.speed từ 0.85 đến 1.30, trong đó 1.0 là bình thường, 1.15–1.2 là nhanh kiểu TikTok) và tông giọng nào hợp nhất?`,
        `Nên chọn hướng nhạc nền nào (gợi ý hệ thống có sẵn: ${MUSIC_STYLES.join(', ')}) và mức độ nổi bật ra sao?`,
        `Những khoảnh khắc nào cần SFX chuyển cảnh/nhấn mạnh/hài hước (hệ thống hỗ trợ sẵn: ${SFX_NAMES.join(', ')})?`,
      ],
      template: starterTemplateFor('audio'),
    },
  };
  return partKeys.map((raw) => {
    const k = normPartKey(raw);
    if (presets[k]) return presets[k];
    return {
      key: k,
      title: `Nghiên cứu phần "${k}"`,
      why: `Thu thập gợi ý chuyên sâu về "${k}" phù hợp riêng cho video này.`,
      questions: [
        `Với mục tiêu "${goal}", yếu tố "${k}" nên được thiết kế cụ thể ra sao để đạt hiệu quả cao nhất?`,
        `Những lỗi phổ biến cần tránh đối với "${k}" trong dạng video này là gì?`,
      ],
      template: starterTemplateFor(k),
    };
  });
}

function buildFactorPrompt(job, goal, factor) {
  const skeleton = factor.template && typeof factor.template === 'object' ? factor.template : starterTemplateFor(factor.key);
  const qs = (factor.questions || []).map((q, i) => `${i + 1}. ${q}`).join('\n');
  const styleLine = job?.templateTitle ? `- Style/Mẫu đang cân nhắc: ${job.templateId || job.kind} — ${job.templateTitle}\n` : '';
  const extraAudioHint = /audio|voice|sfx|sound|nhac|giong/.test(factor.key)
    ? `\n### Khả năng kỹ thuật có sẵn của LumReels (để gợi ý bám sát)\n- Tốc độ giọng \`voice.speed\`: từ \`0.7\` đến \`1.6\` (mặc định \`1.0\`, nhịp nhanh thường \`1.15–1.2\`).\n- Dòng nhạc nền có sẵn: \`${MUSIC_STYLES.join('`, `')}\`.\n- SFX có sẵn: \`${SFX_NAMES.join('`, `')}\`.\n`
    : '';
  return `# Prompt Research — ${factor.title} (job: \`${job.id}\`)

Copy toàn bộ phần từ **"--- BẮT ĐẦU PROMPT ---"** trở xuống dán vào AI bạn muốn dùng để research (ChatGPT, Gemini, Perplexity, Claude…).
Sau khi nhận JSON kết quả, dán đè vào file: \`jobs/${job.id}/research/${factor.key}.json\`
Rồi nhắn: **"phần ${factor.key} của job ${job.id} đã hoàn thành"**.

--- BẮT ĐẦU PROMPT ---

Bạn là chuyên gia đạo diễn & biên tập video ngắn. Hãy nghiên cứu và đưa ra đề xuất **cụ thể, thực chiến, thiết kế riêng** cho video sau (không đưa lời khuyên chung chung):

## Bối cảnh video
- **Mục tiêu / Chủ đề:** ${goal}
- **Khung hình:** ${job?.aspect || '9:16'} · **Thời lượng dự kiến:** ${job?.durationS ? `${job.durationS} giây` : 'linh hoạt theo đề xuất của bạn'}
${styleLine}- **Hạng mục cần nghiên cứu:** ${factor.title}
${factor.why ? `- **Vì sao cần làm rõ:** ${factor.why}` : ''}

## Câu hỏi cần trả lời cụ thể
${qs || '1. Đưa ra đề xuất cụ thể và thực chiến nhất cho hạng mục này.'}
${extraAudioHint}
## Định dạng đầu ra BẮT BUỘC
Trả về **DUY NHẤT 1 khối JSON hợp lệ** đúng cấu trúc sau (bằng tiếng Việt, điền giá trị cụ thể, không để trống, không thêm giải thích ngoài khối JSON):

\`\`\`json
${JSON.stringify(skeleton, null, 2)}
\`\`\`
`;
}

function buildReadme(jobId, idx) {
  const rows = idx.factors.map((f) => {
    const badge = f.status === 'done' ? 'DONE' : f.status === 'skipped' ? 'SKIP' : 'PENDING';
    return `| \`${f.key}\` | ${badge} | ${f.title} | \`${f.key}.prompt.md\` | \`${f.key}.json\` |`;
  });
  return `# Research cho job \`${jobId}\`

**Mục tiêu:** ${idx.goal}

| Phần | Trạng thái | Nội dung | Prompt copy đi research | File nộp JSON |
|---|---|---|---|---|
${rows.join('\n')}

## Cách nộp nhanh
1. Mở file \`<phan>.prompt.md\`, copy phần prompt dán sang AI bên ngoài để research.
2. Dán khối JSON trả về đè vào file \`<phan>.json\` tương ứng.
3. Nhắn ngắn gọn: \`phần <phan> của job ${jobId} đã hoàn thành\` (hoặc \`xong research của job ${jobId}\`).
`;
}

/** Tách JSON sạch kể cả khi người dùng dán kèm ```json ... ``` hoặc ghi chú ngắn quanh khối JSON. */
function parseSubmittedJson(rawText) {
  const clean = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!clean) return { ok: false, empty: true, error: 'File đang trống.' };
  const fenced = clean.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : clean;
  try {
    return { ok: true, data: JSON.parse(candidate), hadFence: !!fenced };
  } catch (e) {
    // thử bắt object JSON đầu → cuối nếu người dùng dán thêm vài chữ ngoài khối
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return { ok: true, data: JSON.parse(candidate.slice(first, last + 1)), hadFence: true };
      } catch { /* rơi xuống báo lỗi */ }
    }
    return { ok: false, empty: false, error: `JSON không hợp lệ: ${e.message}` };
  }
}

/** Kiểm tra xem object JSON đã được điền dữ liệu thật hay vẫn chỉ là khung trống PENDING. */
function hasMeaningfulValue(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (typeof v === 'number' || typeof v === 'boolean') return true;
  if (Array.isArray(v)) return v.some(hasMeaningfulValue);
  if (typeof v === 'object') {
    return Object.entries(v).some(([k, val]) => !k.startsWith('_') && hasMeaningfulValue(val));
  }
  return false;
}

function stripMetaKeys(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('_')) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Tạo folder jobs/<jobId>/research/ gồm <key>.prompt.md + khung <key>.json cho từng yếu tố cần research.
 * - `factors`: [{ key, title, why?, questions?: string[], template?: object }]
 * - Không ghi đè file <key>.json đã nộp (trừ khi force=true).
 */
export function researchInit({ jobId, goal, factors, force = false } = {}) {
  const job = readJob(jobId);
  if (!job) throw new Error('Không thấy job ' + jobId);
  const rDir = jobPaths(jobId).researchDir;
  fs.mkdirSync(rDir, { recursive: true });

  const cleanGoal = String(goal || job.plan?.topic || job.content || '').trim();
  if (!cleanGoal) throw new Error('Thiếu mục tiêu (goal) để tạo prompt research.');

  const rawFactors = Array.isArray(factors) && factors.length
    ? factors
    : defaultResearchFactors(cleanGoal, job);

  const indexFile = path.join(rDir, 'index.json');
  const prevIdx = readJsonSafe(indexFile);
  const prevByKey = new Map((prevIdx?.factors || []).map((f) => [f.key, f]));

  const seen = new Set();
  const list = [];
  for (const raw of rawFactors) {
    const key = normPartKey(raw.key || raw.name || raw.title);
    if (seen.has(key)) continue;
    seen.add(key);
    const title = String(raw.title || key).trim();
    const why = String(raw.why || '').trim();
    const questions = Array.isArray(raw.questions) ? raw.questions.map((q) => String(q).trim()).filter(Boolean) : [];
    const template = raw.template && typeof raw.template === 'object' && !Array.isArray(raw.template)
      ? raw.template
      : starterTemplateFor(key);

    const promptFile = path.join(rDir, `${key}.prompt.md`);
    const dataFile = path.join(rDir, `${key}.json`);
    const prev = prevByKey.get(key);

    fs.writeFileSync(promptFile, buildFactorPrompt(job, cleanGoal, { key, title, why, questions, template }));

    // Tạo file khung JSON sẵn (không ghi đè nếu người dùng đã nộp rồi, trừ khi force=true)
    let stubSha = prev?.stubSha || null;
    const shouldWriteStub = force || !fs.existsSync(dataFile) || prev?.status !== 'done';
    if (shouldWriteStub) {
      const existingRaw = fs.existsSync(dataFile) ? fs.readFileSync(dataFile, 'utf8') : null;
      const existing = existingRaw ? parseSubmittedJson(existingRaw) : null;
      const alreadyFilled = existing?.ok && existing.data?._status !== 'PENDING' && hasMeaningfulValue(existing.data);
      if (force || !alreadyFilled) {
        const stub = {
          _status: 'PENDING',
          _huong_dan: `Copy prompt trong ${key}.prompt.md sang AI bên ngoài để research, rồi dán khối JSON trả về đè toàn bộ file này.`,
          ...template,
        };
        const stubText = JSON.stringify(stub, null, 2) + '\n';
        fs.writeFileSync(dataFile, stubText);
        stubSha = sha1(stubText);
      }
    }

    list.push({
      key,
      title,
      why,
      questions,
      promptFile: `research/${key}.prompt.md`,
      dataFile: `research/${key}.json`,
      stubSha,
      status: !force && prev?.status === 'done' ? 'done' : 'pending',
      updatedAt: new Date().toISOString(),
    });
  }

  const idx = {
    jobId,
    goal: cleanGoal,
    createdAt: prevIdx?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    factors: list,
  };
  fs.writeFileSync(indexFile, JSON.stringify(idx, null, 2) + '\n');
  fs.writeFileSync(path.join(rDir, 'README.md'), buildReadme(jobId, idx));

  logTo(job)(`tạo bộ research (${list.map((f) => f.key).join(', ')}) tại jobs/${jobId}/research/`);

  return {
    ok: true,
    jobId,
    researchDir: rDir,
    readmeFile: path.join(rDir, 'README.md'),
    factors: list.map((f) => ({
      key: f.key,
      title: f.title,
      why: f.why,
      status: f.status,
      promptFile: path.join(jobDir(jobId), f.promptFile),
      dataFile: path.join(jobDir(jobId), f.dataFile),
    })),
    next: `Đã tạo sẵn ${list.length} phần research trong jobs/${jobId}/research/ (${list.map((f) => f.key).join(', ')}). Trình bày ngắn gọn cho người dùng 3 cách đi tiếp rồi DỪNG ĐỢI: (1) Tự research ngoài: copy <phan>.prompt.md → dán JSON vào <phan>.json → nhắn "phần ${list[0]?.key || 'pacing'} của job ${jobId} đã hoàn thành"; (2) Để AI tự lo: nhắn "AI tự lo" (hoặc chỉ định lẻ phần nào AI tự làm → gọi research_collect kèm data để AI tự điền JSON); (3) Bỏ qua research: nhắn "bỏ qua" → sang thẳng bước Style.`,
  };
}

/**
 * Thu và kiểm tra kết quả research người dùng đã dán vào jobs/<jobId>/research/<part>.json
 * (hoặc AI tự điền giúp khi người dùng chọn "AI tự lo", truyền kèm `data`).
 * - `part` trống → quét toàn bộ các phần trong index.json.
 * - `data` có giá trị:
 *    • kèm `part`: ghi object `data` trực tiếp vào <part>.json và đánh dấu `done`.
 *    • không kèm `part`: `data` là map `{ <key>: <object> }` để ghi nhiều phần một lượt.
 * - `skip: true` → đánh dấu phần đó (hoặc toàn bộ nếu không truyền `part`) là bỏ qua (`skipped`).
 */
export function researchCollect({ jobId, part, skip = false, data = null } = {}) {
  const job = readJob(jobId);
  if (!job) throw new Error('Không thấy job ' + jobId);
  const rDir = jobPaths(jobId).researchDir;
  const indexFile = path.join(rDir, 'index.json');
  const idx = readJsonSafe(indexFile);
  if (!idx || !Array.isArray(idx.factors)) {
    if (skip) {
      logTo(job)('bỏ qua bước research theo yêu cầu người dùng');
      return {
        ok: true,
        jobId,
        collected: [],
        done: [],
        pending: [],
        skipped: ['all'],
        errors: [],
        allFinished: true,
        next: `Đã bỏ qua bước research cho job "${jobId}". Chuyển sang bước chọn Style.`,
      };
    }
    throw new Error(`Job "${jobId}" chưa khởi tạo thư mục research (jobs/${jobId}/research/index.json). Hãy gọi research_init trước.`);
  }

  let targets = idx.factors;
  if (part !== undefined && part !== null && String(part).trim() !== '') {
    const key = normPartKey(part);
    const exact = idx.factors.find((f) => f.key === key);
    const fuzzy = exact || idx.factors.find((f) => f.key.includes(key) || key.includes(f.key));
    if (!fuzzy) {
      throw new Error(`Không có phần "${part}" trong job "${jobId}". Các phần hiện có: ${idx.factors.map((f) => f.key).join(', ')}.`);
    }
    targets = [fuzzy];
  }

  const collected = [];
  const errors = [];
  const stillPending = [];

  for (const f of targets) {
    const dataPath = path.join(jobDir(jobId), f.dataFile);
    if (skip) {
      f.status = 'skipped';
      f.updatedAt = new Date().toISOString();
      collected.push({ key: f.key, title: f.title, status: 'skipped' });
      continue;
    }
    // AI tự research & điền giúp khi người dùng chọn "AI tự lo"
    const supplied = data && typeof data === 'object'
      ? (part ? data : (data[f.key] && typeof data[f.key] === 'object' ? data[f.key] : null))
      : null;
    if (supplied) {
      const cleanSupplied = stripMetaKeys(supplied);
      if (!hasMeaningfulValue(cleanSupplied)) {
        errors.push({ key: f.key, file: dataPath, error: 'Dữ liệu data truyền vào trống.' });
        continue;
      }
      fs.writeFileSync(dataPath, JSON.stringify(cleanSupplied, null, 2) + '\n');
      f.status = 'done';
      f.filledBy = 'ai';
      f.updatedAt = new Date().toISOString();
      collected.push({ key: f.key, title: f.title, status: 'done', filledBy: 'ai', data: cleanSupplied });
      continue;
    }
    if (!fs.existsSync(dataPath)) {
      errors.push({ key: f.key, error: `Không thấy file ${f.dataFile}` });
      continue;
    }
    const raw = fs.readFileSync(dataPath, 'utf8');
    if (f.stubSha && sha1(raw) === f.stubSha) {
      stillPending.push({ key: f.key, title: f.title, dataFile: dataPath });
      continue;
    }
    const parsed = parseSubmittedJson(raw);
    if (!parsed.ok) {
      errors.push({ key: f.key, file: dataPath, error: parsed.error });
      continue;
    }
    const isStubPending = parsed.data?._status === 'PENDING';
    const cleanData = stripMetaKeys(parsed.data);
    if (isStubPending && !hasMeaningfulValue(cleanData)) {
      stillPending.push({ key: f.key, title: f.title, dataFile: dataPath });
      continue;
    }
    if (!hasMeaningfulValue(cleanData)) {
      stillPending.push({ key: f.key, title: f.title, dataFile: dataPath });
      continue;
    }
    // Nếu người dùng dán kèm ```json ... ``` hoặc còn dính _status: PENDING sau khi đã điền → tự dọn lại cho file sạch
    if (parsed.hadFence || isStubPending) {
      fs.writeFileSync(dataPath, JSON.stringify(cleanData, null, 2) + '\n');
    }
    f.status = 'done';
    f.updatedAt = new Date().toISOString();
    collected.push({ key: f.key, title: f.title, status: 'done', data: cleanData });
  }

  idx.updatedAt = new Date().toISOString();
  fs.writeFileSync(indexFile, JSON.stringify(idx, null, 2) + '\n');
  fs.writeFileSync(path.join(rDir, 'README.md'), buildReadme(jobId, idx));

  const done = idx.factors.filter((f) => f.status === 'done').map((f) => f.key);
  const pending = idx.factors.filter((f) => f.status === 'pending').map((f) => f.key);
  const skipped = idx.factors.filter((f) => f.status === 'skipped').map((f) => f.key);

  if (collected.length) {
    logTo(job)(`research thu được: ${collected.map((c) => `${c.key}=${c.status}`).join(', ')} (còn pending: ${pending.length ? pending.join(', ') : 'không'})`);
  }

  let next;
  if (errors.length) {
    next = `Có lỗi JSON ở: ${errors.map((e) => `${e.key} (${e.error})`).join('; ')}. Báo ngắn gọn vị trí lỗi để người dùng dán lại đúng JSON.`;
  } else if (part && stillPending.length) {
    next = `File ${stillPending[0].dataFile} vẫn còn khung PENDING (chưa thấy dữ liệu mới). Nhắc người dùng lưu file rồi báo lại.`;
  } else if (pending.length) {
    next = `Đã nhận phần ${collected.map((c) => c.key).join(', ')}. Tóm tắt ngắn 3–5 ý rút ra cho người dùng, báo còn ${pending.length} phần chưa nộp (${pending.join(', ')}) và DỪNG ĐỢI họ nộp tiếp (hoặc gõ bỏ qua để đi tiếp sang bước chốt Style/Kịch bản).`;
  } else {
    next = `Đã hoàn tất toàn bộ research của job "${jobId}"! Tóm tắt ngắn các quyết định chính rút ra từ research và chuyển sang đề xuất Style / Kịch bản / Âm thanh bám sát kết quả research này.`;
  }

  return {
    ok: errors.length === 0,
    jobId,
    collected,
    done,
    pending,
    skipped,
    errors,
    allFinished: pending.length === 0 && errors.length === 0,
    next,
  };
}

/** Đọc toàn bộ kết quả research đã hoàn thành trong jobs/<id>/research/ (dùng cho prompt.mjs & plan.mjs). */
export function readJobResearch(dir) {
  const rDir = path.join(dir, 'research');
  if (!fs.existsSync(rDir)) return { hasAny: false, goal: null, doneCount: 0, pendingKeys: [], items: [] };
  const idx = readJsonSafe(path.join(rDir, 'index.json'));
  const items = [];
  const seen = new Set();
  const pendingKeys = [];

  if (idx && Array.isArray(idx.factors)) {
    for (const f of idx.factors) {
      seen.add(`${f.key}.json`);
      if (f.status === 'skipped') continue;
      const p = path.join(dir, f.dataFile);
      if (!fs.existsSync(p)) { pendingKeys.push(f.key); continue; }
      const raw = fs.readFileSync(p, 'utf8');
      if (f.stubSha && sha1(raw) === f.stubSha) { pendingKeys.push(f.key); continue; }
      const parsed = parseSubmittedJson(raw);
      const clean = parsed.ok ? stripMetaKeys(parsed.data) : null;
      if (parsed.ok && !(parsed.data?._status === 'PENDING' && !hasMeaningfulValue(clean)) && hasMeaningfulValue(clean)) {
        items.push({ key: f.key, title: f.title || f.key, data: clean });
      } else {
        pendingKeys.push(f.key);
      }
    }
  }

  // Hỗ trợ thêm file .json tự do người dùng đặt thẳng vào research/
  for (const name of fs.readdirSync(rDir).sort()) {
    if (!name.endsWith('.json') || name === 'index.json' || seen.has(name)) continue;
    const parsed = parseSubmittedJson(fs.readFileSync(path.join(rDir, name), 'utf8'));
    const clean = parsed.ok ? stripMetaKeys(parsed.data) : null;
    if (parsed.ok && hasMeaningfulValue(clean)) {
      const key = name.slice(0, -5);
      items.push({ key, title: key, data: clean });
    }
  }

  return {
    hasAny: items.length > 0,
    goal: idx?.goal || null,
    doneCount: items.length,
    pendingKeys,
    items,
  };
}
