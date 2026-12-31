// Prints the power model's answers for the add-on's tests:
// for each "share want max" line, the chosen brightness and its estimated watts.
// With "night" as the argument it reads "flags age_ms day night" lines instead and
// prints the brightness asked for.
#include <cstdio>
#include <cstring>
#include <vector>
#include "flight_board.h"
int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "night")) {
    int flags, day, night;
    long long age;
    while (scanf("%d %lld %d %d", &flags, &age, &day, &night) == 4) {
      std::vector<uint8_t> body(17 + ftb::W * ftb::H * 3 + 1, 0);
      memcpy(body.data(), "FTB1", 4);
      body.back() = flags < 0 ? 0 : flags;
      if (flags < 0) body.pop_back();  // a feed without the flags byte
      ftb::Frame f;
      if (!ftb::parse(body.data(), body.size(), f)) return 2;
      printf("%d\n", ftb::wanted_brightness(f, age, day, night));
    }
    return 0;
  }
  float share, max_w; int want;
  while (scanf("%f %d %f", &share, &want, &max_w) == 3) {
    int b = ftb::limit_brightness(share, want, max_w);
    printf("%d %.4f %.4f\n", b, ftb::estimate_w(share, b), ftb::estimate_w(share, want));
  }
}
