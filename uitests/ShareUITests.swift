import XCTest

/// One try: open the Photos app in the simulator, open a picture, open the Share sheet, choose TEARSHEET.
/// The run writes pictures and the element tree to /tmp/uitest-out (the simulator shares the Mac folder).
final class ShareUITests: XCTestCase {
    let outDir = "/tmp/uitest-out"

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
        tearsheet.tap()
        sleep(3)
        shot("07-extension-form")
        note("07-extension-tree", photos.debugDescription)
        let save = photos.buttons["Save"]
        if save.waitForExistence(timeout: 5) {
            save.tap()
            sleep(2)
            shot("08-saved")
        } else {
            note("08-save", "no Save button (Auto Save mode, or the form did not show)")
        }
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
        tearsheet.tap()
        sleep(3)
        shot("s05-extension-form")
        let save = safari.buttons["Save"]
        if save.waitForExistence(timeout: 5) {
            save.tap()
            sleep(2)
            shot("s06-saved")
        } else {
            note("s06-save", "no Save button (Auto Save mode, or the form did not show)")
        }
    }
}
