#include <napi.h>
#include <arpa/inet.h>
#include <dispatch/dispatch.h>
#include <netinet/ip.h>
#include <netinet/ip_icmp.h>
#include <poll.h>
#include <unistd.h>

#include <array>
#include <chrono>
#include <cerrno>
#include <cstring>

namespace {
using Clock = std::chrono::steady_clock;
using Echo = std::array<uint16_t, 32>;

Echo Request() {
    Echo request{};
    request[0] = htons(ICMP_ECHO << 8);
    // Random identifier, sequence and padding distinguish our reply from other pings.
    arc4random_buf(request.data() + 2, sizeof(request) - 4);
    uint32_t sum = 0;
    for (auto word : request) sum += word;
    while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
    request[1] = uint16_t(~sum);
    return request;
}

struct Result {
    double milliseconds;
    int error;
};

Result WaitForReply(int fd, in_addr_t address, const Echo &request, Clock::time_point start) {
    const auto deadline = start + std::chrono::seconds(1);
    pollfd socket{fd, POLLIN, 0};
    for (;;) {
        const auto remaining = std::chrono::ceil<std::chrono::milliseconds>(deadline - Clock::now()).count();
        if (remaining <= 0) return {-1, 0};
        int ready = poll(&socket, 1, int(remaining));
        if (ready == 0) return {-1, 0};
        if (ready < 0) {
            if (errno == EINTR) continue;
            return {-1, errno};
        }
        sockaddr_in sender{};
        socklen_t size = sizeof(sender);
        uint8_t packet[128];
        auto length = recvfrom(fd, packet, sizeof(packet), MSG_DONTWAIT, reinterpret_cast<sockaddr *>(&sender), &size);
        const auto received = Clock::now();
        if (length < 0) {
            if (errno == EINTR || errno == EAGAIN) continue;
            return {-1, errno};
        }
        if (received > deadline) return {-1, 0};
        // Darwin includes the IPv4 header, which may contain options.
        if (sender.sin_addr.s_addr != address || length < 20 || (packet[0] >> 4) != 4) continue;
        const int offset = (packet[0] & 15) * 4;
        if (offset < 20 || length != offset + int(sizeof(request))) continue;
        const auto reply = packet + offset;
        if (reply[0] != ICMP_ECHOREPLY || reply[1] != 0 ||
            std::memcmp(reply + 4, request.data() + 2, sizeof(request) - 4) != 0) continue;
        return {std::chrono::duration<double, std::milli>(received - start).count(), 0};
    }
}
}

Napi::Value Ping(const Napi::CallbackInfo &info) {
    auto env = info.Env();
    const auto provider = info[0].As<Napi::String>().Utf8Value();
    sockaddr_in target{};
    target.sin_len = sizeof(target);
    target.sin_family = AF_INET;
    if (provider == "cloudflare") target.sin_addr.s_addr = inet_addr("1.1.1.1");
    else if (provider == "google") target.sin_addr.s_addr = inet_addr("8.8.8.8");
    else throw Napi::Error::New(env, "Unknown Internet Quality target");

    auto done = Napi::ThreadSafeFunction::New(env, info[1].As<Napi::Function>(), "Internet Quality", 0, 1);
    const Echo request = Request();
    const int fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_ICMP);
    const auto start = Clock::now();
    if (fd < 0 || sendto(fd, request.data(), sizeof(request), MSG_DONTWAIT,
                         reinterpret_cast<sockaddr *>(&target), sizeof(target)) < 0) {
        const int error = errno;
        if (fd >= 0) close(fd);
        done.Release();
        throw Napi::Error::New(env, strerror(error));
    }

    // Send at the scheduler's deadline, but never occupy a filesystem worker waiting for a reply.
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        const auto result = WaitForReply(fd, target.sin_addr.s_addr, request, start);
        close(fd);
        auto status = done.NonBlockingCall([result](Napi::Env env, Napi::Function callback) {
            if (result.error) callback.Call({Napi::Error::New(env, strerror(result.error)).Value()});
            else if (result.milliseconds < 0) callback.Call({env.Null(), env.Null()});
            else callback.Call({env.Null(), Napi::Number::New(env, result.milliseconds)});
        });
        if (status != napi_closing) done.Release();
    });
    return env.Undefined();
}
