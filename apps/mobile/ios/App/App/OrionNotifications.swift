// Les boutons des notifications (ticket #8, étape 1) : « Autoriser une fois », « Refuser », « Ne pas envoyer » ; et sur
// un rappel (ticket #31) : « Fait », « Dans 1 h », « Demain matin ».
import Capacitor
import Foundation
import SafariServices
import Security
import UIKit
import UserNotifications

/// Les boutons des notifications du serveur (apps/sync/src/actions.ts) : « Autoriser une fois » et « Refuser » sur un
/// feu vert, « Ne pas envoyer » sur un envoi retenu, « Fait » et « Plus tard » sur un rappel (apps/sync/src/reminders.ts,
/// la référence est alors l'id de son message). Un bouton agit en arrière-plan, sans ouvrir l'app ni la webview :
/// ce code envoie la réponse au service avec la clé de l'appareil, que l'app range dans le Trousseau (`ActionAccess`).
///
/// Capacitor pose son propre délégué des notifications (le `NotificationRouter` du pont) quand le pont se charge, et
/// les plugins PushNotifications et LocalNotifications s'y branchent. On pose le nôtre au lancement (`start`, avant de
/// rendre la main : une action en arrière-plan lance l'app sans scène, donc sans pont), on le repose quand le pont a
/// posé le sien (`adopt`), et on transmet au pont tout ce qui n'est pas un de nos boutons : le toucher qui ouvre la
/// conversation (`pushNotificationActionPerformed`), l'affichage au premier plan, les notifications locales.
enum OrionNotifications {
    static let approval = "ORION_APPROVAL"
    static let denyOnly = "ORION_APPROVAL_DENY_ONLY"
    static let hold = "ORION_HOLD"
    static let approveOnce = "APPROVE_ONCE"
    static let deny = "DENY"
    /// Un rappel qui arrive (tickets #31 et #8, apps/sync/src/reminders.ts) : « Fait », « Dans 1 h », « Demain matin ».
    static let reminder = "ORION_REMINDER"
    static let reminderDone = "REMINDER_DONE"
    static let laterHour = "REMINDER_LATER_HOUR"
    static let laterMorning = "REMINDER_LATER_MORNING"
    /// Les boutons que ce code traite lui-même ; le reste (le toucher qui ouvre la conversation) va au pont.
    static let ours: Set<String> = [approveOnce, deny, reminderDone, laterHour, laterMorning]
    /// Nos notifications locales (une réponse qui n'est pas passée) : leur toucher ouvre la conversation, comme celles du serveur.
    static let localKey = "orionLocal"

    /// Au lancement : les catégories (les boutons qu'iOS montre) et notre délégué.
    static func start() {
        let center = UNUserNotificationCenter.current()
        center.setNotificationCategories(categories)
        center.delegate = OrionNotificationDelegate.shared
    }

    /// Le pont de Capacitor vient de se charger et de poser son délégué : on reprend la main, en lui transmettant le reste.
    static func adopt(_ router: NotificationRouter?) {
        OrionNotificationDelegate.shared.adopt(router)
    }

    /// « Autoriser une fois » demande Face ID (ou le code) si l'iPhone est verrouillé ; « Refuser » non. Les boutons d'un
    /// rappel non plus : rien ne part de chez l'utilisateur.
    static var categories: Set<UNNotificationCategory> {
        let approve = UNNotificationAction(identifier: approveOnce, title: "Autoriser une fois", options: [.authenticationRequired])
        let refuse = UNNotificationAction(identifier: deny, title: "Refuser", options: [.destructive])
        let refuseOnly = UNNotificationAction(identifier: deny, title: "Refuser", options: [])
        let dontSend = UNNotificationAction(identifier: deny, title: "Ne pas envoyer", options: [.destructive])
        let done = UNNotificationAction(identifier: reminderDone, title: "Fait", options: [])
        let inAnHour = UNNotificationAction(identifier: laterHour, title: "Dans 1 h", options: [])
        let tomorrow = UNNotificationAction(identifier: laterMorning, title: "Demain matin", options: [])
        return [
            UNNotificationCategory(identifier: approval, actions: [approve, refuse], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: denyOnly, actions: [refuseOnly], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: hold, actions: [dontSend], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: reminder, actions: [done, inAnHour, tomorrow], intentIdentifiers: [], options: []),
        ]
    }
}

/// Le délégué des notifications de l'app : nos boutons ici, le reste au `NotificationRouter` de Capacitor.
final class OrionNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    static let shared = OrionNotificationDelegate()

    /// Le routeur du pont (il vit avec lui). Absent tant que le pont n'est pas chargé (lancement en arrière-plan).
    private weak var router: NotificationRouter?
    /// Un toucher arrivé avant le pont : transmis dès qu'il est là (file principale seulement).
    private var waiting: [(response: UNNotificationResponse, done: () -> Void)] = []

    func adopt(_ router: NotificationRouter?) {
        self.router = router
        UNUserNotificationCenter.current().delegate = self
        let queued = waiting
        waiting = []
        for item in queued { forward(item.response, item.done) }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let push = notification.request.trigger is UNPushNotificationTrigger
        // Le navigateur intégré ouvert (une connexion Gmail, un lien d'une réponse) : le serveur croit Orion au second plan
        // et envoie la notification, mais l'app est au premier plan, où celles du serveur ne s'affichent pas. Sans
        // bannière ici, rien ne disait qu'une réponse était prête ou qu'un feu vert attendait.
        if push && Self.browsingInApp() {
            completionHandler([.banner, .list, .sound])
        } else if let router {
            router.userNotificationCenter(center, willPresent: notification, withCompletionHandler: completionHandler)
        } else {
            // Sans le pont, comme sa configuration (capacitor.config.ts) : rien pour le serveur, les nôtres en bannière.
            completionHandler(push ? [] : [.banner, .list])
        }
    }

    /// Une page web (SFSafariViewController, le navigateur intégré) est ouverte par-dessus l'app.
    private static func browsingInApp() -> Bool {
        let read = {
            UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }
                .contains { window in
                    var shown = window.rootViewController?.presentedViewController
                    while let current = shown {
                        if current is SFSafariViewController { return true }
                        shown = current.presentedViewController
                    }
                    return false
                }
        }
        return Thread.isMainThread ? read() : DispatchQueue.main.sync(execute: read)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let identifier = response.actionIdentifier
        guard OrionNotifications.ours.contains(identifier) else {
            DispatchQueue.main.async { self.deliver(response, completionHandler) }
            return
        }
        // Un de nos boutons sans référence (ce qui n'arrive pas) : rien à faire.
        guard let request = ActionRequest(response) else { return completionHandler() }
        DispatchQueue.main.async { ActionSender.send(request, about: response.notification, done: completionHandler) }
    }

    private func deliver(_ response: UNNotificationResponse, _ done: @escaping () -> Void) {
        if router != nil { return forward(response, done) }
        waiting.append((response, done))
        // Le pont ne vient pas (ce qui ne devrait pas arriver pour un toucher, qui ouvre l'app) : on rend la main à iOS.
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
            guard let self, self.router == nil, let index = self.waiting.firstIndex(where: { $0.response === response }) else { return }
            self.waiting.remove(at: index).done()
        }
    }

    private func forward(_ response: UNNotificationResponse, _ done: @escaping () -> Void) {
        guard let router else { return done() }
        // Nos notifications locales portent `conversationId`, comme celles du serveur : le gestionnaire des notifications du
        // serveur ouvre la conversation (src/push.ts), celui des notifications locales ne la connaît pas.
        if response.notification.request.content.userInfo[OrionNotifications.localKey] != nil, let push = router.pushNotificationHandler {
            push.didReceive(response: response)
            return done()
        }
        router.userNotificationCenter(UNUserNotificationCenter.current(), didReceive: response, withCompletionHandler: done)
    }
}

/// Le bouton touché : la référence de la demande (`action.ref` de la notification) et ce qu'on y répond.
struct ActionRequest {
    let ref: String
    /// `approve`, `deny` ; pour un rappel, `done` ou `later` (`POST /orion/v1/push/action`).
    let action: String
    /// La date limite donnée par le service (ms depuis 1970).
    let expiresAt: Double?
    /// « Plus tard » : quand le rappel revient (ms depuis 1970), à l'heure de l'iPhone, comme dans l'app.
    let at: Double?

    /// Un rappel : l'iPhone remplace sa notification lui-même, avec ce que répond le service (« C'est noté »).
    var reminder: Bool { action == "done" || action == "later" }

    init?(_ response: UNNotificationResponse, now: Date = Date()) {
        guard let info = response.notification.request.content.userInfo["action"] as? [String: Any],
              let ref = info["ref"] as? String, !ref.isEmpty else { return nil }
        self.ref = ref
        switch response.actionIdentifier {
        case OrionNotifications.approveOnce:
            action = "approve"
            at = nil
        case OrionNotifications.reminderDone:
            action = "done"
            at = nil
        case OrionNotifications.laterHour:
            action = "later"
            at = (now.timeIntervalSince1970 + 3600) * 1000
        case OrionNotifications.laterMorning:
            action = "later"
            at = ActionRequest.tomorrowMorning(after: now).timeIntervalSince1970 * 1000
        default:
            action = "deny"
            at = nil
        }
        expiresAt = (info["expiresAt"] as? NSNumber)?.doubleValue
    }

    /// « Demain matin » : demain à 9 h, à l'heure de l'iPhone (les mêmes choix que l'app, src/shared/reminders.ts).
    static func tomorrowMorning(after now: Date) -> Date {
        let calendar = Calendar.current
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now.addingTimeInterval(86_400)
        return calendar.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow) ?? tomorrow
    }
}

/// Envoie la réponse au service, en arrière-plan. Réussie : le service remplace la notification (« Feu vert donné ») ;
/// pour un rappel, c'est l'iPhone, avec le texte du service (« Je te le rappelle à 15 h 10 »), même des heures après.
/// Sinon, une notification locale le dit, avec le texte du service (« Déjà réglé depuis ton Mac. ») ou celui d'un échec.
enum ActionSender {
    static let failed = "Ta réponse n'est pas passée. Ouvre Orion pour réessayer."
    static let gone = "Cette demande n'attend plus de réponse."

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 20
        configuration.waitsForConnectivity = false
        return URLSession(configuration: configuration)
    }()

    /// Sur la file principale. `done` (le `completionHandler` d'iOS) est appelé une fois, la requête finie.
    static func send(_ request: ActionRequest, about notification: UNNotification, done: @escaping () -> Void) {
        let finish = Finish(done)
        if let expiresAt = request.expiresAt, expiresAt < Date().timeIntervalSince1970 * 1000 {
            return tell(gone, about: notification, then: finish.call)
        }
        var fields: [String: Any] = ["ref": request.ref, "action": request.action]
        if let at = request.at { fields["at"] = Int64(at.rounded()) }
        guard let access = ActionAccess.read(), let url = URL(string: access.url + "/orion/v1/push/action") else {
            return tell(failed, about: notification, then: finish.call)
        }
        fields["device"] = access.device
        guard let body = try? JSONSerialization.data(withJSONObject: fields) else { return tell(failed, about: notification, then: finish.call) }
        var http = URLRequest(url: url)
        http.httpMethod = "POST"
        http.setValue("Bearer \(access.token)", forHTTPHeaderField: "Authorization")
        http.setValue("application/json", forHTTPHeaderField: "Content-Type")
        http.httpBody = body
        session.dataTask(with: http) { data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if error == nil && status == 200 {
                // Un rappel : sa notification remplacée ici, sans son, par ce qui s'est fait.
                if request.reminder, let text = field("text", in: data) {
                    return tell(text, about: notification, title: notification.request.content.title, passive: true, then: finish.call)
                }
                return finish.call()
            }
            tell(error == nil ? (message(in: data) ?? failed) : failed, about: notification, then: finish.call)
        }.resume()
    }

    /// Un texte de la réponse du service (`{ state, text }`).
    private static func field(_ name: String, in data: Data?) -> String? {
        guard let data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let value = json[name] as? String, !value.isEmpty else { return nil }
        return value
    }

    /// Le message d'une erreur du service (`{ error: { message } }`), déjà en français.
    private static func message(in data: Data?) -> String? {
        guard let data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let error = json["error"] as? [String: Any], let message = error["message"] as? String, !message.isEmpty else { return nil }
        return message
    }

    /// Une notification locale, à la place de la demande si elle est encore là (même identifiant), sans son. `title` : le
    /// nom de l'agent pour un rappel ; `passive` : l'écran ne s'allume pas (ce qu'on vient de faire, pas un souci).
    static func tell(_ text: String, about notification: UNNotification, title: String = "Orion", passive: Bool = false, then: @escaping () -> Void) {
        let original = notification.request.content
        let content = UNMutableNotificationContent()
        content.title = title.isEmpty ? "Orion" : title
        if !original.subtitle.isEmpty { content.subtitle = original.subtitle }
        content.body = text
        content.threadIdentifier = original.threadIdentifier
        content.interruptionLevel = passive ? .passive : .active
        var info: [AnyHashable: Any] = [OrionNotifications.localKey: true]
        if let conversationId = original.userInfo["conversationId"] as? String { info["conversationId"] = conversationId }
        content.userInfo = info
        let request = UNNotificationRequest(identifier: notification.request.identifier, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in then() }
    }

    /// Le temps de finir en arrière-plan (une trentaine de secondes laissées par iOS), puis `done`, une seule fois.
    private final class Finish {
        private var done: (() -> Void)?
        private var task: UIBackgroundTaskIdentifier = .invalid

        init(_ done: @escaping () -> Void) {
            self.done = done
            task = UIApplication.shared.beginBackgroundTask(withName: "Orion.notificationAction") { [weak self] in self?.call() }
        }

        func call() {
            DispatchQueue.main.async {
                guard let done = self.done else { return }
                self.done = nil
                done()
                if self.task != .invalid {
                    UIApplication.shared.endBackgroundTask(self.task)
                    self.task = .invalid
                }
            }
        }
    }
}

/// De quoi répondre sans la webview : l'adresse du service, la clé de cet appareil (`ord_…`) et son identifiant de
/// synchro. Dans le Trousseau, lisible après le premier déverrouillage (un bouton touché iPhone verrouillé), cet appareil
/// seulement, jamais synchronisée. L'app la range après chaque inscription aux notifications et la retire à la déconnexion.
enum ActionAccess {
    struct Value: Codable {
        let url: String
        let token: String
        let device: String
    }

    private static let service = "io.github.thanhtran0302.orion"
    private static let account = "deviceAccess"

    private static var item: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    static func save(_ value: Value) throws {
        SecItemDelete(item as CFDictionary)
        var add = item
        add[kSecValueData as String] = try JSONEncoder().encode(value)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    static func read() -> Value? {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONDecoder().decode(Value.self, from: data)
    }

    static func clear() {
        SecItemDelete(item as CFDictionary)
    }
}

/// Les méthodes du plugin natif (src/native.ts) qui rangent et retirent cet accès.
extension OrionNativePlugin {
    @objc func setActionAccess(_ call: CAPPluginCall) {
        guard let url = call.getString("url"), let scheme = URL(string: url)?.scheme, scheme == "https" || scheme == "http",
              let token = call.getString("token"), token.hasPrefix("ord_"),
              let device = call.getString("device"), !device.isEmpty else {
            return call.reject("Accès invalide.")
        }
        do {
            try ActionAccess.save(.init(url: url, token: token, device: device))
            call.resolve()
        } catch {
            call.reject("Trousseau indisponible : \(error.localizedDescription)")
        }
    }

    @objc func clearActionAccess(_ call: CAPPluginCall) {
        ActionAccess.clear()
        call.resolve()
    }
}
