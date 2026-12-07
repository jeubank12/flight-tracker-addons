// Test harness: reads cases from stdin and writes what the board would draw.
// Each case: u32 length | frame bytes (length 0 = no frame) | i64 now_ms | i32 hour | i32 minute.
// Output per case: W*H*3 RGB, black where nothing was drawn.
#include <cstdio>
#include <vector>
#include "flight_board.h"

template<class T> bool rd(T &v) { return fread(&v, sizeof v, 1, stdin) == 1; }

int main() {
  uint32_t len;
  while (rd(len)) {
    std::vector<uint8_t> buf(len);
    if (len && fread(buf.data(), 1, len, stdin) != len) return 2;
    int64_t now; int32_t hour, minute;
    if (!rd(now) || !rd(hour) || !rd(minute)) return 3;
    ftb::Frame f;
    bool ok = len && ftb::parse(buf.data(), len, f);
    std::vector<uint8_t> out(ftb::W * ftb::H * 3, 0);
    auto put = [&](int x, int y, uint8_t r, uint8_t g, uint8_t b) {
      uint8_t *p = &out[(y * ftb::W + x) * 3]; p[0] = r; p[1] = g; p[2] = b;
    };
    ftb::composite(ok ? &f : nullptr, now, hour, minute, put);
    fwrite(out.data(), 1, out.size(), stdout);
  }
  return 0;
}
