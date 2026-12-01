import Foundation
import os

/// Finds the App Group ID at run time. Nothing is hard-coded.
/// The sideload tool re-signs the app and may change the group ID, so the
/// order is: entitlements in the code signature, provisioning profile,
/// Info.plist key, then a name derived from the bundle ID.
enum AppGroup {
    static let entitlementKey = "com.apple.security.application-groups"

    /// The bundle of the app that holds this code: for the app itself the main bundle, for an extension the app
    /// that contains it (Foo.app/PlugIns/Bar.appex -> Foo.app).
    static func hostBundle() -> Bundle {
        let url = Bundle.main.bundleURL
        if url.pathExtension == "appex" {
            let app = url.deletingLastPathComponent().deletingLastPathComponent()
            if let b = Bundle(url: app) { return b }
        }
        return Bundle.main
    }

    /// Team IDs that can be part of a group name: the profile, the application identifier, and a team-like suffix of the bundle ID
    /// (the sideload tool with "automatic bundle ID" adds one). A team ID is 10 letters or digits in capitals.
    static func teamIDs() -> [String] {
        var out: [String] = []
        func add(_ v: Any?) {
            if let a = v as? [String] { for x in a where !x.isEmpty { out.append(x) } }
            if let x = v as? String, !x.isEmpty { out.append(x) }
        }
        for b in [hostBundle(), Bundle.main] {
            let p = profileRaw(b)
            add(p["TeamIdentifier"])
            add(p["ApplicationIdentifierPrefix"])
            if let appId = p["application-identifier"] as? String, let team = appId.split(separator: ".").first { out.append(String(team)) }
            if let id = b.bundleIdentifier, let last = id.split(separator: ".").last, isTeamLike(String(last)) { out.append(String(last)) }
        }
        var seen = Set<String>()
        return out.filter { seen.insert($0).inserted }
    }

    private static func isTeamLike(_ s: String) -> Bool {
        s.count == 10 && s.allSatisfy { ($0.isUppercase && $0.isLetter) || $0.isNumber }
    }

    /// Every name that is tried, with the place it came from. Order = order of trying. The app and its extensions
    /// build the same list in the same order (the host app first), so they end on the same group.
    static func candidatesWithSource() -> [(source: String, name: String)] {
        var list: [(String, String)] = []
        let teams = teamIDs()
        var known: [String] = []
        let host = hostBundle()
        var bundles = [host]
        if Bundle.main != host { bundles.append(Bundle.main) }
        for b in bundles {
            let label = (b == host) ? "app" : "extension"
            for g in fromExecutableEntitlements(b) { list.append(("\(label) signature", g)); known.append(g) }
            for g in fromProvisioningProfile(b) { list.append(("\(label) profile", g)); known.append(g) }
            if let value = b.object(forInfoDictionaryKey: "TSAppGroup") as? String, !value.isEmpty {
                list.append(("\(label) Info.plist TSAppGroup", value)); known.append(value)
            }
            // AltStore and old SideStore write the groups they registered into Info.plist.
            if let alt = b.object(forInfoDictionaryKey: "ALTAppGroups") as? [String] {
                for g in alt { list.append(("\(label) Info.plist ALTAppGroups", g)); known.append(g) }
            }
        }
        // Names made from the real bundle ID, with and without the team part.
        var bases: [String] = []
        for b in bundles {
            guard let id = b.bundleIdentifier else { continue }
            var parts = id.split(separator: ".").map(String.init)
            if let last = parts.last, teams.contains(last) || isTeamLike(last) { parts.removeLast() }
            bases.append(parts.joined(separator: "."))
            bases.append(id)
        }
        var seenBase = Set<String>()
        let uniqueBases = bases.filter { seenBase.insert($0).inserted }
        for base in uniqueBases {
            for t in teams { list.append(("from bundle ID + team", "group.\(base).\(t)")) }
            list.append(("from bundle ID", "group." + base))
        }
        // every known name with a team part added (a re-signing tool may do this)
        for g in known { for t in teams { list.append(("known name + team", "\(g).\(t)")) } }
        var seen = Set<String>()
        return list.filter { seen.insert($0.1).inserted }
    }

    static func candidates() -> [String] {
        candidatesWithSource().map { $0.name }
    }

    /// First candidate that the system accepts, with its folder.
    static func resolve() -> (id: String, url: URL)? {
        for id in candidates() {
            if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id) {
                writeMarker(id: id, url: url)
                return (id, url)
            }
        }
        return nil
    }

    /// A small file in the container: which group the app and each extension chose. Diagnostics shows it.
    /// "ids" has one entry for each process (its bundle ID); "consistent" is true when all chose the same group.
    static func writeMarker(id: String, url: URL) {
        let file = url.appendingPathComponent("group-marker.json")
        var ids: [String: String] = [:]
        if let data = try? Data(contentsOf: file),
           let old = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let known = old["ids"] as? [String: String] { ids = known }
        let who = Bundle.main.bundleIdentifier ?? "?"
        if ids[who] == id { return }
        ids[who] = id
        let record: [String: Any] = ["ids": ids, "consistent": Set(ids.values).count == 1]
        if let data = try? JSONSerialization.data(withJSONObject: record, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: file, options: .atomic)
        }
    }

    /// Raw values of a provisioning profile: groups, Keychain groups, app ID, team.
    static func profileRaw(_ bundle: Bundle) -> [String: Any] {
        guard let path = bundle.path(forResource: "embedded", ofType: "mobileprovision"),
              let data = FileManager.default.contents(atPath: path),
              let text = String(data: data, encoding: .isoLatin1),
              let start = text.range(of: "<?xml"),
              let end = text.range(of: "</plist>"),
              let xml = String(text[start.lowerBound..<end.upperBound]).data(using: .utf8),
              let object = try? PropertyListSerialization.propertyList(from: xml, options: [], format: nil),
              let dict = object as? [String: Any] else { return ["present": false] }
        var out: [String: Any] = ["present": true]
        let ent = dict["Entitlements"] as? [String: Any] ?? [:]
        out["application-groups"] = ent[entitlementKey] ?? "(key not in the profile)"
        out["keychain-access-groups"] = ent["keychain-access-groups"] ?? "(key not in the profile)"
        out["application-identifier"] = ent["application-identifier"] ?? ""
        out["TeamIdentifier"] = dict["TeamIdentifier"] ?? ""
        out["ApplicationIdentifierPrefix"] = dict["ApplicationIdentifierPrefix"] ?? ""
        out["Name"] = dict["Name"] ?? ""
        out["entitlement-keys"] = Array(ent.keys).sorted()
        return out
    }

    /// One readable record: what was tried, what each try gave, and the raw profile values (own and host).
    static func report() -> [String: Any] {
        var tried: [[String: Any]] = []
        for c in candidatesWithSource() {
            let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: c.name)
            tried.append(["source": c.source, "name": c.name, "container": url?.path ?? "none"])
        }
        return [
            "bundleId": Bundle.main.bundleIdentifier ?? "",
            "hostBundleId": hostBundle().bundleIdentifier ?? "",
            "tried": tried,
            "teamIDs": teamIDs(),
            "installToolHints": installHints(),
            "marker": markerText(),
            "ownProfile": profileRaw(Bundle.main),
            "hostProfile": profileRaw(hostBundle()),
        ]
    }

    /// Keys that a sideload tool may add to Info.plist (ALTAppGroups, ALTDeviceID, ALTBundleIdentifier ...).
    static func installHints() -> [String: Any] {
        var out: [String: Any] = [:]
        for b in [hostBundle(), Bundle.main] {
            guard let info = b.infoDictionary else { continue }
            for (k, v) in info where k.hasPrefix("ALT") || k.lowercased().contains("sideload") || k.hasPrefix("TS") {
                out["\(b.bundleIdentifier ?? "?"):\(k)"] = v
            }
        }
        return out
    }

    static func markerText() -> String {
        for name in candidates() {
            if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: name),
               let text = try? String(contentsOf: url.appendingPathComponent("group-marker.json"), encoding: .utf8) { return text }
        }
        return "none"
    }

    /// Short text for the extension error line: the names tried and their result.
    static func triedSummary() -> String {
        let rows = candidatesWithSource().map { c -> String in
            let ok = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: c.name) != nil
            return "\(c.name)=\(ok ? "yes" : "no")"
        }
        let prof = profileRaw(hostBundle())
        let groups = (prof["application-groups"] as? [String])?.joined(separator: ",") ?? "\(prof["application-groups"] ?? "-")"
        return "bundle \(Bundle.main.bundleIdentifier ?? "?"). tried: \(rows.joined(separator: " ")). profile groups: \(groups)"
    }

    private static func groups(fromPlistText text: String) -> [String] {
        guard let data = text.data(using: .utf8),
              let object = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil),
              let dict = object as? [String: Any] else { return [] }
        if let direct = dict[entitlementKey] as? [String] { return direct }
        if let entitlements = dict["Entitlements"] as? [String: Any],
           let nested = entitlements[entitlementKey] as? [String] { return nested }
        return []
    }

    /// The signed binary carries an entitlements plist (XML) in its code signature.
    private static func fromExecutableEntitlements(_ bundle: Bundle) -> [String] {
        guard let url = bundle.executableURL,
              let data = try? Data(contentsOf: url, options: .alwaysMapped) else { return [] }
        // The key text also exists as a plain string in this code. Accept only the plist
        // occurrence: it has "<key>" right before it.
        let needle = Data(entitlementKey.utf8)
        let marker = Data("<key>".utf8)
        var found: Range<Int>? = nil
        var cursor = 0
        while cursor < data.count, let hit = data.range(of: needle, options: [], in: cursor..<data.count) {
            if hit.lowerBound >= marker.count,
               data.subdata(in: (hit.lowerBound - marker.count)..<hit.lowerBound) == marker {
                found = hit
                break
            }
            cursor = hit.upperBound
        }
        guard let keyRange = found else { return [] }
        let head = data.subdata(in: 0..<keyRange.lowerBound)
        guard let startRange = head.range(of: Data("<?xml".utf8), options: .backwards) else { return [] }
        let tail = data.subdata(in: keyRange.upperBound..<data.count)
        guard let endRange = tail.range(of: Data("</plist>".utf8)) else { return [] }
        let xml = data.subdata(in: startRange.lowerBound..<(keyRange.upperBound + endRange.upperBound))
        guard let text = String(data: xml, encoding: .utf8) else { return [] }
        return groups(fromPlistText: text)
    }

    /// A device build with a profile has embedded.mobileprovision (CMS wrapper around a plist).
    private static func fromProvisioningProfile(_ bundle: Bundle) -> [String] {
        guard let path = bundle.path(forResource: "embedded", ofType: "mobileprovision"),
              let data = FileManager.default.contents(atPath: path),
              let text = String(data: data, encoding: .isoLatin1),
              let start = text.range(of: "<?xml"),
              let end = text.range(of: "</plist>") else { return [] }
        return groups(fromPlistText: String(text[start.lowerBound..<end.upperBound]))
    }

    // MARK: Diagnostics (read-only facts for the Diagnostics screen of the app)

    /// Fields of the embedded provisioning profile: dates, team, groups. Empty when there is no profile.
    static func profileInfo() -> [String: Any] {
        guard let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
              let data = FileManager.default.contents(atPath: path),
              let text = String(data: data, encoding: .isoLatin1),
              let start = text.range(of: "<?xml"),
              let end = text.range(of: "</plist>"),
              let xml = String(text[start.lowerBound..<end.upperBound]).data(using: .utf8),
              let object = try? PropertyListSerialization.propertyList(from: xml, options: [], format: nil),
              let dict = object as? [String: Any] else { return ["present": false] }
        var out: [String: Any] = ["present": true]
        let iso = ISO8601DateFormatter()
        if let d = dict["CreationDate"] as? Date { out["creationDate"] = iso.string(from: d) }
        if let d = dict["ExpirationDate"] as? Date { out["expirationDate"] = iso.string(from: d) }
        if let n = dict["Name"] as? String { out["name"] = n }
        if let n = dict["TeamName"] as? String { out["teamName"] = n }
        if let n = dict["AppIDName"] as? String { out["appIdName"] = n }
        if let g = (dict["Entitlements"] as? [String: Any])?[entitlementKey] as? [String] { out["groups"] = g }
        return out
    }

    /// Memory of this process: current footprint (bytes) and what iOS still lets it use.
    static func memoryInfo() -> [String: Any] {
        var out: [String: Any] = [:]
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        if result == KERN_SUCCESS {
            out["physFootprintBytes"] = Int64(info.phys_footprint)
            out["peakResidentBytes"] = Int64(info.resident_size_peak)
        }
        out["availableBytes"] = Int64(os_proc_available_memory())
        return out
    }

    /// Writes diag/ext-write.json and reads diag/app-write.txt: proof that both sides see one folder.
    static func writeDiagnostics(group: (id: String, url: URL), extra: [String: Any]) -> [String: Any] {
        let dir = group.url.appendingPathComponent("diag", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var diag: [String: Any] = ["groupId": group.id, "time": ISO8601DateFormatter().string(from: Date())]
        let appFile = dir.appendingPathComponent("app-write.txt")
        if let text = try? String(contentsOf: appFile, encoding: .utf8) {
            diag["readAppFile"] = text
        } else {
            diag["readAppFile"] = NSNull()
        }
        diag["memory"] = memoryInfo()
        diag["profile"] = profileInfo()
        for (k, v) in extra { diag[k] = v }
        if JSONSerialization.isValidJSONObject(diag),
           let data = try? JSONSerialization.data(withJSONObject: diag, options: [.prettyPrinted, .sortedKeys]) {
            let ok = (try? data.write(to: dir.appendingPathComponent("ext-write.json"), options: .atomic)) != nil
            diag["wrote"] = ok
        }
        return diag
    }

    /// settings.json is written by the app into the App Group: {"saveMode":"details"|"auto","autoForInstagram":true}
    static func loadSettings(groupURL: URL) -> (saveMode: String, autoForInstagram: Bool) {
        let url = groupURL.appendingPathComponent("settings.json")
        guard let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return ("details", true) }
        let mode = (object["saveMode"] as? String) == "auto" ? "auto" : "details"
        let ig = (object["autoForInstagram"] as? Bool) ?? true
        return (mode, ig)
    }
}
