#include "Runtime/Core/Public/CoreMinimal.h"
#include "Runtime/RemoteProcess/Public/ProcessAttachment.h"
#include "Runtime/RemoteProcess/Public/RemoteMemory.h"
#include "Runtime/RemoteProcess/Public/ModuleImage.h"
#include <cstdio>
#include <fstream>
#include <set>
#include <unordered_map>

// Read-only inspection for the supplied 13.40 Mac executable. No hooks or remote calls.
int main(int argc, char** argv)
{
    FProcessAttachment process;
    if (!process.AttachToRunning(L"FortniteClient-Mac-Shipping", 1000) || !process.RefreshModules()) return 1;
    if (argc < 2 || process.GetProcessId() != std::stoul(argv[1])) {
        std::fprintf(stderr, "Usage: MacProbe <expected client PID> [output file]\n"); return 2;
    }
    const auto* module = process.GetPrimaryModule();
    if (!module) return 1;
    FRemoteMemory memory; memory.Initialize(&process);
    FModuleImage image;
    if (!image.Load(memory, *module) || image.GetBuildIdentifier() != "7eb9b4be95d73ac4b0b46715ec0145ad") return 1;
    const auto base = module->BaseAddress;
    const auto objects = base + 0xc3d3df0, pool = base + 0xc1c4100;
    const auto count = memory.Read<int32>(objects + 0x14);
    if (count < 1 || count > 2000000) { std::fprintf(stderr, "Unexpected object count %d\n", count); return 1; }
    const auto chunks = memory.ReadPointer(objects);
    std::unordered_map<uint64, std::string> names;
    const auto name = [&](uint64 value) -> std::string {
        const auto found = names.find(value); if (found != names.end()) return found->second;
        const uint32 index = uint32(value), number = uint32(value >> 32);
        const auto block = memory.ReadCachedPointer(pool + 0xd0 + (index >> 16) * 8);
        if (!block) return "<invalid>";
        const auto entry = block + (index & 0xffff) * 2;
        const auto header = memory.ReadCached<uint16>(entry), length = uint16(header >> 6);
        if (length > 1024) return "<invalid>";
        std::string text;
        if (header & 1) {
            std::u16string data(length, 0); memory.ReadCachedRaw(entry + 2, data.data(), length * 2);
            text = FStringConv::ToNarrow(FStringConv::FromGameString(data));
        } else {
            text.resize(length); memory.ReadCachedRaw(entry + 2, text.data(), length);
        }
        if (number) text += "_" + std::to_string(number - 1);
        names[value] = text; return text;
    };
    const auto objectName = [&](uint64 address) { return name(memory.Read<uint64>(address + 0x18)); };
    std::ofstream output(argc > 2 ? argv[2] : "/tmp/fort-mac-probe.txt");
    output << "Object count " << count << " base " << FStringConv::ToHex(base) << '\n';
    const std::set<std::string> wanted = {"Object", "Class", "Actor", "World", "Function", "Default__KismetSystemLibrary", "Default__FortEngine", "Default__FortGameModeAthena", "Default__FortPlayerControllerAthena", "Default__GameEngine", "FortEngine_0", "FortGameInstance_0", "FortGameViewportClient_0"};
    size_t hits = 0;
    for (int32 i = 0; i < count; ++i) {
        const auto chunk = memory.ReadCachedPointer(chunks + (i / 65536) * 8);
        if (!chunk) continue;
        const auto object = memory.ReadCachedPointer(chunk + (i % 65536) * 24);
        if (!object) continue;
        const auto text = objectName(object);
        const auto klass = memory.ReadPointer(object + 0x10);
        const auto className = objectName(klass);
        if (!wanted.contains(text) && text.find("Cyclone") == std::string::npos && text.find("Loading") == std::string::npos && text.find("CosmeticLoadout") == std::string::npos && text.find("ChoosePart") == std::string::npos && text.find("CharacterParts") == std::string::npos && text.find("PlayerStart") == std::string::npos && text.find("PlayerCameraManager") == std::string::npos && text.find("FortGlobalUIContext") == std::string::npos && text.find("LevelStreaming") == std::string::npos && className != "FortRegisteredPlayerInfo" && className != "FortGameInstance" && className != "FortGameViewportClient" && className != "Athena_PlayerController_C") continue;
        const auto vtable = memory.ReadPointer(object);
        output << "Object " << i << ' ' << text << " class=" << objectName(klass) << " address=" << FStringConv::ToHex(object)
               << " outer=" << objectName(memory.ReadPointer(object + 0x20));
        if (objectName(klass) == "Function") output << " exec=" << FStringConv::ToHex(memory.ReadPointer(object + 0xd8) - base);
        output << '\n';
        if (className == "FortRegisteredPlayerInfo" && !text.starts_with("Default__")) {
            for(auto type=klass;type;type=memory.ReadPointer(type+0x40)) {
                for(auto field=memory.ReadPointer(type+0x50);field;field=memory.ReadPointer(field+0x20)) {
                    const auto prop=name(memory.Read<uint64>(field+0x28));
                    if(prop.find("Hero")!=std::string::npos || prop.find("Character")!=std::string::npos || prop.find("Loadout")!=std::string::npos) {
                        const auto off=memory.Read<int32>(field+0x4c);
                        output<<"  "<<prop<<'+'<<FStringConv::ToHex(off)<<" = "<<FStringConv::ToHex(memory.Read<uint64>(object+off))<<'\n';
                    }
                }
            }
        }
        if (className == "FortGameInstance" && !text.starts_with("Default__")) {
            const auto manager = memory.ReadPointer(object + 0x650);
            output << "  loading manager=" << FStringConv::ToHex(manager) << " control=" << FStringConv::ToHex(memory.ReadPointer(object + 0x658)) << '\n';
            if (manager) {
                for (int j = 0; j < 0x150; j += 8) output << "  manager+" << FStringConv::ToHex(j) << '=' << FStringConv::ToHex(memory.Read<uint64>(manager + j)) << '\n';
                const auto vt = memory.ReadPointer(manager);
                for (int j = 0; j < 20; ++j) output << "  manager vt[" << j << "]=" << FStringConv::ToHex(memory.ReadPointer(vt + j * 8) - base) << '\n';
            }
        }
        if (text == "Object" || text.starts_with("Default__") || text == "FortEngine_0") {
            for (int j = 0; j < 256; ++j) {
                const auto function = memory.ReadCachedPointer(vtable + j * 8);
                if (image.FindDeclaredFunctionStart(function) == function)
                    output << "  vtable[" << j << "]=" << FStringConv::ToHex(function - base) << '\n';
            }
        }
        ++hits;
    }
    output.close();
    std::printf("Read-only Mac probe: %d objects, %zu selected objects; report saved.\n", count, hits);
    return hits >= 5 ? 0 : 1;
}
