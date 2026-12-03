import ExpoModulesCore
import UIKit

public final class TearsheetBackgroundModule: Module {
    public func definition() -> ModuleDefinition {
        Name("TearsheetBackground")

        Events("onResult")

        OnCreate {
            TSBackground.shared.onResult = { [weak self] json in
                self?.sendEvent("onResult", ["json": json])
            }
        }

        // kind: "upload" (PUT of a file) or "download" (GET to a target path). A second call with the same key starts nothing new.
        AsyncFunction("start") { (kind: String, key: String, url: String, path: String, headers: [String: String]) async throws in
            try await TSBackground.shared.start(kind: kind, key: key, url: url, path: path, headers: headers)
        }

        AsyncFunction("getResult") { (key: String) -> String? in
            TSBackground.shared.getResult(key)
        }

        AsyncFunction("listResults") { () -> [String] in
            TSBackground.shared.listResults()
        }

        AsyncFunction("consume") { (key: String) in
            TSBackground.shared.consume(key)
        }

        AsyncFunction("cancel") { (key: String) async in
            await TSBackground.shared.cancel(key)
        }

        AsyncFunction("writeAuth") { (text: String) -> Bool in
            TSBackground.shared.writeAuth(text)
        }

        AsyncFunction("clearAuth") { () in
            TSBackground.shared.clearAuth()
        }

        AsyncFunction("excludeFromBackup") { (path: String) in
            TSBackground.shared.excludeFromBackup(TSBackground.fileURL(path))
        }

        AsyncFunction("moveFile") { (source: String, dest: String) in
            try TSBackground.shared.moveFile(source: source, dest: dest)
        }

        AsyncFunction("sliceFile") { (source: String, offset: Double, length: Double, dest: String) in
            try TSBackground.shared.sliceFile(source: source, offset: Int64(offset), length: Int64(length), dest: dest)
        }

        // The App Group lookup: every name tried, its result, and the raw profile values (JSON text).
        AsyncFunction("groupReport") { () -> String in
            TSBackground.shared.probeKickSessions()
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            let data = (try? JSONSerialization.data(withJSONObject: BgAppGroup.report(), options: [.prettyPrinted, .sortedKeys])) ?? Data()
            return String(data: data, encoding: .utf8) ?? "{}"
        }

        // Round 9: more run time after the app went back to the source app (about 30 s), for the work that must end first.
        AsyncFunction("beginBackgroundTask") { (name: String) -> Int in
            final class Box { var id = UIBackgroundTaskIdentifier.invalid }
            let box = Box()
            DispatchQueue.main.sync {
                box.id = UIApplication.shared.beginBackgroundTask(withName: name) {
                    BgAppGroup.appendKickLog("background task expired: " + name)
                    UIApplication.shared.endBackgroundTask(box.id)
                }
            }
            BgAppGroup.appendKickLog("background task started: " + name + ", id " + String(box.id.rawValue))
            return box.id.rawValue
        }

        AsyncFunction("endBackgroundTask") { (id: Int) in
            DispatchQueue.main.async {
                UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: id))
            }
        }

        AsyncFunction("log") { (text: String) in
            BgAppGroup.appendKickLog(text)
        }

        // Round 9: "back to the source app". Unofficial calls, each guarded by responds(to:). Returns what happened, as text.
        AsyncFunction("returnToApp") { (bundleId: String, method: String) -> String in
            ReturnToApp.run(bundleId, method: method)
        }
        AsyncFunction("returnProbe") { () -> String in
            ReturnToApp.probe()
        }

        AsyncFunction("releaseBackground") { () in
            TSBackground.shared.releaseBackground()
        }

        Function("info") { () -> [String: String] in
            [
                "groupId": TSBackground.shared.group?.id ?? "",
                "groupPath": TSBackground.shared.group?.url.path ?? "",
                "identifier": TSBackground.mainIdentifier,
            ]
        }
    }
}
