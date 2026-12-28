// 13.40 binds an offer after constructing the tile, resetting its size.
// Keep native offer buttons, ownership, controller focus and purchase handlers.
namespace ShopLayout {
using List = FArrayView<void*>;
struct Pool { List Active; unsigned char Rest[112]; };
struct Margin { float L, T, R, B; };
static bool Valid(List V) { return V.Data && V.Num > 0 && V.Num <= V.Max && V.Num <= 128; }
static void* Ref(void* O, const char16_t* Field) {
    auto P = PropertyOf<void*>(O, Field);
    return P ? *P : nullptr;
}
static List Slots(void* O) {
    auto S = PropertyOf<List>(O, u"Slots");
    return S && Valid(*S) ? *S : List{};
}
static bool Flag(void* W, const char16_t* Method) {
    FCall C(W, Method);
    return C.Invoke() && C.Result<uint8_t>();
}
struct Tree {
    std::vector<void*> Nodes;
    void Collect(void* O, int Depth) {
        if (!O || Depth > 30 || Nodes.size() >= 256) return;
        Nodes.push_back(O);
        auto S = Slots(O);
        for (int i=0; i<S.Num; ++i) Collect(Ref(S.Data[i],u"Content"),Depth+1);
    }
    explicit Tree(void* W) { Collect(Ref(Ref(W,u"WidgetTree"),u"RootWidget"),0); }
    void* Get(const char16_t* Key) const {
        const auto Id = Name(Key);
        for (auto W : Nodes) if (At<uint64_t>(W,ObjectNameOffset)==Id) return W;
        return nullptr;
    }
};
static void Pad(void* O, Margin M) { if (O) FCall(O,u"SetPadding").Set(u"InPadding",M).Invoke(); }
static void Box(void* O,float X,float Y) {
    if (!O) return;
    FCall(O,u"SetWidthOverride").Set(u"InWidthOverride",X).Invoke();
    FCall(O,u"SetHeightOverride").Set(u"InHeightOverride",Y).Invoke();
}
static void Paint(void* O,FLinearColor C) {
    if (O) FCall(O,u"SetBrushColor").Set(u"InBrushColor",C).Invoke();
}
static void Label(void* O,float Scale) {
    if (!O) return;
    SetScale(O,Scale);
    FCall(O,u"SetRenderShear").Set(u"Shear",FVector2D{-10,0}).Invoke();
}
struct Card {
    FHandle Widget, Offer, Caption, Price, Subtitle, Title, Size;
    bool Selected=false, Tall=false;
    void Update(void* W,bool Portrait) {
        const bool Focus = Flag(W,u"IsHovered") || Flag(W,u"HasAnyUserFocus");
        auto Data=Ref(W,u"OfferData");
        const float H=Portrait?524.f:252.f;
        const auto Height=Size.Valid()?PropertyOf<float>(Size.Object,u"HeightOverride"):nullptr;
        const auto Width=Size.Valid()?PropertyOf<float>(Size.Object,u"WidthOverride"):nullptr;
        if (!Widget.Valid() || Widget.Object!=W || Offer.Object!=Data || Tall!=Portrait ||
            !Height || *Height!=H || !Width || *Width!=304.f) {
            Tree T(W);
            auto Tile=T.Get(u"SBTileSize");
            if (!Tile) return;
            Widget=FHandle(W); Offer=FHandle(Data); Size=FHandle(Tile); Tall=Portrait;
            Box(Tile,304,H);
            // Restore the native square item art without stretching it to the card width.
            // Reset the slot too when the storefront reuses a card for a portrait.
            auto Art=T.Get(u"SBScaleDownArt");
            const float Side=Portrait?462.f:256.f;
            Box(Art,Side,Side);
            constexpr uint8_t Fill=0, Center=2;
            FCall(Ref(Art,u"Slot"),u"SetHorizontalAlignment")
                .Set(u"InHorizontalAlignment",Portrait?Fill:Center).Invoke();
            Box(T.Get(u"SizeBox_5"),24,24);
            auto P=T.Get(u"SBPriceBox");
            FCall(P,u"SetMinDesiredHeight").Set(u"InMinDesiredHeight",24.f).Invoke();
            FCall(P,u"SetHeightOverride").Set(u"InHeightOverride",26.f).Invoke();
            SetScale(T.Get(u"OwnedSwitcher"),.72f);
            Caption=FHandle(T.Get(u"BottomBorder")); Price=FHandle(T.Get(u"LowerPriceCB"));
            Subtitle=FHandle(T.Get(u"HorizontalBox_0")); Title=FHandle(T.Get(u"NameText"));
            SetVisibility(T.Get(u"BackgroundBlur_0"),1);
            Pad(Price.Object,{0,0,0,0});
            Pad(Caption.Object,{0,0,0,0});
            // Reserve extra layout width before scaling, so long names can scroll.
            auto Overlay=T.Get(u"Overlay_3");
            if (Overlay) Pad(Ref(Overlay,u"Slot"),{-65,-5,-65,-5});
            Label(Title.Object,.65f);
            SetScale(Subtitle.Object,.68f);
            Selected=!Focus;
        }
        if (Selected==Focus) return;
        Selected=Focus;
        if (Caption.Valid()) Paint(Caption.Object,Focus?FLinearColor{1,1,1,1}:FLinearColor{.004f,.006f,.012f,.97f});
        if (Price.Valid()) Paint(Price.Object,Focus?FLinearColor{.25f,.9f,1,1}:FLinearColor{0,0,0,1});
        if (Subtitle.Valid()) SetVisibility(Subtitle.Object,Focus?VisibilityHitTestInvisible:1);
        if (Title.Valid()) {
            struct SlateColor { FLinearColor Color; uint8_t Tail[24]; };
            const SlateColor Color{Focus?FLinearColor{.01f,.01f,.02f,1}:FLinearColor{1,1,1,1},{}};
            FCall(Title.Object,u"SetColorAndOpacity").Set(u"InColorAndOpacity",Color).Invoke();
        }
    }
};
// Measure in viewport pixels so a scaled or stretched lobby uses the same fade.
struct Geometry { uint8_t Bytes[56]; };
struct Bounds { float Center=0, Height=0; };
static Bounds Measure(void* World,void* W) {
    auto Library=Default(u"/Script/UMG.Default__SlateBlueprintLibrary");
    FCall Cached(W,u"GetCachedGeometry");
    if (!Library || !Cached.Invoke()) return {};
    const auto G=Cached.Result<Geometry>();
    FCall Size(Library,u"GetLocalSize");
    if (!Size.Set(u"Geometry",G).Invoke()) return {};
    const auto Local=Size.Result<FVector2D>();
    if (!(Local.Y>0 && Local.Y<10000)) return {};
    auto Pixel=[&](float Y) {
        FCall V(Library,u"LocalToViewport");
        V.Set(u"WorldContextObject",World).Set(u"Geometry",G).Set(u"LocalCoordinate",FVector2D{0,Y}).Invoke();
        return V.Result<FVector2D>(u"PixelPosition").Y;
    };
    const float A=Pixel(0),B=Pixel(Local.Y);
    return {(A+B)*.5f,B-A};
}
struct Row {
    FHandle Section;
    float LastFade=-1;
    std::vector<Card> Cards;
    void Update(void* W,List Entries,bool Small) {
        if (!Section.Valid() || Section.Object!=W || Cards.size()!=size_t(Entries.Num)) {
            LastFade=-1; Section=FHandle(W); Cards.clear(); Cards.resize(Entries.Num);
            Tree T(W);
            SetVisibility(T.Get(u"Border_NoCV_1"),1);
            Label(T.Get(u"Text_Title"),1.f);
            SetScale(T.Get(u"Text_TimeRemaining"),.8f);
            if (Small) {
                auto BoxW=T.Get(u"SizeBox_EntryBox_Offers");
                FCall(BoxW,u"SetHeightOverride").Set(u"InHeightOverride",534.f).Invoke();
            }
            Pad(W,{94,40,12,40});
        }
        for (int i=0;i<Entries.Num;++i) if (Entries.Data[i])
            Cards[i].Update(Entries.Data[i],!Small || i<2);
    }
};
static FHandle Locate(void* PC,int32_t& Cursor) {
    auto* Array=reinterpret_cast<uint8_t*>(Base+ObjectArrayRVA);
    auto** Chunks=*reinterpret_cast<uint8_t***>(Array);
    int Count=At<int32_t>(Array,0x14);
    if (!Chunks || Count<=0) return {};
    if (Cursor<=0 || Cursor>Count) Cursor=Count;
    static const auto ScreenName=Name(u"ItemShopScreen_C");
    for (int Budget=8192;Cursor && Budget--;) {
        int I=--Cursor; auto Chunk=Chunks[I/ObjectsPerChunk];
        if (!Chunk) continue;
        auto O=At<void*>(Chunk,size_t(I%ObjectsPerChunk)*ObjectItemStride);
        if (!IsAlive(O,I) || !ClassOf(O) || At<uint64_t>(ClassOf(O),ObjectNameOffset)!=ScreenName ||
            !Ref(O,u"WidgetTree") || !Ref(O,u"HBox_Sections")) continue;
        FCall Owner(O,u"GetOwningPlayer");
        if (Owner.Invoke() && Owner.Result<void*>()==PC) return FHandle(O);
    }
    return {};
}
static void Tick(void* World,float Dt) {
    static FHandle Screen, Owner;
    static int32_t Cursor=0;
    static float Wait=0;
    static std::vector<Row> Rows;
    if (!World || IsA(At<void*>(World,WorldGameStateOffset),AthenaGameStateClassRVA)) return;
    if ((Wait-=Dt)>0) return;
    auto PC=LocalController(World);
    if (!PC) return;
    if (!Screen.Valid() && !FindObject(u"/Game/UI/Frontend/ItemShop/ItemShopScreen.ItemShopScreen_C")) {
        Wait=.35f; return;
    }
    if (!Screen.Valid() || !Owner.Valid() || PC!=Owner.Object) {
        Screen=Locate(PC,Cursor);
        if (!Screen.Valid()) { if (!Cursor) Wait=.4f; return; }
        Owner=FHandle(PC); Rows.clear();
        Tree T(Screen.Object);
        SetVisibility(T.Get(u"HorizontalBox_SelectionBox"),1);
        SetVisibility(T.Get(u"AffilateInfo"),1);
        SetScale(T.Get(u"CommonBorder_CosmeticWarning"),.65f);
        auto Scroll=Ref(Screen.Object,u"ScrollBox_Sections");
        FCall(Scroll,u"SetScrollBarVisibility").Set(u"NewScrollBarVisibility",uint8_t(1)).Invoke();
        FCall(Scroll,u"SetWheelScrollMultiplier").Set(u"NewWheelScrollMultiplier",2.5f).Invoke();
    }
    Wait=.05f;
    if (!Flag(Screen.Object,u"IsVisible")) { Wait=.2f; return; }
    auto S=Slots(Ref(Screen.Object,u"HBox_Sections"));
    Rows.resize(S.Num);
    auto Scroll=Ref(Screen.Object,u"ScrollBox_Sections");
    const auto View=Measure(World,Scroll);
    float Nearest=1e6f;
    int Active=-1;
    static const auto Small=Name(u"SmallTileStorefront_C"), Large=Name(u"ResizableTileStorefront_C");
    for (int i=0;i<S.Num;++i) {
        auto W=Ref(S.Data[i],u"Content");
        if (!W || !ClassOf(W)) continue;
        auto C=At<uint64_t>(ClassOf(W),ObjectNameOffset);
        if (C!=Small && C!=Large) continue;
        auto Entries=PropertyOf<Pool>(Ref(W,u"EntryBox_OfferEntries"),u"EntryWidgetPool");
        if (!Entries || !Valid(Entries->Active)) continue;
        Rows[i].Update(W,Entries->Active,C==Small);
        if (View.Height<=0) continue;
        const auto B=Measure(World,W);
        if (B.Height<=0) continue;
        const float D=std::fabs(B.Center-View.Center);
        if (D<Nearest) { Nearest=D; Active=i; }
    }
    for (int i=0;Active>=0 && i<S.Num;++i) {
        auto& R=Rows[i];
        if (!R.Section.Valid() || R.Section.Object!=Ref(S.Data[i],u"Content")) continue;
        const float Target=i==Active?1.f:.21f;
        if (R.LastFade!=Target) {
            SetOpacity(R.Section.Object,Target);
            R.LastFade=Target;
        }
    }
}
}
