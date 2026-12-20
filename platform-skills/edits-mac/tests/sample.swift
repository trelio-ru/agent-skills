import AVFoundation
import CoreVideo
import Foundation

// Generate a tiny silent portrait source entirely inside the test directory.
// This avoids shipping video bytes, codecs from npm or actual user footage.
let path = URL(fileURLWithPath: CommandLine.arguments[1])
let writer = try AVAssetWriter(outputURL: path, fileType: .mov)
let video = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 180, AVVideoHeightKey: 320,
])
let pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
    kCVPixelBufferWidthKey as String: 180, kCVPixelBufferHeightKey as String: 320,
])
writer.add(video)
guard writer.startWriting() else { exit(1) }
writer.startSession(atSourceTime: .zero)
for i in 0..<10 {
    while !video.isReadyForMoreMediaData {
        if writer.status != .writing { exit(2) }
        Thread.sleep(forTimeInterval: 0.01)
    }
    var frame: CVPixelBuffer?
    guard let pool = pixels.pixelBufferPool,
          CVPixelBufferPoolCreatePixelBuffer(nil, pool, &frame) == kCVReturnSuccess,
          let buffer = frame else { exit(3) }
    CVPixelBufferLockBaseAddress(buffer, [])
    memset(CVPixelBufferGetBaseAddress(buffer), Int32(24 * i), CVPixelBufferGetDataSize(buffer))
    CVPixelBufferUnlockBaseAddress(buffer, [])
    guard pixels.append(buffer, withPresentationTime: CMTime(value: Int64(i), timescale: 10)) else { exit(4) }
}
video.markAsFinished()
writer.endSession(atSourceTime: CMTime(value: 1, timescale: 1))
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
guard writer.status == .completed else { exit(5) }
