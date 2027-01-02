// Send only the number and date columns to the parent process.
import Foundation
import Vision

struct Cell: Encodable {
    let text: String
    let x: Double
    let y: Double
}

do {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["ja-JP", "en-US"]
    request.usesLanguageCorrection = false
    let image = URL(fileURLWithPath: CommandLine.arguments[1])
    try VNImageRequestHandler(url: image, options: [:]).perform([request])
    let cells = (request.results ?? []).compactMap { observation -> Cell? in
        let box = observation.boundingBox
        guard let top = observation.topCandidates(1).first,
              box.width < 0.14,
              (0.075...0.135).contains(box.minX) || (0.59...0.74).contains(box.minX),
              top.string.range(of: #"^[令和年月日0-9０-９\s]+$"#, options: .regularExpression) != nil
        else { return nil }
        return Cell(text: top.string, x: box.minX, y: 1 - box.maxY)
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(cells))
} catch {
    FileHandle.standardError.write(Data("Vision recognition failed\n".utf8))
    exit(1)
}
