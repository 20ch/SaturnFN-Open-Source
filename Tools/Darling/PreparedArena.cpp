// Darling-only part of the in-game native library (built into LocalServiceRedirect.dylib).
//
// Under Darling, darlingserver runs mmap/mprotect for another task inside one of
// the target's own threads (S2C call through SIGRTMIN+1). With Fortnite that call
// never returns, so the host cannot allocate its code arena nor change page
// protections remotely. This library does both from inside the game, before the
// host attaches: it reserves an RWX arena next to the game image, announces it
// with a header the host looks for (FRemoteAllocation::Reserve), and makes the
// game's code writable so remote writes need no protection change.
#include <mach-o/dyld.h>
#include <mach-o/loader.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <sys/mman.h>

namespace {
// Keep in sync with Source/Runtime/RemoteProcess/Private/RemoteAllocation.cpp.
constexpr char ArenaMagic[16] = {'S', 'a', 't', 'u', 'r', 'n', 'F', 'N', 'A', 'r', 'e', 'n', 'a', 0, 0, 1};
constexpr uintptr_t HeaderBytes = 0x10000;
constexpr uintptr_t ArenaBytes = 0x200000;
constexpr uintptr_t BranchReach = 0x60000000;

struct ArenaHeader {
    char Magic[16];
    uint64_t Address;
    uint64_t Size;
};

uintptr_t AlignUp(uintptr_t Value, uintptr_t Alignment) { return (Value + Alignment - 1) & ~(Alignment - 1); }

bool ImageBounds(const mach_header_64* Header, intptr_t Slide, uintptr_t& TextStart, uintptr_t& TextEnd, uintptr_t& ImageEnd) {
    const auto* Command = reinterpret_cast<const load_command*>(Header + 1);
    TextStart = TextEnd = ImageEnd = 0;
    for (uint32_t Index = 0; Index < Header->ncmds; ++Index) {
        if (Command->cmd == LC_SEGMENT_64) {
            const auto* Segment = reinterpret_cast<const segment_command_64*>(Command);
            const uintptr_t End = static_cast<uintptr_t>(Segment->vmaddr + Segment->vmsize + Slide);
            if (std::strcmp(Segment->segname, "__PAGEZERO") != 0 && End > ImageEnd) ImageEnd = End;
            if (std::strcmp(Segment->segname, "__TEXT") == 0) {
                const auto* Sections = reinterpret_cast<const section_64*>(Segment + 1);
                for (uint32_t S = 0; S < Segment->nsects; ++S)
                    if (std::strcmp(Sections[S].sectname, "__text") == 0)
                        TextStart = static_cast<uintptr_t>(Sections[S].addr + Slide);
                TextEnd = End;
            }
        }
        Command = reinterpret_cast<const load_command*>(reinterpret_cast<const uint8_t*>(Command) + Command->cmdsize);
    }
    return TextStart && TextEnd > TextStart && ImageEnd;
}

__attribute__((constructor))
void PrepareHostArena() {
    const char* Enabled = std::getenv("SATURN_PREPARED_CODE_ARENA");
    const char* Name = _dyld_get_image_name(0);
    if (!Enabled || std::strcmp(Enabled, "1") != 0 || !Name || !std::strstr(Name, "FortniteClient-Mac-Shipping")) return;

    const auto* Header = reinterpret_cast<const mach_header_64*>(_dyld_get_image_header(0));
    uintptr_t TextStart, TextEnd, ImageEnd;
    if (!ImageBounds(Header, _dyld_get_image_vmaddr_slide(0), TextStart, TextEnd, ImageEnd)) {
        std::fprintf(stderr, "[Saturn arena] Cannot read the game image layout\n");
        return;
    }

    void* Mapped = MAP_FAILED;
    for (uintptr_t Hint = AlignUp(ImageEnd, HeaderBytes); Hint < ImageEnd + BranchReach - (HeaderBytes + ArenaBytes); Hint += 0x1000000) {
        Mapped = mmap(reinterpret_cast<void*>(Hint), HeaderBytes + ArenaBytes, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANON, -1, 0);
        if (Mapped == MAP_FAILED) continue;
        const auto Base = reinterpret_cast<uintptr_t>(Mapped);
        if (Base % HeaderBytes == 0 && Base >= ImageEnd && Base + HeaderBytes + ArenaBytes - ImageEnd < BranchReach) break;
        munmap(Mapped, HeaderBytes + ArenaBytes);
        Mapped = MAP_FAILED;
    }
    if (Mapped == MAP_FAILED) {
        std::fprintf(stderr, "[Saturn arena] No free range within branch reach of the game image\n");
        return;
    }

    const auto Base = reinterpret_cast<uintptr_t>(Mapped);
    auto* Announce = static_cast<ArenaHeader*>(Mapped);
    Announce->Address = Base + HeaderBytes;
    Announce->Size = ArenaBytes;
    std::memcpy(Announce->Magic, ArenaMagic, sizeof(ArenaMagic));

    const uintptr_t Page = 0x1000;
    const uintptr_t CodeStart = TextStart & ~(Page - 1);
    const bool Writable = mprotect(reinterpret_cast<void*>(CodeStart), AlignUp(TextEnd, Page) - CodeStart,
        PROT_READ | PROT_WRITE | PROT_EXEC) == 0;
    std::fprintf(stderr, "[Saturn arena] Code arena %#lx (%#lx bytes) prepared; game code %s\n",
        static_cast<unsigned long>(Base + HeaderBytes), static_cast<unsigned long>(ArenaBytes),
        Writable ? "writable" : "NOT writable");
}
}
