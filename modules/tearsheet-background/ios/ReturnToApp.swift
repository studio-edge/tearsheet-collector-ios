import Foundation
import ObjectiveC
import UIKit

/// Round 9 (R8): "back to the source app". iOS has no official call. These are unofficial calls for this sideloaded app.
/// Every call is guarded (class, selector or symbol missing = a text in the log, never a crash). Each answer is logged.
enum ReturnToApp {
    /// method "ls": the application workspace; "sbs": the SpringBoard services launch call.
    static func run(_ bundleId: String, method: String) -> String {
        let text: String
        switch method {
        case "ls": text = viaWorkspace(bundleId)
        case "sbs": text = viaSpringBoard(bundleId)
        default: text = "unknown method"
        }
        BgAppGroup.appendKickLog("return " + method + " " + bundleId + ": " + text)
        return text
    }

    private static func viaWorkspace(_ bundleId: String) -> String {
        guard let cls = NSClassFromString("LSApplicationWorkspace") else { return "class missing" }
        let object: AnyObject = cls
        let defaultSel = NSSelectorFromString("defaultWorkspace")
        guard object.responds(to: defaultSel), let ws = object.perform(defaultSel)?.takeUnretainedValue() as? NSObject else { return "no defaultWorkspace" }
        let openSel = NSSelectorFromString("openApplicationWithBundleID:")
        guard ws.responds(to: openSel) else { return "no openApplicationWithBundleID:" }
        _ = ws.perform(openSel, with: bundleId)
        return "called"
    }

    private static func viaSpringBoard(_ bundleId: String) -> String {
        guard let handle = dlopen("/System/Library/PrivateFrameworks/SpringBoardServices.framework/SpringBoardServices", RTLD_LAZY) else { return "framework not loaded" }
        guard let symbol = dlsym(handle, "SBSLaunchApplicationWithIdentifier") else { return "symbol missing" }
        typealias Launch = @convention(c) (CFString, Bool) -> Int32
        let call = unsafeBitCast(symbol, to: Launch.self)
        let code = call(bundleId as CFString, false)
        return "called, code " + String(code)
    }

    /// Names of methods that may be the "back to the app before" action (UIApplication, scenes). Only names, written to the log.
    static func probe() -> String {
        let words = ["return", "back", "source", "previous", "breadcrumb"]
        var found: [String] = []
        for className in ["UIApplication", "UIScene", "UIWindowScene", "UIStatusBarManager", "UISceneSession"] {
            guard let cls = NSClassFromString(className) else { continue }
            var count: UInt32 = 0
            guard let list = class_copyMethodList(cls, &count) else { continue }
            for index in 0..<Int(count) {
                let name = NSStringFromSelector(method_getName(list[index]))
                let lower = name.lowercased()
                if words.contains(where: { lower.contains($0) }) { found.append(className + "." + name) }
            }
            free(list)
        }
        let text = found.isEmpty ? "no method names with return/back/source/previous/breadcrumb" : found.prefix(60).joined(separator: ", ")
        BgAppGroup.appendKickLog("return probe: " + text)
        return text
    }
}
