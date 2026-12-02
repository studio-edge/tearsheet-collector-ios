import Foundation

/// "Share and forget": after the record is written, the extension starts ONE small background request
/// (GET /v1/phone/me with the phone token). When it ends, iOS starts the containing app in the background
/// (handleEventsForBackgroundURLSession), and the app reads the record and does the whole upload chain.
/// The extension has no other network code: no upload, no link work.
///
/// The phone token is read from bg/auth.json in the App Group. The app writes that file when it pairs
/// (file protection: complete until first user authentication, so it is readable while the phone is locked).
/// A Keychain access group was not used: a sideloaded app is re-signed with a new team ID, and a shared
/// Keychain group would need an entitlement that a free Apple ID may not give (GUESS, not tested).
enum BackgroundKick {
    private final class Delegate: NSObject, URLSessionDownloadDelegate {
        let groupURL: URL
        init(groupURL: URL) { self.groupURL = groupURL }
        func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
        // Round 7: only reached when the extension is still alive at the end of the request.
        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            let code = (task.response as? HTTPURLResponse)?.statusCode ?? 0
            BackgroundKick.appendLog(groupURL, "kick task ended in the extension: HTTP " + String(code) + ", error " + (error?.localizedDescription ?? "none"))
        }
    }

    /// Round 7: keep the session object alive after fire() returns (a local session may be released before iOS has taken the task).
    private static var keep: [URLSession] = []

    /// Round 6: one line per event in bg/kick.log (tail shown in Diagnostics), to see whether iOS starts the app after a share.
    static func appendLog(_ group: URL, _ text: String) {
        let url = group.appendingPathComponent("bg/kick.log")
        let line = ISO8601DateFormatter().string(from: Date()) + " " + text + "\n"
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let h = try? FileHandle(forWritingTo: url) {
            h.seekToEndOfFile()
            h.write(Data(line.utf8))
            try? h.close()
        } else {
            try? Data(line.utf8).write(to: url)
        }
    }

    /// Returns a short word for the diagnostics: "started", "no-auth", "no-group".
    @discardableResult
    static func fire() -> String {
        guard let group = AppGroup.resolve() else { return "no-group" }
        let authURL = group.url.appendingPathComponent("bg/auth.json")
        guard let data = try? Data(contentsOf: authURL),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let server = object["serverUrl"] as? String,
              let token = object["token"] as? String, !token.isEmpty,
              let url = URL(string: server.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/v1/phone/me") else { return "no-auth" }
        let identifier = (Bundle.main.bundleIdentifier ?? "extension") + ".kick"
        let config = URLSessionConfiguration.background(withIdentifier: identifier)
        config.sharedContainerIdentifier = group.id
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.waitsForConnectivity = true
        let session = URLSession(configuration: config, delegate: Delegate(groupURL: group.url), delegateQueue: nil)
        keep.append(session)
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("1", forHTTPHeaderField: "X-TS-Inbox-V")
        let task = session.downloadTask(with: request)
        task.taskDescription = "kick:" + UUID().uuidString
        task.resume()
        appendLog(group.url, "kick started by \(Bundle.main.bundleIdentifier ?? "?")")
        return "started"
    }
}
