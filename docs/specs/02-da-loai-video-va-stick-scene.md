# Spec 02 — Kiến trúc Đa loại Video (Scene Drivers) & Tích hợp Native `stick-scene`

- **Trạng thái:** Đề xuất (Ưu tiên triển khai số 2, song hành cùng Spec 01)
- **Tham chiếu ngoài:** Skill [`nilbuild/stick-scene`](https://kamran.fyi/stick-scene) (`npx skills add nilbuild/stick-scene`)
- **Phạm vi ảnh hưởng:** `engine/`, `generator/`, `cli.mjs`, `mcp/server.mjs`, `server/doctor.mjs`

---

## 1. Tầm nhìn & Triết lý thiết kế

### Định hướng mở rộng của LumReels
LumReels không giới hạn ở một kiểu video duy nhất (dựng cảnh DOM/SVG/WebGL từ kho mẫu `templates/guidance/*.md`), mà hướng tới một **nền tảng sản xuất đa loại video bằng code & AI**:
- Mỗi loại video có thể có công cụ vẽ, hệ tư duy thiết kế và bộ kiểm lỗi chuyên biệt tốt nhất cho thể loại đó.
- Điểm mạnh cốt lõi dùng chung của LumReels cho **mọi loại video** là:
  1. Quy trình lên ý tưởng & quản lý job có người dùng đồng hành (`jobs/<jobId>/` — Spec 01).
  2. Hệ thống **Âm thanh trọn gói** (`engine/audio/`): giọng đọc tiếng Việt/Anh & giọng nhân bản, ~30 hiệu ứng tiếng động (SFX) khớp theo mốc giây, nhạc nền tự hạ âm khi có thoại (ducking), chuẩn hoá −14 LUFS, đổi tiếng không cần dựng lại hình.
  3. Kết xuất MP4 chất lượng cao, quản lý phiên bản, hẹn giờ xuất bản và cổng CLI / REST / MCP.

### Triết lý riêng với `stick-scene`: "Tin tưởng tuyệt đối vào Skill gốc — LumReels bù Voice, Sound & MP4"
Skill `nilbuild/stick-scene` của Kamran Ahmed vốn đã rất hoàn chỉnh ở phần hình ảnh:
- Đã có `SKILL.md` và tài liệu nghề (`craft.md`) dạy AI cách nghĩ ẩn dụ hình ảnh, dựng bố cục nét mực trên nền giấy kem, điều khiển khớp xương (`runtime/stick.js`).
- Đã có sẵn công cụ tự kiểm chuyển động cực tốt (`scripts/frames.mjs` và `scripts/motion.mjs` quét 60fps bắt lỗi tay đâm xuyên mặt, khuỷu tay gãy ngược, trượt bàn chân, chữ đè hình).

Vì vậy, **KHÔNG ép `stick-scene` phải viết lại theo khuôn `AUTHORING.md` hay nhồi vào cấu trúc 12 mục của `templates/guidance/`**. Thay vào đó:
1. **Phần hình:** Giao trọn quyền cho skill `stick-scene` tạo ra đúng định dạng scene nguyên bản của nó và dùng chính bộ kiểm `frames.mjs` / `motion.mjs` của nó.
2. **Phần tiếng & đóng gói video (thứ duy nhất `stick-scene` thiếu):** LumReels bọc ngoài một lớp chụp khung tất định sang `.mp4` và tự động thiết kế + ghép **Giọng đọc (Voice) + Tiếng động (SFX) + Nhạc nền (Music)** khớp khít với từng cử động của nhân vật người que.

---

## 2. Kiến trúc Đa loại Video (`SceneDriver`)

Tách phần đặc thù của từng loại cảnh ra thành giao diện **Driver** trong `engine/drivers/`:

```text
engine/
  drivers/
    index.mjs           # Registry tra cứu driver theo job.kind ('template' | 'stick-scene' | ...)
    template.mjs        # Driver mặc định hiện tại (AUTHORING.md + lintScene + fontCheck + HyperFrames)
    stick-scene.mjs     # Driver cho nilbuild/stick-scene (giữ nguyên runtime/stick.js + motion check)
```

### Trường mới trong `jobs/<jobId>/job.json`
```json
{
  "id": "261205001500-stick-a1b2",
  "kind": "stick-scene",
  "templateId": null,
  "durationS": 10,
  "aspect": "16:9",
  "fps": 60
}
```
*(Các job cũ không có trường `kind` mặc định hiểu là `"kind": "template"` → tương thích ngược 100%).*

### Hợp đồng (Interface) chung của mọi `SceneDriver`

| Hàm trong Driver | Nhiệm vụ | Với `template` (hiện tại) | Với `stick-scene` (mới) |
|---|---|---|---|
| `detectAvailability()` | Kiểm tra máy đã đủ đồ chơi chưa (hiển thị trong `doctor`) | Luôn sẵn sàng | Tìm skill `stick-scene` trong `.claude/skills/`, `.agents/skills/` hoặc `STICK_SCENE_DIR` |
| `validate(sceneDir, job)` | Kiểm tra cảnh hợp lệ trước khi chụp/render | `lintScene` + `lintFonts` (`AUTHORING.md`) | Kiểm file scene + chạy `motion.mjs` của `stick-scene` (bắt lỗi gãy khớp, xuyên mặt, tràn khung) |
| `preview(sceneDir, outJpg, job)` | Xuất ảnh xem thử cho người dùng duyệt | `engine/preview.mjs` (lưới 4×4 khung) | Chạy `frames.mjs` (hoặc lưới mốc hành động của `stick-scene`) → `preview.jpg` |
| `renderSilent(sceneDir, outSilentMp4, job)` | Kết xuất video hình chưa có tiếng | HyperFrames 30fps trên `scene/index.html` | Sinh vỏ bọc ẩn `_host.html` nạp `stick.js` + scene gốc → tua thời gian chụp khung 30/60fps ra `out.silent.mp4` |

Sau khi bất kỳ driver nào tạo xong `out.silent.mp4`, phần còn lại (`addAudio`, `reAudio`, trộn `scene/audio.json` chuẩn −14 LUFS, xuất `out.mp4`, lưu `versions/`) **dùng chung 100% không phải viết lại**.

---

## 3. Thiết kế chi tiết cho `stick-scene`

### 3.1. Tìm & Kết nối Skill đã cài
Khi người dùng cài skill về máy bằng lệnh chuẩn của tác giả:
```bash
npx skills add nilbuild/stick-scene
```
Module `engine/drivers/stick-scene.mjs` tự dò theo thứ tự ưu tiên:
1. Biến môi trường `STICK_SCENE_DIR` (nếu người dùng đặt riêng).
2. Trong workspace hiện tại: `.agents/skills/stick-scene`, `.claude/skills/stick-scene`, `.gemini/skills/stick-scene`.
3. Thư mục user global: `~/.agents/skills/stick-scene`, `~/.claude/skills/stick-scene`.

Từ thư mục skill tìm thấy, LumReels dùng trực tiếp:
- `runtime/stick.js` (runtime gốc của skill, chép bản snapshot vào `jobs/<jobId>/scene/stick.js` lúc dựng để job tự chứa 100%, offline, không gãy nếu sau này gỡ skill).
- `scripts/motion.mjs` & `scripts/frames.mjs` (để giữ nguyên tiêu chuẩn kiểm duyệt chất lượng chuyển động của `stick-scene`).
- `SKILL.md` & các file hướng dẫn của skill (khi LumReels gọi `claude` CLI hoặc xuất hướng dẫn cho Agent ngoài).

### 3.2. Cấu trúc thư mục Job của `stick-scene`
```text
jobs/<jobId>/
  job.json                 # kind: "stick-scene", aspect: "16:9" (mặc định) hoặc "9:16" / "4:3"
  context/                 # Các file lựa chọn từng bước từ Spec 01 (nếu chạy qua Studio)
  scene/
    stick.js               # Bản sao nguyên bản runtime/stick.js từ skill
    scene.js               # File cảnh người que do AI viết theo đúng chuẩn skill stick-scene
    audio.json             # Nhạc nền + SFX khớp cử động + lời đọc (LumReels sinh & quản lý)
    _host.html             # Do driver LumReels tự sinh lúc preview/render (AI không cần đụng tới)
  preview.jpg              # Bảng các khung mốc để người dùng duyệt
  out.silent.mp4           # Video hoạt hình người que gốc chưa ghép tiếng
  out.mp4                  # Video thành phẩm có đầy đủ Voice + SFX + Nhạc nền (-14 LUFS)
```

### 3.3. Ba chế độ làm việc với Skill `stick-scene`

1. **Dùng trực tiếp với AI Agent (Claude Code / Antigravity — Khuyên dùng nhất):**
   - Bạn gọi `/stick-scene` (hoặc bảo Agent dùng skill `stick-scene` trong phiên `studio` của LumReels).
   - Agent làm đúng quy trình sở trường của `stick-scene`: đề xuất 2–3 ý tưởng ẩn dụ → bạn chốt → Agent viết `scene.js` → tự chạy `motion.mjs` sửa hết lỗi khớp xương/đè chữ.
   - Xong phần hình, LumReels tiếp quản: phân tích mốc chuyển động, thêm Voice + SFX + Music và xuất `out.mp4`!
2. **Nhập một cảnh `stick-scene` đã làm sẵn ở nơi khác (`stick-import`):**
   - Bạn đã dùng `/stick-scene` tạo xong 1 cảnh trên web/project khác và chỉ muốn biến nó thành video có thuyết minh + hiệu ứng âm thanh:
     ```bash
     node cli.mjs stick-import ./duong-dan/my-scene.js --voice "Hải Đăng" --music playful --content "Lời giải thích thêm (tuỳ chọn)"
     ```
   - LumReels tạo job mới, gom cảnh vào `jobs/<id>/scene/`, sinh lời đọc + SFX khớp timeline của `my-scene.js`, và render ra MP4.
3. **LumReels gọi Claude Code tự động:**
   - Khi chạy ở chế độ `claude`, LumReels cho phép tiến trình Claude đọc trực tiếp thư mục skill `stick-scene` đã cài (thay vì khoá kín trong `PROMPT.md` của mẫu thường) để tận dụng trọn vẹn tri thức của skill.

### 3.4. Vỏ bọc kết xuất Video (`_host.html`) — Không bắt sửa code `stick-scene`
Để biến `<stick-scene>` (vốn chạy tương tác trên web với trạng thái nghỉ `idle` rồi chờ cuộn chuột/click) thành video MP4 mượt mà:
- **Bỏ chờ tương tác, vào thẳng diễn xuất:** `_host.html` kích hoạt thẳng hành động chính của cảnh (có thể giữ `0.3s` nhịp thở mở đầu và `0.5s` lắng cuối để video không bị cụt đầu đuôi), và nối bộ đếm thời gian nội bộ của `stick.js` vào hàm seek tất định theo giây `t` của Chromium/HyperFrames.
- **Tỉ lệ khung hình linh hoạt, không méo nét vẽ:**
  - **Khung ngang `16:9` (1920×1080) hoặc `4:3` (1440×1080):** Sân khấu tự nhiên nhất cho `stick-scene` — phóng nét vẽ vector/canvas theo `devicePixelRatio` cao để nét mực sắc căng ở Full HD.
  - **Khung dọc `9:16` (1080×1920) cho Reels/TikTok/Shorts:** Không kéo dãn canvas làm méo người que; `_host.html` đặt nền giấy kem đồng màu toàn khung `1080×1920`, đặt sân khấu `stick-scene` vào vùng vàng ở giữa khung, chừa khoảng thoáng phía trên cho tiêu đề cố định (tuỳ chọn) và phía dưới cho phụ đề / vùng an toàn TikTok.
- **Hỗ trợ tiếng Việt trong nhãn/bong bóng chữ:** `_host.html` nạp sẵn `@font-face` của `'Patrick Hand'`, `'Mali'`, `'Be Vietnam Pro'` và `'JetBrains Mono'` từ `engine/fonts/` để mọi chữ tiếng Việt có dấu trên canvas không bị lỗi ô vuông hay rớt về Arial xấu.

---

## 4. Đồng bộ Voice & Sound cho `stick-scene` (`generator/stick-audio.mjs`)

Đây là mảnh ghép quan trọng nhất mà LumReels mang tới cho `stick-scene`. Có **2 luồng đồng bộ thời gian** tuỳ theo cách người dùng bắt đầu:

```mermaid
flowchart LR
    subgraph Luồng_A["Luồng A: Đã có cảnh stick-scene trước → Lồng tiếng sau"]
        A1["Đọc scene.js<br/>(tổng giây + các mốc seg/action/bubble)"] --> A2["AI thiết kế audio.json<br/>1. Gắn SFX đúng mốc cử động<br/>2. Viết lời đọc vừa khít từng nhịp"]
        A2 --> A3["Trộn VieNeu/Kokoro + SFX + Nhạc<br/>Ghép vào out.silent.mp4 → out.mp4"]
    end

    subgraph Luồng_B["Luồng B: Đi từ Studio (Spec 01) → Có kịch bản thoại trước"]
        B1["Đọc lời thoại ở 03-script.json<br/>Chạy synthVoice lấy độ dài thật từng câu"] --> B2["Đưa bảng mốc giây thật<br/>cho skill stick-scene dựng hành động khớp lời"]
        B2 --> B3["Tự sinh SFX theo mốc hành động<br/>Ghép âm thanh chuẩn -14 LUFS → out.mp4"]
    end
```

### 4.1. Bảng ánh xạ Chuyển động Người que → Tiếng động (SFX)
Module phân tích cảnh `stick-scene` (kết hợp đọc AST/regex các hàm vẽ đạo cụ, bước chân, bong bóng chữ trong `scene.js` + AI đọc ngữ nghĩa hành động) để tự động gợi ý các mốc `sfx` trong `scene/audio.json` từ kho tiếng động sẵn có của `engine/audio/sfx.mjs`:

| Hành động trong `stick-scene` | SFX gợi ý trong LumReels | Ghi chú căn nhịp |
|---|---|---|
| Bong bóng thoại / nhãn chữ bật ra | `pop` hoặc `bubble` (`gain: -9`) | Khớp đúng giây đầu của đoạn `seg()` hiện chữ |
| Nhân vật chạy nhanh, ném/đẩy vật thể, chuyển cảnh | `whoosh` (`gain: -8`) | Đặt ở mốc vận tốc cực đại |
| Gõ bàn phím, bấm công tắc, gói tin nhảy qua ống | `tick` / `click` (`gain: -10`) | Rải đều theo nhịp lặp nhưng giới hạn ≤ 3 tiếng/giây để không rối |
| Khoảnh khắc "Aha!" / giải quyết xong bài toán (payoff) | `ding` / `chime` (`gain: -6`) | Đặt đúng lúc nhân vật giơ tay / hiện dấu tick |
| Vật nặng rơi, lỗi hệ thống, va chạm hài hước | `thud` / `boing` (`gain: -7`) | Khớp đúng khung chạm đất |

### 4.2. Đổi giọng / nhạc cực nhanh sau khi dựng
Vì dùng chung kiến trúc `out.silent.mp4` + `scene/audio.json`:
- Dựng xong 1 video `stick-scene`, bạn có thể chạy:
  ```bash
  node cli.mjs audio <jobId> --voice "Thiện Minh" --music chill
  ```
- Chỉ mất vài giây để đổi sang giọng khác, ngôn ngữ khác (Việt ↔ Anh) hoặc tắt/bật nhạc nền mà **không phải render lại hình người que**!

---

## 5. Giao diện CLI & MCP bổ sung

```bash
# Tạo job loại stick-scene mới (hoặc chọn trong luồng `node cli.mjs studio` của Spec 01)
node cli.mjs make --kind stick-scene --content "Giải thích cách Git rebase khác Git merge" [--ratio 16:9|9:16] [--voice "Hải Đăng"] [--music playful] [--hitl]

# Nhập 1 file scene.js đã được skill stick-scene viết sẵn để thêm Voice + Sound + xuất MP4
node cli.mjs stick-import <duong-dan/scene.js> [--content "Ghi chú ngữ cảnh cho lời đọc"] [--ratio 16:9|9:16] [--voice auto] [--music playful]
```

**MCP Tools:**
- Mở rộng `create_video` (và luồng `studio` ở Spec 01) nhận `kind: "template" | "stick-scene"` (`templateId` chỉ bắt buộc khi `kind === "template"`).
- Mở rộng `submit_scene` nhận trực tiếp code `scene.js` của `stick-scene`, tự chạy `motion.mjs` kiểm lỗi khớp xương/chữ đè và trả báo cáo nguyên văn nếu có lỗi để Agent tự sửa như quy trình gốc của `stick-scene`.
- Thêm tool `generate_stick_audio` (hoặc tích hợp thẳng vào `set_audio`): tự sinh/cập nhật `scene/audio.json` (lời đọc + SFX khớp mốc chuyển động) cho cảnh `stick-scene` đã viết xong.

---

## 6. Tiêu chí nghiệm thu (Acceptance Criteria)

- [ ] `GET /api/doctor` (và CLI) nhận diện đúng trạng thái đã cài hay chưa cài skill `nilbuild/stick-scene`, kèm lệnh hướng dẫn `npx skills add nilbuild/stick-scene`.
- [ ] Một file scene chuẩn do skill `stick-scene` tạo ra chạy qua driver `stick-scene` mà **không cần sửa code sang `VideoScene.define`**, giữ đúng thẩm mỹ nét mực – nền kem và vượt qua kiểm tra `motion.mjs`.
- [ ] Kết xuất được ra cả `16:9` (1920×1080) lẫn `9:16` (1080×1920, căn khung an toàn, không méo tỉ lệ nhân vật), chữ tiếng Việt có dấu hiển thị rõ đẹp.
- [ ] Hệ thống tự sinh `scene/audio.json` với lời đọc vừa khít thời lượng cảnh và ít nhất 3–8 tiếng động (SFX) khớp đúng các mốc hành động chính trên màn hình, xuất ra `out.mp4` đạt chuẩn −14 LUFS.
- [ ] Lệnh `node cli.mjs audio <jobId> ...` đổi được giọng đọc và nhạc nền trên job `stick-scene` mà không cần render lại hình.
