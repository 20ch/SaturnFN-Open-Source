#import <AppKit/AppKit.h>
#include <atomic>

// AppKit owns the controls. Only the game thread reads the current roster
// and sends the selection to the server. Never pass a game pointer to Cocoa.
static std::atomic<int> SpectatorDirection{0};

// The game can override the launcher's -epiclocale in GameUserSettings.ini.
static bool SpectatorEnglish(NSString *settings, NSArray<NSString *> *arguments) {
    NSCharacterSet *space = NSCharacterSet.whitespaceAndNewlineCharacterSet;
    NSString *language = nil, *culture = nil, *fallback = nil;
    bool international = false;
    for (NSString *raw in [settings componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet]) {
        NSString *line = [raw.lowercaseString stringByTrimmingCharactersInSet:space];
        if ([line hasPrefix:@"["]) international = [line isEqualToString:@"[internationalization]"];
        if (!international) continue;
        NSRange split = [line rangeOfString:@"="];
        if (split.location == NSNotFound) continue;
        NSString *key = [[line substringToIndex:split.location] stringByTrimmingCharactersInSet:space];
        NSString *value = [[line substringFromIndex:NSMaxRange(split)] stringByTrimmingCharactersInSet:space];
        if ([key isEqualToString:@"language"]) language = value;
        if ([key isEqualToString:@"culture"]) culture = value;
    }
    for (NSString *arg in arguments) {
        if ([arg.lowercaseString hasPrefix:@"-epiclocale="]) fallback = [arg substringFromIndex:12];
    }
    NSString *code = language.length ? language : (culture.length ? culture : fallback);
    if (!code.length) code = NSLocale.preferredLanguages.firstObject;
    return [[NSLocale componentsFromLocaleIdentifier:code ?: @"fr"][NSLocaleLanguageCode] isEqualToString:@"en"];
}

static bool SpectatorGameEnglish() {
    NSString *path = [@"~/Library/Preferences/FortniteGame/MacClient/GameUserSettings.ini" stringByExpandingTildeInPath];
    NSString *settings = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
    return SpectatorEnglish(settings, NSProcessInfo.processInfo.arguments);
}

__attribute__((visibility("hidden")))
@interface SaturnSpectatorBar : NSView
@property(nonatomic,strong) id keyMonitor;
@end

@implementation SaturnSpectatorBar
- (instancetype)initWithFrame:(NSRect)frame {
    return [self initWithFrame:frame english:SpectatorGameEnglish()];
}
- (instancetype)initWithFrame:(NSRect)frame english:(BOOL)english {
    if (!(self = [super initWithFrame:frame])) return nil;
    self.wantsLayer = YES;
    self.layer.backgroundColor = [NSColor colorWithRed:0.03 green:0.07 blue:0.17 alpha:0.93].CGColor;
    self.layer.cornerRadius = 10;
    for (int side = 0; side < 2; ++side) {
        NSString *title = english ? (side ? @"Next  →" : @"←  Previous")
                                  : (side ? @"Suivant  →" : @"←  Précédent");
        NSButton *button = [NSButton buttonWithTitle:title
                                            target:self action:@selector(choose:)];
        button.frame = NSMakeRect(5 + 129 * side, 4, 128, 34);
        button.tag = side ? 1 : -1;
        button.bordered = NO;
        button.font = [NSFont boldSystemFontOfSize:14];
        button.contentTintColor = NSColor.whiteColor;
        button.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
        [self addSubview:button];
    }
    return self;
}
- (void)choose:(NSButton *)sender {
    SpectatorDirection.store((int)sender.tag);
}
- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    if (self.keyMonitor) {
        [NSEvent removeMonitor:self.keyMonitor];
        self.keyMonitor = nil;
    }
    if (!self.window) return;
    __weak SaturnSpectatorBar *bar = self;
    self.keyMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *e) {
        NSWindow *w = bar.window;
        if (!w || e.window != w || !w.isKeyWindow || [w.firstResponder isKindOfClass:NSText.class] ||
            (e.modifierFlags & (NSEventModifierFlagCommand|NSEventModifierFlagOption|NSEventModifierFlagControl|NSEventModifierFlagShift)) ||
            (e.keyCode != 123 && e.keyCode != 124)) return e;
        if (!e.isARepeat) SpectatorDirection.store(e.keyCode == 123 ? -1 : 1);
        return nil;
    }];
}
@end

extern "C" __attribute__((visibility("hidden"))) int FortMacSpectatorInput(bool Show) {
    static bool Visible = false;
    if (!Show && !Visible) return 0;
    Visible = Show;
    static std::atomic<bool> Wanted{false}, Queued{false};
    Wanted.store(Show);
    if (!Queued.exchange(true)) dispatch_async(dispatch_get_main_queue(), ^{
        Queued.store(false);
        static SaturnSpectatorBar *bar;
        NSView *view = Wanted.load() ? NSApp.mainWindow.contentView : nil;
        if (!view || view.bounds.size.width < 280 || view.bounds.size.height < 200) {
            [bar removeFromSuperview];
            bar = nil;
            SpectatorDirection.store(0);
            return;
        }
        if (!bar) bar = [[SaturnSpectatorBar alloc] initWithFrame:NSMakeRect(0,0,267,42)];
        if (bar.superview != view) {
            [bar removeFromSuperview];
            [view addSubview:bar positioned:NSWindowAbove relativeTo:nil];
        }
        NSRect bounds = view.bounds;
        [bar setFrameOrigin:NSMakePoint(round(NSMidX(bounds)-133.5),
            view.isFlipped ? NSMinY(bounds)+86 : NSMaxY(bounds)-128)];
    });
    const int Direction = SpectatorDirection.exchange(0);
    return Show ? Direction : 0;
}
