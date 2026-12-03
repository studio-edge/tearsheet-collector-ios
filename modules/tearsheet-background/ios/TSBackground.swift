import CryptoKit
import Foundation
import UIKit

enum TSBgError: Error, LocalizedError {
    case badUrl
    case missingFile(String)
    var errorDescription: String? {
        switch self {
        case .badUrl: return "The address is not valid."
        case .missingFile(let p): return "The file is missing: \(p)"
        }
    }
}

/// Background URLSession transfers (download and upload) with a shared container.
/// Every finished task writes one result file `bg/results/<sha256 of key>.json` in the App Group,
/// so the result survives an app end and a restart. JavaScript reads it with `getResult` and removes it with `consume`.
/// A task is found again by its `taskDescription` (= the key), so a second `start` with the same key never starts a second task.
final class TSBackground: NSObject, URLSessionDownloadDelegate, URLSessionDataDelegate {
    static let shared = TSBackground()

    let group: (id: String, url: URL)? = BgAppGroup.resolve()
    static var mainIdentifier: String { (Bundle.main.bundleIdentifier ?? "app") + ".bg.main" }

    var onResult: ((String) -> Void)?

    private let lock = NSLock()
    private var sessions: [String: URLSession] = [:]
    private var bodies: [Int: Data] = [:]
    private var moved: [Int: Bool] = [:]
    private var moveError: [Int: String] = [:]
    private var handlers: [String: () -> Void] = [:]
    private var finished = Set<String>()
    private var jsReady = false
    private var bornAt: [String: Date] = [:]
    private var stateName = "unknown"

    /// Round 9: the state of the app as text, kept by the app delegate (readable from any queue).
    var appStateName: String {
        lock.lock()
        defer { lock.unlock() }
        return stateName
    }

    func setAppState(_ name: String) {
        lock.lock()
        stateName = name
        lock.unlock()
    }

    /// Round 9: short text of an upload key (the item id), for the log.
    private func shortKey(_ key: String) -> String {
        if let r = key.range(of: "/items/") {
            let rest = key[r.upperBound...]
            return String(rest.prefix(8))
        }
        return String(key.suffix(8))
    }

    // MARK: folders

    private func dir(_ name: String) -> URL {
        let base = group?.url ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let url = base.appendingPathComponent("bg", isDirectory: true).appendingPathComponent(name, isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func safe(_ key: String) -> String {
        SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func resultURL(_ key: String) -> URL { dir("results").appendingPathComponent(safe(key) + ".json") }
    private func destURL(_ key: String) -> URL { dir("dest").appendingPathComponent(safe(key) + ".txt") }

    static func fileURL(_ path: String) -> URL {
        if path.hasPrefix("file:"), let u = URL(string: path) { return u }
        return URL(fileURLWithPath: path)
    }

    // MARK: sessions

    func session(_ identifier: String) -> URLSession {
        lock.lock()
        defer { lock.unlock() }
        if let s = sessions[identifier] { return s }
        let cfg = URLSessionConfiguration.background(withIdentifier: identifier)
        cfg.isDiscretionary = false
        cfg.sessionSendsLaunchEvents = true
        cfg.waitsForConnectivity = true
        cfg.allowsCellularAccess = true
        cfg.timeoutIntervalForResource = 3 * 24 * 3600
        if let g = group { cfg.sharedContainerIdentifier = g.id }
        let s = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
        sessions[identifier] = s
        bornAt[identifier] = Date()
        return s
    }

    /// Round 7: make the sessions of the extensions again (identifier = extension bundle id + ".kick"). Two effects:
    /// the stored events of finished kick tasks arrive (see didCompleteWithError), and the log says how many kick tasks
    /// are still waiting. Called at the start and by the report.
    func probeKickSessions() {
        // Only while the app is in front: an extension and the app must not use one session at the same time.
        DispatchQueue.main.async { [weak self] in
            guard UIApplication.shared.applicationState != .background else { return }
            self?.probeKickSessionsNow()
        }
    }

    private func probeKickSessionsNow() {
        let plugins = Bundle.main.builtInPlugInsURL
        let urls = (plugins.flatMap { try? FileManager.default.contentsOfDirectory(at: $0, includingPropertiesForKeys: nil) }) ?? []
        for u in urls where u.pathExtension == "appex" {
            guard let id = Bundle(url: u)?.bundleIdentifier else { continue }
            let kickId = id + ".kick"
            let s = session(kickId)
            s.getAllTasks { tasks in
                let states = tasks.map { String($0.state.rawValue) }.joined(separator: ",")
                BgAppGroup.appendKickLog("probe \(kickId): \(tasks.count) task(s) known to iOS, states [\(states)] (0 running, 1 suspended, 2 cancelling, 3 completed)")
            }
        }
    }

    /// Called by the app delegate when iOS starts the app for finished background tasks.
    func attach(identifier: String, completion: @escaping () -> Void) {
        _ = session(identifier)
        lock.lock()
        handlers[identifier] = completion
        lock.unlock()
        // Safety: iOS wants the handler within about 30 s.
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { [weak self] in self?.release(identifier) }
    }

    private func release(_ identifier: String) {
        lock.lock()
        let h = handlers.removeValue(forKey: identifier)
        lock.unlock()
        if let h = h { DispatchQueue.main.async { h() } }
    }

    /// JavaScript says it has read what it needs: give the handlers of finished sessions back to iOS.
    func releaseBackground() {
        lock.lock()
        jsReady = true
        let ids = Array(finished)
        lock.unlock()
        for id in ids { release(id) }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        guard let id = session.configuration.identifier else { return }
        lock.lock()
        finished.insert(id)
        let ready = jsReady
        lock.unlock()
        DispatchQueue.main.async { [weak self] in
            if ready {
                self?.release(id)
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 10) { self?.release(id) }
            }
        }
    }

    // MARK: start, read, cancel

    func start(kind: String, key: String, url: String, path: String, headers: [String: String]) async throws {
        if FileManager.default.fileExists(atPath: resultURL(key).path) { return }
        let s = session(Self.mainIdentifier)
        // A session that is just made gets the stored events of finished tasks first: wait a moment, so a finished task is
        // not started a second time (fix round 2).
        lock.lock()
        let born = bornAt[Self.mainIdentifier]
        lock.unlock()
        if let born = born, Date().timeIntervalSince(born) < 2 {
            try? await Task.sleep(nanoseconds: UInt64((2 - Date().timeIntervalSince(born)) * 1_000_000_000))
            if FileManager.default.fileExists(atPath: resultURL(key).path) { return }
        }
        let tasks = await s.allTasks
        for t in tasks where t.taskDescription == key && (t.state == .running || t.state == .suspended) { return }
        guard let remote = URL(string: url) else { throw TSBgError.badUrl }
        var req = URLRequest(url: remote)
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        if kind == "upload" {
            BgAppGroup.appendKickLog("upload handed to iOS: item \(shortKey(key)), app state \(appStateName)")
            let file = Self.fileURL(path)
            guard FileManager.default.fileExists(atPath: file.path) else { throw TSBgError.missingFile(path) }
            req.httpMethod = "PUT"
            let task = s.uploadTask(with: req, fromFile: file)
            task.taskDescription = key
            task.resume()
        } else {
            try? Self.fileURL(path).absoluteString.write(to: destURL(key), atomically: true, encoding: .utf8)
            let task = s.downloadTask(with: req)
            task.taskDescription = key
            task.resume()
        }
    }

    func getResult(_ key: String) -> String? {
        try? String(contentsOf: resultURL(key), encoding: .utf8)
    }

    func listResults() -> [String] {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir("results"), includingPropertiesForKeys: nil)) ?? []
        return files.compactMap { try? String(contentsOf: $0, encoding: .utf8) }
    }

    /// The Share Extension and the Safari extension read this file to start the background kick.
    /// Protection: readable after the first unlock (also while the phone is locked), never before.
    func writeAuth(_ text: String) -> Bool {
        let url = dir("").appendingPathComponent("auth.json")
        guard let data = text.data(using: .utf8) else { return false }
        let ok = (try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil
        // F13: the token file is not part of a backup (the Keychain copy is "this device only" too).
        excludeFromBackup(url)
        excludeFromBackup(dir(""))
        return ok
    }

    func excludeFromBackup(_ url: URL) {
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var target = url
        try? target.setResourceValues(values)
    }

    /// Fix round 2: move a file with FileManager (the JavaScript File.move was not trusted: the queue found no file after it).
    /// The target is replaced. Copy and remove when a plain move is refused.
    func moveFile(source: String, dest: String) throws {
        let from = Self.fileURL(source)
        let to = Self.fileURL(dest)
        let fm = FileManager.default
        // /var and /private/var name the same folder: compare the paths with links resolved, never remove the file that is moved
        if from.resolvingSymlinksInPath().standardizedFileURL.path == to.resolvingSymlinksInPath().standardizedFileURL.path { return }
        try? fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
        if fm.fileExists(atPath: to.path) { try? fm.removeItem(at: to) }
        do {
            try fm.moveItem(at: from, to: to)
        } catch {
            try fm.copyItem(at: from, to: to)
            try? fm.removeItem(at: from)
        }
        guard fm.fileExists(atPath: to.path) else { throw TSBgError.missingFile(dest) }
    }

    /// F14: copy bytes [offset, offset+length) of a file to another file in 1 MB steps (no big array in JavaScript).
    func sliceFile(source: String, offset: Int64, length: Int64, dest: String) throws {
        let src = Self.fileURL(source)
        let out = Self.fileURL(dest)
        try? FileManager.default.createDirectory(at: out.deletingLastPathComponent(), withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: out.path, contents: nil)
        let reader = try FileHandle(forReadingFrom: src)
        let writer = try FileHandle(forWritingTo: out)
        defer {
            try? reader.close()
            try? writer.close()
        }
        try reader.seek(toOffset: UInt64(offset))
        var left = length
        while left > 0 {
            let want = Int(min(Int64(1_048_576), left))
            guard let chunk = try reader.read(upToCount: want), !chunk.isEmpty else { break }
            try writer.write(contentsOf: chunk)
            left -= Int64(chunk.count)
        }
    }

    func clearAuth() {
        try? FileManager.default.removeItem(at: dir("").appendingPathComponent("auth.json"))
    }

    func consume(_ key: String) {
        try? FileManager.default.removeItem(at: resultURL(key))
        try? FileManager.default.removeItem(at: destURL(key))
    }

    func cancel(_ key: String) async {
        let s = session(Self.mainIdentifier)
        for t in await s.allTasks where t.taskDescription == key { t.cancel() }
    }

    // MARK: delegate

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        var b = bodies[dataTask.taskIdentifier] ?? Data()
        if b.count < 65_536 { b.append(data.prefix(65_536 - b.count)) }
        bodies[dataTask.taskIdentifier] = b
        lock.unlock()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let key = downloadTask.taskDescription, !key.hasPrefix("kick:") else { return }
        let code = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else { return }
        let fm = FileManager.default
        guard let text = try? String(contentsOf: destURL(key), encoding: .utf8) else {
            lock.lock()
            moveError[downloadTask.taskIdentifier] = "no target path"
            lock.unlock()
            return
        }
        let dest = Self.fileURL(text)
        try? fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? fm.removeItem(at: dest)
        do {
            try fm.moveItem(at: location, to: dest)
            lock.lock()
            moved[downloadTask.taskIdentifier] = true
            lock.unlock()
        } catch {
            lock.lock()
            moveError[downloadTask.taskIdentifier] = error.localizedDescription
            lock.unlock()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let d = task.taskDescription, d.hasPrefix("kick:") {
            // Round 7: the kick request of the Share Extension ended. This line shows that iOS ran it, and in which process state.
            let code = (task.response as? HTTPURLResponse)?.statusCode ?? 0
            let sid = session.configuration.identifier ?? "?"
            let why = error?.localizedDescription ?? "none"
            DispatchQueue.main.async {
                BgAppGroup.appendKickLog("kick task ended in the app: session \(sid), HTTP \(code), error \(why), app state \(UIApplication.shared.applicationState.rawValue)")
            }
            return
        }
        guard let key = task.taskDescription, !key.hasPrefix("kick:") else { return }
        let id = task.taskIdentifier
        lock.lock()
        let body = bodies.removeValue(forKey: id)
        let didMove = moved.removeValue(forKey: id) ?? false
        let mvErr = moveError.removeValue(forKey: id)
        lock.unlock()
        let isDownload = task is URLSessionDownloadTask
        let http = task.response as? HTTPURLResponse
        var r: [String: Any] = [
            "key": key,
            "kind": isDownload ? "download" : "upload",
            "status": http?.statusCode ?? 0,
            "finishedAt": Int64(Date().timeIntervalSince1970 * 1000),
            "appState": appStateName,
        ]
        if !isDownload {
            BgAppGroup.appendKickLog("upload ended: item \(shortKey(key)), HTTP \(http?.statusCode ?? 0), app state \(appStateName)")
        }
        if let ct = http?.value(forHTTPHeaderField: "Content-Type") { r["contentType"] = ct }
        if let ra = http?.value(forHTTPHeaderField: "Retry-After") { r["retryAfter"] = ra }
        if let body = body, let text = String(data: body, encoding: .utf8) { r["body"] = text }
        if let e = error as NSError? {
            r["error"] = e.localizedDescription
            r["errorCode"] = e.code
            r["cancelled"] = (e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled)
        } else if isDownload, let code = http?.statusCode, (200..<300).contains(code), !didMove {
            r["error"] = "The downloaded file could not be stored: \(mvErr ?? "unknown")"
            r["errorCode"] = -1
        }
        guard JSONSerialization.isValidJSONObject(r),
              let data = try? JSONSerialization.data(withJSONObject: r),
              let text = String(data: data, encoding: .utf8) else { return }
        try? data.write(to: resultURL(key), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        onResult?(text)
    }
}
