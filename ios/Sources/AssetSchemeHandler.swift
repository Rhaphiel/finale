import Foundation
import WebKit

/// In-process WKURLSchemeHandler serving bundled game assets under `rankfinale://app/...`.
/// Uses zero TCP sockets and zero loopback networking, so iPadOS VPNs, proxies, Local Network
/// restrictions, or port conflicts can never cause a black screen on launch or after suspend.
///
/// File reads run on a background queue; all WKURLSchemeTask callbacks and stop-set checks
/// run strictly on the main thread to eliminate any `stop` vs `didFinish` WebKit race.
final class AssetSchemeHandler: NSObject, WKURLSchemeHandler {
    private let rootURL: URL
    private let ioQueue = DispatchQueue(label: "community.rankfinale.scheme.io", qos: .userInitiated)
    private var stoppedTasks = Set<ObjectIdentifier>()

    init(rootURL: URL) {
        self.rootURL = rootURL.standardizedFileURL
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let taskID = ObjectIdentifier(urlSchemeTask)
        let request = urlSchemeTask.request
        ioQueue.async { [weak self] in
            self?.serve(task: urlSchemeTask, taskID: taskID, request: request)
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        stoppedTasks.insert(ObjectIdentifier(urlSchemeTask))
    }

    private func deliverOnMain(taskID: ObjectIdentifier, _ body: @escaping () -> Void) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, !self.stoppedTasks.contains(taskID) else { return }
            body()
        }
    }

    private func finishOnMain(task: WKURLSchemeTask, taskID: ObjectIdentifier, response: HTTPURLResponse, data: Data? = nil) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.stoppedTasks.remove(taskID) != nil { return }
            task.didReceive(response)
            if let data = data, !data.isEmpty {
                task.didReceive(data)
            }
            task.didFinish()
        }
    }

    private func serve(task: WKURLSchemeTask, taskID: ObjectIdentifier, request: URLRequest) {
        guard let url = request.url else { return }

        let rawPath = url.path.isEmpty ? "/index.html" : url.path
        let relPath = rawPath == "/" ? "index.html" : String(rawPath.dropFirst())
        let segments = relPath.split(separator: "/", omittingEmptySubsequences: false)
        if segments.isEmpty || segments.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) {
            sendStatus(task: task, taskID: taskID, url: url, status: 403)
            return
        }

        let fileURL = rootURL.appendingPathComponent(relPath).standardizedFileURL
        guard fileURL.path.hasPrefix(rootURL.path + "/") || fileURL.path == rootURL.path else {
            sendStatus(task: task, taskID: taskID, url: url, status: 403)
            return
        }

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDir), !isDir.boolValue else {
            sendStatus(task: task, taskID: taskID, url: url, status: 404)
            return
        }

        guard let attrs = try? FileManager.default.attributesOfItem(atPath: fileURL.path),
              let totalNum = attrs[.size] as? NSNumber else {
            sendStatus(task: task, taskID: taskID, url: url, status: 500)
            return
        }
        let total = totalNum.int64Value
        let mime = Self.mimeType(for: fileURL.pathExtension.lowercased())

        var start: Int64 = 0
        var end: Int64 = max(0, total - 1)
        var statusCode = 200
        var headers: [String: String] = [
            "Content-Type": mime,
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
        ]

        if let rangeValue = request.value(forHTTPHeaderField: "Range"),
           rangeValue.hasPrefix("bytes="), total > 0 {
            let spec = String(rangeValue.dropFirst(6)).split(separator: ",").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
            if let dashIdx = spec.firstIndex(of: "-") {
                let left = String(spec[..<dashIdx])
                let right = String(spec[spec.index(after: dashIdx)...])
                var valid = false
                if left.isEmpty, let suffix = Int64(right), suffix > 0 {
                    start = max(0, total - suffix)
                    end = total - 1
                    valid = true
                } else if let s = Int64(left), s >= 0 {
                    start = s
                    if right.isEmpty {
                        end = total - 1
                        valid = true
                    } else if let e = Int64(right) {
                        end = min(total - 1, e)
                        valid = true
                    }
                }
                if !valid || start > end || start >= total {
                    headers["Content-Range"] = "bytes */\(total)"
                    headers["Content-Length"] = "0"
                    if let resp = HTTPURLResponse(url: url, statusCode: 416, httpVersion: "HTTP/1.1", headerFields: headers) {
                        finishOnMain(task: task, taskID: taskID, response: resp)
                    }
                    return
                }
                statusCode = 206
                headers["Content-Range"] = "bytes \(start)-\(end)/\(total)"
            }
        }

        let contentLength: Int64 = total == 0 ? 0 : (end - start + 1)
        headers["Content-Length"] = "\(contentLength)"

        guard let response = HTTPURLResponse(
            url: url,
            statusCode: statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        ) else {
            sendStatus(task: task, taskID: taskID, url: url, status: 500)
            return
        }

        let method = (request.httpMethod ?? "GET").uppercased()
        if method == "HEAD" || contentLength == 0 {
            finishOnMain(task: task, taskID: taskID, response: response)
            return
        }

        guard let handle = try? FileHandle(forReadingFrom: fileURL) else {
            sendStatus(task: task, taskID: taskID, url: url, status: 500)
            return
        }
        defer { try? handle.close() }
        do {
            try handle.seek(toOffset: UInt64(start))
        } catch {
            sendStatus(task: task, taskID: taskID, url: url, status: 500)
            return
        }

        // Small files (<= 2 MB: HTML/CSS/JS/images/fonts): deliver in one atomic main-thread hop.
        if contentLength <= 2_097_152 {
            let data = (try? handle.read(upToCount: Int(contentLength))) ?? Data()
            finishOnMain(task: task, taskID: taskID, response: response, data: data)
            return
        }

        // Larger media files (MP3 songs): stream in 512 KB chunks onto main thread.
        deliverOnMain(taskID: taskID) {
            task.didReceive(response)
        }
        var remaining = contentLength
        while remaining > 0 {
            let chunkSize = Int(min(remaining, 524288))
            let chunk: Data
            do {
                chunk = try handle.read(upToCount: chunkSize) ?? Data()
            } catch {
                DispatchQueue.main.async { [weak self] in
                    guard let self = self else { return }
                    if self.stoppedTasks.remove(taskID) != nil { return }
                    task.didFailWithError(error)
                }
                return
            }
            if chunk.isEmpty { break }
            deliverOnMain(taskID: taskID) {
                task.didReceive(chunk)
            }
            remaining -= Int64(chunk.count)
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.stoppedTasks.remove(taskID) != nil { return }
            task.didFinish()
        }
    }

    private func sendStatus(task: WKURLSchemeTask, taskID: ObjectIdentifier, url: URL, status: Int) {
        let headers = [
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Length": "0",
        ]
        if let resp = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) {
            finishOnMain(task: task, taskID: taskID, response: resp)
        }
    }

    private static func mimeType(for ext: String) -> String {
        switch ext {
        case "html", "htm": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "svg": return "image/svg+xml"
        case "woff2": return "font/woff2"
        case "otf": return "font/otf"
        case "ttf": return "font/ttf"
        case "mp3": return "audio/mpeg"
        case "ogg": return "audio/ogg"
        case "wav": return "audio/wav"
        case "mp4", "m4v": return "video/mp4"
        default: return "application/octet-stream"
        }
    }
}
