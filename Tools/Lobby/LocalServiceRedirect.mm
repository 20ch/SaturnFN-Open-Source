#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#include <mach-o/dyld.h>
#include <mach-o/loader.h>
#include <cstdlib>
#include <cstring>

// Also checked by MacGameControllers.mm.
bool IsLegacyMacBuild()
{
    const auto* Header = reinterpret_cast<const mach_header_64*>(_dyld_get_image_header(0));
    if (!Header || Header->magic != MH_MAGIC_64) return false;
    const uint8_t Expected[] = {0x7e,0xb9,0xb4,0xbe,0x95,0xd7,0x3a,0xc4,0xb0,0xb4,0x67,0x15,0xec,0x01,0x45,0xad};
    const auto* Cursor = reinterpret_cast<const uint8_t*>(Header + 1);
    const auto* End = Cursor + Header->sizeofcmds;
    for (uint32_t Index = 0; Index < Header->ncmds && Cursor + sizeof(load_command) <= End; ++Index) {
        const auto* Command = reinterpret_cast<const load_command*>(Cursor);
        if (Command->cmdsize < sizeof(load_command) || Command->cmdsize > static_cast<size_t>(End - Cursor)) return false;
        if (Command->cmd == LC_UUID && Command->cmdsize >= sizeof(uuid_command))
            return std::memcmp(reinterpret_cast<const uuid_command*>(Command)->uuid, Expected, sizeof(Expected)) == 0;
        Cursor += Command->cmdsize;
    }
    return false;
}

static id (*OriginalAddObserver)(id, SEL, NSString*, id, NSOperationQueue*, void (^)(NSNotification*));

static void RefreshActiveSpaceFlags()
{
    // FMacWindow::IsPointInWindow rejects every mouse event while FCocoaWindow's
    // cached bIsOnActiveSpace is false, so a window created on another Space
    // would never accept clicks. Update the byte directly, without the window
    // list lock that the engine's own observer takes.
    static Class WindowClass = objc_getClass("FCocoaWindow");
    static Ivar Flag = WindowClass ? class_getInstanceVariable(WindowClass, "bIsOnActiveSpace") : nullptr;
    if (!Flag) return;
    id Application = [NSClassFromString(@"NSApplication") valueForKey:@"sharedApplication"];
    for (id Window in [Application valueForKey:@"windows"]) {
        if (![Window isKindOfClass:WindowClass]) continue;
        auto* Storage = reinterpret_cast<uint8_t*>((__bridge void*)Window) + ivar_getOffset(Flag);
        *reinterpret_cast<BOOL*>(Storage) = [[Window valueForKey:@"onActiveSpace"] boolValue];
    }
}

static id LocalAddObserver(id Center, SEL Selector, NSString* Name, id Object,
                           NSOperationQueue* Queue, void (^Block)(NSNotification*))
{
    // This build's active-Space observer synchronously locks the game-thread
    // window list while AppKit is servicing a synchronous window-size request.
    // Its only action is to update the cached isOnActiveSpace flag. Replace this
    // one legacy observer with a lock-free update; keep all other notifications.
    struct BlockHeader { void* Isa; int Flags; int Reserved; void* Invoke; };
    const uintptr_t Base = reinterpret_cast<uintptr_t>(_dyld_get_image_header(0));
    const auto* Header = reinterpret_cast<const BlockHeader*>((__bridge const void*)Block);
    static const bool LegacyBuild = IsLegacyMacBuild();
    if (LegacyBuild && Block && [Name isEqualToString:@"NSWorkspaceActiveSpaceDidChangeNotification"] &&
        reinterpret_cast<uintptr_t>(Header->Invoke) == Base + 0x4f2f7e0) {
        fprintf(stderr, "[LocalLobby] Legacy active-Space observer replaced to avoid window lock inversion\n");
        return OriginalAddObserver(Center, Selector, Name, Object, Queue, ^(NSNotification*) {
            if ([NSThread isMainThread]) RefreshActiveSpaceFlags();
            else dispatch_async(dispatch_get_main_queue(), ^{ RefreshActiveSpaceFlags(); });
        });
    }
    return OriginalAddObserver(Center, Selector, Name, Object, Queue, Block);
}

// The Mac client uses Apple's HTTP stack. Redirect only this process's game
// service URLs, preserving their paths and queries. No system proxy, hosts
// changes, certificate installation, or changes to the supplied game binary.
static NSURL* (*OriginalURLWithString)(id, SEL, NSString*);
static thread_local bool BuildingLocalURL = false;
// The SaturnFN server the launcher names in SATURNFN_SERVICE_URL (https://<domain>, or
// http on this Mac for development); without it, the repo's offline lobby on 127.0.0.1:3551.
static NSString* ServiceScheme = @"http";
static NSString* ServiceHost = @"127.0.0.1";
static NSNumber* ServicePort;

static void ReadServiceURL()
{
    const char* Value = std::getenv("SATURNFN_SERVICE_URL");
    if (!Value || !*Value) return;
    NSURL* URL = [NSURL URLWithString:[NSString stringWithUTF8String:Value]];
    NSString* Scheme = URL.scheme.lowercaseString;
    NSString* Host = URL.host.lowercaseString;
    bool Loopback = [Host isEqualToString:@"127.0.0.1"] || [Host isEqualToString:@"localhost"];
    // The game's tokens never cross the network in clear.
    if (!URL || !Host.length || !([Scheme isEqualToString:@"https"] || ([Scheme isEqualToString:@"http"] && Loopback))) {
        fprintf(stderr, "[SaturnFN] SATURNFN_SERVICE_URL ignored: https://<domain> expected\n");
        return;
    }
    ServiceScheme = Scheme;
    ServiceHost = Host;
    ServicePort = URL.port;
}

static NSURL* RewriteWithoutURLComponents(id Class, SEL Selector, NSURL* URL, NSString* Scheme)
{
    NSString* Absolute = URL.absoluteString;
    NSRange Separator = [Absolute rangeOfString:@"://"];
    if (Separator.location == NSNotFound) return nil;
    NSUInteger Authority = NSMaxRange(Separator);
    NSRange End = [Absolute rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"/?#"]
        options:0 range:NSMakeRange(Authority, Absolute.length - Authority)];
    NSUInteger AuthorityEnd = End.location == NSNotFound ? Absolute.length : End.location;
    NSRange UserInfo = [Absolute rangeOfString:@"@" options:NSBackwardsSearch range:NSMakeRange(Authority, AuthorityEnd - Authority)];
    NSString* Credentials = UserInfo.location == NSNotFound ? @"" :
        [Absolute substringWithRange:NSMakeRange(Authority, NSMaxRange(UserInfo) - Authority)];
    NSString* Host = ServiceHost;
    if ([Host containsString:@":"] && ![Host hasPrefix:@"["])
        Host = [NSString stringWithFormat:@"[%@]", Host];
    NSString* Port = ServicePort ? [NSString stringWithFormat:@":%@", ServicePort] : @"";
    NSString* Rest = [Absolute substringFromIndex:AuthorityEnd];
    return OriginalURLWithString(Class, Selector,
        [NSString stringWithFormat:@"%@://%@%@%@%@", Scheme, Credentials, Host, Port, Rest]);
}

static NSURL* LocalURLWithString(id Class, SEL Selector, NSString* Value)
{
    NSURL* URL = OriginalURLWithString(Class, Selector, Value);
    if (BuildingLocalURL || URL == nil) return URL;
    NSString* Host = URL.host.lowercaseString;
    NSString* Scheme = URL.scheme.lowercaseString;
    bool Service = [Host hasSuffix:@".ol.epicgames.com"] || [Host hasSuffix:@".ol.epicgames.net"] ||
        [Host hasSuffix:@".ak.epicgames.com"] ||
        ([Host isEqualToString:@"www.epicgames.com"] && [URL.path hasPrefix:@"/content/api/"]);
    if (!Service || !([Scheme isEqualToString:@"https"] || [Scheme isEqualToString:@"http"] ||
        [Scheme isEqualToString:@"wss"] || [Scheme isEqualToString:@"ws"])) return URL;
    bool Secure = [ServiceScheme isEqualToString:@"https"];
    NSString* TargetScheme = ([Scheme isEqualToString:@"wss"] || [Scheme isEqualToString:@"ws"]) ? (Secure ? @"wss" : @"ws") : ServiceScheme;
    BuildingLocalURL = true;
    NSURL* Local;
    if ([NSURLComponents respondsToSelector:@selector(componentsWithURL:resolvingAgainstBaseURL:)]) {
        NSURLComponents* Components = [NSURLComponents componentsWithURL:URL resolvingAgainstBaseURL:NO];
        Components.scheme = TargetScheme;
        Components.host = ServiceHost;
        Components.port = ServicePort;
        Local = Components.URL;
    } else {
        Local = RewriteWithoutURLComponents(Class, Selector, URL, TargetScheme);
    }
    BuildingLocalURL = false;
    return Local ?: URL;
}

__attribute__((constructor)) static void InstallLocalServices()
{
    @autoreleasepool {
        ServicePort = [NSNumber numberWithUnsignedShort:3551];
        ReadServiceURL();
        Method URLMethod = class_getClassMethod([NSURL class], @selector(URLWithString:));
        OriginalURLWithString = reinterpret_cast<decltype(OriginalURLWithString)>(method_getImplementation(URLMethod));
        method_setImplementation(URLMethod, reinterpret_cast<IMP>(LocalURLWithString));
        Method Observer = class_getInstanceMethod([NSNotificationCenter class], @selector(addObserverForName:object:queue:usingBlock:));
        OriginalAddObserver = reinterpret_cast<decltype(OriginalAddObserver)>(method_getImplementation(Observer));
        method_setImplementation(Observer, reinterpret_cast<IMP>(LocalAddObserver));
        fprintf(stderr, "[LocalLobby] Mac HTTP services redirected to %s://%s%s%s\n", ServiceScheme.UTF8String, ServiceHost.UTF8String,
            ServicePort ? ":" : "", ServicePort ? ServicePort.stringValue.UTF8String : "");
    }
}
