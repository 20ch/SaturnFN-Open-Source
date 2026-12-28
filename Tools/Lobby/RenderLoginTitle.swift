// macOS build helper. Emit a white SATURN wordmark's alpha mask, top row first.
import Foundation
import CoreGraphics
import CoreText

let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let provider = CGDataProvider(url: url as CFURL), let face = CGFont(provider) else {
    fatalError("Cannot load the Saturn title font")
}
let font = CTFontCreateWithGraphicsFont(face, 256, nil, nil)
let text = Array("SATURN".utf16)
var glyphs = [CGGlyph](repeating: 0, count: text.count)
precondition(CTFontGetGlyphsForCharacters(font, text, &glyphs, text.count))
let path = CGMutablePath()
var x: CGFloat = 0
for glyph in glyphs {
    let outline = CTFontCreatePathForGlyph(font, glyph, nil)!
    let box = outline.boundingBoxOfPath
    path.addPath(outline, transform: CGAffineTransform(translationX: x - box.minX, y: 0))
    x += box.width + 9
}
let bounds = path.boundingBoxOfPath
let ctx = CGContext(data: nil, width: 1024, height: 256, bitsPerComponent: 8, bytesPerRow: 1024,
                    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)!
ctx.translateBy(x: 512, y: 128)
ctx.scaleBy(x: 982 / bounds.width, y: 226 / bounds.height)
ctx.translateBy(x: -bounds.midX, y: -bounds.midY)
ctx.addPath(path)
ctx.setFillColor(gray: 1, alpha: 1)
ctx.fillPath()
FileHandle.standardOutput.write(Data(bytes: ctx.data!, count: 1024 * 256))
