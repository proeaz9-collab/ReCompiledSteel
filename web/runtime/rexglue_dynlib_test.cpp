#if defined(REX_TEST_SIDE_MODULE)

extern "C" int rex_test_increment(int value) {
    return value + 7;
}

#else

#include <rex/platform/dynlib.h>

#include <cassert>
#include <cstdio>
#include <utility>

int main() {
    using rex::platform::DynamicLibrary;
    using rex::platform::SymbolResolution;
    static_assert(REX_PLATFORM_WEB);
    DynamicLibrary library;
    assert(!library.Load("/absent.wasm", SymbolResolution::kImmediate));
    assert(!library.GetRawSymbol("rex_test_increment"));
    assert(library.Load("/rex_test_side.wasm", SymbolResolution::kImmediate));
    assert(!library.GetRawSymbol("absent_symbol"));

    DynamicLibrary moved(std::move(library));
    assert(!library && moved);
    const auto increment = moved.GetSymbol<int (*)(int)>("rex_test_increment");
    assert(increment && increment(35) == 42);
    moved.Close();
    assert(!moved && !moved.GetRawSymbol("rex_test_increment"));
    std::puts("ReXGlue DynamicLibrary loaded and ran a WebAssembly side module");
}

#endif
