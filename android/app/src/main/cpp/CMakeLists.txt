cmake_minimum_required(VERSION 3.22.1)
project(miyin_usb)

add_library(miyin_usb SHARED usb_audio.cpp)

target_compile_features(miyin_usb PRIVATE cxx_std_17)
target_compile_options(miyin_usb PRIVATE -O2 -fvisibility=hidden -fno-exceptions -fno-rtti)

# NDK r27 does not default to 16 KB page alignment (r28+ does); opt in
# explicitly so the .so loads on 16 KB-page devices.
target_link_options(miyin_usb PRIVATE
    -Wl,-z,max-page-size=16384
    -Wl,-z,common-page-size=16384
)

find_library(log-lib log)
target_link_libraries(miyin_usb ${log-lib} android)

# CMake fragment for the vendored WavPack decoder — coordinator: merge
# this block into android/app/src/main/cpp/CMakeLists.txt (do not edit
# build.gradle for this; the existing externalNativeBuild already points
# at that CMakeLists). Paths are relative to cpp/.
#
# Decode-only subset of libwavpack 5.9.0 (BSD-3-Clause), see
# wavpack/NOTICE.md. ENABLE_DSD / ENABLE_LEGACY / ENABLE_THREADS stay
# undefined on purpose: DSD-in-WavPack, pre-4.0 files and threaded decode
# are unsupported. HAVE___BUILTIN_CLZ / HAVE_FSEEKO match what upstream
# CMake detects on Android/clang.

add_library(miyin_wavpack SHARED
    wavpack/wavpack_jni.c
    wavpack/src/common_utils.c
    wavpack/src/decorr_utils.c
    wavpack/src/entropy_utils.c
    wavpack/src/extra1.c
    wavpack/src/extra2.c
    wavpack/src/open_raw.c
    wavpack/src/open_utils.c
    wavpack/src/read_words.c
    wavpack/src/tag_utils.c
    wavpack/src/tags.c
    wavpack/src/unpack.c
    wavpack/src/unpack_floats.c
    wavpack/src/unpack_utils.c
    wavpack/src/write_words.c
)

target_include_directories(miyin_wavpack PRIVATE
    wavpack/include
    wavpack/src
)

target_compile_definitions(miyin_wavpack PRIVATE
    HAVE___BUILTIN_CLZ
    HAVE_FSEEKO
)

target_compile_options(miyin_wavpack PRIVATE
    -O2
    -fvisibility=hidden
    -fno-strict-aliasing
)

# NDK r27 does not default to 16 KB page alignment (r28+ does); match
# miyin_usb so the .so loads on 16 KB-page devices.
target_link_options(miyin_wavpack PRIVATE
    -Wl,-z,max-page-size=16384
    -Wl,-z,common-page-size=16384
)

target_link_libraries(miyin_wavpack m)
