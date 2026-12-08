import AVFoundation
import Capacitor
import Security
import Speech
import UIKit
import UserNotifications

/// Ce que la webview d'Orion ne sait pas faire seule (voir src/native.ts) : fichiers de userData, clé de safeStorage
/// dans le Trousseau, requêtes vers Hermes (sans CORS, flux SSE compris), apparence, partage. Fichiers sur la file
/// `files`, réseau sur la file `net`.
@objc(OrionNativePlugin)
public class OrionNativePlugin: CAPPlugin, CAPBridgedPlugin, URLSessionDataDelegate {
    public let identifier = "OrionNativePlugin"
    public let jsName = "OrionNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "boot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setTheme", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "download", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "extractText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "haptic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startDictation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopDictation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelDictation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "speak", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopSpeaking", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "speechVoices", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBar", returnType: CAPPluginReturnPromise),
        // Les données de l'iPhone pour les agents (DeviceAccess.swift).
        CAPPluginMethod(name: "accessStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "accessRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "accessQuery", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "accessChange", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFolder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "folderInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "folderList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "folderSearch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "folderRead", returnType: CAPPluginReturnPromise),
        // « Parler à Orion » : les prénoms des agents pour Siri (Talk.swift).
        CAPPluginMethod(name: "talkTargets", returnType: CAPPluginReturnPromise),
        // Les boutons des notifications (OrionNotifications.swift) : la clé de l'appareil dans le Trousseau.
        CAPPluginMethod(name: "setActionAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearActionAccess", returnType: CAPPluginReturnPromise),
    ]

    private let files = DispatchQueue(label: "io.github.thanhtran0302.orion.files")
    private let net = DispatchQueue(label: "io.github.thanhtran0302.orion.net")
    private var device = "iPhone"
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    // Dictée d'un message vocal (startDictation), sur la file principale ; `lastLevel` sur celle du micro.
    private var dictationEngine: AVAudioEngine?
    private var dictationRequest: SFSpeechAudioBufferRecognitionRequest?
    private var dictationTask: SFSpeechRecognitionTask?
    private var dictationText = ""
    private var dictationStart: Date?
    private var dictationStop: Date?
    private var dictationFinish: CAPPluginCall?
    private var lastLevel: TimeInterval = 0
    /// La dictée lancée d'un geste (« Parler à Orion ») : fin de phrase au silence, rien entendu (Talk.swift).
    private let dictationTimers = DictationTimers()

    // « Écouter » une réponse (speak), sur la file principale : la lecture en cours et son dernier morceau.
    private lazy var synthesizer: AVSpeechSynthesizer = {
        let synthesizer = AVSpeechSynthesizer()
        synthesizer.delegate = self
        return synthesizer
    }()
    private var speechId: String?
    private var speechLast: AVSpeechUtterance?

    /// La barre en Liquid Glass (GlassBar.swift), posée au premier `setBar`.
    private var bar: UIView?

    override public func load() {
        device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        // En arrière-plan, iOS laisse une trentaine de secondes : une réponse presque finie arrive, et sa notification part.
        NotificationCenter.default.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        // « Parler à Orion » : la demande du bouton Action, de Siri ou de Raccourcis (Talk.swift).
        listenForTalk()
    }

    @objc private func didEnterBackground() {
        guard backgroundTask == .invalid else { return }
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Orion") { [weak self] in self?.endBackgroundTask() }
    }

    @objc private func willEnterForeground() {
        endBackgroundTask()
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    // MARK: - Démarrage et fichiers de userData

    /// Application Support/Orion, comme ~/Library/Application Support/Orion sur le Mac.
    private lazy var userData: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("Orion", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    /// Seulement un nom de fichier, directement dans userData.
    private func fileURL(_ call: CAPPluginCall) -> URL? {
        guard let name = call.getString("name"), !name.isEmpty, !name.contains("/"), name != ".", name != ".." else { return nil }
        return userData.appendingPathComponent(name)
    }

    @objc func boot(_ call: CAPPluginCall) {
        let device = self.device
        // La barre en Liquid Glass (setBar) : iPhone, iOS 26 et plus.
        var glass = false
        if #available(iOS 26.0, *) { glass = device == "iPhone" }
        files.async {
            var contents: [String: String] = [:]
            for name in (try? FileManager.default.contentsOfDirectory(atPath: self.userData.path)) ?? [] {
                let url = self.userData.appendingPathComponent(name)
                if let data = try? Data(contentsOf: url), let text = String(data: data, encoding: .utf8) { contents[name] = text }
            }
            do {
                let key = try Keychain.safeStorageKey()
                let info = Bundle.main.infoDictionary ?? [:]
                call.resolve([
                    "files": contents,
                    "key": key.base64EncodedString(),
                    "version": info["CFBundleShortVersionString"] as? String ?? "0",
                    "build": info["CFBundleVersion"] as? String ?? "0",
                    "device": device,
                    "glass": glass,
                ])
            } catch {
                call.reject("Trousseau indisponible : \(error.localizedDescription)")
            }
        }
    }

    @objc func writeFile(_ call: CAPPluginCall) {
        guard let url = fileURL(call), let text = call.getString("data") else { return call.reject("Fichier invalide.") }
        files.async {
            do {
                try Data(text.utf8).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                call.resolve()
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func removeFile(_ call: CAPPluginCall) {
        guard let url = fileURL(call) else { return call.reject("Fichier invalide.") }
        files.async {
            try? FileManager.default.removeItem(at: url)
            call.resolve()
        }
    }

    // MARK: - Requêtes vers Hermes

    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        // Silence maximale entre deux morceaux d'une réponse (le flux d'un run envoie des « keepalive »), comme Node.
        config.timeoutIntervalForRequest = 300
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        queue.underlyingQueue = net
        return URLSession(configuration: config, delegate: self, delegateQueue: queue)
    }()

    private var tasks: [String: URLSessionTask] = [:]
    private var taskIds: [Int: String] = [:]

    @objc func fetch(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let raw = call.getString("url"), let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return call.reject("Adresse invalide.") }
        var request = URLRequest(url: url)
        request.httpMethod = call.getString("method") ?? "GET"
        for (name, value) in call.getObject("headers") ?? [:] {
            if let value = value as? String { request.setValue(value, forHTTPHeaderField: name) }
        }
        // Des octets (un morceau de document) arrivent en base64, le reste en texte.
        if let raw = call.getString("bodyBase64") {
            guard let data = Data(base64Encoded: raw) else { return call.reject("Corps invalide.") }
            request.httpBody = data
        } else if let body = call.getString("body") {
            request.httpBody = Data(body.utf8)
        }
        net.async {
            let task = self.session.dataTask(with: request)
            self.tasks[id] = task
            self.taskIds[task.taskIdentifier] = id
            task.resume()
            call.resolve()
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        net.async {
            self.tasks[id]?.cancel()
            call.resolve()
        }
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                           completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        if let id = taskIds[dataTask.taskIdentifier], let http = response as? HTTPURLResponse {
            var headers: [String: String] = [:]
            for (name, value) in http.allHeaderFields { headers[String(describing: name).lowercased()] = String(describing: value) }
            notifyListeners("fetchHead", data: ["id": id, "status": http.statusCode, "headers": headers])
        }
        completionHandler(.allow)
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let id = taskIds[dataTask.taskIdentifier] else { return }
        notifyListeners("fetchData", data: ["id": id, "data": data.base64EncodedString()])
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let id = taskIds.removeValue(forKey: task.taskIdentifier) else { return }
        tasks.removeValue(forKey: id)
        var end: [String: Any] = ["id": id]
        if let error {
            let (code, message) = Self.describe(error)
            end["code"] = code
            end["error"] = message
        }
        notifyListeners("fetchEnd", data: end)
    }

    /// Les codes de Node que lit `networkErrorMessage` (hermes.ts), et un message en français pour les autres cas.
    private static func describe(_ error: Error) -> (String, String) {
        guard let error = error as? URLError else { return ("", error.localizedDescription) }
        switch error.code {
        case .cannotFindHost, .dnsLookupFailed: return ("ENOTFOUND", error.localizedDescription)
        case .cannotConnectToHost: return ("ECONNREFUSED", error.localizedDescription)
        case .timedOut: return ("UND_ERR_CONNECT_TIMEOUT", error.localizedDescription)
        case .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot:
            return ("CERT_UNTRUSTED", error.localizedDescription)
        case .secureConnectionFailed, .clientCertificateRejected, .clientCertificateRequired: return ("SSL_FAILED", error.localizedDescription)
        case .notConnectedToInternet: return ("", "Pas de connexion Internet.")
        // Données cellulaires coupées, itinérance coupée à l'étranger, appel en cours : rien n'est parti. Sans code, la
        // boîte d'envoi croyait que la demande avait pu arriver, et abandonnait le message au bout de 30 min au lieu de 12 h.
        case .dataNotAllowed, .internationalRoamingOff, .callIsActive: return ("ENETUNREACH", "Pas de connexion Internet.")
        case .networkConnectionLost: return ("", "La connexion au serveur a été coupée.")
        case .appTransportSecurityRequiresSecureConnection: return ("", "iOS refuse cette adresse http : utilise une adresse https.")
        case .cancelled: return ("", "Requête annulée.")
        default: return ("", error.localizedDescription)
        }
    }

    // MARK: - Apparence

    /// Le thème choisi dans les Réglages d'Orion : la webview suit (prefers-color-scheme), la barre d'état aussi.
    @objc func setTheme(_ call: CAPPluginCall) {
        let theme = call.getString("theme")
        let style: UIUserInterfaceStyle = theme == "light" ? .light : theme == "dark" ? .dark : .unspecified
        DispatchQueue.main.async {
            self.bridge?.viewController?.view.window?.overrideUserInterfaceStyle = style
            call.resolve()
        }
    }

    /// La barre native du bas de la liste, en Liquid Glass (lib/nativeBar.ts de l'interface) : ses boutons, ou `items`
    /// absent pour la cacher. Un toucher revient par l'événement `barAction`.
    @objc func setBar(_ call: CAPPluginCall) {
        let items = call.getArray("items")?.compactMap { $0 as? JSObject }
        DispatchQueue.main.async {
            guard #available(iOS 26.0, *), let view = self.bridge?.viewController?.view else { return call.resolve() }
            let bar = self.bar as? GlassBar ?? GlassBar.install(in: view)
            if self.bar == nil {
                bar.onAction = { [weak self] id in self?.notifyListeners("barAction", data: ["id": id]) }
                self.bar = bar
            }
            bar.show(items?.compactMap { GlassBar.Item($0) })
            call.resolve()
        }
    }

    // MARK: - Divers

    /// Copier (ticket 47) : le texte, et, avec `html`, la même chose mise en forme, en HTML et en RTF, d'un coup. Mail, Notes,
    /// Pages ou Gmail prennent la forme qu'ils savent lire ; une app qui ne lit que du texte a le texte propre.
    @objc func copy(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        let html = call.getString("html") ?? ""
        DispatchQueue.main.async {
            if html.isEmpty {
                UIPasteboard.general.string = text
            } else {
                var item: [String: Any] = ["public.html": html, "public.utf8-plain-text": text]
                if let rtf = Self.rtf(fromHTML: html) { item["public.rtf"] = rtf }
                UIPasteboard.general.setItems([item])
            }
            call.resolve()
        }
    }

    /// Le RTF d'un HTML, par NSAttributedString (WebKit, sur la file principale). Les images sont retirées avant : leur
    /// chargement bloquerait l'écran, et les apps qui veulent l'image la prennent dans le HTML.
    private static func rtf(fromHTML html: String) -> Data? {
        let page = "<meta charset=\"utf-8\">" + html.replacingOccurrences(of: "<img[^>]*>", with: "", options: .regularExpression)
        guard let attributed = try? NSAttributedString(
            data: Data(page.utf8),
            options: [.documentType: NSAttributedString.DocumentType.html, .characterEncoding: String.Encoding.utf8.rawValue],
            documentAttributes: nil
        ) else { return nil }
        return try? attributed.data(from: NSRange(location: 0, length: attributed.length), documentAttributes: [.documentType: NSAttributedString.DocumentType.rtf])
    }

    /// Petite vibration des gestes de l'interface : appui long, glisser pour répondre.
    @objc func haptic(_ call: CAPPluginCall) {
        let style = call.getString("style") ?? "light"
        DispatchQueue.main.async {
            if style == "selection" {
                UISelectionFeedbackGenerator().selectionChanged()
            } else {
                UIImpactFeedbackGenerator(style: style == "medium" ? .medium : .light).impactOccurred()
            }
            call.resolve()
        }
    }

    @objc func setBadge(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().setBadgeCount(max(0, call.getInt("count") ?? 0)) { _ in call.resolve() }
    }

    @objc func open(_ call: CAPPluginCall) {
        guard let url = URL(string: call.getString("url") ?? "") else { return call.reject("Adresse invalide.") }
        DispatchQueue.main.async {
            UIApplication.shared.open(url) { _ in call.resolve() }
        }
    }

    /// Les réglages d'Orion dans l'app Réglages (les notifications, si demandé).
    @objc func openSettings(_ call: CAPPluginCall) {
        let raw = call.getBool("notifications") == true ? UIApplication.openNotificationSettingsURLString : UIApplication.openSettingsURLString
        DispatchQueue.main.async {
            guard let url = URL(string: raw) else { return call.resolve() }
            UIApplication.shared.open(url) { _ in call.resolve() }
        }
    }

    /// Un fichier (l'export CSV) dans la feuille de partage : Enregistrer dans Fichiers, AirDrop, Mail…
    @objc func share(_ call: CAPPluginCall) {
        let name = (call.getString("name") ?? "export.txt").replacingOccurrences(of: "/", with: "-")
        let url: URL
        do {
            url = try Self.exportFolder().appendingPathComponent(name)
            let raw = call.getString("data") ?? ""
            // Un fichier téléchargé (PDF, tableur…) arrive en base64 ; un export, en texte.
            let data = call.getBool("base64") == true ? (Data(base64Encoded: raw) ?? Data()) : Data(raw.utf8)
            try data.write(to: url, options: .atomic)
        } catch {
            return call.reject(error.localizedDescription)
        }
        presentShareSheet(url, call)
    }

    /// Un document du serveur : URLSession l'écrit dans un fichier (il peut peser des Go, la webview ne le verrait jamais
    /// en entier), puis la feuille de partage. Une erreur du serveur arrive en JSON : son message est rendu.
    @objc func download(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let source = URL(string: raw),
              let scheme = source.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return call.reject("Adresse invalide.") }
        var request = URLRequest(url: source)
        for (name, value) in call.getObject("headers") ?? [:] {
            if let value = value as? String { request.setValue(value, forHTTPHeaderField: name) }
        }
        let name = (call.getString("name") ?? "Document").replacingOccurrences(of: "/", with: "-")
        session.downloadTask(with: request) { location, response, error in
            guard let location, let http = response as? HTTPURLResponse else {
                return call.reject(error?.localizedDescription ?? "Le serveur ne répond pas. Réessaie dans un instant.")
            }
            guard http.statusCode == 200 else {
                let body = (try? Data(contentsOf: location)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
                let message = (body?["error"] as? [String: Any])?["message"] as? String
                return call.reject(message ?? "Le serveur a répondu \(http.statusCode).")
            }
            let url: URL
            do {
                url = try Self.exportFolder().appendingPathComponent(name)
                try FileManager.default.moveItem(at: location, to: url)
            } catch {
                return call.reject(error.localizedDescription)
            }
            self.presentShareSheet(url, call)
        }.resume()
    }

    /// Un dossier à lui pour chaque fichier partagé : deux téléchargements à la fois vidaient le même `Orion-export`, et
    /// le second effaçait le fichier du premier pendant que sa feuille de partage était ouverte.
    private static func exportFolder() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("Orion-export", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func presentShareSheet(_ url: URL, _ call: CAPPluginCall) {
        let dir = url.deletingLastPathComponent()
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController else {
                try? FileManager.default.removeItem(at: dir)
                return call.reject("Fenêtre indisponible.")
            }
            // Une autre feuille déjà ouverte (deux téléchargements à la fois) : UIKit refuse la seconde sans rien dire,
            // et l'appel restait sans réponse (le bouton « Télécharger » attendait pour toujours). On le dit.
            guard presenter.presentedViewController == nil, presenter.view.window != nil else {
                try? FileManager.default.removeItem(at: dir)
                return call.reject("Une autre fenêtre est ouverte par-dessus Orion : ferme-la, puis réessaie.")
            }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.completionWithItemsHandler = { activity, completed, _, _ in
                // Fini, ou fermée sans rien choisir : le fichier ne sert plus. Une activité annulée peut laisser la feuille
                // ouverte : le fichier reste alors (iOS vide lui-même le dossier temporaire).
                if completed || activity == nil { try? FileManager.default.removeItem(at: dir) }
                call.resolve(["completed": completed])
            }
            if let popover = sheet.popoverPresentationController {
                popover.sourceView = presenter.view
                popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
                popover.permittedArrowDirections = []
            }
            presenter.present(sheet, animated: true)
        }
    }

    // MARK: - Messages vocaux

    /// Dictée d'un message vocal : le micro est transcrit par la reconnaissance vocale d'Apple, sur l'iPhone quand il
    /// sait le faire (gratuit, hors ligne, rien ne part). Le texte arrive au fur et à mesure (« dictation »), le niveau
    /// du micro aussi (« dictationLevel »), jusqu'à stopDictation ou cancelDictation. Lancée d'un geste : `endpointMs`,
    /// elle s'arrête d'elle-même après le dernier mot ; `silenceMs`, si rien n'est dit (événement `ended`).
    @objc func startDictation(_ call: CAPPluginCall) {
        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else {
                return call.reject("Autorise la reconnaissance vocale pour Orion, dans Réglages > Orion.", "denied")
            }
            AVAudioApplication.requestRecordPermission { granted in
                guard granted else { return call.reject("Autorise le micro pour Orion, dans Réglages > Orion.", "denied") }
                DispatchQueue.main.async { self.beginDictation(call) }
            }
        }
    }

    private func beginDictation(_ call: CAPPluginCall) {
        endDictation()
        endSpeech(state: "cancel")
        let language = Locale.preferredLanguages.first ?? "fr-FR"
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: language)) ?? SFSpeechRecognizer(), recognizer.isAvailable else {
            return call.reject("La reconnaissance vocale n'est pas disponible pour le moment.")
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        // Sur l'iPhone quand il sait le faire : rien ne part, et pas de limite de durée.
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        let engine = AVAudioEngine()
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let input = engine.inputNode
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { [weak self] buffer, _ in
                request.append(buffer)
                self?.reportLevel(buffer)
            }
            engine.prepare()
            try engine.start()
        } catch {
            engine.inputNode.removeTap(onBus: 0)
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            return call.reject("Le micro n'a pas pu démarrer : \(error.localizedDescription)")
        }
        dictationEngine = engine
        dictationRequest = request
        dictationText = ""
        dictationStart = Date()
        dictationStop = nil
        dictationTimers.start(endpointMs: call.getInt("endpointMs"), silenceMs: call.getInt("silenceMs")) { [weak self] in self?.nothingHeard(request) }
        dictationTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self, self.dictationRequest === request else { return }
                if let result {
                    let changed = result.bestTranscription.formattedString != self.dictationText
                    self.dictationText = result.bestTranscription.formattedString
                    self.notifyListeners("dictation", data: ["text": self.dictationText])
                    if changed { self.dictationTimers.heard(self.dictationText) { [weak self] in self?.endpointReached(request) } }
                }
                if result?.isFinal == true { self.finishDictation(error: nil) }
                else if let error { self.finishDictation(error: error) }
            }
        }
        call.resolve(["onDevice": request.requiresOnDeviceRecognition])
    }

    /// Fin de l'enregistrement : le texte final arrive un peu après (au plus 2 secondes d'attente).
    @objc func stopDictation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            // Plus d'enregistrement (annulé, ou fini de lui-même) : rien à rendre, surtout pas le texte d'une dictée passée.
            guard let request = self.dictationRequest else { return call.resolve(["text": "", "durationMs": 0]) }
            self.dictationFinish = call
            self.dictationStop = Date()
            self.dictationEngine?.stop()
            self.dictationEngine?.inputNode.removeTap(onBus: 0)
            request.endAudio()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                if self.dictationRequest === request { self.finishDictation(error: nil) }
            }
        }
    }

    @objc func cancelDictation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            // « Envoyer » attendait le texte final (stopDictation) quand on a changé de conversation : il reçoit une
            // réponse vide, au lieu d'une promesse qui ne finissait jamais.
            self.dictationFinish?.resolve(["text": "", "durationMs": 0])
            self.dictationFinish = nil
            self.dictationTask?.cancel()
            self.endDictation()
            call.resolve()
        }
    }

    /// Le texte final, à stopDictation qui l'attend ; sinon un événement : la dictée s'est arrêtée d'elle-même.
    private func finishDictation(error: Error?) {
        guard dictationRequest != nil else { return }
        let durationMs = dictationStart.map { Int((dictationStop ?? Date()).timeIntervalSince($0) * 1000) } ?? 0
        let text = dictationText
        if let call = dictationFinish {
            dictationFinish = nil
            call.resolve(["text": text, "durationMs": durationMs])
        } else {
            var data: [String: Any] = ["text": text, "ended": true, "durationMs": durationMs]
            // « Aucune parole détectée » (1110) n'est pas une erreur à montrer : le texte est vide, voilà tout.
            if let error, text.isEmpty, (error as NSError).code != 1110 { data["error"] = error.localizedDescription }
            notifyListeners("dictation", data: data)
        }
        endDictation()
    }

    /// Fin de phrase (« Parler à Orion ») : le micro s'arrête, le texte final arrive un peu après (2 secondes au plus),
    /// puis l'événement `ended`.
    private func endpointReached(_ request: SFSpeechAudioBufferRecognitionRequest) {
        guard dictationRequest === request, dictationStop == nil, dictationFinish == nil else { return }
        dictationStop = Date()
        dictationEngine?.stop()
        dictationEngine?.inputNode.removeTap(onBus: 0)
        request.endAudio()
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
            if self.dictationRequest === request { self.finishDictation(error: nil) }
        }
    }

    /// Rien entendu (« Parler à Orion ») : la dictée s'arrête, sans texte.
    private func nothingHeard(_ request: SFSpeechAudioBufferRecognitionRequest) {
        guard dictationRequest === request, dictationText.isEmpty, dictationFinish == nil else { return }
        dictationTask?.cancel()
        dictationStop = Date()
        finishDictation(error: nil)
    }

    private func endDictation() {
        dictationTimers.cancel()
        dictationEngine?.stop()
        dictationEngine?.inputNode.removeTap(onBus: 0)
        dictationEngine = nil
        dictationRequest?.endAudio()
        dictationRequest = nil
        dictationTask = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// Le niveau du micro, de 0 (silence) à 1, une dizaine de fois par seconde : il anime l'enregistrement.
    private func reportLevel(_ buffer: AVAudioPCMBuffer) {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
        let now = Date().timeIntervalSinceReferenceDate
        guard now - lastLevel > 0.08 else { return }
        lastLevel = now
        var sum: Float = 0
        for i in 0..<Int(buffer.frameLength) { sum += samples[i] * samples[i] }
        let decibels = 20 * log10(max(sqrt(sum / Float(buffer.frameLength)), 0.000_01))
        notifyListeners("dictationLevel", data: ["level": max(0, min(1, (decibels + 50) / 50))])
    }

    // MARK: - Écouter une réponse

    /// « Écouter » : la voix française d'iOS dit les morceaux d'une réponse l'un après l'autre (gratuit, sans réseau,
    /// rien ne part). Comme un livre audio : elle parle même avec le bouton silencieux, la musique baisse puis revient.
    /// « speech » dit la fin (`end`), ou l'arrêt (`cancel`) quand une autre lecture, stopSpeaking ou une dictée la coupe.
    /// `voice` : l'identifiant d'une voix de speechVoices (absente de l'iPhone : la voix française par défaut) ; `rate` : 1
    /// pour la vitesse normale. `append` (une réponse lue pendant qu'elle s'écrit) : les morceaux suivent la lecture en
    /// cours, qui prend l'identifiant `id`, sans rien couper ; « end » part après le dernier.
    @objc func speak(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let parts = (call.getArray("parts") as? [String] ?? []).filter { !$0.isEmpty }
        let voiceId = call.getString("voice")
        let rate = Float(call.getDouble("rate") ?? 1)
        let append = call.getBool("append") ?? false
        DispatchQueue.main.async {
            guard self.dictationRequest == nil else { return call.reject("Un message vocal est en cours.") }
            if append, self.speechId != nil {
                self.speechId = id
            } else {
                self.endSpeech(state: "cancel")
                guard !parts.isEmpty else {
                    self.notifyListeners("speech", data: ["id": id, "state": "end"])
                    return call.resolve()
                }
                do {
                    let session = AVAudioSession.sharedInstance()
                    try session.setCategory(.playback, mode: .spokenAudio, options: .duckOthers)
                    try session.setActive(true)
                } catch {
                    return call.reject("La lecture n'a pas pu démarrer : \(error.localizedDescription)")
                }
                self.speechId = id
            }
            let voice = voiceId.flatMap { AVSpeechSynthesisVoice(identifier: $0) } ?? self.frenchVoice()
            let speed = min(max(AVSpeechUtteranceDefaultSpeechRate * rate, AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate)
            for part in parts {
                let utterance = AVSpeechUtterance(string: part)
                utterance.voice = voice
                utterance.rate = speed
                self.synthesizer.speak(utterance)
                self.speechLast = utterance
            }
            call.resolve()
        }
    }

    @objc func stopSpeaking(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.endSpeech(state: "cancel")
            call.resolve()
        }
    }

    /// Les voix françaises de l'iPhone, pour la fiche d'un agent (« Sa voix ») : identifiant, nom (« Audrey (améliorée) »),
    /// langue, qualité. Celles téléchargées dans Réglages, Accessibilité, Contenu énoncé comprises.
    @objc func speechVoices(_ call: CAPPluginCall) {
        let voices = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("fr") }.map { voice -> [String: Any] in
            let quality: String
            switch voice.quality {
            case .premium: quality = "premium"
            case .enhanced: quality = "enhanced"
            default: quality = "default"
            }
            return ["id": voice.identifier, "name": voice.name, "language": voice.language, "quality": quality]
        }
        call.resolve(["voices": voices])
    }

    /// Une voix « améliorée » ou « premium » si l'utilisateur en a téléchargé une, sinon la voix française par défaut.
    private func frenchVoice() -> AVSpeechSynthesisVoice? {
        let best = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == "fr-FR" }.max { $0.quality.rawValue < $1.quality.rawValue }
        if let best, best.quality != .default { return best }
        return AVSpeechSynthesisVoice(language: "fr-FR")
    }

    private func endSpeech(state: String) {
        guard let id = speechId else { return }
        speechId = nil
        speechLast = nil
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        notifyListeners("speech", data: ["id": id, "state": state])
        // Un peu après : la voix doit avoir lâché le son pour que la musique remonte.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            guard self.speechId == nil, self.dictationRequest == nil else { return }
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// Texte d'un document RTF (le reste des documents est lu dans la webview).
    @objc func extractText(_ call: CAPPluginCall) {
        guard let data = Data(base64Encoded: call.getString("data") ?? "") else { return call.reject("Document illisible.") }
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let text = try NSAttributedString(data: data, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil).string
                call.resolve(["text": text])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }
}

extension OrionNativePlugin: AVSpeechSynthesizerDelegate {
    /// Le dernier morceau d'une lecture est dit : elle est finie. (Un morceau arrêté passe par `didCancel` : rien à faire.)
    public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        DispatchQueue.main.async {
            if utterance === self.speechLast { self.endSpeech(state: "end") }
        }
    }
}

/// La clé AES-256 de safeStorage (src/shims/electron.ts), créée au premier lancement. Elle ne quitte pas cet appareil.
enum Keychain {
    private static let service = "io.github.thanhtran0302.orion"
    private static let account = "safeStorage"

    static func safeStorageKey() throws -> Data {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecSuccess, let key = found as? Data, key.count == 32 { return key }
        // Trousseau verrouillé (avant le premier déverrouillage) : surtout ne pas remplacer la clé existante.
        guard status == errSecItemNotFound || status == errSecSuccess else { throw KeychainError(status: status) }

        var key = Data(count: 32)
        let random = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        guard random == errSecSuccess else { throw KeychainError(status: random) }
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(item as CFDictionary)
        var add = item
        add[kSecValueData as String] = key
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let added = SecItemAdd(add as CFDictionary, nil)
        guard added == errSecSuccess else { throw KeychainError(status: added) }
        return key
    }
}

struct KeychainError: LocalizedError {
    let status: OSStatus
    var errorDescription: String? { SecCopyErrorMessageString(status, nil) as String? ?? "erreur \(status)" }
}
