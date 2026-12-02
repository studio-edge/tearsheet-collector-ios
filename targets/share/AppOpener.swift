import UIKit

/// Round 8: after the record is saved, open the containing app (deep link) so it shows the progress page.
/// Apple gives no public way for a Share Extension to open its app (extensionContext.open is for Today widgets only).
/// These methods are tried in order. Every try and its answer is written to bg/kick.log (shown in Diagnostics and the
/// Share report), so one real-iPhone test tells which method worked.
enum AppOpener {
    /// The first responder of the chain that is a UIApplication (the chain of the extension view reaches the host's application object).
    private static func application(from start: UIResponder) -> UIApplication? {
        var responder: UIResponder? = start
        while let current = responder {
            if let app = current as? UIApplication { return app }
            responder = current.next
        }
        return nil
    }

    /// Try the methods one after the other. `done(true)` when a method said it opened the app (or was called and could not say).
    static func open(_ url: URL, from controller: UIViewController, groupURL: URL, done: @escaping (Bool) -> Void) {
        let started = Date()
        func log(_ text: String) {
            BackgroundKick.appendLog(groupURL, String(format: "open-app %.2fs ", Date().timeIntervalSince(started)) + text)
        }
        log("start " + (url.scheme ?? "?") + "://" + (url.host ?? ""))

        var finished = false
        func end(_ ok: Bool, _ why: String) {
            if finished { return }
            finished = true
            log("result " + (ok ? "OK" : "FAILED") + " by " + why)
            done(ok)
        }

        // Method 3: the documented call (only Today widgets are allowed; a Share Extension is expected to get false).
        func method3() {
            log("m3 extensionContext.open: call")
            guard let context = controller.extensionContext else { log("m3 no extensionContext"); end(false, "none"); return }
            var answered = false
            context.open(url) { success in
                DispatchQueue.main.async {
                    answered = true
                    log("m3 extensionContext.open answer success=" + String(success))
                    if success { end(true, "m3 extensionContext.open") }
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                if !answered { log("m3 no answer in 0.5 s") }
                end(false, "none")
            }
        }

        // Method 2: the old selector openURL: through the responder chain (works up to iOS 17; iOS 18 ignores it).
        func method2() {
            log("m2 responder openURL: call")
            var responder: UIResponder? = controller
            var called = false
            let selector = NSSelectorFromString("openURL:")
            while let current = responder {
                if current is UIApplication, current.responds(to: selector) {
                    _ = current.perform(selector, with: url)
                    called = true
                    break
                }
                responder = current.next
            }
            log("m2 " + (called ? "called (no answer possible)" : "no UIApplication in the chain"))
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { method3() }
        }

        var m2Started = false
        func goMethod2() {
            if m2Started || finished { return }
            m2Started = true
            method2()
        }

        // Method 1: UIApplication.open(_:options:completionHandler:) through the responder chain (reported to work on iOS 18 to 27).
        log("m1 responder UIApplication.open: call")
        guard let app = application(from: controller) else {
            log("m1 no UIApplication in the chain")
            goMethod2()
            return
        }
        var answered = false
        app.open(url, options: [:]) { success in
            DispatchQueue.main.async {
                answered = true
                log("m1 answer success=" + String(success))
                if success { end(true, "m1 responder UIApplication.open") } else { goMethod2() }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
            if !answered {
                log("m1 no answer in 0.8 s")
                goMethod2()
            }
        }
    }
}
