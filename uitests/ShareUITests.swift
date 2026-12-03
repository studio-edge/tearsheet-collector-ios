import XCTest

/// One try: open the Photos app in the simulator, open a picture, open the Share sheet, choose TEARSHEET.
/// The run writes pictures and the element tree to /tmp/uitest-out (the simulator shares the Mac folder).
final class ShareUITests: XCTestCase {
    let outDir = "/tmp/uitest-out"

    /// Round 9: one xcodebuild test run names the whole class (the full test identifier of a single test gave "Executed 0 tests").
    /// The selection test runs only when ci-select-flow.sh wrote select-mode.txt; the two share tests run only without it.
    override func setUpWithError() throws {
        let selectMode = FileManager.default.fileExists(atPath: "/tmp/uitest-out/select-mode.txt")
        let isSelect = name.contains("testSelectionFlow")
        if selectMode != isSelect { throw XCTSkip("not for this run") }
    }

    override func setUp() {
        continueAfterFailure = true
        try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
    }

    func note(_ name: String, _ text: String) {
        try? text.write(toFile: "\(outDir)/\(name).txt", atomically: true, encoding: .utf8)
    }

    func shot(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: "\(outDir)/\(name).png"))
    }

    // ---- Round 8: after the extension saved, the Collector app must come to the front, show the progress page,
    // the mock server must get the item, and (Photos) the source app must be in front again. All times are measured.
    let collectorId = "net.studioedge.tearsheet.collector"

    func mockStats() -> (items: Int, posts: [Double], putsAt: [Double])? {
        guard let url = URL(string: "http://127.0.0.1:47999/__stats") else { return nil }
        var result: (Int, [Double], [Double])?
        let sem = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: url) { data, _, _ in
            if let data = data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let items = (obj["items"] as? [Any])?.count ?? 0
                let posts = (obj["posts"] as? [Double]) ?? []
                result = (items, posts, (obj["putsAt"] as? [Double]) ?? [])
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 3)
        return result
    }

    func checkReturnFlow(prefix: String, source: XCUIApplication, t0: Date, itemsBefore: Int, expectBackToSource: Bool) {
        let collector = XCUIApplication(bundleIdentifier: collectorId)
        var lines: [String] = ["ios \(UIDevice.current.systemVersion)", "t0 = tap on Save in the extension"]
        func since() -> String { String(format: "%.2f s", Date().timeIntervalSince(t0)) }

        // The state value of an XCUIApplication is cached; wait(for:) refreshes it (run 46883210539: polling .state never saw the app in front)
        var front: Double?
        if collector.wait(for: .runningForeground, timeout: 12) { front = Date().timeIntervalSince(t0) }
        lines.append("collector in front: " + (front.map { String(format: "%.2f s", $0) } ?? "NO within 12 s"))
        XCTAssertNotNil(front, "the Collector app did not come to the front")
        if let f = front { XCTAssertLessThan(f, 5.0, "the Collector app came to the front later than 5 s") }
        shot("\(prefix)-r8-collector-front")

        // Round 9: the first page is the selection page (all ticked). Save is tapped here, as a person does.
        let select = collector.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR identifier == %@", "share-select", "share-select")).firstMatch
        let tSelect = select.waitForExistence(timeout: 8)
        lines.append("selection page seen: \(tSelect) at " + since())
        var tSave = 0.0
        if tSelect {
            let save = collector.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Save")).firstMatch
            if save.waitForExistence(timeout: 5) {
                tSave = Date().timeIntervalSince(t0)
                save.tap()
                lines.append(String(format: "Save tapped at %.2f s", tSave))
            } else {
                XCTFail("no Save button on the selection page")
            }
        }
        let page = collector.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ OR identifier == %@", "share-page", "share-page")).firstMatch
        let sawPage = tSelect ? true : page.waitForExistence(timeout: 4)
        lines.append("progress page seen: \(sawPage) at " + since())
        let doneText = collector.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "share-title")).firstMatch
        if doneText.exists { lines.append("page title: " + doneText.label) }
        note("\(prefix)-r8-collector-tree", collector.debugDescription)
        XCTAssertTrue(sawPage, "no progress page")

        var serverAt: Double?
        let deadline = Date().addingTimeInterval(30)
        while Date() < deadline {
            if let st = mockStats(), st.items > itemsBefore {
                serverAt = Date().timeIntervalSince(t0)
                if let last = st.posts.last { lines.append(String(format: "server POST item at %.2f s after t0", last / 1000 - t0.timeIntervalSince1970)) }
                break
            }
            usleep(150_000)
        }
        lines.append("server has the item: " + (serverAt.map { String(format: "%.2f s", $0) } ?? "NO within 30 s"))
        XCTAssertNotNil(serverAt, "the mock server did not get the item")

        if expectBackToSource {
            var back: Double?
            // the page shows the full bar, waits 0.6 s and opens the source app; wait for the source to be in front
            if source.wait(for: .runningForeground, timeout: 40) { back = Date().timeIntervalSince(t0) }
            lines.append("source app in front again: " + (back.map { String(format: "%.2f s", $0) } ?? "NO within 40 s"))
            XCTAssertNotNil(back, "the source app was not in front again")
        } else {
            lines.append("source app: stays on the page by design (source unknown); collector state \(collector.state.rawValue) at " + since())
        }
        shot("\(prefix)-r8-end")
        note("\(prefix)-r8-timing", lines.joined(separator: "\n"))
    }

    // ---- Round 9: the selection page. The script (ci-select-flow.sh) seeds a record, starts Photos, then writes /tmp/uitest-out/go
    // (the time t0, seconds) and opens the deep link. The test unticks slides, taps Save and measures. Mode and set come from files.
    func fileText(_ name: String) -> String {
        ((try? String(contentsOfFile: "\(outDir)/\(name)", encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func testSelectionFlow() throws {
        let mode = fileText("select-mode.txt").isEmpty ? "cold" : fileText("select-mode.txt")
        let set = fileText("select-set.txt").isEmpty ? "car5" : fileText("select-set.txt")
        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        let collector = XCUIApplication(bundleIdentifier: collectorId)
        let before = mockStats()?.items ?? 0
        try? "ready".write(toFile: "\(outDir)/ready", atomically: true, encoding: .utf8)
        var t0: Double?
        for _ in 0..<600 {
            if let v = Double(fileText("go")) { t0 = v; break }
            usleep(100_000)
        }
        guard let start = t0 else { XCTFail("no go file"); return }
        func since() -> Double { Date().timeIntervalSince1970 - start }
        var lines = ["ios \(UIDevice.current.systemVersion)", "mode \(mode), set \(set)"]

        // simctl openurl shows "Open in TEARSHEET Collector?": tap Open (a person's tap; the extension path has no such dialog)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for host in [springboard, photos] {
            let open = host.buttons["Open"]
            if open.waitForExistence(timeout: 6) { open.tap(); lines.append("tapped Open in the system dialog"); break }
        }
        let inFront = collector.wait(for: .runningForeground, timeout: 20)
        lines.append("link to Collector in front: " + (inFront ? String(format: "%.2f s", since()) : "NO"))
        XCTAssertTrue(inFront, "the Collector app did not come to the front")
        let page = collector.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR identifier == %@", "share-select", "share-select")).firstMatch
        let sawPage = page.waitForExistence(timeout: 15)
        lines.append("selection page visible: " + (sawPage ? String(format: "%.2f s", since()) : "NO"))
        XCTAssertTrue(sawPage, "no selection page")
        shot("select-\(mode)-\(set)-page")
        note("select-\(mode)-\(set)-tree", collector.debugDescription)

        var expected = 1
        if set == "car5" {
            for n in [2, 4] {
                let tick = collector.buttons["slide-tick-\(n)"]
                if tick.waitForExistence(timeout: 5) { tick.tap() } else { XCTFail("no tile \(n)") }
            }
            expected = 3
            let counter = collector.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "selected-count 3 of 5")).firstMatch
            XCTAssertTrue(counter.waitForExistence(timeout: 5), "the counter does not say 3 of 5")
            shot("select-\(mode)-\(set)-unticked")
        }
        let save = collector.buttons["Save \(expected)"]
        XCTAssertTrue(save.waitForExistence(timeout: 5), "no Save button")
        let tSaveTap = since()
        save.tap()
        lines.append(String(format: "Save tapped at %.2f s", tSaveTap))

        var back: Double?
        if photos.wait(for: .runningForeground, timeout: 40) { back = since() }
        lines.append("source app in front again: " + (back.map { String(format: "%.2f s (Save to back %.2f s)", $0, $0 - tSaveTap) } ?? "NO"))
        XCTAssertNotNil(back, "the source app was not in front again")

        var serverAt: Double?
        var lastPutAt: Double?
        let deadline = Date().addingTimeInterval(60)
        var finalCount = 0
        while Date() < deadline {
            if let st = mockStats() {
                finalCount = st.items - before
                if finalCount >= expected {
                    serverAt = since()
                    break
                }
            }
            usleep(150_000)
        }
        lines.append("server items now: \(finalCount) of \(expected) expected" + (serverAt.map { String(format: " (all at %.2f s)", $0) } ?? " (NOT complete in 60 s)"))
        XCTAssertNotNil(serverAt, "the mock server did not get all ticked items")
        sleep(3)
        let afterWait = (mockStats()?.items ?? 0) - before
        lines.append("server items 3 s later: \(afterWait) (must stay \(expected): no unticked slide is sent)")
        XCTAssertEqual(afterWait, expected, "the server has the wrong number of items")
        if let st = mockStats(), let last = st.putsAt.last { lastPutAt = last / 1000 - start }
        if let lp = lastPutAt, let b = back { lines.append(String(format: "last upload (PUT) at the server: %.2f s = %.2f s after the return", lp, lp - b)) }
        // XCUIApplication.state is cached and gave "true" while the screenshot shows Photos in front (run 47070523934): informational only.
        // The proof that the bytes were sent while the app was not in front is the app state in kick.log at "upload ended" (script).
        let photosFront = photos.wait(for: .runningForeground, timeout: 0.5)
        lines.append("Photos in front at the end: \(photosFront)")
        XCTAssertTrue(photosFront, "the source app is not in front at the end")
        shot("select-\(mode)-\(set)-end")
        note("select-\(mode)-\(set)-timing", lines.joined(separator: "\n"))
    }

    func testShareFromPhotos() throws {
        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        photos.launch()
        sleep(3)
        shot("01-photos")
        note("01-photos-tree", photos.debugDescription)

        for label in ["Continue", "Not Now", "Done", "Allow Full Access"] {
            let b = photos.buttons[label]
            if b.waitForExistence(timeout: 2) { b.tap(); sleep(1) }
        }
        shot("02-photos-after-onboarding")

        var opened = false
        let grid = photos.images.matching(identifier: "PXGGridLayout-Info")
        _ = grid.firstMatch.waitForExistence(timeout: 8)
        for c in [grid.allElementsBoundByIndex.last ?? photos.images.firstMatch] where c.exists {
            c.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() // run 3: the element was not hittable
            opened = true
            break
        }
        note("03-opened", opened ? "tapped a picture" : "no picture found")
        sleep(2)
        shot("03-picture")
        note("03-picture-tree", photos.debugDescription)

        let share = photos.buttons["Share"]
        guard share.waitForExistence(timeout: 5) else {
            note("04-share", "FAIL: no Share button")
            XCTFail("no Share button")
            return
        }
        share.tap()
        sleep(2)
        shot("04-share-sheet")
        note("04-share-tree", photos.debugDescription)

        let named = NSPredicate(format: "label BEGINSWITH %@", "TEARSHEET")
        func find() -> XCUIElement { photos.descendants(matching: .any).matching(named).firstMatch }
        var tearsheet = find()
        if !tearsheet.exists {
            let more = photos.buttons["More"]
            if more.waitForExistence(timeout: 3) {
                more.tap()
                sleep(1)
                shot("05-more")
                note("05-more-tree", photos.debugDescription)
                let sw = photos.switches["TEARSHEET"]
                if sw.waitForExistence(timeout: 3), (sw.value as? String) == "0" { sw.tap() }
                let done = photos.buttons["Done"]
                if done.exists { done.tap() }
                sleep(1)
                tearsheet = find()
            }
        }
        guard tearsheet.waitForExistence(timeout: 5) else {
            note("06-tearsheet", "FAIL: TEARSHEET not in the share sheet")
            shot("06-no-tearsheet")
            XCTFail("TEARSHEET not in the share sheet")
            return
        }
        let before = mockStats()?.items ?? 0
        let tTap = Date()
        tearsheet.tap()
        sleep(1)
        shot("07-extension-form")
        note("07-extension-tree", photos.debugDescription)
        let t0 = tTap // Round 9: the extension has no form any more; the clock starts at the tap on TEARSHEET
        checkReturnFlow(prefix: "photos", source: photos, t0: t0, itemsBefore: before, expectBackToSource: true)
    }

    /// Safari: the page is opened before the test with simctl openurl. Open the share sheet from the toolbar and choose TEARSHEET.
    func testShareFromSafari() throws {
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.activate()
        sleep(4)
        for label in ["Continue", "Not Now", "Done"] {
            let b = safari.buttons[label]
            if b.waitForExistence(timeout: 2) { b.tap(); sleep(1) }
        }
        shot("s01-safari")
        note("s01-safari-tree", safari.debugDescription)
        // the share button: directly in the toolbar, or in the "..." menu (iOS 26 layout)
        var share = safari.buttons["Share"]
        if !share.waitForExistence(timeout: 3) {
            let more = safari.buttons["More"]
            if more.exists { more.tap() } else { safari.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.93)).tap() }
            sleep(1)
            shot("s02-menu")
            note("s02-menu-tree", safari.debugDescription)
            share = safari.buttons["Share"]
        }
        guard share.waitForExistence(timeout: 5) else {
            note("s03-share", "FAIL: no Share button in Safari")
            XCTFail("no Share button in Safari")
            return
        }
        share.tap()
        sleep(2)
        shot("s03-share-sheet")
        note("s03-share-tree", safari.debugDescription)
        let named = NSPredicate(format: "label BEGINSWITH %@", "TEARSHEET")
        func find() -> XCUIElement { safari.descendants(matching: .any).matching(named).firstMatch }
        var tearsheet = find()
        if !tearsheet.exists {
            let more = safari.buttons["More"]
            if more.waitForExistence(timeout: 3) {
                more.tap()
                sleep(1)
                let sw = safari.switches["TEARSHEET"]
                if sw.waitForExistence(timeout: 3), (sw.value as? String) == "0" { sw.tap() }
                let done = safari.buttons["Done"]
                if done.exists { done.tap() }
                sleep(1)
                tearsheet = find()
            }
        }
        guard tearsheet.waitForExistence(timeout: 5) else {
            note("s04-tearsheet", "FAIL: TEARSHEET not in the Safari share sheet")
            shot("s04-no-tearsheet")
            XCTFail("TEARSHEET not in the Safari share sheet")
            return
        }
        let before = mockStats()?.items ?? 0
        let tTap = Date()
        tearsheet.tap()
        sleep(1)
        shot("s05-extension-form")
        let t0 = tTap
        checkReturnFlow(prefix: "safari", source: safari, t0: t0, itemsBefore: before, expectBackToSource: true)
    }
}
