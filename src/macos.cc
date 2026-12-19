#include <napi.h>
#include <CoreFoundation/CFData.h>
#include <CoreFoundation/CFNumber.h>
#include <CoreText/CoreText.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/storage/IOBlockStorageDriver.h>
#include <libproc.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <net/if.h>
#include <net/if_mib.h>
#include <sys/mount.h>
#include <sys/sysctl.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <cmath>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

Napi::Value CreateAneEnergyReader(const Napi::CallbackInfo &info);
Napi::Value ThermalState(const Napi::CallbackInfo &info);
Napi::Value Ping(const Napi::CallbackInfo &info);

static Napi::Value MemoryUsed(const Napi::CallbackInfo &info) {
    vm_statistics64_data_t vm{};
    mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
    auto host = mach_host_self();
    auto status = host_statistics64(host, HOST_VM_INFO64, reinterpret_cast<host_info64_t>(&vm), &count);
    mach_port_deallocate(mach_task_self(), host);
    if (status != KERN_SUCCESS) {
        throw Napi::Error::New(info.Env(), mach_error_string(status));
    }

    // Anonymous non-purgeable pages, wired pages and the physical compressor footprint.
    double app = std::max(0.0, double(vm.internal_page_count) - vm.purgeable_count);
    return Napi::Number::New(info.Env(), (app + vm.wire_count + vm.compressor_page_count) * vm_kernel_page_size);
}

namespace smc {
    // AppleSMC user-client layout. Only the key-info and read-bytes operations are used.
    struct FanMessage {
        uint32_t key;
        uint8_t reserved[24];
        uint32_t size;
        uint32_t type;
        uint8_t attributes[4];
        uint8_t result;
        uint8_t status;
        uint8_t command;
        uint8_t unused[5];
        uint8_t bytes[32];
    };
    static_assert(sizeof(FanMessage) == 80 && offsetof(FanMessage, bytes) == 48);

    static constexpr uint32_t FourCC(const char *code) {
        return uint32_t(code[0]) << 24 | uint32_t(code[1]) << 16 | uint32_t(code[2]) << 8 | uint32_t(code[3]);
    }

    struct Session {
        io_connect_t connection = IO_OBJECT_NULL;
        FanMessage countInfo{};
        std::array<FanMessage, 10> fanInfo{};

        void Close() {
            if (connection) IOServiceClose(connection);
            connection = IO_OBJECT_NULL;
            countInfo = {};
            fanInfo = {};
        }

        ~Session() { Close(); }
    };

    static bool ReadFanValue(io_connect_t connection, const char *key, FanMessage &metadata, FanMessage &value) {
        FanMessage request{};
        request.key = FourCC(key);
        auto read = [&](uint8_t command, FanMessage &reply) {
            request.command = command;
            size_t length = sizeof(reply);
            return IOConnectCallStructMethod(connection, 2, &request, sizeof(request), &reply, &length) == KERN_SUCCESS &&
                   length == sizeof(reply) && reply.result == 0;
        };
        if (!metadata.size) {
            FanMessage info{};
            if (!read(9, info) || !info.size || info.size > sizeof(value.bytes)) return false;
            metadata = info;
        }
        request.size = metadata.size;
        if (!read(5, value)) {
            metadata = {};
            return false;
        }
        value.type = metadata.type;
        value.size = metadata.size;
        return true;
    }

    static double FanRpm(Session &session, unsigned index) {
        char key[] = "F0Ac";
        key[1] = char('0' + index);
        FanMessage value{};
        if (!ReadFanValue(session.connection, key, session.fanInfo[index], value)) return -1;
        if (value.type == FourCC("flt ") && value.size == sizeof(float)) {
            float speed;
            std::memcpy(&speed, value.bytes, sizeof(speed));
            if (std::isfinite(speed) && speed >= 0) return speed;
        } else if (value.type == FourCC("fpe2") && value.size == 2) {
            return (value.bytes[0] * 256 + value.bytes[1]) / 4.0;
        }
        session.fanInfo[index] = {};
        return -1;
    }

    static Napi::Array FanSpeeds(Napi::Env env, Session &session) {
        auto fans = Napi::Array::New(env);
        if (!session.connection) {
            auto service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("AppleSMC"));
            if (!service) return fans;
            io_connect_t connection;
            auto status = IOServiceOpen(service, mach_task_self(), 0, &connection);
            IOObjectRelease(service);
            if (status == kIOReturnNotPrivileged || status == kIOReturnNotPermitted || status == kIOReturnUnsupported) return fans;
            if (status != KERN_SUCCESS) throw Napi::Error::New(env, mach_error_string(status));
            session.connection = connection;
        }

        FanMessage count{};
        if (!ReadFanValue(session.connection, "FNum", session.countInfo, count) ||
            count.size != 1 || count.bytes[0] > session.fanInfo.size()) {
            session.Close();
            return fans;
        }
        for (unsigned i = 0; i < count.bytes[0]; ++i) {
            auto rpm = FanRpm(session, i);
            if (rpm < 0) fans.Set(i, env.Null());
            else fans.Set(i, rpm);
        }
        return fans;
    }

    static Napi::Value CreateFanReader(const Napi::CallbackInfo &info) {
        auto session = std::make_shared<Session>();
        auto reader = Napi::Object::New(info.Env());
        reader.Set("read", Napi::Function::New(info.Env(), [session](const Napi::CallbackInfo &call) {
            return FanSpeeds(call.Env(), *session);
        }));
        reader.Set("dispose", Napi::Function::New(info.Env(), [session](const Napi::CallbackInfo &) {
            session->Close();
        }));
        return reader;
    }
}

static Napi::Value SwapUsed(const Napi::CallbackInfo &info) {
    xsw_usage swap{};
    size_t size = sizeof(swap);
    if (sysctlbyname("vm.swapusage", &swap, &size, nullptr, 0) != 0) {
        if (errno == ENOENT) return info.Env().Null();
        throw Napi::Error::New(info.Env(), strerror(errno));
    }
    if (size != sizeof(swap)) throw Napi::Error::New(info.Env(), "Invalid swap usage counter");
    return Napi::Number::New(info.Env(), double(swap.xsu_used));
}

static Napi::Value MemoryPressure(const Napi::CallbackInfo &info) {
    int level;
    size_t size = sizeof(level);
    if (sysctlbyname("kern.memorystatus_vm_pressure_level", &level, &size, nullptr, 0) != 0) {
        if (errno == ENOENT) return info.Env().Null();
        throw Napi::Error::New(info.Env(), strerror(errno));
    }
    if (size != sizeof(level)) throw Napi::Error::New(info.Env(), "Invalid memory pressure counter");
    return Napi::Number::New(info.Env(), level);
}

static void SetCounters(Napi::Object devices, const std::string &id, uint64_t input, uint64_t output) {
    auto counters = Napi::Object::New(devices.Env());
    counters.Set("input", double(input));
    counters.Set("output", double(output));
    devices.Set(id, counters);
}

static bool ReadCounter(CFDictionaryRef stats, CFStringRef key, int64_t &value) {
    auto number = static_cast<CFNumberRef>(CFDictionaryGetValue(stats, key));
    return number && CFGetTypeID(number) == CFNumberGetTypeID() &&
           CFNumberGetValue(number, kCFNumberSInt64Type, &value) && value >= 0;
}

static Napi::Value CpuCoreTypes(const Napi::CallbackInfo &info) {
    auto types = Napi::Array::New(info.Env());
    auto cpus = IORegistryEntryCopyFromPath(kIOMainPortDefault, CFSTR("IODeviceTree:/cpus"));
    if (!cpus) return types;
    io_iterator_t iterator;
    auto status = IORegistryEntryGetChildIterator(cpus, kIODeviceTreePlane, &iterator);
    IOObjectRelease(cpus);
    if (status != KERN_SUCCESS) throw Napi::Error::New(info.Env(), mach_error_string(status));

    // Match os.cpus() by logical ID, not device-tree order or cluster size.
    while (auto cpu = IOIteratorNext(iterator)) {
        CFMutableDictionaryRef properties = nullptr;
        status = IORegistryEntryCreateCFProperties(cpu, &properties, kCFAllocatorDefault, 0);
        IOObjectRelease(cpu);
        if (status != KERN_SUCCESS) continue;
        auto cluster = static_cast<CFDataRef>(CFDictionaryGetValue(properties, CFSTR("cluster-type")));
        int64_t id;
        if (cluster && CFGetTypeID(cluster) == CFDataGetTypeID() && CFDataGetLength(cluster) &&
            ReadCounter(properties, CFSTR("logical-cpu-id"), id) && id < UINT32_MAX) {
            auto type = CFDataGetBytePtr(cluster)[0];
            if (type == 'P') types.Set(uint32_t(id), "performance");
            if (type == 'E') types.Set(uint32_t(id), "efficiency");
        }
        CFRelease(properties);
    }
    IOObjectRelease(iterator);
    return types;
}

struct ProcessTime {
    std::string id;
    std::string name;
    double seconds;
};

static std::vector<ProcessTime> ScanProcesses() {
    mach_timebase_info_data_t timebase;
    auto status = mach_timebase_info(&timebase);
    if (status != KERN_SUCCESS) throw std::runtime_error(mach_error_string(status));
    const double secondsPerTick = double(timebase.numer) / timebase.denom / 1e9;
    const auto uid = geteuid();
    int bytes = proc_listpids(PROC_UID_ONLY, uid, nullptr, 0);
    if (bytes <= 0) throw std::runtime_error("Could not count user processes");
    std::vector<pid_t> pids(bytes / sizeof(pid_t) + 32);
    bytes = proc_listpids(PROC_UID_ONLY, uid, pids.data(), int(pids.size() * sizeof(pid_t)));
    if (bytes <= 0) throw std::runtime_error("Could not list user processes");
    pids.resize(bytes / sizeof(pid_t));

    std::vector<ProcessTime> processes;
    processes.reserve(pids.size());
    for (auto pid : pids) {
        proc_taskallinfo task{};
        // Processes can exit or become inaccessible between enumeration and sampling.
        if (pid <= 0 || proc_pidinfo(pid, PROC_PIDTASKALLINFO, 0, &task, sizeof(task)) != sizeof(task) ||
            task.pbsd.pbi_uid != uid) continue;
        const auto &bsd = task.pbsd;
        std::string_view name(bsd.pbi_name, strnlen(bsd.pbi_name, sizeof(bsd.pbi_name)));
        char path[PROC_PIDPATHINFO_MAXSIZE];
        int length = proc_pidpath(pid, path, sizeof(path));
        if (length > 0) {
            // Group nested helper executables under the outer app without returning paths or arguments.
            std::string_view executable(path, length);
            auto bundle = executable.find(".app/Contents/");
            auto prefix = executable.substr(0, bundle);
            name = prefix.substr(prefix.rfind('/') + 1);
        }
        if (name.empty()) continue;
        const auto start = bsd.pbi_start_tvsec * 1000000 + bsd.pbi_start_tvusec;
        processes.push_back({std::to_string(pid) + ":" + std::to_string(start), std::string(name),
                             (task.ptinfo.pti_total_user + task.ptinfo.pti_total_system) * secondsPerTick});
    }
    if (processes.empty()) throw std::runtime_error("No readable user CPU counters");
    return processes;
}

class ProcessScan final : public Napi::AsyncWorker {
    std::vector<ProcessTime> times;
    Napi::Promise::Deferred result;

    void Execute() override { times = ScanProcesses(); }

    void OnOK() override {
        auto processes = Napi::Object::New(Env());
        for (const auto &process : times) {
            auto item = Napi::Object::New(Env());
            item.Set("name", process.name);
            item.Set("seconds", process.seconds);
            processes.Set(process.id, item);
        }
        result.Resolve(processes);
    }

    void OnError(const Napi::Error &error) override { result.Reject(error.Value()); }

public:
    explicit ProcessScan(Napi::Env env)
        : AsyncWorker(env, "ProcessScan"), result(Napi::Promise::Deferred::New(env)) {}

    Napi::Promise Promise() const { return result.Promise(); }
};

static Napi::Value ProcessTimes(const Napi::CallbackInfo &info) {
    auto scan = std::make_unique<ProcessScan>(info.Env());
    auto promise = scan->Promise();
    scan->Queue();
    scan.release(); // AsyncWorker deletes itself on completion.
    return promise;
}

static Napi::Value GpuPercent(const Napi::CallbackInfo &info) {
    io_iterator_t iterator;
    auto status = IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &iterator);
    if (status != KERN_SUCCESS) throw Napi::Error::New(info.Env(), mach_error_string(status));
    int64_t busiest = -1;
    while (auto gpu = IOIteratorNext(iterator)) {
        auto stats = static_cast<CFDictionaryRef>(IORegistryEntryCreateCFProperty(
            gpu, CFSTR("PerformanceStatistics"), kCFAllocatorDefault, 0));
        IOObjectRelease(gpu);
        if (!stats) continue;
        int64_t percent;
        if (CFGetTypeID(stats) == CFDictionaryGetTypeID() &&
            ReadCounter(stats, CFSTR("Device Utilization %"), percent) && percent <= 100) {
            busiest = std::max(busiest, percent);
        }
        CFRelease(stats);
    }
    IOObjectRelease(iterator);
    if (busiest < 0) return info.Env().Null();
    return Napi::Number::New(info.Env(), busiest);
}

static Napi::Value Disk(const Napi::CallbackInfo &info) {
    auto devices = Napi::Object::New(info.Env());
    io_iterator_t iterator;
    auto status = IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching(kIOBlockStorageDriverClass), &iterator);
    if (status != KERN_SUCCESS) {
        throw Napi::Error::New(info.Env(), mach_error_string(status));
    }
    while (auto driver = IOIteratorNext(iterator)) {
        uint64_t id;
        auto result = IORegistryEntryGetRegistryEntryID(driver, &id);
        auto stats = static_cast<CFDictionaryRef>(IORegistryEntryCreateCFProperty(
            driver, CFSTR(kIOBlockStorageDriverStatisticsKey), kCFAllocatorDefault, 0));
        IOObjectRelease(driver);
        if (!stats) continue;
        int64_t read, written;
        if (result == KERN_SUCCESS && CFGetTypeID(stats) == CFDictionaryGetTypeID() &&
            ReadCounter(stats, CFSTR(kIOBlockStorageDriverStatisticsBytesReadKey), read) &&
            ReadCounter(stats, CFSTR(kIOBlockStorageDriverStatisticsBytesWrittenKey), written)) {
            SetCounters(devices, std::to_string(id), read, written);
        }
        CFRelease(stats);
    }
    IOObjectRelease(iterator);
    if (devices.GetPropertyNames().Length() == 0) {
        throw Napi::Error::New(info.Env(), "No disk I/O counters available");
    }
    return devices;
}

static Napi::Value Network(const Napi::CallbackInfo &info) {
    auto devices = Napi::Object::New(info.Env());
    std::unique_ptr<struct if_nameindex, decltype(&if_freenameindex)> links(if_nameindex(), if_freenameindex);
    if (!links) throw Napi::Error::New(info.Env(), strerror(errno));

    for (auto link = links.get(); link->if_index; ++link) {
        // Count Ethernet and Wi-Fi, not a second copy on VPN tunnels and bridges.
        if (strncmp(link->if_name, "en", 2) != 0) continue;
        int mib[] = {CTL_NET, PF_LINK, NETLINK_GENERIC, IFMIB_IFDATA, int(link->if_index), IFDATA_GENERAL};
        ifmibdata data{};
        size_t length = sizeof(data);
        if (sysctl(mib, 6, &data, &length, nullptr, 0) != 0) {
            if (errno == ENOENT) continue; // Detached during enumeration.
            throw Napi::Error::New(info.Env(), strerror(errno));
        }
        SetCounters(devices, std::to_string(link->if_index), data.ifmd_data.ifi_ibytes, data.ifmd_data.ifi_obytes);
    }
    return devices;
}

static Napi::Value FontFamilies(const Napi::CallbackInfo &info) {
    auto families = CTFontManagerCopyAvailableFontFamilyNames();
    std::unique_ptr<const void, decltype(&CFRelease)> owner(families, CFRelease);
    if (!families || !CFArrayGetCount(families)) throw Napi::Error::New(info.Env(), "No fonts available");
    auto names = Napi::Array::New(info.Env());
    for (CFIndex i = 0; i < CFArrayGetCount(families); ++i) {
        auto family = static_cast<CFStringRef>(CFArrayGetValueAtIndex(families, i));
        auto size = CFStringGetMaximumSizeForEncoding(CFStringGetLength(family), kCFStringEncodingUTF8) + 1;
        std::vector<char> name(size);
        if (!CFStringGetCString(family, name.data(), size, kCFStringEncodingUTF8)) {
            throw Napi::Error::New(info.Env(), "Could not decode font family");
        }
        names.Set(names.Length(), Napi::String::New(info.Env(), name.data()));
    }
    return names;
}

// Measure the printable ASCII used by key labels, digits and units once per font selection.
static Napi::Value FontWidths(const Napi::CallbackInfo &info) {
    auto family = info[0].As<Napi::String>().Utf8Value();
    auto name = CFStringCreateWithCString(nullptr, family.c_str(), kCFStringEncodingUTF8);
    if (!name) throw Napi::Error::New(info.Env(), "Invalid font family");
    auto face = CTFontCreateWithName(name, 100, nullptr);
    CFRelease(name);
    if (!face) throw Napi::Error::New(info.Env(), "Could not load font");
    auto bold = CTFontCreateCopyWithSymbolicTraits(face, 0, nullptr, kCTFontBoldTrait, kCTFontBoldTrait);
    constexpr size_t count = '~' - ' ' + 1;
    std::array<UniChar, count> characters{};
    std::array<CGGlyph, count> glyphs{};
    std::array<CGSize, count> advances{};
    for (size_t i = 0; i < characters.size(); ++i) characters[i] = ' ' + i;
    auto font = bold ? bold : face;
    CTFontGetGlyphsForCharacters(font, characters.data(), glyphs.data(), characters.size());
    CTFontGetAdvancesForGlyphs(font, kCTFontOrientationHorizontal, glyphs.data(), advances.data(), glyphs.size());
    if (bold) CFRelease(bold);
    CFRelease(face);
    auto widths = Napi::Object::New(info.Env());
    for (size_t i = 0; i < characters.size(); ++i) {
        if (glyphs[i] && advances[i].width > 0) {
            widths.Set(std::string(1, char(characters[i])), advances[i].width / 100);
        }
    }
    return widths;
}

static Napi::Value Mounts(const Napi::CallbackInfo &info) {
    struct statfs *entries = nullptr;
    int count = getmntinfo_r_np(&entries, MNT_NOWAIT);
    if (count <= 0) throw Napi::Error::New(info.Env(), strerror(errno));
    std::unique_ptr<struct statfs, decltype(&free)> owner(entries, free);
    auto paths = Napi::Object::New(info.Env());
    for (int i = 0; i < count; ++i) {
        const auto &mount = entries[i];
        if (strcmp(mount.f_mntonname, "/") == 0 ||
            (!(mount.f_flags & MNT_DONTBROWSE) && strncmp(mount.f_mntonname, "/Volumes/", 9) == 0)) {
            paths.Set(mount.f_mntonname, std::to_string(mount.f_fsid.val[0]) + ":" + std::to_string(mount.f_fsid.val[1]));
        }
    }
    return paths;
}

static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    exports.Set("cpuCoreTypes", Napi::Function::New(env, CpuCoreTypes));
    exports.Set("processTimes", Napi::Function::New(env, ProcessTimes));
    exports.Set("gpuPercent", Napi::Function::New(env, GpuPercent));
    exports.Set("createAneEnergyReader", Napi::Function::New(env, CreateAneEnergyReader));
    exports.Set("memoryUsed", Napi::Function::New(env, MemoryUsed));
    exports.Set("createFanReader", Napi::Function::New(env, smc::CreateFanReader));
    exports.Set("swapUsed", Napi::Function::New(env, SwapUsed));
    exports.Set("memoryPressure", Napi::Function::New(env, MemoryPressure));
    exports.Set("thermalState", Napi::Function::New(env, ThermalState));
    exports.Set("disk", Napi::Function::New(env, Disk));
    exports.Set("network", Napi::Function::New(env, Network));
    exports.Set("fontFamilies", Napi::Function::New(env, FontFamilies));
    exports.Set("fontWidths", Napi::Function::New(env, FontWidths));
    exports.Set("mounts", Napi::Function::New(env, Mounts));
    exports.Set("ping", Napi::Function::New(env, Ping));
    return exports;
}

NODE_API_MODULE(macos, Init)
