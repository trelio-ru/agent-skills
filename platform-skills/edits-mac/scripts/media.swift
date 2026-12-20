import AVFoundation
import AppKit
import Foundation

// Decode only the source named by the user. Keep paths and timestamps off
// the command line. The parent owns the new private preview directory.
struct Request: Decodable {
    let path: String
    let directory: String?
    let times: [Double]
}

func inspect(_ input: Request) throws {
    let asset = AVURLAsset(url: URL(fileURLWithPath: input.path))
    guard let track = asset.tracks(withMediaType: .video).first else { exit(2) }
    let duration = CMTimeGetSeconds(asset.duration)
    guard duration.isFinite && duration > 0 else { exit(2) }
    // Report presentation dimensions. A phone often stores portrait footage
    // as landscape pixels with a track transform, including a translation.
    let rect = CGRect(origin: .zero, size: track.naturalSize).applying(track.preferredTransform)
    var result: [String: Any] = [
        "durationSeconds": duration, "width": Int(rect.width.rounded()),
        "height": Int(rect.height.rounded()), "audioTracks": asset.tracks(withMediaType: .audio).count
    ]
    if let dir = input.directory {
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 960, height: 960)
        generator.requestedTimeToleranceBefore = .zero
        generator.requestedTimeToleranceAfter = .zero
        var frames: [[String: Any]] = []
        for (index, time) in input.times.enumerated() {
            guard time >= 0 && time < duration else { exit(3) }
            try autoreleasepool {
                var actual = CMTime.zero
                let image = try generator.copyCGImage(at: CMTime(seconds: time, preferredTimescale: 60000), actualTime: &actual)
                let bitmap = NSBitmapImageRep(cgImage: image)
                guard let png = bitmap.representation(using: .png, properties: [:]) else { exit(4) }
                let file = URL(fileURLWithPath: dir).appendingPathComponent("frame-\(index).png")
                try png.write(to: file, options: .withoutOverwriting)
                frames.append(["requested": time, "seconds": CMTimeGetSeconds(actual), "path": file.path])
            }
        }
        result["frames"] = frames
    }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
}

do {
    let bytes = FileHandle.standardInput.readDataToEndOfFile()
    try inspect(JSONDecoder().decode(Request.self, from: bytes))
} catch {
    // Do not print decoder diagnostics containing media metadata.
    exit(4)
}
