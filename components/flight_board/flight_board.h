// The flight board's side of the feed: decode a frame from the add-on and
// draw it, redrawing the clock and status line from the board's own clock.
//
// Plain C++ with no ESPHome dependency so the same code is compiled by the
// add-on's tests and checked pixel for pixel against the add-on's renderer
// (flight_tracker/app/shared/boardfeed.mjs, composite()). Keep them in step.
#pragma once
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <sys/time.h>
#ifdef ESP_PLATFORM
#include <esp_system.h>
#include <esp_timer.h>
#include <esp_heap_caps.h>
#endif
#include <string>
#include <vector>

#include "ft_font5x7.h"

namespace ftb {

constexpr int W = 128, H = 64;
constexpr int FOOTER_Y = 55;
constexpr int64_t STALE_MS = 60000;      // older data: the clock turns red
constexpr int64_t OFFLINE_MS = 600000;   // older still, or no data: FEED OFFLINE
constexpr uint8_t RED[3] = {255, 45, 35}, DIM[3] = {110, 104, 96};

enum Kind : uint8_t { CLOCK = 1, STATUS = 2, COUNTDOWN = 3 };
enum Align : uint8_t { LEFT = 0, CENTER = 1, RIGHT = 2 };

struct Overlay {
  uint8_t kind = 0, align = 0, scale = 1, r = 0, g = 0, b = 0;
  int16_t x = 0, y = 0;
  int64_t to_ms = 0;
  std::string text;
};

struct Frame {
  bool valid = false;
  uint32_t seq = 0;
  int64_t frame_ms = 0;
  std::vector<Overlay> overlays;
  std::vector<uint8_t> rgb;  // W*H*3
  bool dim = false;          // night: use the night brightness
};

inline uint32_t u32(const uint8_t *p) { return p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t) p[3] << 24); }
inline int64_t u64(const uint8_t *p) { return (int64_t) ((uint64_t) u32(p) | ((uint64_t) u32(p + 4) << 32)); }
inline int16_t i16(const uint8_t *p) { return (int16_t) (p[0] | (p[1] << 8)); }

/** Decode "FTB1" | u32 seq | u64 frameMs | u8 n | n overlays | RGB | u8 flags. False if malformed.
 *  Checks the whole body before touching `out`, then fills it in place so the
 *  pixel buffer is allocated once and reused (the board has little internal RAM). */
inline bool parse(const uint8_t *p, size_t n, Frame &out) {
  if (n < 17 || memcmp(p, "FTB1", 4) != 0) return false;
  int count = p[16];
  size_t o = 17;
  for (int i = 0; i < count; i++) {
    if (o + 20 > n) return false;
    size_t len = p[o + 18];
    if (o + 19 + len + 1 > n) return false;
    o += 19 + len + 1;
  }
  if (o + (size_t) W * H * 3 > n) return false;
  out.seq = u32(p + 4);
  out.frame_ms = u64(p + 8);
  out.overlays.resize(count);
  o = 17;
  for (int i = 0; i < count; i++) {
    Overlay &ov = out.overlays[i];
    ov.kind = p[o]; ov.align = p[o + 1]; ov.scale = p[o + 2] ? p[o + 2] : 1;
    ov.r = p[o + 3]; ov.g = p[o + 4]; ov.b = p[o + 5];
    ov.x = i16(p + o + 6); ov.y = i16(p + o + 8);
    ov.to_ms = u64(p + o + 10);
    size_t len = p[o + 18];
    ov.text.assign((const char *) p + o + 19, len);
    o += 19 + len + 1;
  }
  out.rgb.resize((size_t) W * H * 3);
  memcpy(out.rgb.data(), p + o, (size_t) W * H * 3);
  size_t end = o + (size_t) W * H * 3;
  out.dim = n > end && (p[end] & 1);
  out.valid = true;
  return true;
}

// ---- Text, matching board.mjs ----
inline const uint8_t *glyph(char c) {
  if (c >= 'a' && c <= 'z') c = c - 'a' + 'A';
  if (c < 0x20 || c > 0x7e) c = '?';
  return FONT[c - 0x20];
}
inline int text_width(const std::string &s, int scale = 1) { return ((int) s.size() * ADVANCE - 1) * scale; }
inline std::string fit(const std::string &s, int max_px) {
  int max = (max_px + 1) / ADVANCE;
  return (int) s.size() > max ? s.substr(0, max < 0 ? 0 : max) : s;
}
/** h:mm, 12-hour, no leading zero (as Intl en-US formats it). */
inline std::string fmt_clock(int hour24, int minute) {
  int h = hour24 % 12;
  if (h == 0) h = 12;
  char buf[8];
  snprintf(buf, sizeof buf, "%d:%02d", h, minute);
  return buf;
}
/** label: what is coming ("IN VIEW IN" when empty, "CONTRAIL IN", ...). */
inline std::string countdown_text(int64_t ms, const std::string &label_in = "") {
  std::string label = label_in.empty() ? "IN VIEW IN" : label_in;
  if (ms <= 0) {
    if (label == "IN VIEW IN") return "ARRIVING NOW";
    if (label.size() > 3 && label.compare(label.size() - 3, 3, " IN") == 0) label.resize(label.size() - 3);
    return label + " NOW";
  }
  int64_t s = (ms + 999) / 1000;
  char buf[16];
  snprintf(buf, sizeof buf, " %d:%02d", (int) (s / 60), (int) (s % 60));
  return label + buf;
}

/** put(x, y, r, g, b) sets one pixel; it is only called for pixels on the board. */
template<class Put> void text(Put &put, int x, int y, const std::string &s, uint8_t r, uint8_t g, uint8_t b, int scale = 1) {
  for (char c : s) {
    const uint8_t *gl = glyph(c);
    for (int row = 0; row < GLYPH_H; row++)
      for (int col = 0; col < GLYPH_W; col++)
        if (gl[row] & (1 << (GLYPH_W - 1 - col)))
          for (int j = 0; j < scale; j++)
            for (int i = 0; i < scale; i++) {
              int px = x + col * scale + i, py = y + row * scale + j;
              if (px >= 0 && py >= 0 && px < W && py < H) put(px, py, r, g, b);
            }
    x += ADVANCE * scale;
  }
}

template<class Put> void draw_live(Put &put, const Overlay &ov, int64_t now_ms, int hour, int minute, int footer_clock_w,
                                   const uint8_t *color) {
  std::string s;
  if (ov.kind == CLOCK) s = fmt_clock(hour, minute);
  else if (ov.kind == COUNTDOWN) s = countdown_text(ov.to_ms - now_ms, ov.text);
  else s = ov.text;
  if (ov.kind != CLOCK) s = fit(s, W - footer_clock_w - 4 - 2 * ov.x);
  int w = text_width(s, ov.scale);
  // JavaScript's Math.round rounds halves up: floor(v + 0.5).
  int x = ov.align == CENTER ? (int) floor((W - w) / 2.0 + 0.5) : ov.align == RIGHT ? W - w - ov.x : ov.x;
  text(put, x, ov.y, s, color[0], color[1], color[2], ov.scale);
}

/** The board's own screen when the feed has been silent too long. */
template<class Put> void offline(Put &put, int hour, int minute) {
  Overlay clock; clock.kind = CLOCK; clock.align = CENTER; clock.y = 8; clock.scale = 3;
  draw_live(put, clock, 0, hour, minute, 0, RED);
  Overlay msg; msg.kind = STATUS; msg.align = CENTER; msg.y = 44; msg.text = "FEED OFFLINE";
  draw_live(put, msg, 0, hour, minute, 0, DIM);
}

/**
 * Draw what the board shows at now_ms (epoch ms) with the local time hour:minute.
 * frame may be null or invalid (no data yet). Black pixels are not drawn: clear first.
 */
template<class Put> void composite(const Frame *frame, int64_t now_ms, int hour, int minute, Put &put) {
  if (!frame || !frame->valid || now_ms - frame->frame_ms > OFFLINE_MS) {
    offline(put, hour, minute);
    return;
  }
  const uint8_t *px = frame->rgb.data();
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++, px += 3)
      if (px[0] | px[1] | px[2]) put(x, y, px[0], px[1], px[2]);
  bool stale = now_ms - frame->frame_ms > STALE_MS;
  int fcw = 0;
  for (const auto &ov : frame->overlays)
    if (ov.kind == CLOCK && ov.y == FOOTER_Y) fcw = text_width(fmt_clock(hour, minute));
  for (const auto &ov : frame->overlays) {
    uint8_t c[3] = {ov.r, ov.g, ov.b};
    draw_live(put, ov, now_ms, hour, minute, fcw, ov.kind == CLOCK && stale ? RED : c);
  }
}

/** The latest good frame, kept between fetches. */
inline Frame &current_frame() {
  static Frame f;
  return f;
}

/** Take a fetched body; keeps the previous frame if this one is malformed. */
inline bool accept(const std::string &body) {
  return parse((const uint8_t *) body.data(), body.size(), current_frame());
}

/** Shown until Wi-Fi and the time are available. */
template<class Put> void connecting(Put &put) {
  Overlay msg; msg.kind = STATUS; msg.align = CENTER; msg.y = 28; msg.text = "CONNECTING";
  draw_live(put, msg, 0, 0, 0, 0, DIM);
}

// ---------- night brightness ----------

/** The brightness asked for: at night the lower of the two settings. A frame
 *  too old to show no longer counts as night. */
inline int wanted_brightness(const Frame &f, int64_t now_ms, int day, int night) {
  bool dim = f.valid && f.dim && now_ms - f.frame_ms <= OFFLINE_MS;
  return dim && night < day ? night : day;
}

// ---------- power limit ----------
//
// An estimate of what the whole board draws, and the brightness that keeps it
// under a limit. The panels' share follows how much light the picture asks
// for: each channel value goes through the driver's CIE 1931 curve, times the
// brightness duty. The ESP32 and the panels' own electronics are counted
// first, as a fixed amount. An estimate, not a measurement: adjust the numbers
// to a watt meter.
struct PowerModel {
  float white_w = 40.0f;  // both panels, full white at full brightness
  float idle_w = 1.0f;    // both panels showing black
  float esp_w = 2.0f;     // the ESP32 board, allowing for Wi-Fi bursts
};
constexpr int MIN_BRIGHTNESS = 5;

/** The light (0..1) the driver puts out for a channel value (CIE 1931). */
inline float light(uint8_t v) {
  static float lut[256];
  static bool ready = false;
  if (!ready) {
    for (int i = 0; i < 256; i++) {
      float l = i * 100.0f / 255.0f;
      lut[i] = l <= 8.0f ? l / 902.3f : powf((l + 16.0f) / 116.0f, 3.0f);
    }
    ready = true;
  }
  return lut[v];
}

/** Passes pixels on to `put`, adding up the light they ask for. */
template<class Put> struct Metered {
  Put &put;
  float sum = 0;
  explicit Metered(Put &p) : put(p) {}
  void operator()(int x, int y, uint8_t r, uint8_t g, uint8_t b) {
    sum += light(r) + light(g) + light(b);
    put(x, y, r, g, b);
  }
  /** Share of full white, 0..1. */
  float share() const { return sum / (3.0f * W * H); }
};

/** Watts for a picture (its share of full white) at a brightness of 0-255. */
inline float estimate_w(float share, int brightness, const PowerModel &m = PowerModel()) {
  float b = brightness;
  // The driver lifts low brightness a little: 1 acts as 9, 128 and 255 are unchanged.
  float duty = b <= 0 ? 0 : (b + 8.0f * (128.0f - b) * (255.0f - b) / (127.0f * 254.0f)) / 255.0f;
  return m.esp_w + m.idle_w + m.white_w * share * duty;
}

/** The brightness to use: `want`, or the highest step of 5 that stays within
 *  max_w (steps, so a changing clock digit doesn't make the board shimmer). */
inline int limit_brightness(float share, int want, float max_w, const PowerModel &m = PowerModel()) {
  if (want <= 0) return 0;
  if (estimate_w(share, want, m) <= max_w) return want;
  int b = (want - 1) / 5 * 5;
  while (b > MIN_BRIGHTNESS && estimate_w(share, b, m) > max_w) b -= 5;
  return b < MIN_BRIGHTNESS ? MIN_BRIGHTNESS : b;
}

#ifdef ESP_PLATFORM
/** The feed URL with the board's health attached (uptime, last reset reason,
 *  free memory), which the add-on uses to log restarts. */
inline std::string feed_url(const std::string &base) {
  char q[96];
  snprintf(q, sizeof q, "%cup=%lu&rr=%d&heap=%u&blk=%u", base.find('?') == std::string::npos ? '?' : '&',
           (unsigned long) (esp_timer_get_time() / 1000000), (int) esp_reset_reason(),
           (unsigned) heap_caps_get_free_size(MALLOC_CAP_INTERNAL), (unsigned) heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
  return base + q;
}
#endif

}  // namespace ftb
