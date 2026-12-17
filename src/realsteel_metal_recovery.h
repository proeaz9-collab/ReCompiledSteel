#pragma once
#include <cstdint>

namespace realsteel::native_present {

// Render-thread only. Submission can succeed before Metal reports a fault
// on the next fence, so never promote a size after only one submission.
struct MetalRecovery {
  struct Size {
    uint32_t w, h;
    bool operator==(const Size&) const = default;
  };
  Size stable{}, candidate{}, rejected{};
  unsigned submitted = 0;
  unsigned attempts = 0;

  Size Select(Size requested) const {
    return rejected.w && requested == rejected ? stable : requested;
  }

  void Submitted(Size size) {
    if (!(candidate == size)) {
      candidate = size;
      submitted = 0;
    }
    if (submitted < 120) ++submitted;
    if (submitted == 8) stable = size;
    if (submitted == 120) attempts = 0;
  }

  bool Recover(Size failed) {
    if (attempts >= 2) return false;
    ++attempts;
    submitted = 0;
    if (stable.w && !(failed == stable)) rejected = failed;
    return true;
  }
};

}  // namespace realsteel::native_present
