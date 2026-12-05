# Spec 01 — Gợi ý Style & Luồng Đồng Quyết Định Từng Bước qua MCP / CLI

- **Trạng thái:** Đề xuất (Ưu tiên triển khai số 1 — đã cập nhật theo luồng MCP conversational)
- **Phạm vi ảnh hưởng:** `mcp/server.mjs`, `generator/`, `cli.mjs`, `scripts/`
- **Tương thích ngược:** Giữ nguyên `create_video` / `cli.mjs make --template <id>` cho trường hợp chạy lô hàng loạt hoặc hẹn giờ tự động khi người dùng chủ động yêu cầu *"làm thẳng không cần hỏi"*.

---

## 1. Mục tiêu & Trải nghiệm mong muốn

Khi bạn chat với AI Agent trên CLI (Claude Code, Antigravity, Codex…) và chỉ gõ một câu tự nhiên như:
> *"muốn làm 1 video về lò vi sóng"*

Luồng làm việc phải diễn ra như **hai người cùng đạo diễn**, thay vì AI tự đoán hết từ đầu tới cuối rồi trả ra 1 cục kết quả:

1. **AI tự biết gọi MCP** để khởi tạo hồ sơ công việc (`jobs/<jobId>/`) và lấy danh mục style/loại video phù hợp từ LumReels.
2. **AI tự lọc ra 3–4 style tâm đắc nhất**, trình bày ngắn gọn cho bạn (luôn đánh dấu sẵn **`[1 - Mặc định]`** cho phương án tốt nhất) rồi **dừng đợi bạn phản hồi**.
3. **Bạn chọn cực nhẹ:** Gõ số (`2`), góp ý thêm (*"cho tông màu tối hơn"*), hoặc **chỉ cần Enter / gõ `"ok"` / `"1"` (chốt Mặc định)**.
4. **Mỗi quyết định = 1 file lưu ngay vào `jobs/<jobId>/context/`:** Bạn chốt bước nào, AI gọi MCP ghi ngay file của bước đó vào thư mục job.
5. **Mọi bước ở giữa đều giữ nhịp này:** Mỗi khi AI chuẩn bị quyết định điều gì cho video (Style & Khung hình → Kịch bản & Lời thoại → Giọng đọc & Nhạc/SFX → Ảnh xem thử Preview), AI đều báo rõ phương án + **`[Mặc định]`** và đợi bạn gật đầu hoặc chỉnh sửa, cho tới lúc xuất ra `out.mp4` cuối cùng.

> **Lợi ích kiến trúc lớn:** Vì chính AI Agent đang chat với bạn đã là một LLM mạnh kết nối qua MCP, LumReels **không cần tốn thêm lệnh gọi API AI lồng bên trong** để chọn mẫu hay viết nháp — MCP chỉ cần cung cấp dữ liệu tra cứu gọn nhẹ + cơ chế **khoá chặng (Step Gate)** để lưu file context và giữ nhịp hỏi–đáp chuẩn xác.

---

## 2. Minh hoạ trọn vẹn 1 phiên thực tế ("Video về lò vi sóng")

```mermaid
sequenceDiagram
    actor U as Bạn (trên CLI Agent)
    participant A as AI Agent
    participant M as LumReels MCP (jobs/<id>/)

    U->>A: "muốn làm 1 video về lò vi sóng"
    A->>M: plan_start({ topic: "lò vi sóng" })
    M-->>A: Tạo jobs/<id>/context/00-topic.md<br/>+ Trả ứng viên Style từ kho mẫu & stick-scene
    A->>U: Gợi ý 3 style tâm đắc (đánh dấu [1 - Mặc định]) & đợi chọn

    U->>A: Enter / "ok" (hoặc chọn "2")
    A->>M: plan_step({ jobId, step: "style", data: ... })
    M-->>A: Ghi context/01-style.json<br/>+ Trả khung §3 Ô nội dung của style đó
    A->>U: Báo đã lưu style + Đề xuất kịch bản chia cảnh & lời đọc [Mặc định]

    U->>A: "thêm ý đừng bỏ giấy bạc vào lò nhé"
    A->>M: plan_step({ jobId, step: "script", data: ... })
    M-->>A: Ghi context/02-script.json (+ brief.json)<br/>+ Trả danh sách Nhạc & Giọng đọc có sẵn
    A->>U: Báo đã lưu kịch bản + Đề xuất Giọng đọc & Nhạc nền [Mặc định]

    U->>A: "ok" (nhận Mặc định)
    A->>M: plan_step({ jobId, step: "audio", data: ... })
    M-->>A: Ghi context/03-audio.json → ĐỦ CONTEXT, mở khoá dựng cảnh!
    A->>M: submit_scene / approve_and_run → preview_job
    M-->>A: Kiểm tĩnh + Chụp jobs/<id>/preview.jpg
    A->>U: Cho xem preview.jpg + Báo kết quả kiểm lỗi → Hỏi chốt xuất MP4 [Mặc định]

    U->>A: "ok"
    A->>M: render_job({ jobId })
    M-->>A: Xuất jobs/<id>/out.mp4 (-14 LUFS)
    A->>U: Gửi đường dẫn jobs/<id>/out.mp4 hoàn chỉnh
```

### Ví dụ lời thoại thực tế trên màn hình của bạn

- **Bạn:** `muốn làm 1 video về lò vi sóng`
- **AI *(sau khi gọi `plan_start`)*:**
  > Đã tạo job `261205-plan-8f2a` (`jobs/261205-plan-8f2a/context/00-topic.md`). Với chủ đề **lò vi sóng**, mình lọc ra 3 hướng hợp nhất:
  > 1. **`[Mặc định]` Mẫu `008` — Kawaii pastel soi kính lúp** *(dọc 9:16 · ~16s)*: Đặt lò vi sóng giữa phòng, kính lúp soi vào hộp thức ăn để thấy sóng vi ba làm các phân tử nước rung nóng lên từ bên trong.
  > 2. **Stick Scene — Hoạt hình người que giải thích** *(ngang 16:9 hoặc dọc 9:16 · ~15s)*: Nét vẽ tay hóm hỉnh giải thích vì sao đĩa thức ăn ngoài nóng bỏng mà ở giữa vẫn lạnh.
  > 3. **Mẫu `001` — Giả định "Nếu như…"** *(dọc 9:16 · ~12s)*: *"Chuyện gì xảy ra nếu bỏ thìa kim loại vào lò vi sóng?"* — nhịp nhanh, kịch tính.
  >
  > Bạn gõ `1/2/3`, nêu ý khác, hoặc gõ **`ok` / Enter** để chốt **[1 - Mặc định]** nhé?

- **Bạn:** *(gõ `ok` hoặc bấm chọn mặc định)*
- **AI *(gọi `plan_step` lưu `01-style.json`, đọc ô nội dung của mẫu `008` rồi lên kịch bản)*:**
  > Đã lưu `context/01-style.json` (Mẫu `008` · 9:16 · 16s). Mình đề xuất kịch bản 2 cảnh:
  > - **Cảnh 1 (0–8s):** Chiếc lò vi sóng sáng đèn, kính lúp soi vào miếng thức ăn thấy các hạt nước nằm im → *Lời đọc:* `"Lò vi sóng không hề toả nhiệt nướng thức ăn từ ngoài vào..."`
  > - **Cảnh 2 (8–16s):** Tia vi sóng lướt qua làm phân tử nước đảo chiều liên tục, bốc hơi nóng hổi → *Lời đọc:* `"...mà làm chính các phân tử nước bên trong tự cọ xát 2,4 tỷ lần mỗi giây để sinh nhiệt!"`
  >
  > **`[Mặc định: Duyệt kịch bản này]`** — Bạn chốt luôn hay muốn thêm/sửa ý nào?

- **Bạn:** `ok, thêm 1 câu nhỏ cuối nhắc đừng cho đồ kim loại vào`
- **AI *(cập nhật kịch bản, gọi `plan_step` lưu `02-script.json`, rồi sang bước Âm thanh)*:**
  > Đã cập nhật thêm lưu ý kim loại ở cuối và lưu vào `context/02-script.json` (tăng nhẹ thời lượng lên **18s** cho vừa lời đọc).
  > Về **Âm thanh & Giọng đọc**, mình chọn sẵn:
  > - **`[Mặc định]`** Giọng nữ **Trúc Ly** (tự nhiên, dễ nghe) + Nhạc nền **`playful`** + Tiếng động `pop` (khi kính lúp bật), `whoosh` (sóng chạy), `ding` (cảnh báo kim loại).
  > - **[2]** Giọng nam **Hải Đăng** + Nhạc **`chill`**.
  > - **[3]** Tắt giọng đọc, chỉ để chữ + nhạc + tiếng động.
  >
  > Bạn gõ **`ok`** để chốt **[Mặc định]**, hoặc chọn số khác nhé?

- **Bạn:** `ok`
- **AI *(gọi `plan_step` lưu `03-audio.json` → đủ context → dựng cảnh & chụp `preview.jpg`)*:**
  > Đã lưu `context/03-audio.json` — hồ sơ context đã đủ! Mình vừa dựng cảnh và chụp ảnh xem thử 16 khung tại `jobs/261205-plan-8f2a/preview.jpg` (kiểm font tiếng Việt: 0 lỗi).
  > **`[Mặc định: Xuất MP4 luôn]`** — Bạn xem ảnh preview thấy ưng rồi thì gõ **`ok`** để mình render `out.mp4`, hoặc nhắn chỗ muốn chỉnh sửa nhé!

---

## 3. Cây thư mục `jobs/<jobId>/` tích luỹ theo từng lựa chọn

Mỗi lần bạn chốt một bước, đúng 1 file tương ứng được thêm/cập nhật trong `jobs/<jobId>/context/`:

```text
jobs/<jobId>/
  job.json                     # status: "planning" -> "previewing" -> "waiting_review" -> "rendering" -> "done"
  log.txt                      # Ghi lại lịch sử từng quyết định của người dùng & AI
  context/
    00-topic.md                # Sinh ngay ở bước đầu tiên ("muốn làm 1 video về lò vi sóng")
    01-style.json              # Sinh sau khi bạn chốt Style, loại video (template | stick-scene), tỉ lệ, độ dài
    02-script.json             # Sinh sau khi bạn chốt Kịch bản chia cảnh, chữ trên màn & lời đọc
    03-audio.json              # Sinh sau khi bạn chốt Giọng đọc, Nhạc nền & kế hoạch SFX
  brief.json                   # Tự động sinh từ 02-script.json
  PROMPT.md                    # Tự động ghép từ 00 + 01 + 02 + 03 khi đủ context
  scene/
    index.html                 # (hoặc scene.js nếu chọn stick-scene ở Spec 02)
    audio.json                 # Khớp đúng 02-script.json + 03-audio.json
  preview.jpg                  # Duyệt hình lần cuối trước khi xuất video
  out.mp4                      # Kết quả cuối cùng
```

### Schema gọn, dễ đọc của các file trong `context/`

1. **`context/00-topic.md`**
   ```markdown
   # Chủ đề / Yêu cầu gốc
   muốn làm 1 video về lò vi sóng
   ```

2. **`context/01-style.json`**
   ```json
   {
     "kind": "template",
     "templateId": "008",
     "templateTitle": "Kawaii pastel soi kính lúp",
     "aspect": "9:16",
     "durationS": 16,
     "angle": "Giải thích cơ chế làm nóng phân tử nước từ bên trong qua kính lúp trực quan",
     "styleNote": "",
     "pickedFrom": ["008", "stick-scene", "001"],
     "usedDefault": true,
     "decidedAt": "2026-12-05T01:02:00.000Z"
   }
   ```

3. **`context/02-script.json`**
   ```json
   {
     "durationS": 18,
     "lang": "vi",
     "scenes": [
       {
         "scene": 1,
         "fromS": 0,
         "toS": 8,
         "visual": "Lò vi sóng pastel giữa bếp, kính lúp soi vào hộp cơm thấy các hạt nước đứng yên",
         "slots": { "tieu_de": "LÒ VI SÓNG LÀM NÓNG SAO?", "nhan_soi": "PHÂN TỬ H₂O" },
         "narration": "Lò vi sóng không hề toả nhiệt nướng thức ăn từ ngoài vào..."
       },
       {
         "scene": 2,
         "fromS": 8,
         "toS": 18,
         "visual": "Sóng đi qua làm phân tử nước rung tít sinh nhiệt; góc dưới hiện thẻ cảnh báo gạch chéo chiếc nĩa kim loại",
         "slots": { "chu_thich": "RUNG 2,4 TỶ LẦN/GIÂY", "luu_y": "CẤM KIM LOẠI / GIẤY BẠC!" },
         "narration": "...mà làm phân tử nước tự cọ xát sinh nhiệt! Và nhớ tuyệt đối đừng bỏ kim loại hay giấy bạc vào lò nhé."
       }
     ],
     "assumptions": [],
     "usedDefault": false,
     "decidedAt": "2026-12-05T01:04:00.000Z"
   }
   ```

4. **`context/03-audio.json`**
   ```json
   {
     "music": { "style": "playful", "gain": -9 },
     "voice": { "id": "Trúc Ly", "engine": "vieneu", "lang": "vi" },
     "sfx": {
       "enabled": true,
       "cues": [
         { "when": "Kính lúp phóng ra soi hộp cơm", "sfx": "pop" },
         { "when": "Sóng vi ba chạy qua làm rung hạt nước", "sfx": "whoosh" },
         { "when": "Hiện thẻ cảnh báo kim loại ở cuối", "sfx": "ding" }
       ]
     },
     "usedDefault": true,
     "decidedAt": "2026-12-05T01:05:00.000Z"
   }
   ```

---

## 4. Cơ chế kỹ thuật để AI Agent LUÔN hỏi từng bước (không tự chạy vọt)

Một vấn đề rất phổ biến với các AI Agent là: nếu MCP cho phép làm tắt, Agent hay "nhiệt tình quá mức" tự bịa luôn kịch bản, tự chọn mẫu rồi chạy thẳng ra video mà không hỏi người dùng. Spec này giải quyết triệt để bằng **2 lớp khoá kỹ thuật**:

### Lớp 1: Bộ chỉ mục Style giàu ngữ nghĩa cho Agent tự chọn (`templates/style-index.json`)
- Hiện tại `list_templates` chỉ trả `name`, `genre`, `blurb` (1 câu ngắn) — thiếu hẳn mục **`§2 Hợp với nội dung nào / Không hợp`** nằm sâu trong từng file `templates/guidance/<id>.md`.
- Viết script `scripts/build-style-index.mjs` rút sẵn `fit` (chủ đề hợp), `notFit` (chủ đề kỵ), `slotsSummary` (cần mấy ô chữ/số) của toàn bộ ~145 mẫu + mục `stick-scene` vào 1 file nhẹ `templates/style-index.json`.
- Nhờ đó chỉ trong **1 lần gọi `plan_start`**, AI Agent nắm được toàn bộ bản đồ style (kể cả mẫu nào kỵ nội dung gì) để chọn ra 3–4 mẫu cực chuẩn cho *"lò vi sóng"* mà không phải đọc lẻ tẻ hàng chục file guidance.

### Lớp 2: Khoá Chặng theo Lượt trong MCP (`Step Gate` + `turnToken`)
Thiết kế 3 MCP tools gọn sắc trong `mcp/server.mjs`:

1. **`plan_start({ topic, category?, ratio? })`**
   - Tạo `jobs/<jobId>/` (`status: "planning"`, `planStep: "style"`) + ghi `context/00-topic.md`.
   - Lọc và trả danh sách ứng viên style từ `style-index.json` (kèm `stick-scene`) + cấp `stepToken` cho bước `"style"`.
   - Kết quả trả về nhắc rõ Agent: *"Chọn ra 3–4 style hợp nhất, đánh dấu `[1 - Mặc định]`, trình bày cho người dùng và DỪNG ĐỢI phản hồi. Chưa được gọi `plan_step` ngay trong cùng lượt này."*

2. **`plan_step({ jobId, step, stepToken, data })`**
   - `step` đi lần lượt: `"style"` → `"script"` → `"audio"`.
   - **Chặn gộp bước trong 1 lượt:** Mỗi lần `plan_step` lưu thành công (ví dụ lưu `01-style.json`), nó trả dữ liệu cần thiết cho bước tiếp theo (ví dụ trả chi tiết `§1–§3` guidance của mẫu vừa chọn để Agent viết kịch bản, kèm `stepToken` mới cho `"script"`), đồng thời kiểm tra dấu thời gian tối thiểu / cờ xác nhận để đảm bảo Agent không gọi liền `plan_step("style")` + `plan_step("script")` + `plan_step("audio")` trong cùng một lượt suy nghĩ mà chưa hỏi người dùng!
   - **Cho phép lùi bước / sửa lại bất cứ lúc nào:** Nếu đang ở bước `"audio"` mà bạn bảo *"thôi đổi lại sang style người que đi"*, Agent gọi lại `plan_step({ step: "style", ... })` → hệ thống cập nhật `01-style.json` và đánh dấu `02-script.json` cần duyệt lại theo style mới.

3. **`plan_finalize({ jobId })`**
   - Kiểm tra đủ 3 file `01-style.json`, `02-script.json`, `03-audio.json` trong `jobs/<jobId>/context/`. Thiếu file nào → báo lỗi rõ: *"Thiếu `context/02-script.json` — hãy đề xuất kịch bản (kèm Mặc định) và chờ người dùng chốt trước."*
   - Khi đã đủ: tự động sinh `brief.json` + `PROMPT.md` khoá chặt theo đúng kịch bản/style/audio bạn đã duyệt (AI viết code cảnh chỉ việc thể hiện đúng 100% context đã chốt, không tự sáng tác lệch ý), rồi chuyển sang dựng cảnh → chụp `preview.jpg` → dừng đợi bạn gật đầu lần cuối trước khi gọi `render_job`.

### Cập nhật `INSTRUCTIONS` của MCP (`mcp/server.mjs`)
Thay lời dặn cũ (vốn chỉ hỏi `auto | review | handoff` rồi chạy một mạch) bằng quy tắc mặc định mới:
1. **Mặc định khi người dùng nêu ý tưởng/chủ đề làm video** (ví dụ *"làm video về lò vi sóng"*) mà không nói *"tự làm hết đi / đừng hỏi"*: Luôn bắt đầu bằng `plan_start` để đi theo **luồng đồng quyết định từng bước**.
2. **Quy tắc trình bày ở MỌI bước:**
   - Ngắn gọn, dễ quét mắt (tối đa 3–4 lựa chọn).
   - Luôn chọn sẵn phương án tốt nhất gắn nhãn **`[1 - Mặc định]`**.
   - Nhắc người dùng có thể gõ **`ok` / `1` / Enter** để nhận mặc định, hoặc chọn số khác / góp ý thêm.
   - Sau mỗi câu hỏi: **DỪNG NGAY chờ người dùng trả lời**, tuyệt đối không tự đóng vai người dùng để đi tiếp bước sau.
3. **Ngoại lệ chạy thẳng (`Fast-track`):** Chỉ khi người dùng chủ động yêu cầu rõ (*"cứ tự chọn mẫu rồi xuất MP4 luôn, khỏi hỏi"*, hoặc chạy hẹn giờ/hàng loạt với mã mẫu chỉ định sẵn) mới gọi thẳng `create_video(..., { flow: 'auto' })`.

---

## 5. Hỗ trợ tương đương khi chạy `node cli.mjs` trực tiếp (không qua MCP)

Nếu đôi lúc bạn mở terminal gõ trực tiếp `node cli.mjs` mà không mở trình chat Agent:
```bash
node cli.mjs make --content "muốn làm 1 video về lò vi sóng"
```
*(Không truyền `--template`)* → `cli.mjs` dùng chung chính module `generator/plan.mjs`, gọi AI hệ thống (`api` / `claude`) gợi ý 3 style ra màn hình terminal với **`(Enter = 1 Mặc định)`**, bạn bấm `Enter` tới đâu thì ghi `context/01-style.json` → `02-script.json` → `03-audio.json` tới đó, y hệt trải nghiệm trên MCP!

---

## 6. Các file code dự kiến thêm / sửa

1. `scripts/build-style-index.mjs` *(mới)* + `templates/style-index.json` *(sinh tự động)*: Rút gọn `catalog.json` + mục `§1, §2 (Hợp / Không hợp), §3 (tóm tắt ô)` của mọi guidance để MCP cung cấp cho Agent chọn mẫu chuẩn xác.
2. `generator/plan.mjs` *(mới)*: Quản lý trạng thái `planning`, đọc/ghi/kiểm tra `jobs/<jobId>/context/00..03`, kiểm tra `stepToken`, và biên dịch bộ context thành `brief.json` + `PROMPT.md` + `scene/audio.json` khung sườn.
3. `mcp/server.mjs` + `C:\Users\Asus\.gemini\antigravity-cli\mcp\lumreels\` *(cập nhật schema MCP)*: Đăng ký `plan_start`, `plan_step`, `plan_finalize` và cập nhật `INSTRUCTIONS` chuẩn hoá hành vi hỏi từng bước kèm `[Mặc định]`.
4. `generator/jobs.mjs` & `generator/prompt.mjs`: Thêm trạng thái `planning` vào `STATUS`; nâng cấp `buildPrompt` để khi job có thư mục `context/` thì ghim chặt kịch bản, lời đọc, màu sắc và kế hoạch SFX đã chốt vào đề bài dựng cảnh.
5. `cli.mjs` & `generator/cli-hitl.mjs`: Cho phép `make` không cần `--template` (tự vào luồng từng bước với `Enter = Mặc định`).

---

## 7. Tiêu chí nghiệm thu (Acceptance Criteria)

- [ ] Chỉ gõ *"muốn làm 1 video về lò vi sóng"* trong cuộc trò chuyện với AI Agent: Agent tự gọi `plan_start`, tạo `jobs/<id>/context/00-topic.md`, gợi ý 3–4 style ăn khớp (kèm `[1 - Mặc định]`) và **dừng đợi**.
- [ ] Người dùng chỉ cần gõ `"ok"` / `"1"` liên tiếp qua các chặng: lần lượt `01-style.json`, `02-script.json`, `03-audio.json`, `preview.jpg` và `out.mp4` được sinh ra đầy đủ, đúng chuẩn, không bị AI bỏ cóc bước nào.
- [ ] Ở bất kỳ chặng nào, người dùng gõ lời chỉnh sửa tự nhiên (ví dụ *"thêm ý đừng cho giấy bạc"*, *"đổi sang giọng nam"*, *"đổi qua style người que"*), file context tương ứng trong `jobs/<id>/context/` cập nhật đúng ý đó rồi mới sang chặng kế tiếp.
- [ ] Agent không thể tự gọi dồn `plan_start` → `plan_step` × 3 → `render_job` trong một lượt mà không qua phản hồi của người dùng (nhờ `Step Gate`).
