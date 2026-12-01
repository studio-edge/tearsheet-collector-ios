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
}
