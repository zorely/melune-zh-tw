// MIYIN USB DAC exclusive output (v2.6).
//
// Isochronous streaming over usbdevfs on the fd handed out by
// UsbManager.openDevice() (the only way Android apps can do iso
// transfers; UsbDeviceConnection itself supports control/bulk/interrupt
// only). The Java side owns enumeration, permission, interface claim,
// alternate-setting selection and all control transfers (clock, volume);
// this file owns the URB pool, the PCM ring buffer, explicit-feedback
// rate tracking and statistics.
//
// The fd is dup()'d here: closing the Java-owned fd from native would
// trip fdsan on Android 11+. Close order is enforced by the caller:
// stop streaming -> release interface -> close native -> close Java conn.

#include <jni.h>
#include <android/log.h>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <string>
#include <mutex>
#include <condition_variable>
#include <thread>
#include <atomic>
#include <vector>
#include <algorithm>
#include <unistd.h>
#include <poll.h>
#include <sys/ioctl.h>

#define LOG_TAG "MiyinUsbAudio"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

// ---- usbdevfs ABI (defined locally; NDK sysroot header availability varies) ----
struct usbdevfs_iso_packet_desc {
    unsigned int length;
    unsigned int actual_length;
    unsigned int status;
};

struct usbdevfs_urb {
    unsigned char type;
    unsigned char endpoint;
    int status;
    unsigned int flags;
    void *buffer;
    int buffer_length;
    int actual_length;
    int start_frame;
    int number_of_packets;
    int error_count;
    unsigned int signr;
    void *usercontext;
    struct usbdevfs_iso_packet_desc iso_frame_desc[0];
};

#define USBDEVFS_URB_TYPE_ISO 0
#define USBDEVFS_URB_ISO_ASAP 2
#define USBDEVFS_SUBMITURB _IOR('U', 10, struct usbdevfs_urb)
#define USBDEVFS_DISCARDURB _IO('U', 15)
#define USBDEVFS_REAPURBNDELAY _IOW('U', 13, void *)

namespace {

constexpr int kOutUrbCount = 24;
constexpr int kFeedbackUrbCount = 8;
constexpr size_t kRingCapacityBytes = 4 * 1024 * 1024;

struct UrbSlot {
    usbdevfs_urb *urb = nullptr;
    std::vector<uint8_t> buffer;
    int realFrames = 0;   // audio frames (not silence) in this URB
    bool isFeedback = false;
    bool inFlight = false;
};

struct Session {
    int fd = -1;
    int outEndpoint = 0;
    int feedbackEndpoint = -1;
    int maxPacket = 0;
    int feedbackMaxPacket = 0;
    bool highSpeed = true;
    int sampleRate = 48000;
    int frameBytes = 8;
    int packetsPerUrb = 8;

    // PCM ring (already packed in DAC format by the Kotlin side)
    std::vector<uint8_t> ring;
    size_t ringHead = 0;  // read
    size_t ringTail = 0;  // write
    size_t ringCount = 0;
    std::mutex ringMutex;

    std::vector<UrbSlot> outSlots;
    std::vector<UrbSlot> feedbackSlots;
    std::thread reapThread;
    std::atomic<bool> running{false};
    std::atomic<bool> paused{false};
    std::atomic<bool> fatalError{false};

    std::atomic<long long> submittedFrames{0};
    std::atomic<long long> inFlightFrames{0};
    std::atomic<long long> underrunFrames{0};
    std::atomic<long long> errorCount{0};

    // Frames per iso packet (microframe at HS, frame at FS).
    double nominalFramesPerPacket = 6.0;
    std::atomic<double> feedbackFramesPerPacket{0.0};  // 0 = no feedback yet
    double packetAccumulator = 0.0;

    std::mutex errorMutex;
    std::string lastError;

    void setError(const std::string &message) {
        std::lock_guard<std::mutex> lock(errorMutex);
        lastError = message;
    }

    size_t ringRead(uint8_t *dst, size_t bytes) {
        std::lock_guard<std::mutex> lock(ringMutex);
        size_t toRead = std::min(bytes, ringCount);
        size_t first = std::min(toRead, ring.size() - ringHead);
        memcpy(dst, ring.data() + ringHead, first);
        if (toRead > first) {
            memcpy(dst + first, ring.data(), toRead - first);
        }
        ringHead = (ringHead + toRead) % ring.size();
        ringCount -= toRead;
        return toRead;
    }

    size_t ringFree() {
        std::lock_guard<std::mutex> lock(ringMutex);
        return ring.size() - ringCount;
    }

    size_t ringUsed() {
        std::lock_guard<std::mutex> lock(ringMutex);
        return ringCount;
    }
};

int framesForNextPacket(Session *s) {
    double rate = s->feedbackFramesPerPacket.load();
    if (rate <= 0.0) rate = s->nominalFramesPerPacket;
    s->packetAccumulator += rate;
    int frames = static_cast<int>(std::floor(s->packetAccumulator));
    s->packetAccumulator -= frames;
    int maxFrames = s->maxPacket / std::max(1, s->frameBytes);
    if (frames > maxFrames) {
        frames = maxFrames;
        s->packetAccumulator = 0.0;
    }
    if (frames < 0) frames = 0;
    return frames;
}

bool fillAndSubmitOutUrb(Session *s, UrbSlot *slot) {
    usbdevfs_urb *urb = slot->urb;
    int totalBytes = 0;
    int realFrames = 0;
    for (int p = 0; p < s->packetsPerUrb; p++) {
        int frames = framesForNextPacket(s);
        int bytes = frames * s->frameBytes;
        uint8_t *dst = slot->buffer.data() + p * s->maxPacket;
        if (s->paused.load()) {
            memset(dst, 0, bytes);
        } else {
            size_t got = s->ringRead(dst, static_cast<size_t>(bytes));
            if (got < static_cast<size_t>(bytes)) {
                memset(dst + got, 0, bytes - got);
                s->underrunFrames += (bytes - got) / std::max(1, s->frameBytes);
                realFrames += static_cast<int>(got) / std::max(1, s->frameBytes);
            } else {
                realFrames += frames;
            }
        }
        urb->iso_frame_desc[p].length = static_cast<unsigned int>(bytes);
        urb->iso_frame_desc[p].actual_length = 0;
        urb->iso_frame_desc[p].status = 0;
        totalBytes += s->maxPacket;  // buffer stride is maxPacket per packet
    }
    urb->type = USBDEVFS_URB_TYPE_ISO;
    urb->endpoint = static_cast<unsigned char>(s->outEndpoint);
    urb->status = 0;
    urb->flags = USBDEVFS_URB_ISO_ASAP;
    urb->buffer = slot->buffer.data();
    urb->buffer_length = totalBytes;
    urb->actual_length = 0;
    urb->number_of_packets = s->packetsPerUrb;
    urb->error_count = 0;
    urb->signr = 0;
    urb->usercontext = slot;
    slot->realFrames = realFrames;
    if (ioctl(s->fd, USBDEVFS_SUBMITURB, urb) < 0) {
        s->errorCount++;
        s->setError(std::string("SUBMITURB(out) failed: ") + strerror(errno));
        if (errno == ENODEV || errno == ESHUTDOWN) s->fatalError = true;
        slot->inFlight = false;
        return false;
    }
    slot->inFlight = true;
    s->inFlightFrames += realFrames;
    return true;
}

bool submitFeedbackUrb(Session *s, UrbSlot *slot) {
    usbdevfs_urb *urb = slot->urb;
    for (int p = 0; p < s->packetsPerUrb; p++) {
        urb->iso_frame_desc[p].length = static_cast<unsigned int>(s->feedbackMaxPacket);
        urb->iso_frame_desc[p].actual_length = 0;
        urb->iso_frame_desc[p].status = 0;
    }
    urb->type = USBDEVFS_URB_TYPE_ISO;
    urb->endpoint = static_cast<unsigned char>(s->feedbackEndpoint);
    urb->status = 0;
    urb->flags = USBDEVFS_URB_ISO_ASAP;
    urb->buffer = slot->buffer.data();
    urb->buffer_length = s->packetsPerUrb * s->feedbackMaxPacket;
    urb->actual_length = 0;
    urb->number_of_packets = s->packetsPerUrb;
    urb->error_count = 0;
    urb->signr = 0;
    urb->usercontext = slot;
    slot->realFrames = 0;
    if (ioctl(s->fd, USBDEVFS_SUBMITURB, urb) < 0) {
        s->errorCount++;
        s->setError(std::string("SUBMITURB(feedback) failed: ") + strerror(errno));
        if (errno == ENODEV || errno == ESHUTDOWN) s->fatalError = true;
        slot->inFlight = false;
        return false;
    }
    slot->inFlight = true;
    return true;
}

void parseFeedback(Session *s, UrbSlot *slot) {
    // HS: 4-byte 16.16 fixed point frames/microframe.
    // FS: 3-byte 10.14 fixed point frames/frame.
    for (int p = 0; p < s->packetsPerUrb; p++) {
        const auto &desc = slot->urb->iso_frame_desc[p];
        if (desc.status != 0 || desc.actual_length == 0) continue;
        const uint8_t *data = slot->buffer.data() + p * s->feedbackMaxPacket;
        double framesPerPacket = 0.0;
        if (s->highSpeed && desc.actual_length >= 4) {
            uint32_t raw = static_cast<uint32_t>(data[0]) |
                           (static_cast<uint32_t>(data[1]) << 8) |
                           (static_cast<uint32_t>(data[2]) << 16) |
                           (static_cast<uint32_t>(data[3]) << 24);
            framesPerPacket = raw / 65536.0;
        } else if (!s->highSpeed && desc.actual_length >= 3) {
            uint32_t raw = static_cast<uint32_t>(data[0]) |
                           (static_cast<uint32_t>(data[1]) << 8) |
                           (static_cast<uint32_t>(data[2]) << 16);
            framesPerPacket = raw / 16384.0;
        }
        if (framesPerPacket <= 0.0) continue;
        // Sanity clamp: reject wild values from quirky firmware.
        double nominal = s->nominalFramesPerPacket;
        if (framesPerPacket < nominal * 0.5 || framesPerPacket > nominal * 2.0) continue;
        double current = s->feedbackFramesPerPacket.load();
        double smoothed = (current <= 0.0)
                              ? framesPerPacket
                              : current + (framesPerPacket - current) * 0.05;
        s->feedbackFramesPerPacket.store(smoothed);
    }
}

void reapLoop(Session *s) {
    while (s->running.load()) {
        struct pollfd pfd;
        pfd.fd = s->fd;
        pfd.events = POLLOUT | POLLIN;
        pfd.revents = 0;
        int pollResult = poll(&pfd, 1, 100);
        if (pollResult < 0) {
            if (errno == EINTR) continue;
            s->errorCount++;
            s->setError(std::string("poll failed: ") + strerror(errno));
            break;
        }
        // Drain every completed URB.
        while (true) {
            usbdevfs_urb *urb = nullptr;
            int result = ioctl(s->fd, USBDEVFS_REAPURBNDELAY, &urb);
            if (result < 0) {
                if (errno == EAGAIN) break;
                if (errno == ENODEV || errno == ESHUTDOWN) {
                    s->fatalError = true;
                    s->setError("USB device disconnected");
                } else {
                    s->errorCount++;
                    s->setError(std::string("REAPURBNDELAY failed: ") + strerror(errno));
                }
                break;
            }
            if (urb == nullptr) break;
            auto *slot = static_cast<UrbSlot *>(urb->usercontext);
            if (slot == nullptr) continue;
            slot->inFlight = false;
            if (!s->running.load()) continue;
            if (slot->isFeedback) {
                if (urb->status == 0) parseFeedback(s, slot);
                if (!s->fatalError.load()) submitFeedbackUrb(s, slot);
            } else {
                if (urb->status != 0 && urb->status != -EXDEV) {
                    s->errorCount++;
                }
                s->submittedFrames += slot->realFrames;
                s->inFlightFrames -= slot->realFrames;
                if (s->inFlightFrames.load() < 0) s->inFlightFrames = 0;
                if (!s->fatalError.load()) fillAndSubmitOutUrb(s, slot);
            }
        }
        if (s->fatalError.load()) break;
    }
}

UrbSlot makeSlot(int packets, int packetBytes, bool isFeedback) {
    UrbSlot slot;
    slot.isFeedback = isFeedback;
    slot.buffer.assign(static_cast<size_t>(packets) * packetBytes, 0);
    size_t urbBytes = sizeof(usbdevfs_urb) +
                      sizeof(usbdevfs_iso_packet_desc) * static_cast<size_t>(packets);
    slot.urb = static_cast<usbdevfs_urb *>(calloc(1, urbBytes));
    return slot;
}

void freeSlots(std::vector<UrbSlot> &slots) {
    for (auto &slot : slots) {
        free(slot.urb);
        slot.urb = nullptr;
    }
    slots.clear();
}

}  // namespace

extern "C" {

JNIEXPORT jlong JNICALL
Java_com_xhd2005_puretone_player_usb_UsbAudioNative_nativeOpen(
    JNIEnv *env, jobject /*thiz*/, jint fd, jint outEndpoint, jint feedbackEndpoint,
    jint maxPacket, jint feedbackMaxPacket, jboolean highSpeed, jint sampleRate,
    jint frameBytes) {
    if (fd < 0 || maxPacket <= 0 || frameBytes <= 0 || sampleRate <= 0) return 0;
    auto *s = new Session();
    s->fd = dup(fd);
    if (s->fd < 0) {
        delete s;
        return 0;
    }
    s->outEndpoint = outEndpoint;
    s->feedbackEndpoint = feedbackEndpoint;
    s->maxPacket = maxPacket;
    s->feedbackMaxPacket = feedbackMaxPacket > 0 ? feedbackMaxPacket : 4;
    s->highSpeed = highSpeed == JNI_TRUE;
    s->sampleRate = sampleRate;
    s->frameBytes = frameBytes;
    s->packetsPerUrb = s->highSpeed ? 8 : 4;
    double packetsPerSecond = s->highSpeed ? 8000.0 : 1000.0;
    s->nominalFramesPerPacket = sampleRate / packetsPerSecond;
    s->ring.assign(kRingCapacityBytes, 0);

    for (int i = 0; i < kOutUrbCount; i++) {
        s->outSlots.push_back(makeSlot(s->packetsPerUrb, s->maxPacket, false));
    }
    if (s->feedbackEndpoint >= 0) {
        for (int i = 0; i < kFeedbackUrbCount; i++) {
            s->feedbackSlots.push_back(
                makeSlot(s->packetsPerUrb, s->feedbackMaxPacket, true));
        }
    }

    s->running = true;
    s->paused = true;  // silence priming until Kotlin unpauses
    int submitted = 0;
    for (auto &slot : s->feedbackSlots) {
        if (submitFeedbackUrb(s, &slot)) submitted++;
    }
    for (auto &slot : s->outSlots) {
        if (fillAndSubmitOutUrb(s, &slot)) submitted++;
    }
    if (submitted == 0) {
        LOGE("nativeOpen: no URB could be submitted");
        s->running = false;
        freeSlots(s->outSlots);
        freeSlots(s->feedbackSlots);
        close(s->fd);
        delete s;
        return 0;
    }
    s->reapThread = std::thread(reapLoop, s);
    LOGI("nativeOpen ok: rate=%d frameBytes=%d maxPacket=%d hs=%d feedback=%d",
         sampleRate, frameBytes, maxPacket, s->highSpeed ? 1 : 0, feedbackEndpoint);
    return reinterpret_cast<jlong>(s);
}

JNIEXPORT jint JNICALL
Java_com_xhd2005_puretone_player_usb_UsbAudioNative_nativeWrite(
    JNIEnv *env, jobject /*thiz*/, jlong handle, jbyteArray data, jint offset, jint length) {
    auto *s = reinterpret_cast<Session *>(handle);
    if (s == nullptr || data == nullptr || length <= 0) return 0;
    jbyte *bytes = env->GetByteArrayElements(data, nullptr);
    if (bytes == nullptr) return 0;
    jint accepted = 0;
    {
        std::lock_guard<std::mutex> lock(s->ringMutex);
        size_t freeBytes = s->ring.size() - s->ringCount;
        size_t toWrite = std::min(static_cast<size_t>(length), freeBytes);
        // Keep frame alignment.
        toWrite = (toWrite / static_cast<size_t>(s->frameBytes)) *
                  static_cast<size_t>(s->frameBytes);
        size_t first = std::min(toWrite, s->ring.size() - s->ringTail);
        memcpy(s->ring.data() + s->ringTail, bytes + offset, first);
        if (toWrite > first) {
            memcpy(s->ring.data(), bytes + offset + first, toWrite - first);
        }
        s->ringTail = (s->ringTail + toWrite) % s->ring.size();
        s->ringCount += toWrite;
        accepted = static_cast<jint>(toWrite);
    }
    env->ReleaseByteArrayElements(data, bytes, JNI_ABORT);
    return accepted;
}

JNIEXPORT void JNICALL
Java_com_xhd2005_puretone_player_usb_UsbAudioNative_nativeSetPaused(
    JNIEnv * /*env*/, jobject /*thiz*/, jlong handle, jboolean paused) {
    auto *s = reinterpret_cast<Session *>(handle);
    if (s != nullptr) s->paused = (paused == JNI_TRUE);
}

JNIEXPORT void JNICALL
Java_com_xhd2005_puretone_player_usb_UsbAudioNative_nativeFlush(
    JNIEnv * /*env*/, jobject /*thiz*/, jlong handle) {
    auto *s = reinterpret_cast<Session *>(handle);
    if (s == nullptr) return;
    std::lock_guard<std::mutex> lock(s->ringMutex);
    s->ringHead = 0;
    s->ringTail = 0;
    s->ringCount = 0;
}

JNIEXPORT jlongArray JNICALL
Java_com_xhd2005_puretone_player_usb_UsbAudioNative_nativeStats(
    JNIEnv *env, jobject /*thiz*/, jlong handle) {
    auto *s = reinterpret_cast<Session *>(handle);
    jlong values[6] = {0, 0, 0, 0, 0, 0};
    if (s != nullptr) {
        values[0] = s->submittedFrames.load();
        values[1] = static_cast<jlong>(s->ringUsed() / std::max(1, s->frameBytes)) +
                    s->inFlightFrames.load();
        values[2] = s->underrunFrames.load();
        values[3] = s->errorCount.load();
        double feedback = s->feedbackFramesPerPacket.load();
        values[4] = feedback > 0.0 ? static_cast<jlong>(feedback * 1000.0) : 0;
        values[5] = s->fatalError.load() ? 1 : 0;
    }
    jlongArray result = env->NewLongArray(6);
    env->SetLongArrayRegion(result, 0, 6, values);
    return result;
}

JNIEXPORT jstring JNICALL
Java_com_xhd2005_puretone_player_usb_UsbAudioNative_nativeLastError(
    JNIEnv *env, jobject /*thiz*/, jlong handle) {
    auto *s = reinterpret_cast<Session *>(handle);
    if (s == nullptr) return env->NewStringUTF("");
    std::lock_guard<std::mutex> lock(s->errorMutex);
    return env->NewStringUTF(s->lastError.c_str());
}

JNIEXPORT void JNICALL
Java_com_xhd2005_puretone_player_usb_UsbAudioNative_nativeClose(
    JNIEnv * /*env*/, jobject /*thiz*/, jlong handle) {
    auto *s = reinterpret_cast<Session *>(handle);
    if (s == nullptr) return;
    s->running = false;
    // Discard every in-flight URB so the reap thread can drain and exit.
    for (auto &slot : s->outSlots) {
        if (slot.inFlight) ioctl(s->fd, USBDEVFS_DISCARDURB, slot.urb);
    }
    for (auto &slot : s->feedbackSlots) {
        if (slot.inFlight) ioctl(s->fd, USBDEVFS_DISCARDURB, slot.urb);
    }
    if (s->reapThread.joinable()) s->reapThread.join();
    // Final drain (discarded URBs may complete after the thread exits).
    for (int i = 0; i < 64; i++) {
        usbdevfs_urb *urb = nullptr;
        if (ioctl(s->fd, USBDEVFS_REAPURBNDELAY, &urb) < 0) break;
    }
    freeSlots(s->outSlots);
    freeSlots(s->feedbackSlots);
    close(s->fd);
    delete s;
}

}  // extern "C"
