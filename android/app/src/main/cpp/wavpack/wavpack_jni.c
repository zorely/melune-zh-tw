/*
 * 迷音 (MIYIN) JNI glue for the vendored WavPack decoder.
 * Original code; the decoder itself is BSD-3-Clause (see LICENSE/NOTICE.md).
 *
 * One call decodes one WavPack "segment": the concatenated blocks from an
 * INITIAL_BLOCK through its FINAL_BLOCK (a single block for mono/stereo).
 * Feeding a lone multichannel block to WavpackOpenRawDecoder yields zero
 * samples, so the Kotlin extractor always passes whole segments.
 */
#include <jni.h>
#include <stdlib.h>
#include <string.h>

#include "wavpack.h"

/* infoOut layout (mirrored in WavPackNative.kt):
 *   [0] channels  [1] sampleRate  [2] bitsPerSample  [3] mode  [4] frames
 */
#define INFO_LEN 5

JNIEXPORT jintArray JNICALL
Java_com_xhd2005_puretone_player_format_WavPackNative_decodeSegment(
        JNIEnv *env, jobject thiz, jbyteArray data, jintArray infoOut) {
    (void) thiz;
    if (data == NULL || infoOut == NULL) return NULL;
    jsize dataLen = (*env)->GetArrayLength(env, data);
    if (dataLen < 32 || (*env)->GetArrayLength(env, infoOut) < INFO_LEN) return NULL;

    unsigned char *copy = (unsigned char *) malloc((size_t) dataLen);
    if (copy == NULL) return NULL;
    (*env)->GetByteArrayRegion(env, data, 0, dataLen, (jbyte *) copy);
    if ((*env)->ExceptionCheck(env)) {
        free(copy);
        return NULL;
    }

    char error[128];
    error[0] = '\0';
    /* OPEN_NORMALIZE: float data comes back as IEEE float bit patterns
     * scaled to +/-1.0, ready for ENCODING_PCM_FLOAT. Integer data is
     * returned at its native magnitude (e.g. 24-bit in +/-8388607). */
    WavpackContext *wpc = WavpackOpenRawDecoder(
            copy, (int32_t) dataLen, NULL, 0, 0, error, OPEN_NORMALIZE, 0);
    if (wpc == NULL) {
        free(copy);
        return NULL;
    }

    int channels = WavpackGetNumChannels(wpc);
    int sampleRate = WavpackGetSampleRate(wpc);
    int bits = WavpackGetBitsPerSample(wpc);
    int mode = WavpackGetMode(wpc);
    uint32_t frameCapacity = WavpackGetNumSamplesInFrame(wpc);
    if (channels <= 0 || channels > 64 || sampleRate <= 0 || frameCapacity == 0) {
        WavpackCloseFile(wpc);
        free(copy);
        return NULL;
    }

    size_t totalValues = (size_t) frameCapacity * (size_t) channels;
    int32_t *pcm = (int32_t *) malloc(totalValues * sizeof(int32_t));
    if (pcm == NULL) {
        WavpackCloseFile(wpc);
        free(copy);
        return NULL;
    }
    uint32_t frames = WavpackUnpackSamples(wpc, pcm, frameCapacity);
    WavpackCloseFile(wpc);
    free(copy);
    if (frames == 0) {
        free(pcm);
        return NULL;
    }

    jint info[INFO_LEN];
    info[0] = channels;
    info[1] = sampleRate;
    info[2] = bits;
    info[3] = mode;
    info[4] = (jint) frames;
    (*env)->SetIntArrayRegion(env, infoOut, 0, INFO_LEN, info);
    if ((*env)->ExceptionCheck(env)) {
        free(pcm);
        return NULL;
    }

    jintArray result = (*env)->NewIntArray(env, (jsize) (frames * (uint32_t) channels));
    if (result != NULL) {
        (*env)->SetIntArrayRegion(env, result, 0,
                                  (jsize) (frames * (uint32_t) channels),
                                  (const jint *) pcm);
    }
    free(pcm);
    return result;
}

JNIEXPORT jstring JNICALL
Java_com_xhd2005_puretone_player_format_WavPackNative_libraryVersion(
        JNIEnv *env, jobject thiz) {
    (void) thiz;
    return (*env)->NewStringUTF(env, WavpackGetLibraryVersionString());
}
