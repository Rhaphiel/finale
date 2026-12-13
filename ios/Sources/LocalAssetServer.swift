import Foundation
import Network

final class LocalAssetServer {
    private let rootURL: URL
    private let queue = DispatchQueue(label: "community.rankfinale.assetserver", qos: .userInitiated)
    private var listener: NWListener?
    private(set) var port: UInt16 = 41893

    init(rootURL: URL) {
        self.rootURL = rootURL.standardizedFileURL
    }

    var entryURL: URL {
        URL(string: "http://127.0.0.1:\(port)/index.html")!
    }

    @discardableResult
    func start() -> Bool {
        if let existing = listener, case .ready = existing.state {
            return true
        }
        stop()

        // Current port first (preserves localStorage origin), then a few fallbacks with fast timeout
        // so launch can never stall the main thread if iPadOS/VPN blocks loopback listeners.
        let preferredPorts: [UInt16] = [port] + [41893, 41894, 41895, 41896].filter { $0 != port }
        for candidate in preferredPorts {
            let params = NWParameters.tcp
            params.allowLocalEndpointReuse = true
            guard let nwPort = NWEndpoint.Port(rawValue: candidate) else { continue }
            params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: nwPort)

            do {
                let newListener = try NWListener(using: params)
                let readySemaphore = DispatchSemaphore(value: 0)
                var didStart = false
                var signaled = false

                newListener.stateUpdateHandler = { state in
                    guard !signaled else { return }
                    switch state {
                    case .ready:
                        didStart = true
                        signaled = true
                        readySemaphore.signal()
                    case .waiting, .failed, .cancelled:
                        signaled = true
                        readySemaphore.signal()
                    default:
                        break
                    }
                }
                newListener.newConnectionHandler = { [weak self] conn in
                    self?.handleConnection(conn)
                }
                newListener.start(queue: queue)

                let waitResult = readySemaphore.wait(timeout: .now() + 0.45)
                if waitResult == .success && didStart {
                    self.port = candidate // written on the caller's (main) thread only
                    self.listener = newListener
                    return true
                }
                newListener.cancel()
            } catch {
                continue
            }
        }
        return false
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    private func handleConnection(_ conn: NWConnection) {
        conn.start(queue: queue)
        receiveHeaders(on: conn, buffer: Data())
    }

    private func receiveHeaders(on conn: NWConnection, buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, isComplete, error in
            guard let self = self else {
                conn.cancel()
                return
            }
            if error != nil {
                conn.cancel()
                return
            }
            var acc = buffer
            if let chunk = data, !chunk.isEmpty {
                acc.append(chunk)
            }
            let delimiter = Data("\r\n\r\n".utf8)
            if let range = acc.range(of: delimiter) {
                let headerData = acc.subdata(in: 0..<range.lowerBound)
                self.processRequest(headerData: headerData, on: conn)
                return
            }
            if isComplete || acc.count > 65536 {
                conn.cancel()
                return
            }
            self.receiveHeaders(on: conn, buffer: acc)
        }
    }

    private func processRequest(headerData: Data, on conn: NWConnection) {
        guard let raw = String(data: headerData, encoding: .utf8) else {
            sendSimple(status: "400 Bad Request", on: conn)
            return
        }
        let lines = raw.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else {
            sendSimple(status: "400 Bad Request", on: conn)
            return
        }
        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2 else {
            sendSimple(status: "400 Bad Request", on: conn)
            return
        }
        let method = String(parts[0]).uppercased()
        guard method == "GET" || method == "HEAD" else {
            sendSimple(status: "405 Method Not Allowed", on: conn)
            return
        }

        let targetRaw = String(parts[1])
        let pathOnly = targetRaw.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? "/"
        guard let decodedPath = pathOnly.removingPercentEncoding else {
            sendSimple(status: "400 Bad Request", on: conn)
            return
        }
        if !decodedPath.hasPrefix("/") || decodedPath.contains("\\") {
            sendSimple(status: "403 Forbidden", on: conn)
            return
        }

        let relPath = decodedPath == "/" ? "index.html" : String(decodedPath.dropFirst())
        let segments = relPath.split(separator: "/", omittingEmptySubsequences: false)
        if segments.isEmpty || segments.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) {
            sendSimple(status: "403 Forbidden", on: conn)
            return
        }

        let fileURL = rootURL.appendingPathComponent(relPath).standardizedFileURL
        guard fileURL.path.hasPrefix(rootURL.path + "/") || fileURL.path == rootURL.path else {
            sendSimple(status: "403 Forbidden", on: conn)
            return
        }

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDir), !isDir.boolValue else {
            sendSimple(status: "404 Not Found", on: conn)
            return
        }

        guard let attrs = try? FileManager.default.attributesOfItem(atPath: fileURL.path),
              let totalNum = attrs[.size] as? NSNumber else {
            sendSimple(status: "500 Internal Server Error", on: conn)
            return
        }
        let total = totalNum.int64Value

        var rangeHeader: String?
        for line in lines.dropFirst() {
            if let colon = line.firstIndex(of: ":") {
                let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                if key == "range" {
                    rangeHeader = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                    break
                }
            }
        }

        let mime = Self.mimeType(for: fileURL.pathExtension.lowercased())
        var start: Int64 = 0
        var end: Int64 = max(0, total - 1)
        var statusLine = "HTTP/1.1 200 OK"
        var extraHeaders = ""

        if let rangeValue = rangeHeader, rangeValue.hasPrefix("bytes="), total > 0 {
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
                    let resp = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */\(total)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    sendFinal(Data(resp.utf8), on: conn)
                    return
                }
                statusLine = "HTTP/1.1 206 Partial Content"
                extraHeaders = "Content-Range: bytes \(start)-\(end)/\(total)\r\n"
            }
        }

        let contentLength: Int64 = total == 0 ? 0 : (end - start + 1)
        let headerString =
            "\(statusLine)\r\n" +
            "Content-Type: \(mime)\r\n" +
            "Accept-Ranges: bytes\r\n" +
            extraHeaders +
            "Content-Length: \(contentLength)\r\n" +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n\r\n"

        if method == "HEAD" || contentLength == 0 {
            sendFinal(Data(headerString.utf8), on: conn)
            return
        }

        guard let handle = try? FileHandle(forReadingFrom: fileURL) else {
            sendSimple(status: "500 Internal Server Error", on: conn)
            return
        }
        do {
            try handle.seek(toOffset: UInt64(start))
        } catch {
            try? handle.close()
            sendSimple(status: "500 Internal Server Error", on: conn)
            return
        }

        conn.send(content: Data(headerString.utf8), contentContext: .defaultMessage, isComplete: false, completion: .contentProcessed { [weak self] err in
            if err != nil {
                try? handle.close()
                conn.cancel()
                return
            }
            self?.streamBody(handle: handle, remaining: contentLength, on: conn)
        })
    }

    private func streamBody(handle: FileHandle, remaining: Int64, on conn: NWConnection) {
        if remaining <= 0 {
            try? handle.close()
            finishConnection(conn)
            return
        }
        let chunkSize = Int(min(remaining, 262144))
        let chunk: Data
        do {
            chunk = try handle.read(upToCount: chunkSize) ?? Data()
        } catch {
            try? handle.close()
            conn.cancel()
            return
        }
        if chunk.isEmpty {
            try? handle.close()
            finishConnection(conn)
            return
        }
        let nextRemaining = remaining - Int64(chunk.count)
        let isLast = nextRemaining <= 0
        conn.send(
            content: chunk,
            contentContext: isLast ? .finalMessage : .defaultMessage,
            isComplete: isLast,
            completion: .contentProcessed { [weak self] err in
                if err != nil {
                    try? handle.close()
                    conn.cancel()
                    return
                }
                if isLast {
                    try? handle.close()
                    self?.waitPeerCloseThenCancel(conn)
                    return
                }
                self?.streamBody(handle: handle, remaining: nextRemaining, on: conn)
            }
        )
    }

    private func finishConnection(_ conn: NWConnection) {
        conn.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { [weak self] _ in
            self?.waitPeerCloseThenCancel(conn)
        })
    }

    private func waitPeerCloseThenCancel(_ conn: NWConnection) {
        // Allow iOS URLSession / AVFoundation to drain the loopback socket cleanly before tearing down (avoids TCP RST truncation on MP3/MP4!)
        conn.receive(minimumIncompleteLength: 1, maximumLength: 1) { _, _, _, _ in
            conn.cancel()
        }
        queue.asyncAfter(deadline: .now() + 2.5) {
            if conn.state != .cancelled {
                conn.cancel()
            }
        }
    }

    private func sendSimple(status: String, on conn: NWConnection) {
        let resp = "HTTP/1.1 \(status)\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        sendFinal(Data(resp.utf8), on: conn)
    }

    private func sendFinal(_ data: Data, on conn: NWConnection) {
        conn.send(content: data, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { [weak self] _ in
            self?.waitPeerCloseThenCancel(conn)
        })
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
