import AppKit
import AVFoundation
import ScreenCaptureKit

// ScreenCaptureKit is always restricted to one Fortnite window. No display or audio fallback.
final class VideoSink: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "fn.saturn.video")
    private let writer: AVAssetWriter
    private let input: AVAssetWriterInput
    private var started = false
    private var closing = false
    private var frames = 0

    init(url: URL) throws {
        writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: 854, AVVideoHeightKey: 480,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 850000,
                AVVideoExpectedSourceFrameRateKey: 15,
                AVVideoMaxKeyFrameIntervalKey: 30,
                AVVideoAllowFrameReorderingKey: false
            ]
        ])
        super.init()
        input.expectsMediaDataInRealTime = true
        guard writer.canAdd(input) else { throw CocoaError(.fileWriteUnknown) }
        writer.add(input)
        writer.shouldOptimizeForNetworkUse = true
        guard writer.startWriting() else { throw writer.error ?? CocoaError(.fileWriteUnknown) }
    }

    func append(_ frame: CMSampleBuffer) {
        guard !closing, frame.isValid, frame.imageBuffer != nil, input.isReadyForMoreMediaData else { return }
        if !started {
            writer.startSession(atSourceTime: frame.presentationTimeStamp)
            started = true
        }
        if input.append(frame) { frames += 1 }
        else if writer.status == .failed { finish() }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen,
              let info = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = info.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue else { return }
        append(sampleBuffer)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { queue.async { self.finish() } }

    func finish() {
        guard !closing else { return }
        closing = true
        guard frames > 0 && writer.status == .writing else { writer.cancelWriting(); exit(2) }
        input.markAsFinished()
        writer.finishWriting { exit(self.writer.status == .completed ? 0 : 3) }
    }
}

@main struct GameReplay {
    static func main() async {
        umask(0o077)
        let args = CommandLine.arguments
        if args.count == 2 && args[1] == "--permission" {
            exit(CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() ? 0 : 1)
        }
        do {
            if args.count >= 5 && args[1] == "--join" {
                let composition = AVMutableComposition()
                for item in args.dropFirst(3) {
                    let asset = AVURLAsset(url: URL(fileURLWithPath: item))
                    let duration = try await asset.load(.duration)
                    try composition.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: asset, at: composition.duration)
                }
                guard let export = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetPassthrough) else { exit(2) }
                export.outputURL = URL(fileURLWithPath: args[2])
                export.outputFileType = .mp4
                export.shouldOptimizeForNetworkUse = true
                await export.export()
                exit(export.status == .completed ? 0 : 3)
            }
            guard args.count == 3, let pid = Int32(args[1]), pid > 0,
                NSRunningApplication(processIdentifier: pid)?.executableURL?.lastPathComponent == "FortniteClient-Mac-Shipping",
                CGPreflightScreenCaptureAccess() else { exit(1) }
            let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
            let windows = content.windows.filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 &&
                $0.frame.width >= 320 && $0.frame.height >= 180 }
            guard let window = windows.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else { exit(1) }
            let config = SCStreamConfiguration()
            config.width = 854
            config.height = 480
            config.minimumFrameInterval = CMTime(value: 1, timescale: 15)
            config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
            config.showsCursor = false
            config.queueDepth = 3
            let sink = try VideoSink(url: URL(fileURLWithPath: args[2]))
            let capture = SCStream(filter: SCContentFilter(desktopIndependentWindow: window), configuration: config, delegate: sink)
            try capture.addStreamOutput(sink, type: .screen, sampleHandlerQueue: sink.queue)
            try await capture.startCapture()
            // EOF also stops recording if the launcher exits unexpectedly.
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                DispatchQueue.global().async { _ = readLine(); done.resume() }
            }
            try? await capture.stopCapture()
            sink.queue.async { sink.finish() }
            try await Task.sleep(nanoseconds: 15_000_000_000)
            exit(4)
        } catch { exit(2) }
    }
}
