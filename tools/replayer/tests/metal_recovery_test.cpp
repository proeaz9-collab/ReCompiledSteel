#include "../../../src/realsteel_metal_recovery.h"
#include <cassert>

int main() {
  using realsteel::native_present::MetalRecovery;
  constexpr MetalRecovery::Size low{690,480}, high{1554,1080}, medium{1036,720};
  MetalRecovery state;
  for (int i = 0; i < 10; ++i) state.Submitted(low);
  assert(state.Recover(low));
  for (int i = 0; i < 10; ++i) state.Submitted(low);
  state.Submitted(high);  // GPU error reported on the following fence
  assert(state.Recover(high));
  assert(state.Select(high) == low);
  assert(state.Select(medium) == medium);
  assert(!state.Recover(low));  // no unlimited rebuild loop
  for (int i = 0; i < 120; ++i) state.Submitted(medium);
  assert(state.Select(high) == medium);
  assert(state.Recover(medium));
  MetalRecovery fresh;
  assert(fresh.Recover(high));
  assert(fresh.Select(high) == high);
}
