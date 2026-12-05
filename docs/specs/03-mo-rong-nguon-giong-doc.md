# Spec 03 — Kiến trúc Mở rộng Nguồn Giọng đọc (Pluggable Voice Providers)

- **Trạng thái:** Lộ trình giai đoạn sau (Backlog — *chưa cần triển khai ngay*)
- **Phạm vi ảnh hưởng dự kiến:** `engine/audio/voice.mjs`, `engine/audio/prefs.mjs`, `generator/user-key.mjs`, `server/doctor.mjs`, `cli.mjs`, `mcp/server.mjs`
- **Tương thích ngược:** Mọi tên giọng hiện tại (`"Hải Đăng"`, `"af_heart"`, `"vc-xxxxxxxx"`, `"edge:vi-VN-HoaiMyNeural"`) tiếp tục hoạt động bình thường.

---

## 1. Bối cảnh & Những gì đã dùng được ngay hôm nay

Trước khi triển khai spec này, LumReels **đã hỗ trợ sẵn 4 đường dùng giọng đọc** trong code hiện tại:
1. **VieNeu local (`engine: 'vieneu'`):** 20 giọng Việt cài sẵn (Bắc / Trung / Nam), chạy offline qua Python (`pip install vieneu`).
2. **Nhân bản giọng bất kỳ (`vc-xxxxxxxx`):** Tải 1 đoạn ghi âm 10 giây – 3 phút qua `node cli.mjs voice-add <file> --name "..." --consent` (hoặc mục *"Giọng của tôi"* trên Web UI) để tạo giọng tiếng Việt mang màu giọng riêng chạy ngay trên máy.
3. **Kokoro-82M local (`engine: 'kokoro'`):** 6 giọng Anh–Mỹ / Anh–Anh mặc định + nhận mọi mã giọng Kokoro hợp lệ (`am_puck`, v.v.).
4. **Microsoft Edge TTS (`edge:<MãGiọng>`):** Ngoài 6 giọng hiện trên UI, CLI/API/MCP đã nhận sẵn bất kỳ mã Neural nào của Edge theo cú pháp `edge:xx-XX-...Neural` (ví dụ `edge:en-US-GuyNeural`, `edge:ja-JP-NanamiNeural`), hoặc ghép thẳng file thu ngoài bằng `node cli.mjs render <jobId> --audio file.mp3`.

### Lý do cần mở rộng ở giai đoạn sau
- Người dùng muốn dùng các dịch vụ giọng đọc đám mây biểu cảm cao (như **ElevenLabs**, **Minimax**, **OpenAI TTS**, **Gemini TTS**, hoặc giọng vùng miền chuyên biệt của **FPT.AI / Viettel AI**) trực tiếp trong luồng tự động theo từng câu (`voice.lines` trong `scene/audio.json`), thay vì phải tự ra web ngoài tạo 1 file MP3 dài rồi canh nhịp thủ công.
- Hiện tại `engine/audio/voice.mjs` và `prefs.mjs` đang đóng cứng 3 nhánh `vieneu` | `kokoro` | `edge`. Khi thêm nguồn thứ 4, thứ 5 cần tách thành kiến trúc **Provider cắm-rút (Pluggable)** để không làm phình file lõi.

---

## 2. Thiết kế Định danh Giọng & Giao diện `VoiceProvider`

### 2.1. Quy ước mã giọng thống nhất (`<provider>:<voiceId>`)
Mọi nguồn giọng mới dùng tiền tố `<provider>:`, đồng thời giữ nguyên cách viết ngắn cho các nguồn cũ:

| Cú pháp `audio.voice` | Provider xử lý | Ví dụ |
|---|---|---|
| `<Tên VieNeu>` hoặc `vieneu:<Tên>` | `vieneu` (máy cục bộ) | `"Hải Đăng"`, `"Trúc Ly"` |
| `vc-<8 hex>` | `vieneu` (nhân bản cục bộ) | `"vc-3f8a12c0"` |
| `<Mã Kokoro>` hoặc `kokoro:<Mã>` | `kokoro` (máy cục bộ) | `"af_heart"`, `"bm_george"` |
| `edge:<Mã Neural>` | `edge` (qua mạng, miễn phí) | `"edge:vi-VN-HoaiMyNeural"`, `"edge:en-US-BrianNeural"` |
| `eleven:<voiceId>` | `elevenlabs` (API đám mây) | `"eleven:21m00Tcm4TlvDq8ikWAM"` |
| `openai:<voice>[/<model>]` | `openai` (API đám mây) | `"openai:coral"`, `"openai:ash/gpt-4o-mini-tts"` |
| `fpt:<voice>` | `fpt` (API giọng Việt đám mây) | `"fpt:banmai"`, `"fpt:leminh"` |
| `custom:<alias>` | `custom-http` (endpoint tự dựng) | Gọi TTS server nội bộ (F5-TTS, Piper, XTTS chạy Docker/LAN) |

### 2.2. Cây thư mục `engine/audio/providers/`
```text
engine/audio/
  voice.mjs                 # Điều phối chung: chuẩn hoá chữ đọc (toSpeech), cache SHA-1, cắt lặng, chuẩn hoá -16 dBFS
  prefs.mjs                 # Tổng hợp danh sách giọng từ các provider đang bật cho UI / CLI / MCP
  providers/
    index.mjs               # Registry các provider
    local-vieneu.mjs        # Tách từ voice.mjs hiện tại (+ nhân bản giọng vc-...)
    local-kokoro.mjs        # Tách từ voice.mjs hiện tại
    edge.mjs                # Mở rộng thêm lệnh liệt kê/lọc toàn bộ giọng edge-tts theo ngôn ngữ
    elevenlabs.mjs          # Gọi POST /v1/text-to-speech/:voice_id (multilingual_v2 / flash_v2_5)
    openai.mjs              # Gọi POST /v1/audio/speech
    custom-http.mjs         # Gọi endpoint cấu hình trong ~/.lumreels/voice-providers.json
```

### 2.3. Hợp đồng chung của mỗi Provider
Mỗi file trong `providers/*.mjs` chỉ cần xuất 4 hàm nhỏ, phần xử lý hậu kỳ âm thanh do `voice.mjs` lo hết:
```js
export default {
  id: 'elevenlabs',
  label: 'ElevenLabs',
  /** Kiểm tra đã có API key / thư viện chưa (không gọi mạng tốn tiền). */
  isConfigured(),
  /** Trả danh sách giọng để hiện trong CLI `voices` / UI dropdown (có cache đĩa 24h). */
  async listVoices({ refresh = false } = {}),
  /** Ngôn ngữ của giọng ('vi' | 'en' | 'multi' -> theo ngôn ngữ nội dung). */
  voiceLang(voiceId, contentText),
  /** Tổng hợp 1 mảng câu [{ text, outRawFile }] -> ghi file âm thanh thô (mp3/wav bất kỳ). */
  async synthesizeBatch(items, { voiceId, lang, speed, log }),
};
```
Sau khi `synthesizeBatch` trả về file âm thanh thô (`.mp3`, `.wav`, `.opus`…), tầng chung trong `voice.mjs` vẫn chạy đúng quy trình chuẩn của LumReels:
1. `toWav48` (ffmpeg → mono 48 kHz PCM 16-bit).
2. `trimNormalize` (cắt khoảng lặng đầu/cuối ngưỡng −40 dBFS, chừa 30ms đệm, chuẩn hoá RMS −16 dBFS).
3. Cache theo `sha1(provider + voiceId + spokenText)` trong thư mục job / `samples/` để sửa cảnh hay trộn lại nhạc **không tốn tiền gọi lại API TTS**.
4. Đưa vào `mix.mjs` để trộn cùng nhạc nền + SFX về chuẩn **−14 LUFS**.

---

## 3. Bảo mật Khoá API & Cấu hình

Tuân thủ nguyên tắc bảo mật hiện có của `generator/user-key.mjs`:
- Mọi khoá API giọng đọc (`ELEVENLABS_API_KEY`, `OPENAI_API_KEY`, `FPT_AI_KEY`…) lưu chung trong `~/.lumreels/credentials.json` với phân quyền chỉ chủ máy đọc được (`icacls` trên Windows / `chmod 600` trên macOS & Linux), hoặc đọc từ biến môi trường.
- **Tuyệt đối không** truyền các khoá này vào môi trường chạy HyperFrames/Chromium (`stripSecrets` trong `engine/sandbox.mjs` tự động lọc bỏ mọi biến `*_API_KEY`, `*_KEY`, `*_TOKEN`).
- Không bao giờ in khoá ra `jobs/<id>/log.txt` hay `GET /api/logs/server` (bổ sung mẫu che khoá vào `redact` trong `server/logs.mjs`).

---

## 4. Giao diện CLI / UI khi triển khai

```bash
# Xem tất cả giọng đang dùng được (gồm local, nhân bản, edge và các provider đã gắn khoá)
node cli.mjs voices [--lang vi|en] [--provider all|vieneu|kokoro|edge|elevenlabs|openai]

# Liệt kê kho giọng mở rộng của edge-tts để chọn mã bất kỳ mà không cần nhớ thuộc lòng
node cli.mjs voices --provider edge --lang vi

# Thêm/kiểm tra khoá provider giọng đọc từ CLI
node cli.mjs voice-provider set elevenlabs
node cli.mjs voice-provider test elevenlabs

# Nghe thử 1 câu ngắn trước khi dùng cho cả video
node cli.mjs voice-preview "eleven:21m00Tcm4TlvDq8ikWAM" --text "Xin chào, đây là bản thu thử."
```

---

## 5. Lộ trình chia pha (khi bắt đầu làm)

- **Pha 3A (Nhẹ, 0 chi phí API):** Tách `providers/` sạch sẽ + thêm bộ tra cứu & chọn đầy đủ kho giọng `edge-tts` ngay trên CLI/UI + hỗ trợ chỉnh tốc độ đọc (`rate` / `speed` 0.8× – 1.3×) cho mọi giọng.
- **Pha 3B (Cloud TTS phổ biến nhất):** Thêm provider **ElevenLabs** (hỗ trợ tiếng Việt rất tự nhiên với `eleven_flash_v2_5` / `eleven_multilingual_v2`, đồng bộ luôn danh sách giọng bạn đã tạo trên tài khoản ElevenLabs) và **OpenAI TTS**.
- **Pha 3C (Custom Local / VN Cloud):** Thêm `custom-http` (nối F5-TTS-Vietnamese / Piper tự host) hoặc FPT.AI / Viettel AI theo nhu cầu thực tế.
