// Prints the power model's answers for the add-on's tests:
// for each "share want max" line, the chosen brightness and its estimated watts.
#include <cstdio>
#include "flight_board.h"
int main() {
  float share, max_w; int want;
  while (scanf("%f %d %f", &share, &want, &max_w) == 3) {
    int b = ftb::limit_brightness(share, want, max_w);
    printf("%d %.4f %.4f\n", b, ftb::estimate_w(share, b), ftb::estimate_w(share, want));
  }
}
