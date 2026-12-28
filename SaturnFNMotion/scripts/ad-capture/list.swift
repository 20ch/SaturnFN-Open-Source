import Foundation
import AppKit
import ScreenCaptureKit
let app = NSApplication.shared
let sema = DispatchSemaphore(value: 0)
Task {
    let c = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    for w in c.windows where (w.owningApplication?.applicationName ?? "").contains("Fortnite") {
        print(w.windowID, Int(w.frame.width), Int(w.frame.height), w.isOnScreen, w.windowLayer, w.title ?? "")
    }
    sema.signal()
}
while sema.wait(timeout: .now()) == .timedOut { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
