# Source this file from the private guest build and its codegen smoke test.
# Apply the same flags to compilation and linking. Prebuilt SDK and codec
# archives remain ordinary Wasm objects.
case "${STEEL_GUEST_PROFILE:-release}" in
    release) guest_optimization=(-O3 -flto) ;;
    diagnostic) guest_optimization=(-O1) ;;
    *) echo 'STEEL_GUEST_PROFILE must be release or diagnostic' >&2; exit 2 ;;
esac
