import AppKit
import UniformTypeIdentifiers
import Vision
import ImageIO
import zlib

// Runs in a short-lived helper, separately from the live Bluetooth connection.
enum EQImport {
    static func run(file: String?) {
        let url: URL
        if let file {
            url = URL(fileURLWithPath: file)
        } else {
            let app = NSApplication.shared
            app.setActivationPolicy(.accessory)
            app.activate(ignoringOtherApps: true)
            let panel = NSOpenPanel()
            panel.title = "Import Nothing X EQ"
            panel.prompt = "Preview"
            panel.allowedContentTypes = [.image]
            guard panel.runModal() == .OK, let selected = panel.url else { return }
            url = selected
        }
        do {
            let data = try decode(url)
            print(data.base64EncodedString())
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }

    private static func decode(_ url: URL) throws -> Data {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values.isRegularFile == true, let size = values.fileSize, size <= 24_000_000,
              let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
            throw failure("Choose an EQ image smaller than 24 MB.")
        }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 2400]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            throw failure("This image could not be opened.")
        }
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        try VNImageRequestHandler(cgImage: image).perform([request])
        let codes = request.results ?? []
        guard codes.count == 1, let text = codes[0].payloadStringValue, text.utf8.count <= 4096,
              let compressed = Data(base64Encoded: text), !compressed.isEmpty else {
            throw failure("Choose an image containing one Nothing X EQ QR code.")
        }
        // Hardware profiles are a few hundred bytes. Bound the decompressed input as well.
        var unpacked = Data(count: 4096)
        var stream = z_stream()
        guard inflateInit2_(&stream, 15 + 16, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw failure("Could not open the compressed EQ.")
        }
        defer { inflateEnd(&stream) }
        let status = compressed.withUnsafeBytes { (input: UnsafeRawBufferPointer) in
            unpacked.withUnsafeMutableBytes { (output: UnsafeMutableRawBufferPointer) in
                stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: UInt8.self).baseAddress)
                stream.avail_in = uInt(input.count)
                stream.next_out = output.bindMemory(to: UInt8.self).baseAddress
                stream.avail_out = uInt(output.count)
                return inflate(&stream, Z_FINISH)
            }
        }
        guard status == Z_STREAM_END, stream.avail_in == 0, stream.total_out > 0 else {
            throw failure("This QR code does not contain a supported compressed EQ.")
        }
        return unpacked.prefix(Int(stream.total_out))
    }

    private static func failure(_ message: String) -> NSError {
        NSError(domain: "EQImport", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
