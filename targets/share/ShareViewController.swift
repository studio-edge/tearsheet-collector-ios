import UIKit
import UniformTypeIdentifiers

/// Native, small share extension. It loads no React Native.
/// It writes every item it receives as record.json plus the files into
/// <App Group>/inbox/<record id>/ and then closes.
class ShareViewController: UIViewController {
    private let label = UILabel()
    private let lock = NSLock()
    private var attachmentRecords: [[String: Any]] = []
    private var started = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.systemBackground
        label.text = "Saving..."
        label.textAlignment = .center
        label.font = UIFont.preferredFont(forTextStyle: .headline)
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if started { return }
        started = true
        save()
    }

    private static func fileInfo(at target: URL, originalName: String) -> [String: Any] {
        let attributes = try? FileManager.default.attributesOfItem(atPath: target.path)
        let size = (attributes?[.size] as? NSNumber)?.int64Value ?? -1
        return ["name": target.lastPathComponent, "originalName": originalName, "size": size]
    }

    private func save() {
        guard let group = AppGroup.resolve() else {
            finish(message: "Not saved: no App Group\n\n" + AppGroup.triedSummary(), ok: false)
            return
        }
        let recordId = ShareViewController.makeRecordId()
        let recordDir = group.url.appendingPathComponent("inbox", isDirectory: true)
            .appendingPathComponent(recordId, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: recordDir, withIntermediateDirectories: true)
        } catch {
            finish(message: "Not saved: folder error", ok: false)
            return
        }

        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        var itemRecords: [[String: Any]] = []
        let dispatchGroup = DispatchGroup()
        var counter = 0

        for (itemIndex, item) in items.enumerated() {
            var itemRecord: [String: Any] = ["index": itemIndex]
            if let text = item.attributedContentText?.string { itemRecord["contentText"] = text }
            if let title = item.attributedTitle?.string { itemRecord["title"] = title }
            if let info = item.userInfo { itemRecord["userInfoKeys"] = info.keys.map { "\($0)" } }
            itemRecords.append(itemRecord)

            let providers = item.attachments ?? []
            for (attIndex, provider) in providers.enumerated() {
                counter += 1
                dispatchGroup.enter()
                handle(provider: provider, itemIndex: itemIndex, attachmentIndex: attIndex,
                       fileTag: String(counter), recordDir: recordDir) { [weak self] record in
                    if let self = self {
                        self.lock.lock()
                        self.attachmentRecords.append(record)
                        self.lock.unlock()
                    }
                    dispatchGroup.leave()
                }
            }
        }

        let groupId = group.id
        dispatchGroup.notify(queue: DispatchQueue.global(qos: .userInitiated)) { [weak self] in
            guard let self = self else { return }
            self.lock.lock()
            let attachments = self.attachmentRecords.sorted { first, second in
                let a = (first["itemIndex"] as? Int ?? 0, first["attachmentIndex"] as? Int ?? 0)
                let b = (second["itemIndex"] as? Int ?? 0, second["attachmentIndex"] as? Int ?? 0)
                return a < b
            }
            self.lock.unlock()
            let diag = AppGroup.writeDiagnostics(group: (groupId, group.url), extra: [
                "recordId": recordId,
                "attachmentCount": attachments.count,
                "typeIdentifiers": attachments.flatMap { $0["registeredTypeIdentifiers"] as? [String] ?? [] },
            ])
            let record: [String: Any] = [
                "diag": diag,
                "id": recordId,
                "savedAt": ISO8601DateFormatter().string(from: Date()),
                "extensionBundleId": Bundle.main.bundleIdentifier ?? "",
                "appGroup": groupId,
                "items": itemRecords,
                "attachments": attachments,
            ]
            let settings = AppGroup.loadSettings(groupURL: group.url)
            let text = attachments.compactMap { ($0["url"] as? String) ?? ($0["text"] as? String) }.joined(separator: " ")
            let hasInstagram = text.range(of: "instagram.com", options: .caseInsensitive) != nil
            // Round 9: the selection page of the app asks what to take; the extension form is not shown any more.
            let auto = true
            _ = settings
            _ = hasInstagram
            let fileCount = attachments.filter { $0["file"] != nil }.count
            let linkCount = attachments.count - fileCount
            let summary = "\(fileCount) file(s), \(linkCount) link(s)" + (hasInstagram ? " (Instagram)" : "")
            let catalog = CatalogCache.load(from: group.url)
            DispatchQueue.main.async {
                if auto {
                    self.writeRecord(record, mode: "auto", details: nil, to: recordDir)
                } else {
                    self.showForm(record: record, recordDir: recordDir, catalog: catalog, summary: summary)
                }
            }
        }
    }

    private func writeRecord(_ base: [String: Any], mode: String, details: SaveDetails?, to recordDir: URL) {
        var record = base
        record["mode"] = mode
        // Round 9: who is the host app? Private key, guarded (it may be nil on new iOS versions). Written to the record and the link.
        let host = ShareViewController.hostBundleId(self)
        if let id = host.id { record["hostBundleId"] = id }
        if let g = AppGroup.resolve()?.url { BackgroundKick.appendLog(g, "host-app: " + host.how) }
        // the flag tells the app that a selection page will claim this record (it holds the items until Save)
        let flag = recordDir.appendingPathComponent("interactive.flag")
        try? Data("1".utf8).write(to: flag)
        if let details = details { record["details"] = details.toDictionary() }
        var ok = false
        if JSONSerialization.isValidJSONObject(record),
           let data = try? JSONSerialization.data(withJSONObject: record, options: [.prettyPrinted, .sortedKeys]) {
            ok = (try? data.write(to: recordDir.appendingPathComponent("record.json"), options: .atomic)) != nil
        }
        for child in children {
            child.view.removeFromSuperview()
            child.removeFromParent()
        }
        guard ok else {
            finish(message: "Not saved: write error", ok: false)
            return
        }
        // The main way is to open the app now (round 8). The kick (a second way) is fired only when the app could not be opened.
        let groupURL = AppGroup.resolve()?.url
        var components = URLComponents()
        components.scheme = "tearsheetcollector"
        components.host = "share"
        components.queryItems = [
            URLQueryItem(name: "id", value: (record["id"] as? String) ?? ""),
            URLQueryItem(name: "src", value: ShareViewController.sourceHint(record)),
            URLQueryItem(name: "host", value: (record["hostBundleId"] as? String) ?? ""),
        ]
        guard let url = components.url, let groupURL = groupURL else {
            try? FileManager.default.removeItem(at: flag)
            let kick = BackgroundKick.fire()
            finish(message: kick == "no-auth" ? "Kept on this phone. Open TEARSHEET Collector and pair to send it." : "Saved. Open TEARSHEET Collector to send.", ok: true)
            return
        }
        label.text = "Opening TEARSHEET Collector..."
        AppOpener.open(url, from: self, groupURL: groupURL) { [weak self] opened in
            if opened {
                self?.finish(message: "Opening TEARSHEET Collector...", ok: true, delay: 0.1)
            } else {
                // F12: with no pairing the item is kept on the phone and waits; say so.
                try? FileManager.default.removeItem(at: flag)
                let kick = BackgroundKick.fire()
                let text = kick == "no-auth" ? "Kept on this phone. Open TEARSHEET Collector and pair to send it." : "Saved. Open TEARSHEET Collector to send."
                self?.finish(message: text, ok: true)
            }
        }
    }

    /// The bundle id of the host app (the app he shared from). Private keys, each guarded by responds(to:); returns how it went for the log.
    static func hostBundleId(_ vc: UIViewController) -> (id: String?, how: String) {
        var notes: [String] = []
        let candidates: [(String, NSObject?)] = [("vc", vc), ("ctx", vc.extensionContext), ("parent", vc.parent)]
        for (label, object) in candidates {
            guard let object = object else { notes.append(label + ": none"); continue }
            for key in ["_hostBundleID", "hostBundleID", "_hostApplicationBundleIdentifier"] {
                if object.responds(to: NSSelectorFromString(key)) {
                    if let value = object.value(forKey: key) as? String, !value.isEmpty, value != "<null>" {
                        return (value, label + "." + key + " = " + value)
                    }
                    notes.append(label + "." + key + ": empty")
                } else {
                    notes.append(label + "." + key + ": no selector")
                }
            }
        }
        return (nil, "not found (" + notes.joined(separator: "; ") + ")")
    }

    /// Where the person came from, as far as the shared items say (no private API): an instagram.com link = Instagram,
    /// a picture or video file = Photos, anything else = other.
    private static func sourceHint(_ record: [String: Any]) -> String {
        let attachments = (record["attachments"] as? [[String: Any]]) ?? []
        for a in attachments {
            let text = (a["url"] as? String) ?? (a["text"] as? String) ?? ""
            if text.range(of: "instagram.com", options: .caseInsensitive) != nil { return "instagram" }
        }
        if attachments.contains(where: { $0["file"] != nil }) { return "photos" }
        return "other"
    }

    /// Add Details: show the form. Files are already copied; Save writes record.json, Cancel removes the folder.
    private func showForm(record: [String: Any], recordDir: URL, catalog: CatalogCache, summary: String) {
        let form = DetailsFormViewController(catalog: catalog, summary: summary)
        form.onSave = { [weak self, weak form] details in
            form?.view.endEditing(true)
            self?.writeRecord(record, mode: "details", details: details, to: recordDir)
        }
        form.onCancel = { [weak self] in
            try? FileManager.default.removeItem(at: recordDir)
            self?.extensionContext?.cancelRequest(withError: NSError(domain: "TearsheetShare", code: 2))
        }
        addChild(form)
        form.view.frame = view.bounds
        form.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(form.view)
        form.didMove(toParent: self)
    }

    private func copyFile(from url: URL, tag: String, into dir: URL) -> [String: Any]? {
        let ext = url.pathExtension
        let name = "file-" + tag + (ext.isEmpty ? "" : "." + ext)
        let target = dir.appendingPathComponent(name)
        do {
            try FileManager.default.copyItem(at: url, to: target)
            return ShareViewController.fileInfo(at: target, originalName: url.lastPathComponent)
        } catch {
            return nil
        }
    }

    private static func isMediaType(_ id: String) -> Bool {
        guard let type = UTType(id) else { return false }
        return type.conforms(to: .image) || type.conforms(to: .movie) || type.conforms(to: .audiovisualContent)
    }

    private func handle(provider: NSItemProvider, itemIndex: Int, attachmentIndex: Int, fileTag: String,
                        recordDir: URL, done: @escaping ([String: Any]) -> Void) {
        var record: [String: Any] = [
            "itemIndex": itemIndex,
            "attachmentIndex": attachmentIndex,
            "registeredTypeIdentifiers": provider.registeredTypeIdentifiers,
            "suggestedName": provider.suggestedName ?? "",
        ]
        let ids = provider.registeredTypeIdentifiers
        let mediaId = ids.first { ShareViewController.isMediaType($0) }
        let urlId = UTType.url.identifier
        let textId = UTType.plainText.identifier

        if let mediaId = mediaId {
            // Copy the file. Never decode the picture into memory (memory limit of an extension).
            record["kind"] = "file"
            record["loadedTypeIdentifier"] = mediaId
            provider.loadFileRepresentation(forTypeIdentifier: mediaId) { url, error in
                if let url = url {
                    if let info = self.copyFile(from: url, tag: fileTag, into: recordDir) {
                        record["file"] = info
                    } else {
                        record["error"] = "copy failed"
                    }
                } else {
                    record["error"] = "load failed: " + (error?.localizedDescription ?? "unknown")
                }
                done(record)
            }
        } else if provider.hasItemConformingToTypeIdentifier(urlId) {
            record["kind"] = "url"
            record["loadedTypeIdentifier"] = urlId
            provider.loadItem(forTypeIdentifier: urlId, options: nil) { item, error in
                if let url = item as? URL {
                    record["url"] = url.absoluteString
                    record["isFileUrl"] = url.isFileURL
                } else if let text = item as? String {
                    record["url"] = text
                } else if let error = error {
                    record["error"] = "load failed: " + error.localizedDescription
                }
                done(record)
            }
        } else if provider.hasItemConformingToTypeIdentifier(textId) {
            record["kind"] = "text"
            record["loadedTypeIdentifier"] = textId
            provider.loadItem(forTypeIdentifier: textId, options: nil) { item, error in
                if let text = item as? String {
                    record["text"] = text
                } else if let url = item as? URL {
                    record["text"] = url.absoluteString
                } else if let error = error {
                    record["error"] = "load failed: " + error.localizedDescription
                }
                done(record)
            }
        } else if let first = ids.first {
            // Other kinds (PDF, data): copy the file as it is.
            record["kind"] = "other"
            record["loadedTypeIdentifier"] = first
            provider.loadFileRepresentation(forTypeIdentifier: first) { url, error in
                if let url = url {
                    if let info = self.copyFile(from: url, tag: fileTag, into: recordDir) {
                        record["file"] = info
                    } else {
                        record["error"] = "copy failed"
                    }
                } else {
                    record["error"] = "load failed: " + (error?.localizedDescription ?? "unknown")
                }
                done(record)
            }
        } else {
            record["kind"] = "empty"
            done(record)
        }
    }

    private func finish(message: String, ok: Bool, delay customDelay: TimeInterval? = nil) {
        label.text = message
        label.numberOfLines = 0
        if !ok { label.font = UIFont.preferredFont(forTextStyle: .caption1) }
        let delay: TimeInterval = customDelay ?? (ok ? 0.8 : (message.count > 80 ? 30.0 : 2.0))
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            if ok {
                self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
            } else {
                self?.extensionContext?.cancelRequest(withError: NSError(domain: "TearsheetShare", code: 1))
            }
        }
    }

    private static func makeRecordId() -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        return formatter.string(from: Date()) + "-" + String(UUID().uuidString.prefix(8))
    }
}
