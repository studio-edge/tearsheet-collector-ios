import Foundation
import SafariServices

/// Native side of the Safari Web Extension "Save to TEARSHEET".
/// The page script sends {kind: "page" | "image", url, pageUrl, title}. This code writes the same record.json
/// as the Share Extension (inbox/<id>/record.json in the App Group, mode "auto") and starts the background kick.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey] as? [String: Any]
        var response: [String: Any] = ["ok": false, "error": "no message"]
        if let message = message { response = handle(message) }
        let reply = NSExtensionItem()
        reply.userInfo = [SFExtensionMessageKey: response]
        context.completeRequest(returningItems: [reply], completionHandler: nil)
    }

    private static func makeRecordId() -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        return formatter.string(from: Date()) + "-" + String(UUID().uuidString.prefix(8))
    }

    private func handle(_ message: [String: Any]) -> [String: Any] {
        let kind = (message["kind"] as? String) ?? "page"
        guard let url = message["url"] as? String, url.count < 8192,
              let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased(),
              scheme == "http" || scheme == "https", let host = parsed.host, !host.isEmpty else {
            return ["ok": false, "error": "no http address"]
        }
        guard let group = AppGroup.resolve() else { return ["ok": false, "error": "no App Group. " + AppGroup.triedSummary()] }
        let recordId = SafariWebExtensionHandler.makeRecordId()
        let recordDir = group.url.appendingPathComponent("inbox", isDirectory: true)
            .appendingPathComponent(recordId, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: recordDir, withIntermediateDirectories: true)
        } catch {
            return ["ok": false, "error": "folder error"]
        }
        var attachment: [String: Any] = [
            "itemIndex": 0,
            "attachmentIndex": 0,
            "kind": "url",
            "url": url,
            "isFileUrl": false,
            "registeredTypeIdentifiers": ["public.url"],
        ]
        if kind == "image" { attachment["direct"] = true } else { attachment["page"] = true }
        if let page = message["pageUrl"] as? String { attachment["pageUrl"] = page }
        if let title = message["title"] as? String, !title.isEmpty { attachment["suggestedName"] = String(title.prefix(200)) }
        var item: [String: Any] = ["index": 0]
        if let title = message["title"] as? String { item["title"] = title }
        let record: [String: Any] = [
            "id": recordId,
            "savedAt": ISO8601DateFormatter().string(from: Date()),
            "extensionBundleId": Bundle.main.bundleIdentifier ?? "",
            "appGroup": group.id,
            "items": [item],
            "attachments": [attachment],
            "mode": "auto",
        ]
        guard JSONSerialization.isValidJSONObject(record),
              let data = try? JSONSerialization.data(withJSONObject: record, options: [.prettyPrinted, .sortedKeys]),
              (try? data.write(to: recordDir.appendingPathComponent("record.json"), options: .atomic)) != nil else {
            return ["ok": false, "error": "write error"]
        }
        let kick = BackgroundKick.fire()
        return ["ok": true, "id": recordId, "kick": kick]
    }
}
