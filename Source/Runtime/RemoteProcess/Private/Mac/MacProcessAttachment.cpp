#include "Runtime/Core/Public/HAL/PlatformDetection.h"

#if FORT_PLATFORM_MAC

#include "Runtime/RemoteProcess/Public/ProcessAttachment.h"

#include <algorithm>
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <libproc.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <mach-o/loader.h>
#include <mach-o/dyld_images.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;

struct FProcessAttachment::FPlatformState
{
    mach_port_t Task = MACH_PORT_NULL;
    pid_t Pid = 0;
    bool bLaunchedByServer = false;
    std::vector<thread_act_t> SuspendedThreads;
    struct FOwnedRegion
    {
        FRemoteAddress Address;
        size_t Size;
        vm_prot_t DesiredProtection;
    };
    std::vector<FOwnedRegion> OwnedRegions;
    std::vector<std::pair<FRemoteAddress, size_t>> PreparedRegions;
};

namespace
{
    constexpr uint64 DyldImageInfoNameOffset = 8;
    constexpr uint64 DyldImageInfoStride = 24;

    vm_prot_t ToMachProtection(ERemoteProtection Protection)
    {
        switch (Protection)
        {
        case ERemoteProtection::NoAccess:
            return VM_PROT_NONE;
        case ERemoteProtection::ReadOnly:
            return VM_PROT_READ;
        case ERemoteProtection::ReadWrite:
            return VM_PROT_READ | VM_PROT_WRITE;
        case ERemoteProtection::ExecuteRead:
            return VM_PROT_READ | VM_PROT_EXECUTE;
        default:
            return VM_PROT_READ | VM_PROT_WRITE | VM_PROT_EXECUTE;
        }
    }

    bool MatchesProcessImage(pid_t ProcessId, std::string_view ImageName)
    {
        char NameBuffer[PROC_PIDPATHINFO_MAXSIZE] = {};
        if (ProcessId <= 0 || ::proc_pidpath(ProcessId, NameBuffer, sizeof(NameBuffer)) <= 0)
            return false;

        const char* Basename = std::strrchr(NameBuffer, '/');
        return ImageName == (Basename == nullptr ? NameBuffer : Basename + 1);
    }

    std::wstring LastNameComponent(const std::wstring& Path)
    {
        const size_t Separator = Path.find_last_of(L'/');
        return Separator == std::wstring::npos ? Path : Path.substr(Separator + 1);
    }
}

FProcessAttachment::~FProcessAttachment()
{
    Detach();
}

bool FProcessAttachment::PreparePrivileges()
{
    return ::geteuid() == 0;
}

std::string FProcessAttachment::DescribePlatformRequirements()
{
    return "macOS x86_64. task_for_pid requires running the server with sudo, or a build signed with the debugger entitlement.";
}

bool FProcessAttachment::LaunchAndAttach(const std::wstring& ExecutablePath, const std::wstring& CommandLine, const std::wstring& WorkingDirectory)
{
    Detach();

    const std::string NarrowPath = FStringConv::ToNarrow(ExecutablePath);
    const std::string NarrowWorkingDirectory = FStringConv::ToNarrow(WorkingDirectory);

    std::vector<std::string> ArgumentStorage;
    ArgumentStorage.push_back(NarrowPath);

    for (const std::string& Token : FStringConv::SplitBy(FStringConv::ToNarrow(CommandLine), ' '))
    {
        const std::string Trimmed = FStringConv::TrimWhitespace(Token);
        if (!Trimmed.empty())
        {
            ArgumentStorage.push_back(Trimmed);
        }
    }

    std::vector<char*> Arguments;
    Arguments.reserve(ArgumentStorage.size() + 1);

    for (std::string& Argument : ArgumentStorage)
    {
        Arguments.push_back(Argument.data());
    }

    Arguments.push_back(nullptr);

    posix_spawn_file_actions_t FileActions;
    int SpawnResult = ::posix_spawn_file_actions_init(&FileActions);
    if (SpawnResult != 0) return false;
    if (!NarrowWorkingDirectory.empty())
        SpawnResult = ::posix_spawn_file_actions_addchdir_np(&FileActions, NarrowWorkingDirectory.c_str());
    pid_t SpawnedPid = 0;
    if (SpawnResult == 0)
        SpawnResult = ::posix_spawn(&SpawnedPid, NarrowPath.c_str(), &FileActions, nullptr, Arguments.data(), environ);
    ::posix_spawn_file_actions_destroy(&FileActions);

    if (SpawnResult != 0)
    {
        UE_LOG_ERROR("RemoteProcess", "posix_spawn failed: " + FStringConv::ToNarrow(FPlatformMisc::GetErrorText(static_cast<uint32>(SpawnResult))));
        return false;
    }

    mach_port_t SpawnedTask = MACH_PORT_NULL;
    const kern_return_t TaskResult = ::task_for_pid(::mach_task_self(), SpawnedPid, &SpawnedTask);

    if (TaskResult != KERN_SUCCESS)
    {
        UE_LOG_ERROR("RemoteProcess", "task_for_pid failed with code " + std::to_string(TaskResult));
        UE_LOG_ERROR("RemoteProcess", DescribePlatformRequirements());
        ::kill(SpawnedPid, SIGKILL);
        ::waitpid(SpawnedPid, nullptr, 0);
        return false;
    }

    Platform = new FPlatformState();
    Platform->Task = SpawnedTask;
    Platform->Pid = SpawnedPid;
    Platform->bLaunchedByServer = true;

    ProcessId = static_cast<uint32>(SpawnedPid);
    PrimaryModuleName = LastNameComponent(ExecutablePath);

    UE_LOG_DISPLAY("RemoteProcess", "Launched " + FStringConv::ToNarrow(PrimaryModuleName) + " with process id " + std::to_string(ProcessId));
    return true;
}

bool FProcessAttachment::AttachToRunning(const std::wstring& ProcessImageName, uint32 TimeoutMilliseconds, uint32 ExpectedProcessId)
{
    Detach();

    const uint64 Deadline = FPlatformMisc::GetTimeMilliseconds() + TimeoutMilliseconds;

    uint32 FoundProcessId = 0;
    while (FPlatformMisc::GetTimeMilliseconds() <= Deadline)
    {
        FoundProcessId = FindProcessIdByImageName(ProcessImageName, ExpectedProcessId);
        if (FoundProcessId != 0)
        {
            break;
        }

        FPlatformMisc::SleepMilliseconds(250);
    }

    if (FoundProcessId == 0)
    {
        UE_LOG_ERROR("RemoteProcess", "Timed out waiting for " + FStringConv::ToNarrow(ProcessImageName));
        return false;
    }

    mach_port_t FoundTask = MACH_PORT_NULL;
    kern_return_t TaskResult;
    if (FoundProcessId == static_cast<uint32>(::getpid())) {
        // In-process runtime tests already own this task port. Retain a send
        // right for Detach; external processes still require task_for_pid.
        FoundTask = ::mach_task_self();
        TaskResult = ::mach_port_mod_refs(::mach_task_self(), FoundTask, MACH_PORT_RIGHT_SEND, 1);
    } else {
        TaskResult = ::task_for_pid(::mach_task_self(), static_cast<pid_t>(FoundProcessId), &FoundTask);
    }

    if (TaskResult != KERN_SUCCESS)
    {
        UE_LOG_ERROR("RemoteProcess", "task_for_pid failed with code " + std::to_string(TaskResult));
        UE_LOG_ERROR("RemoteProcess", DescribePlatformRequirements());
        return false;
    }

    Platform = new FPlatformState();
    Platform->Task = FoundTask;
    Platform->Pid = static_cast<pid_t>(FoundProcessId);

    ProcessId = FoundProcessId;
    PrimaryModuleName = ProcessImageName;

    UE_LOG_DISPLAY("RemoteProcess", "Attached to " + FStringConv::ToNarrow(ProcessImageName) + " with process id " + std::to_string(ProcessId));
    return true;
}

void FProcessAttachment::Detach()
{
    ResumeSuspendedThreads();

    if (Platform != nullptr)
    {
        if (Platform->Task != MACH_PORT_NULL)
        {
            ::mach_port_deallocate(::mach_task_self(), Platform->Task);
        }

        delete Platform;
        Platform = nullptr;
    }

    ProcessId = 0;
    Modules.clear();
}

bool FProcessAttachment::IsAttached() const
{
    return Platform != nullptr && Platform->Task != MACH_PORT_NULL;
}

bool FProcessAttachment::IsAlive() const
{
    if (!IsAttached())
    {
        return false;
    }

    if (Platform->bLaunchedByServer && ::waitpid(Platform->Pid, nullptr, WNOHANG) == Platform->Pid) return false;
    return ::kill(Platform->Pid, 0) == 0;
}

bool FProcessAttachment::SuspendOtherThreads(FRemoteAddress GuardedRangeStart, size_t GuardedRangeSize, uint32 MaximumAttempts)
{
    if (!IsAttached())
    {
        return false;
    }

    ResumeSuspendedThreads();

    // Darling cannot suspend another task's threads: thread_suspend never returns
    // for Fortnite (darlingserver S2C call). Callers then patch without suspending.
    static const bool bRemoteSuspendUnavailable = [] {
        const char* Value = std::getenv("SATURN_NO_REMOTE_THREAD_SUSPEND");
        return Value != nullptr && std::strcmp(Value, "1") == 0;
    }();
    if (bRemoteSuspendUnavailable)
    {
        return false;
    }

    for (uint32 Attempt = 0; Attempt < MaximumAttempts; ++Attempt)
    {
        thread_act_array_t Threads = nullptr;
        mach_msg_type_number_t ThreadCount = 0;

        if (::task_threads(Platform->Task, &Threads, &ThreadCount) != KERN_SUCCESS)
        {
            return false;
        }

        for (mach_msg_type_number_t Index = 0; Index < ThreadCount; ++Index)
        {
            if (::thread_suspend(Threads[Index]) == KERN_SUCCESS)
            {
                Platform->SuspendedThreads.push_back(Threads[Index]);
            }
            else
            {
                ::mach_port_deallocate(::mach_task_self(), Threads[Index]);
            }
        }

        ::mach_vm_deallocate(::mach_task_self(), reinterpret_cast<mach_vm_address_t>(Threads), ThreadCount * sizeof(thread_act_t));

        if (Platform->SuspendedThreads.empty())
        {
            return false;
        }

        bool bThreadInsideRange = false;

        for (const thread_act_t Thread : Platform->SuspendedThreads)
        {
            x86_thread_state64_t ThreadState = {};
            mach_msg_type_number_t StateCount = x86_THREAD_STATE64_COUNT;

            if (::thread_get_state(Thread, x86_THREAD_STATE64, reinterpret_cast<thread_state_t>(&ThreadState), &StateCount) != KERN_SUCCESS)
            {
                continue;
            }

            const FRemoteAddress InstructionPointer = static_cast<FRemoteAddress>(ThreadState.__rip);
            if (InstructionPointer >= GuardedRangeStart && InstructionPointer < GuardedRangeStart + GuardedRangeSize)
            {
                bThreadInsideRange = true;
                break;
            }
        }

        if (!bThreadInsideRange)
        {
            return true;
        }

        ResumeSuspendedThreads();
        ::usleep(1000);
    }

    UE_LOG_WARNING("Process", "A game thread kept executing inside the range at " + FStringConv::ToHex(GuardedRangeStart));
    return false;
}

void FProcessAttachment::ResumeSuspendedThreads()
{
    if (Platform == nullptr)
    {
        return;
    }

    for (const thread_act_t Thread : Platform->SuspendedThreads)
    {
        ::thread_resume(Thread);
        ::mach_port_deallocate(::mach_task_self(), Thread);
    }

    Platform->SuspendedThreads.clear();
}

void FProcessAttachment::Terminate()
{
    if (IsAttached())
    {
        ::kill(Platform->Pid, SIGKILL);
    }
}

uint32 FProcessAttachment::GetProcessId() const
{
    return ProcessId;
}

namespace
{
    // Under Darling the game and the host are both Linux processes: Linux
    // process_vm_readv/writev reach the game without a darlingserver round trip
    // per access. The launcher names the game's Linux PID (SATURN_LINUX_TARGET_PID);
    // the game allows same-user access with PR_SET_PTRACER (Tools/Darling/HeadlessHost.c).
    struct FLinuxIoVec
    {
        void* Base;
        size_t Length;
    };

    long LinuxProcessVm(long Number, long Pid, void* Local, FRemoteAddress Remote, size_t Size)
    {
        FLinuxIoVec LocalVector{Local, Size};
        FLinuxIoVec RemoteVector{reinterpret_cast<void*>(Remote), Size};
        // process_vm_readv/writev(pid, local_iov, liovcnt, remote_iov, riovcnt, flags)
        long Result;
        register FLinuxIoVec* R10 __asm__("r10") = &RemoteVector;
        register long R8 __asm__("r8") = 1;
        register long R9 __asm__("r9") = 0;
        __asm__ volatile("syscall"
                         : "=a"(Result)
                         : "0"(Number), "D"(Pid), "S"(&LocalVector), "d"(1L), "r"(R10), "r"(R8), "r"(R9)
                         : "rcx", "r11", "memory");
        return Result;
    }

    // The game's PID inside the Darling container's PID namespace (its Darwin PID):
    // the host runs in that namespace, so the init-namespace Linux PID names no process.
    long LinuxTargetPid()
    {
        static const long Pid = [] {
            const char* Value = std::getenv("SATURN_LINUX_TARGET_PID");
            return Value ? std::strtol(Value, nullptr, 10) : 0L;
        }();
        return Pid;
    }

    // The first failures name the address and the negative errno; later ones stay quiet.
    void ReportLinuxAccessFailure(const char* Operation, FRemoteAddress Address, long Result)
    {
        static std::atomic<int> Reported{0};
        if (Reported.fetch_add(1) >= 8) return;
        UE_LOG_WARNING("RemoteProcess", std::string("Direct Linux ") + Operation + " at " + FStringConv::ToHex(Address) +
            " failed (" + std::to_string(Result) + "); using the Mach path");
    }
}

bool FProcessAttachment::ReadMemory(FRemoteAddress Address, void* Destination, size_t Size) const
{
    if (!IsAttached())
    {
        return false;
    }

    if (const long Pid = LinuxTargetPid())
    {
        constexpr long LinuxProcessVmReadv = 310;
        const long Read = LinuxProcessVm(LinuxProcessVmReadv, Pid, Destination, Address, Size);
        if (Read == static_cast<long>(Size)) return true;
        ReportLinuxAccessFailure("read", Address, Read);
    }

    mach_vm_size_t BytesRead = 0;
    const kern_return_t Result = ::mach_vm_read_overwrite(Platform->Task, static_cast<mach_vm_address_t>(Address), static_cast<mach_vm_size_t>(Size),
        reinterpret_cast<mach_vm_address_t>(Destination), &BytesRead);

    return Result == KERN_SUCCESS && BytesRead == Size;
}

bool FProcessAttachment::WriteMemory(FRemoteAddress Address, const void* Source, size_t Size) const
{
    if (!IsAttached())
    {
        return false;
    }

    // Writable pages (the game makes its code and the arena writable under Darling)
    // take the direct path; anything else falls back to the Mach path below.
    const long LinuxPid = LinuxTargetPid();
    if (LinuxPid)
    {
        constexpr long LinuxProcessVmWritev = 311;
        const long Written = LinuxProcessVm(LinuxProcessVmWritev, LinuxPid, const_cast<void*>(Source), Address, Size);
        if (Written == static_cast<long>(Size)) return true;
        ReportLinuxAccessFailure("write", Address, Written);
    }

    const auto* Bytes = static_cast<const uint8*>(Source);
    size_t Remaining = Size;
    FRemoteAddress Cursor = Address;
    while (Remaining > 0)
    {
        mach_vm_address_t RegionAddress = Cursor;
        mach_vm_size_t RegionSize = 0;
        vm_region_basic_info_data_64_t Information = {};
        mach_msg_type_number_t InfoCount = VM_REGION_BASIC_INFO_COUNT_64;
        mach_port_t ObjectName = MACH_PORT_NULL;
        const kern_return_t QueryResult = ::mach_vm_region(Platform->Task, &RegionAddress, &RegionSize,
            VM_REGION_BASIC_INFO_64, reinterpret_cast<vm_region_info_t>(&Information), &InfoCount, &ObjectName);
        if (ObjectName != MACH_PORT_NULL) ::mach_port_deallocate(::mach_task_self(), ObjectName);
        if (QueryResult != KERN_SUCCESS || RegionAddress > Cursor || Cursor - RegionAddress >= RegionSize) return false;
        const auto ChunkSize = std::min<size_t>(Remaining, RegionSize - (Cursor - RegionAddress));

        // Rosetta can report an executed anonymous code page as RX. Retain
        // each owned region's requested access; mailboxes/scratch stay RW.
        vm_prot_t RestoreProtection = Information.protection;
        for (const auto& Region : Platform->OwnedRegions)
        {
            if (Cursor >= Region.Address && Cursor - Region.Address < Region.Size &&
                ChunkSize <= Region.Size - (Cursor - Region.Address))
            {
                RestoreProtection = Region.DesiredProtection;
                break;
            }
        }
        // The game made prepared regions RWX itself; Darling can misreport them and
        // cannot change another task's protections, so never touch them.
        bool bPrepared = false;
        for (const auto& [Start, Length] : Platform->PreparedRegions)
        {
            if (Cursor >= Start && ChunkSize <= Length && Cursor - Start <= Length - ChunkSize) bPrepared = true;
        }
        const bool bChangeProtection = !bPrepared && (Information.protection & VM_PROT_WRITE) == 0;
        // Darling never completes a protection change in another task: fail instead of hanging.
        if (bChangeProtection && LinuxPid)
        {
            UE_LOG_WARNING("RemoteProcess", "Refusing a protection change at " + FStringConv::ToHex(Cursor) + " under Darling");
            return false;
        }
        if (bChangeProtection && ::mach_vm_protect(Platform->Task, Cursor, ChunkSize, FALSE,
            Information.protection | VM_PROT_WRITE | VM_PROT_COPY) != KERN_SUCCESS) return false;

        const kern_return_t Result = ::mach_vm_write(Platform->Task, Cursor,
            reinterpret_cast<vm_offset_t>(const_cast<uint8*>(Bytes)), static_cast<mach_msg_type_number_t>(ChunkSize));
        const bool bRestored = !bChangeProtection ||
            ::mach_vm_protect(Platform->Task, Cursor, ChunkSize, FALSE, RestoreProtection) == KERN_SUCCESS;
        if (Result != KERN_SUCCESS || !bRestored) return false;
        Cursor += ChunkSize;
        Bytes += ChunkSize;
        Remaining -= ChunkSize;
    }
    return true;
}

bool FProcessAttachment::ProtectMemory(FRemoteAddress Address, size_t Size, ERemoteProtection Protection) const
{
    if (!IsAttached())
    {
        return false;
    }

    for (const auto& [Start, Length] : Platform->PreparedRegions)
    {
        if (Address >= Start && Size <= Length && Address - Start <= Length - Size) return true;
    }
    if (LinuxTargetPid())
    {
        UE_LOG_WARNING("RemoteProcess", "Refusing a protection change at " + FStringConv::ToHex(Address) + " under Darling");
        return false;
    }

    const kern_return_t Result =
        ::mach_vm_protect(Platform->Task, static_cast<mach_vm_address_t>(Address), static_cast<mach_vm_size_t>(Size), FALSE, ToMachProtection(Protection));

    if (Result == KERN_SUCCESS)
    {
        decltype(Platform->OwnedRegions) Updated;
        for (const auto& Region : Platform->OwnedRegions)
        {
            const auto Start = std::max<FRemoteAddress>(Address, Region.Address);
            const auto End = std::min<FRemoteAddress>(Address + Size, Region.Address + Region.Size);
            if (Start >= End) { Updated.push_back(Region); continue; }
            if (Start > Region.Address)
                Updated.push_back({Region.Address, Start - Region.Address, Region.DesiredProtection});
            Updated.push_back({Start, End - Start, ToMachProtection(Protection)});
            if (End < Region.Address + Region.Size)
                Updated.push_back({End, Region.Address + Region.Size - End, Region.DesiredProtection});
        }
        Platform->OwnedRegions = std::move(Updated);
    }
    return Result == KERN_SUCCESS;
}

FRemoteAddress FProcessAttachment::AllocateMemory(FRemoteAddress PreferredAddress, size_t Size) const
{
    if (!IsAttached())
    {
        return InvalidRemoteAddress;
    }

    mach_vm_address_t Allocated = static_cast<mach_vm_address_t>(PreferredAddress);
    const int Flags = PreferredAddress != InvalidRemoteAddress ? VM_FLAGS_FIXED : VM_FLAGS_ANYWHERE;

    if (::mach_vm_allocate(Platform->Task, &Allocated, static_cast<mach_vm_size_t>(Size), Flags) != KERN_SUCCESS)
    {
        return InvalidRemoteAddress;
    }

    if (::mach_vm_protect(Platform->Task, Allocated, static_cast<mach_vm_size_t>(Size), FALSE, VM_PROT_READ | VM_PROT_WRITE | VM_PROT_EXECUTE) != KERN_SUCCESS)
    {
        ::mach_vm_deallocate(Platform->Task, Allocated, static_cast<mach_vm_size_t>(Size));
        return InvalidRemoteAddress;
    }

    Platform->OwnedRegions.push_back({ static_cast<FRemoteAddress>(Allocated), Size, VM_PROT_READ | VM_PROT_WRITE | VM_PROT_EXECUTE });
    return static_cast<FRemoteAddress>(Allocated);
}

bool FProcessAttachment::FreeMemory(FRemoteAddress Address, size_t Size) const
{
    if (!IsAttached())
    {
        return false;
    }

    if (::mach_vm_deallocate(Platform->Task, Address, Size) != KERN_SUCCESS) return false;
    std::erase_if(Platform->OwnedRegions, [Address, Size](const auto& Region) {
        return Region.Address >= Address && Region.Address + Region.Size <= Address + Size;
    });
    return true;
}

void FProcessAttachment::AdoptPreparedRegion(FRemoteAddress Address, size_t Size) const
{
    if (Platform != nullptr) Platform->PreparedRegions.emplace_back(Address, Size);
}

bool FProcessAttachment::QueryRegion(FRemoteAddress Address, FRemoteRegionInfo& OutInfo) const
{
    if (!IsAttached())
    {
        return false;
    }

    mach_vm_address_t RegionAddress = static_cast<mach_vm_address_t>(Address);
    mach_vm_size_t RegionSize = 0;
    vm_region_basic_info_data_64_t Information = {};
    mach_msg_type_number_t InfoCount = VM_REGION_BASIC_INFO_COUNT_64;
    mach_port_t ObjectName = MACH_PORT_NULL;

    const kern_return_t Result = ::mach_vm_region(Platform->Task, &RegionAddress, &RegionSize, VM_REGION_BASIC_INFO_64,
        reinterpret_cast<vm_region_info_t>(&Information), &InfoCount, &ObjectName);

    if (Result != KERN_SUCCESS)
    {
        OutInfo.BaseAddress = Address;
        OutInfo.RegionSize = 0;
        OutInfo.bFree = true;
        OutInfo.bCommitted = false;
        OutInfo.bExecutable = false;
        return true;
    }

    OutInfo.BaseAddress = RegionAddress > Address ? Address : static_cast<FRemoteAddress>(RegionAddress);
    if (ObjectName != MACH_PORT_NULL) ::mach_port_deallocate(::mach_task_self(), ObjectName);
    OutInfo.RegionSize = RegionAddress > Address ? static_cast<uint64>(RegionAddress - Address) : static_cast<uint64>(RegionSize);
    OutInfo.bFree = RegionAddress > static_cast<mach_vm_address_t>(Address);
    OutInfo.bCommitted = !OutInfo.bFree && Information.protection != VM_PROT_NONE;
    OutInfo.bExecutable = !OutInfo.bFree && (Information.protection & VM_PROT_EXECUTE) != 0;

    return true;
}

void FProcessAttachment::FlushInstructionCacheRange(FRemoteAddress Address, size_t Size) const
{
}

bool FProcessAttachment::RefreshModules()
{
    Modules.clear();

    if (!IsAttached())
    {
        return false;
    }

    task_dyld_info_data_t DyldInfo = {};
    mach_msg_type_number_t InfoCount = TASK_DYLD_INFO_COUNT;

    if (::task_info(Platform->Task, TASK_DYLD_INFO, reinterpret_cast<task_info_t>(&DyldInfo), &InfoCount) != KERN_SUCCESS)
    {
        return false;
    }

    uint64 ImageArrayAddress = 0;
    uint32 ImageCount = 0;

    if (!ReadMemory(static_cast<FRemoteAddress>(DyldInfo.all_image_info_addr) + offsetof(dyld_all_image_infos, infoArrayCount), &ImageCount, sizeof(ImageCount)))
    {
        return false;
    }

    if (!ReadMemory(static_cast<FRemoteAddress>(DyldInfo.all_image_info_addr) + offsetof(dyld_all_image_infos, infoArray), &ImageArrayAddress, sizeof(ImageArrayAddress)))
    {
        return false;
    }

    if (ImageCount == 0 || ImageCount > 16384 || ImageArrayAddress == 0) return false;
    Modules.reserve(ImageCount);

    for (uint32 Index = 0; Index < ImageCount; ++Index)
    {
        const FRemoteAddress EntryAddress = static_cast<FRemoteAddress>(ImageArrayAddress) + static_cast<uint64>(Index) * DyldImageInfoStride;

        uint64 LoadAddress = 0;
        uint64 PathAddress = 0;

        if (!ReadMemory(EntryAddress, &LoadAddress, sizeof(LoadAddress)))
        {
            continue;
        }

        if (!ReadMemory(EntryAddress + DyldImageInfoNameOffset, &PathAddress, sizeof(PathAddress)))
        {
            continue;
        }

        if (LoadAddress == 0 || PathAddress == 0)
        {
            continue;
        }

        std::string Path;
        Path.reserve(256);

        for (uint32 Character = 0; Character < 1024; ++Character)
        {
            char Byte = 0;
            if (!ReadMemory(static_cast<FRemoteAddress>(PathAddress) + Character, &Byte, sizeof(Byte)) || Byte == '\0')
            {
                break;
            }

            Path.push_back(Byte);
        }

        if (Path.empty())
        {
            continue;
        }

        mach_header_64 Header = {};
        if (!ReadMemory(static_cast<FRemoteAddress>(LoadAddress), &Header, sizeof(Header)) || Header.magic != MH_MAGIC_64)
        {
            continue;
        }

        uint64 ImageSize = 0;
        uint64 TextSegmentAddress = 0;
        FRemoteAddress CommandAddress = static_cast<FRemoteAddress>(LoadAddress) + sizeof(mach_header_64);

        if (Header.ncmds > 4096 || Header.sizeofcmds > 16 * 1024 * 1024) continue;
        for (uint32 Command = 0; Command < Header.ncmds; ++Command)
        {
            load_command LoadCommandHeader = {};
            if (!ReadMemory(CommandAddress, &LoadCommandHeader, sizeof(LoadCommandHeader)))
            {
                break;
            }

            if (LoadCommandHeader.cmdsize < sizeof(load_command)) break;
            if (LoadCommandHeader.cmd == LC_SEGMENT_64)
            {
                segment_command_64 Segment = {};
                if (ReadMemory(CommandAddress, &Segment, sizeof(Segment)))
                {
                    const uint64 SegmentEnd = Segment.vmaddr + Segment.vmsize;
                    ImageSize = std::max<uint64>(ImageSize, SegmentEnd);

                    if (std::strncmp(Segment.segname, "__TEXT", sizeof(Segment.segname)) == 0)
                    {
                        TextSegmentAddress = Segment.vmaddr;
                    }
                }
            }

            CommandAddress += LoadCommandHeader.cmdsize;
        }

        FRemoteModuleInfo Entry;
        Entry.Name = FStringConv::ToWide(Path.substr(Path.find_last_of('/') == std::string::npos ? 0 : Path.find_last_of('/') + 1));
        Entry.BaseAddress = static_cast<FRemoteAddress>(LoadAddress);
        Entry.SlideOffset = LoadAddress - TextSegmentAddress;
        Entry.ImageSize = ImageSize > TextSegmentAddress ? ImageSize - TextSegmentAddress : 0;

        Modules.push_back(std::move(Entry));
    }

    return !Modules.empty();
}

uint32 FProcessAttachment::FindProcessIdByImageName(std::wstring_view ImageName, uint32 ExpectedProcessId)
{
    const std::string Target = FStringConv::ToNarrow(std::wstring(ImageName));
    if (ExpectedProcessId != 0)
        return MatchesProcessImage(static_cast<pid_t>(ExpectedProcessId), Target) ? ExpectedProcessId : 0;

    std::vector<pid_t> Pids(4096);
    const int ByteCount = ::proc_listpids(PROC_ALL_PIDS, 0, Pids.data(), static_cast<int>(Pids.size() * sizeof(pid_t)));

    if (ByteCount <= 0)
    {
        return 0;
    }

    const size_t PidCount = static_cast<size_t>(ByteCount) / sizeof(pid_t);

    for (size_t Index = 0; Index < PidCount; ++Index)
    {
        if (MatchesProcessImage(Pids[Index], Target))
        {
            return static_cast<uint32>(Pids[Index]);
        }
    }

    return 0;
}

#endif
