// Optional offline family demo adapter for macOS 26 with Apple Intelligence available.
// Every turn starts a new session. The app supplies its own scoped conversation.
import Foundation
import FoundationModels
import Vision
import ImageIO

struct Turn: Decodable {
    let instructions: String
    let prompt: String
}

@main
struct LocalModel {
    static func main() async throws {
        guard SystemLanguageModel.default.isAvailable else {
            throw NSError(domain: "Local model unavailable", code: 1)
        }
        if CommandLine.arguments.contains("--check") { return }
        if CommandLine.arguments.contains("--read-photo") {
            let bytes = FileHandle.standardInput.readDataToEndOfFile()
            guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 2048
                  ] as CFDictionary) else { return }
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.usesLanguageCorrection = true
            try VNImageRequestHandler(cgImage: image).perform([request])
            let lines = request.results?.compactMap { $0.topCandidates(1).first?.string } ?? []
            print(lines.joined(separator: " ").prefix(4001))
            return
        }
        let data = FileHandle.standardInput.readDataToEndOfFile()
        let turn = try JSONDecoder().decode(Turn.self, from: data)
        let session = LanguageModelSession(instructions: turn.instructions)
        let reply = try await session.respond(to: turn.prompt, options: GenerationOptions(sampling: .greedy, maximumResponseTokens: 120))
        print(reply.content)
    }
}
