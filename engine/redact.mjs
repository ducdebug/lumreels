// Lọc bí mật (API key, token, header auth, mật khẩu URL) và rút đường dẫn thư mục nhà về "~".
import os from 'node:os';

const HIDE = '[đã ẩn]';
const homeForms = (() => {
  const h = os.homedir();
  if (!h || h.length < 3) return [];
  const fwd = h.replace(/\\/g, '/');
  const set = new Set([h, fwd, h.replace(/\\/g, '\\\\'), fwd.replace(/^([A-Za-z]):/, (m, d) => `/${d.toLowerCase()}`)]);
  return [...set].sort((a, b) => b.length - a.length);
})();
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HOME_RE = homeForms.length ? new RegExp(homeForms.map(reEsc).join('|'), 'gi') : null;
const RULES = [
  // KEY=..., TOKEN: ..., "api_key": "...", password=... (tên biến/thuộc tính chứa key/token/secret/password)
  [/((?:["']?)[A-Za-z0-9_.-]*(?:api[_-]?key|apikey|secret|token(?![sS])|passw(?:or)?d|auth[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_.-]*["']?\s*[:=]\s*)(["']?)[^\s"',;&]{3,}\2/gi, `$1$2${HIDE}$2`],
  // header Authorization / Proxy-Authorization / x-api-key / Cookie
  [/((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',;]+/gi, `$1${HIDE}`],
  [/((?:x-api-key|x-goog-api-key|api-key|cookie|set-cookie)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, `$1${HIDE}`],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${HIDE}`],
  // khoá dạng sk-… (Anthropic sk-ant-…, OpenAI sk-…/sk-proj-…), token GitHub/Slack/Google/AWS/HuggingFace, JWT
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{8,}/g, `sk-${HIDE}`],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, HIDE],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, HIDE],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, HIDE],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, HIDE],
  [/\bhf_[A-Za-z0-9]{20,}/g, HIDE],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, HIDE],
  // ?key=… &token=… trong URL
  [/([?&](?:key|api_key|apikey|token|access_token|auth|sig|signature)=)[^&\s"']+/gi, `$1${HIDE}`],
  // mật khẩu trong URL: scheme://user:pass@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${HIDE}@`],
];

/** Lọc bí mật + rút đường dẫn nhà về "~". Nhận chuỗi bất kỳ, trả chuỗi. */
export function redact(text) {
  let s = String(text ?? '');
  for (const [re, to] of RULES) s = s.replace(re, to);
  if (HOME_RE) s = s.replace(HOME_RE, '~');
  return s;
}
