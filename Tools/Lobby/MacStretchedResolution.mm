#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include <cstdio>
#include <cstdlib>

namespace {
// Keep the physical window on the desktop mode. Give its content a separate
// coordinate space so AppKit scales each axis independently, including Retina.
void FitGame(NSWindow *window, NSSize pixels)
{
    NSView *view = window.contentView;
    if (!window.visible || window.miniaturized || !window.screen ||
        ![view isKindOfClass:NSClassFromString(@"FMetalView")] ||
        ![view.layer isKindOfClass:CAMetalLayer.class]) return;
    CAMetalLayer *metal = (CAMetalLayer *)view.layer;
    NSRect screen = window.screen.frame;
    if (!(window.styleMask & NSWindowStyleMaskFullScreen)) {
        // Only the presentation window is changing. Forwarding this resize
        // to UE would replace the requested render target with the desktop size.
        if (window.styleMask != NSWindowStyleMaskBorderless || !NSEqualRects(window.frame, screen)) {
            id<NSWindowDelegate> delegate = window.delegate;
            @try {
                window.delegate = nil;
                if (window.styleMask != NSWindowStyleMaskBorderless) window.styleMask = NSWindowStyleMaskBorderless;
                [window setFrame:screen display:YES];
            } @finally {
                window.delegate = delegate;
            }
        }
        if (window.keyWindow && NSApp.active && !(NSApp.presentationOptions & NSApplicationPresentationAutoHideMenuBar))
            NSApp.presentationOptions = NSApplicationPresentationAutoHideDock | NSApplicationPresentationAutoHideMenuBar;
    }
    NSView *container = view.superview;
    if (!container) return;
    CGFloat scale = MAX(1.0, metal.contentsScale);
    NSRect logical = NSMakeRect(0, 0, pixels.width / scale, pixels.height / scale);
    if (NSEqualRects(container.bounds, logical) && NSEqualRects(view.frame, logical) &&
        CGSizeEqualToSize(metal.drawableSize, pixels) && [metal.contentsGravity isEqualToString:kCAGravityResize]) return;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    container.bounds = logical;
    view.frame = logical;
    metal.contentsGravity = kCAGravityResize;
    metal.drawableSize = pixels;
    [CATransaction commit];
    NSLog(@"[SaturnDisplay] %@ -> %@", NSStringFromSize(metal.drawableSize),
          NSStringFromRect([window convertRectToScreen:[view convertRect:view.bounds toView:nil]]));
}
}

__attribute__((constructor)) static void InstallStretchedResolution()
{
    const char *value = std::getenv("SATURN_STRETCHED_RESOLUTION");
    int width, height;
    char extra;
    if (!value || std::sscanf(value, "%4dx%4d%c", &width, &height, &extra) != 2 ||
        width < 640 || width > 7680 || height < 480 || height > 4320) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSTimer scheduledTimerWithTimeInterval:0.5 repeats:YES block:^(NSTimer *) {
            for (NSWindow *window in NSApp.windows) FitGame(window, NSMakeSize(width, height));
        }];
    });
}
