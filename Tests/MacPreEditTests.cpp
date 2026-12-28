#include "../Tools/Match/MacPreEdit.h"
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <vector>

using namespace FortMacPreEdit;

int main()
{
    // A controller-shaped block: only BuildPreviewMarker is read.
    alignas(8) unsigned char Controller[BuildPreviewMarkerOffset + 16]{};
    int Preview = 0, Wall = 0;
    void* Marker = &Preview;
    std::memcpy(Controller + BuildPreviewMarkerOffset, &Marker, sizeof(Marker));

    assert(IsPreEdit(Controller, &Preview));
    assert(!IsPreEdit(Controller, &Wall));
    assert(!IsPreEdit(Controller, nullptr));
    assert(!IsPreEdit(nullptr, &Preview));
    // Outside build mode there is no preview: a real building is never mistaken for one.
    Marker = nullptr;
    std::memcpy(Controller + BuildPreviewMarkerOffset, &Marker, sizeof(Marker));
    assert(!IsPreEdit(Controller, &Wall));

    // The displaced prologue must be whole instructions with no RIP-relative operand,
    // and long enough for the 14-byte absolute jump written over it.
    static_assert(sizeof(BeginEditPrologue) >= 14);
    assert(BeginEditPrologue[0] == 0x55 && BeginEditPrologue[13] == 0x48 && BeginEditPrologue[15] == 0xec);

    // Optional check against the real 13.40 client (its __TEXT starts at file offset 0).
    if (const char* Path = std::getenv("FORT_MAC_CLIENT_BINARY"))
    {
        std::ifstream File(Path, std::ios::binary);
        assert(File);
        File.seekg(static_cast<std::streamoff>(BeginEditRVA));
        std::vector<char> Bytes(sizeof(BeginEditPrologue));
        File.read(Bytes.data(), static_cast<std::streamsize>(Bytes.size()));
        assert(File && !std::memcmp(Bytes.data(), BeginEditPrologue, sizeof(BeginEditPrologue)));
        std::printf("MacPreEditTests: client prologue matches\n");
    }
    std::printf("MacPreEditTests passed\n");
    return 0;
}
