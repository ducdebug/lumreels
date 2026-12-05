#!/usr/bin/env node
// Xây dựng chỉ mục style giàu ngữ nghĩa (templates/style-index.json) từ catalog.json + §1, §2, §3, §9 của mọi guidance + stick-scene.
//   node scripts/build-style-index.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GUIDANCE_DIR, TEMPLATES_DIR } from '../packs/registry.mjs';
import { styleFromGuidance } from '../engine/audio/prefs.mjs';

export const STYLE_INDEX_FILE = path.join(TEMPLATES_DIR, 'style-index.json');

export const STICK_SCENE_ENTRY = {
  id: 'stick-scene',
  kind: 'stick-scene',
  name: 'Stick Scene — Hoạt hình người que giải thích',
  category: 'faceless',
  genre: 'hoạt hình người que / giải thích trực quan',
  blurb: 'Nét vẽ tay người que hóm hỉnh trên nền giấy kem, giải thích cơ chế, so sánh hoặc kể chuyện bằng ẩn dụ hình ảnh.',
  technique: ['svg', 'canvas2d'],
  difficulty: 2,
  narration: true,
  aspect: '16:9',
  supportedAspects: ['16:9', '9:16', '4:3'],
  durationS: 15,
  oneLine: 'Hoạt hình người que nét mực trên nền giấy kem giải thích ý tưởng, cơ chế hoặc câu chuyện đời thường bằng ẩn dụ trực quan hóm hỉnh.',
  fit: [
    'Giải thích cơ chế, hiện tượng đời thường hoặc khái niệm trừu tượng bằng ẩn dụ hình ảnh hóm hỉnh',
    'So sánh 2 tình huống, kể chuyện ngắn có nhân vật người que tương tác',
    'Linh hoạt cả khung ngang 16:9 (YouTube) lẫn dọc 9:16 (Reels/Shorts/TikTok)',
  ],
  notFit: [
    'Quảng cáo sản phẩm cần hình ảnh 3D bóng bẩy hoặc ảnh chụp thật',
    'Bảng số liệu tài chính nhiều cột phức tạp',
  ],
  slotsSummary: 'Tự do theo cảnh người que (tiêu đề ngắn, hành động ẩn dụ, phụ đề & lời đọc)',
  musicStyle: 'playful',
};

function getSection(md, num) {
  const parts = String(md || '').replace(/\r\n/g, '\n').split(/^(?=## )/m);
  const re = new RegExp(`^##\\s*${num}\\.\\s`);
  const found = parts.find((p) => re.test(p));
  if (!found) return '';
  return found.replace(/^##[^\n]*\n?/, '').trim();
}

function parseFrontmatterField(md, key) {
  const fm = String(md || '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return null;
  const m = fm[1].match(new RegExp(`^${key}:\\s*(.*?)\\s*(?:#.*)?$`, 'm'));
  if (!m) return null;
  return m[1].replace(/^["']|["']$/g, '').trim();
}

function extractOneLine(md) {
  const sec = getSection(md, 1);
  if (!sec) return '';
  return sec.replace(/\s+/g, ' ').trim();
}

function extractFitNotFit(md) {
  const sec = getSection(md, 2);
  const fit = [];
  const notFit = [];
  if (!sec) return { fit, notFit };
  for (const raw of sec.split('\n')) {
    const line = raw.trim();
    if (!/^[-*•]\s+/.test(line)) continue;
    const text = line.replace(/^[-*•]\s+/, '').trim();
    if (!text) continue;
    if (/^\*{0,2}không hợp\*{0,2}\s*[:：\-]/i.test(text)) {
      const cleaned = text.replace(/^\*{0,2}không hợp\*{0,2}\s*[:：\-]\s*/i, '').trim();
      if (cleaned) notFit.push(cleaned);
    } else {
      fit.push(text);
    }
  }
  return { fit, notFit };
}

function extractSlotsSummary(md) {
  const sec = getSection(md, 3);
  if (!sec) return '';
  const req = [];
  const opt = [];
  for (const raw of sec.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim()).filter((_, idx, arr) => idx > 0 && idx < arr.length - 1);
    if (cells.length < 2) continue;
    const name = cells[0].replace(/`/g, '').trim();
    const required = cells[1].toLowerCase();
    if (!name || /^[-:]+$/.test(name) || /^(ô|slot|tên ô)$/i.test(name)) continue;
    if (required.includes('không') || required === 'no' || required === 'optional') opt.push(name);
    else req.push(name);
  }
  const total = req.length + opt.length;
  if (!total) return '';
  const parts = [];
  if (req.length) parts.push(`bắt buộc: ${req.join(', ')}`);
  if (opt.length) parts.push(`tuỳ chọn: ${opt.join(', ')}`);
  return `${total} ô (${parts.join('; ')})`;
}

/** Rút mục style-index từ metadata mẫu + nội dung markdown guidance. */
export function extractStyleEntry(meta, md) {
  const { fit, notFit } = extractFitNotFit(md);
  const oneLine = extractOneLine(md);
  const slotsSummary = extractSlotsSummary(md);
  const aspect = parseFrontmatterField(md, 'aspect') || '9:16';
  const durRaw = Number(parseFrontmatterField(md, 'duration_s'));
  const durationS = Number.isFinite(durRaw) && durRaw >= 3 ? durRaw : 8;
  return {
    id: meta.ref || meta.id,
    kind: 'template',
    name: meta.name || parseFrontmatterField(md, 'title') || `Mẫu ${meta.id}`,
    category: meta.category || parseFrontmatterField(md, 'category') || 'faceless',
    genre: meta.genre || parseFrontmatterField(md, 'genre') || '',
    blurb: meta.blurb || '',
    technique: Array.isArray(meta.technique) ? meta.technique : [],
    difficulty: meta.difficulty ?? null,
    narration: !!meta.narration,
    aspect,
    durationS,
    oneLine: oneLine || meta.blurb || '',
    fit,
    notFit,
    slotsSummary,
    musicStyle: styleFromGuidance(md),
    ...(meta.source && meta.source !== 'builtin' ? { source: meta.source, packId: meta.packId } : {}),
  };
}

/** Xây toàn bộ danh sách style từ catalog gốc + templates/guidance/*.md + stick-scene. */
export function buildStyleIndex() {
  const catalogPath = path.join(TEMPLATES_DIR, 'catalog.json');
  const catalog = fs.existsSync(catalogPath) ? JSON.parse(fs.readFileSync(catalogPath, 'utf8')) : [];
  const items = [];
  for (const t of catalog) {
    const file = path.join(GUIDANCE_DIR, `${t.id}.md`);
    if (!fs.existsSync(file)) continue;
    const md = fs.readFileSync(file, 'utf8');
    items.push(extractStyleEntry(t, md));
  }
  items.push(STICK_SCENE_ENTRY);
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    count: items.length,
    items,
  };
}

export function writeStyleIndex(outFile = STYLE_INDEX_FILE) {
  const index = buildStyleIndex();
  fs.writeFileSync(outFile, JSON.stringify(index, null, 2) + '\n');
  return index;
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const idx = writeStyleIndex();
  const bytes = fs.statSync(STYLE_INDEX_FILE).size;
  const noFit = idx.items.filter((x) => !x.fit.length).length;
  const noNotFit = idx.items.filter((x) => !x.notFit.length).length;
  const noSlots = idx.items.filter((x) => !x.slotsSummary).length;
  console.log(`style-index.json: ${idx.count} style (${(bytes / 1024).toFixed(1)} KB) · thiếu fit=${noFit}, notFit=${noNotFit}, slots=${noSlots}`);
}
