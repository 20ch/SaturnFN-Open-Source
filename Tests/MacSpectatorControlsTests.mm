// Check AppKit actions and the one-shot handoff without opening a game window.
#import "../Tools/Lobby/MacSpectatorControls.mm"
#include <cassert>
#include <cstdio>

int main() {
    @autoreleasepool {
        [NSApplication sharedApplication];
        assert(SpectatorEnglish(@"[Internationalization]\nCulture=en", @[@"-epiclocale=fr"]));
        assert(SpectatorEnglish(@"[Internationalization]\r\nCulture = en-US", @[]));
        assert(!SpectatorEnglish(@"[Internationalization]\nCulture=en\nLanguage=fr", @[]));
        assert(!SpectatorEnglish(@"[Other]\nCulture=en", @[@"-epiclocale=fr"]));
        assert(SpectatorEnglish(nil, @[@"-epiclocale=en-GB"]));
        for (int en = 0; en <= 1; ++en) {
            SaturnSpectatorBar *view = [[SaturnSpectatorBar alloc] initWithFrame:NSMakeRect(0,0,267,42) english:en];
            assert([[(NSButton *)view.subviews[0] title] isEqualToString:en ? @"←  Previous" : @"←  Précédent"]);
            assert([[(NSButton *)view.subviews[1] title] isEqualToString:en ? @"Next  →" : @"Suivant  →"]);
        }
        SaturnSpectatorBar *bar = [[SaturnSpectatorBar alloc] initWithFrame:NSMakeRect(0,0,267,42)];
        assert(bar.subviews.count == 2);
        assert(FortMacSpectatorInput(true) == 0);
        [bar.subviews[0] performClick:nil];
        assert(FortMacSpectatorInput(true) == -1);
        assert(FortMacSpectatorInput(true) == 0);
        [bar.subviews[1] performClick:nil];
        assert(FortMacSpectatorInput(true) == 1);
        [bar.subviews[0] performClick:nil];
        assert(FortMacSpectatorInput(false) == 0);
        assert(FortMacSpectatorInput(true) == 0);
        puts("PASS: English and French titles, previous, next, single delivery and discarded input on exit");
    }
}
