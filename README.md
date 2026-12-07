# Bàn Vây

Ứng dụng chơi cờ vây với máy, tự host được. Giao diện tiếng Việt, chạy trên máy tính và điện thoại.

## Tính năng

- Bàn **9×9, 13×13, 19×19**; chấp **2–9 quân** đặt đúng điểm sao; komi tuỳ chỉnh.
- Luật **Trung Quốc** (quân sống + đất) và **Nhật – Hàn** (đất + tù binh).
- Đủ luật: bắt quân, cấm tự sát, cấm lặp thế cờ (*positional superko*, bao trùm luật cướp/kô).
- Chơi với máy hoặc **hai người cùng máy**; chọn cầm Đen, Trắng hoặc ngẫu nhiên.
- **Đếm điểm cuối ván**: máy đoán quân chết, bạn bấm vào nhóm quân để sửa, bảng điểm cập nhật ngay.
- **Gợi ý nước đi**, **đi lại**, **xin thua**, đồng hồ thời gian mỗi bên.
- **Đánh giá thế cờ**: thanh tỉ lệ thắng, số điểm dẫn và biểu đồ theo từng nước.
- **Xem lại ván** (phím ← →, Home, End) và **chơi tiếp từ một nước cũ**.
- **Lưu / mở SGF** (đọc nhánh chính, quân đặt sẵn AB/AW, HA, KM, RU).
- Tự lưu ván đang chơi trong trình duyệt; tải lại trang vẫn chơi tiếp được.
- Tọa độ, số thứ tự nước, âm thanh đặt quân, giao diện sáng/tối.

## Ba cách chạy

### 1. Chỉ cần web tĩnh (máy chơi chạy trong trình duyệt)

Chép thư mục `public/` lên bất kỳ dịch vụ web tĩnh nào (nginx, Apache, GitHub Pages, Netlify, Cloudflare Pages…). Không cần máy chủ riêng.

Khi thử trên máy, đừng mở `index.html` bằng đường dẫn `file://` vì trình duyệt chặn Web Worker. Hãy chạy một web server nhỏ, ví dụ:

```bash
cd public && python3 -m http.server 8080
```

### 2. Máy chủ Node + GNU Go (mạnh hơn)

Cần Node.js 18 trở lên. Máy chủ không dùng thư viện ngoài nào.

```bash
sudo apt install gnugo        # Debian/Ubuntu; macOS: brew install gnu-go
npm start                     # mở http://localhost:8080
```

Máy chủ tự tìm GNU Go. Trong hộp thoại **Ván mới** sẽ có thêm lựa chọn "GNU Go (máy chủ)" với cấp 1–10.

Biến môi trường:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | `8080` | Cổng web |
| `HOST` | `0.0.0.0` | Địa chỉ lắng nghe |
| `GNUGO_PATH` | tự dò | Đường dẫn tới `gnugo`; đặt `off` để tắt |
| `KATAGO_CMD` | trống | Lệnh chạy KataGo ở chế độ GTP (xem dưới) |
| `ENGINE_TIMEOUT_MS` | `60000` | Thời gian tối đa chờ engine trả lời |

### 3. Docker (đã kèm GNU Go)

```bash
docker compose up -d --build   # mở http://localhost:8080
```

## Thêm KataGo (rất mạnh)

1. Tải KataGo và một tệp model tại <https://github.com/lightvector/KataGo/releases> và <https://katagotraining.org/>.
2. Chạy `katago genconfig` hoặc dùng `gtp_example.cfg` đi kèm để có `gtp.cfg`. Muốn máy đi nhanh và nhẹ hơn, giảm `maxVisits` trong tệp này.
3. Khởi động máy chủ với:

```bash
KATAGO_CMD="/duong/dan/katago gtp -model /duong/dan/model.bin.gz -config /duong/dan/gtp.cfg" npm start
```

Lựa chọn "KataGo (máy chủ)" sẽ xuất hiện trong hộp thoại Ván mới. Khi đếm điểm, quân chết cũng do KataGo đánh giá.

## Độ mạnh của máy trong trình duyệt

Máy dùng Monte Carlo Tree Search + RAVE, mô phỏng có mẫu 3×3 và xử lý atari (theo cách của Michi). Máy chạy song song trên nhiều luồng của trình duyệt.

| Cấp | Thời gian nghĩ mỗi nước |
|---|---|
| Nhập môn | ~0,4 giây, có yếu tố ngẫu nhiên |
| Dễ | ~0,8 giây, có yếu tố ngẫu nhiên |
| Vừa | ~1,5 giây |
| Khó | ~4 giây |
| Rất khó | ~9 giây |

Kết quả đo khi đóng gói: trên bàn 9×9, với 2 giây mỗi nước và 1 luồng, máy thắng 3/4 ván trước GNU Go cấp 1. Như vậy máy đủ sức với người mới học và người chơi trung bình. Số ván đo còn ít, nên chỉ xem đây là con số tham khảo; bạn có thể tự đo lại bằng `npm run match`. Trên bàn 19×19 máy yếu hơn nhiều; nếu muốn đối thủ thật sự mạnh, hãy dùng GNU Go hoặc KataGo qua máy chủ.

## Kiểm thử

```bash
npm test                                   # luật, đếm điểm, SGF, máy chơi
npm i --no-save @sabaki/go-board@1.4.3 && pip install sgfmill
npm run test:opensource                    # đối chiếu với Sabaki go-board và sgfmill
npm run match -- 4 2000 1 9                # máy trình duyệt đấu GNU Go: số ván, ms/nước, cấp GNU Go, cỡ bàn
```

## Cấu trúc

```
public/                 web tĩnh (có thể host riêng)
  index.html
  css/app.css
  js/rules.js           luật cờ, tính điểm, SGF (dùng được cả trong Node)
  js/ai-worker.js       máy chơi MCTS chạy trong Web Worker
  js/engines.js         nối máy trong trình duyệt hoặc máy chủ
  js/board-view.js      vẽ bàn cờ SVG
  js/app.js             điều khiển ván cờ và giao diện
server/server.js        máy chủ Node: phục vụ public/ và API /api/engines, /api/genmove, /api/dead
deploy/nginx.conf       ví dụ cấu hình nginx
test/                   kiểm thử
Dockerfile, docker-compose.yml
```

## API máy chủ

- `GET /api/engines` → `{ "engines": [{ "id": "gnugo", "name": "GNU Go", "levels": [1..10], "defaultLevel": 6 }] }`
- `POST /api/genmove` với `{ engine, level, size, komi, rules, setup: ["D4",…], setupWhite: [], moves: [["B","E5"],["W","pass"]], color: "W" }` → `{ "move": "C3" | "pass" | "resign" }`
- `POST /api/dead` (cùng dữ liệu, không cần `color`) → `{ "dead": ["C3", …] }`

Máy chủ kiểm tra kỹ dữ liệu gửi lên, xử lý tuần tự từng yêu cầu cho mỗi engine và từ chối khi hàng đợi quá dài.

## Giấy phép

Mã nguồn Bàn Vây: MIT. Thuật toán máy chơi tham khảo Michi (Petr Baudiš, MIT). GNU Go (GPL) và KataGo (MIT) là phần mềm riêng; gói này không kèm chúng mà chỉ gọi qua giao thức GTP.
# go-vay
