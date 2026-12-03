import ExpoModulesCore
import UIKit

/// iOS starts the app in the background when background tasks (of the app or of the Share Extension) have finished.
/// The session with the given identifier is made again here, so its events reach TSBackground.
public final class TearsheetBackgroundAppDelegate: ExpoAppDelegateSubscriber {
    /// F11: make the main session at the start of every launch, before JavaScript can call `start`.
    /// Then the stored events of tasks that ended while the app was away arrive (and write their result files) first.
    public func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        _ = TSBackground.shared.session(TSBackground.mainIdentifier)
        TSBackground.shared.setAppState(application.applicationState == .active ? "active" : application.applicationState == .inactive ? "inactive" : "background")
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { _ in TSBackground.shared.setAppState("active") }
        center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: nil) { _ in TSBackground.shared.setAppState("inactive") }
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { _ in TSBackground.shared.setAppState("background") }
        TSBackground.shared.probeKickSessions()
        BgAppGroup.appendKickLog("app launch, state \(application.applicationState.rawValue) (0 active, 1 inactive, 2 background)")
        return true
    }

    public func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        BgAppGroup.appendKickLog("iOS relaunch for session \(identifier)")
        TSBackground.shared.attach(identifier: identifier, completion: completionHandler)
    }
}
