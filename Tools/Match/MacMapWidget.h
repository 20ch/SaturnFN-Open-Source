#pragma once

#include <cstdint>

namespace FortMacMap
{
// Verified Slate map widget / SMapZoomPan fields in Mac CL 14190742.
template<class T> T& Field(void* Object, uintptr_t Offset)
{
    return *reinterpret_cast<T*>(reinterpret_cast<uintptr_t>(Object) + Offset);
}

// SAthenaMapLayer's map size (+0x428) sizes the box the whole map is drawn in.
// UAthenaMapLayer::SetLocalPlayer (0x7b90580) sets it from the map manager only if
// that manager already exists; the Mac host builds the HUD before it does, so the
// size stayed 0 and the full map was an empty, see-through box. Set it once known.
template<class GetSize, class SetSize>
bool EnsureMapSize(void* Widget, GetSize Size, SetSize Set)
{
    if (Field<int32_t>(Widget, 0x428) > 0) return false;
    const int32_t Wanted = Size(Widget);
    if (Wanted <= 0) return false;
    Set(Widget, Wanted);
    return true;
}

template<class ConstructMap, class GetZoom, class Invalidate>
void RefreshWidget(void* Widget, ConstructMap Construct, GetZoom Zoom, Invalidate InvalidateMap)
{
    if (!Field<void*>(Widget, 0x448)) Construct(Widget);
    void* Map = Field<void*>(Widget, 0x448);
    // Construct can return before the world/playlist/map manager is ready.
    // Retry next tick, without consuming the zoom change or dereferencing null.
    if (!Map) return;
    const float CurrentZoom = Zoom(Widget);
    float& CachedZoom = Field<float>(Widget, 0x458);
    float& MapZoom = Field<float>(Map, 0x3a0);
    if (CachedZoom != CurrentZoom || MapZoom != CurrentZoom)
    {
        CachedZoom = CurrentZoom;
        if (MapZoom != CurrentZoom)
        {
            MapZoom = CurrentZoom;
            InvalidateMap(Map);
        }
    }
}
}
