// « Parler à Orion » (ticket #46) : l'action pour Siri, Raccourcis et le bouton Action.
import AppIntents
import Capacitor
import Foundation
import UIKit

/// « Parler à Orion » : un appui sur le bouton Action, « Dis Siri, parle à Orion », ou l'action de l'app Raccourcis.
/// L'action ne fait qu'ouvrir Orion et ranger la demande (`TalkRequest`) : le micro s'ouvre dans l'app, à l'écran, avec
/// la barre d'enregistrement visible (src/talk.ts, puis la conversation de l'agent). Rien n'est enregistré ici.
struct TalkIntent: AppIntent {
    static let title: LocalizedStringResource = "Talk to Orion"
    static let description: IntentDescription? = IntentDescription("Opens Orion and listens to you right away.")
    /// L'app au premier plan (Face ID d'abord si l'iPhone est verrouillé) : jusqu'à iOS 25, puis `supportedModes`.
    static let openAppWhenRun: Bool = true

    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .foreground }

    @Parameter(title: "Agent", description: "Orion by default, or the agent chosen in Orion's Settings.")
    var agent: AgentEntity?

    func perform() async throws -> some IntentResult {
        TalkRequest.post(agent: agent)
        return .result()
    }
}

/// Les phrases pour Siri (la région de développement d'Orion est le français), et l'action dans Spotlight et le choix
/// « Raccourci » du bouton Action.
struct OrionShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: TalkIntent(),
            phrases: [
                "Talk to \(.applicationName)",
                "Dictate to \(.applicationName)",
                "Talk to \(\.$agent) in \(.applicationName)",
            ],
            shortTitle: "Talk to Orion",
            systemImageName: "waveform"
        )
    }
}

/// Un agent d'Orion, tel que Siri et Raccourcis le proposent : son identifiant et son prénom, rien d'autre.
struct AgentEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Agent"
    static let defaultQuery = AgentQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

/// La liste des agents, Orion en premier. Un agent supprimé depuis qu'on l'a choisi dans Raccourcis garde son prénom :
/// l'action s'ouvre quand même, et Orion dit « Léa n'est plus là : c'est Orion qui t'écoute ».
struct AgentQuery: EntityStringQuery {
    func entities(for identifiers: [AgentEntity.ID]) async throws -> [AgentEntity] {
        let all = TalkAgents.all()
        return identifiers.map { id in all.first { $0.id == id } ?? AgentEntity(id: id, name: TalkAgents.name(of: id) ?? "This agent") }
    }

    func entities(matching string: String) async throws -> [AgentEntity] {
        let wanted = TalkAgents.fold(string)
        return TalkAgents.all().filter { TalkAgents.fold($0.name).contains(wanted) }
    }

    func suggestedEntities() async throws -> [AgentEntity] {
        TalkAgents.all()
    }
}

/// Les agents pour Siri : la liste que l'app vient de donner (`talkTargets`), sinon agents.json, écrit en clair par
/// l'app dans Application Support/Orion (src/shims/fs.ts). Seuls `id` et `name` sont lus.
enum TalkAgents {
    private static let lock = NSLock()
    private static var given: [AgentEntity]?
    private static let namesKey = "orion.talk.names"

    static func set(_ agents: [AgentEntity]) {
        lock.withLock { given = agents }
        // Les prénoms, retenus : un agent supprimé se dit encore par son prénom.
        var names = UserDefaults.standard.dictionary(forKey: namesKey) as? [String: String] ?? [:]
        if names.count > 300 { names = [:] }
        for agent in agents { names[agent.id] = agent.name }
        UserDefaults.standard.set(names, forKey: namesKey)
    }

    static func all() -> [AgentEntity] {
        if let given = lock.withLock({ given }), !given.isEmpty { return given }
        return fromFile()
    }

    static func name(of id: String) -> String? {
        (UserDefaults.standard.dictionary(forKey: namesKey) as? [String: String])?[id]
    }

    /// Sans accents ni majuscules : « lea » trouve Léa.
    static func fold(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US"))
    }

    /// Orion d'abord, puis les autres par ordre de création, comme listAgents (apps/desktop/src/main/agents.ts).
    private static func fromFile() -> [AgentEntity] {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let url = base.appendingPathComponent("Orion", isDirectory: true).appendingPathComponent("agents.json")
        guard let data = try? Data(contentsOf: url), let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return [AgentEntity(id: "orion", name: "Orion")]
        }
        let sorted = list.sorted { a, b in
            let (ma, mb) = (a["master"] as? Bool == true, b["master"] as? Bool == true)
            if ma != mb { return ma }
            return (a["createdAt"] as? Double ?? 0) < (b["createdAt"] as? Double ?? 0)
        }
        return sorted.compactMap { item in
            guard let id = item["id"] as? String, let name = item["name"] as? String else { return nil }
            return AgentEntity(id: id, name: name)
        }
    }
}

/// La demande rangée par `TalkIntent`, jusqu'à ce que le plugin la remette au JavaScript. L'app peut être en train de
/// démarrer (le plugin la prend à son chargement) ou déjà ouverte (une notification le prévient).
enum TalkRequest {
    static let posted = Notification.Name("io.github.thanhtran0302.orion.talk")
    private static let lock = NSLock()
    private static var pending: [String: Any]?

    static func post(agent: AgentEntity?) {
        var data: [String: Any] = ["action": "talk"]
        if let agent {
            data["agentId"] = agent.id
            data["agentName"] = agent.name
        }
        lock.withLock { pending = data }
        NotificationCenter.default.post(name: posted, object: nil)
    }

    static func take() -> [String: Any]? {
        lock.withLock {
            defer { pending = nil }
            return pending
        }
    }
}

extension OrionNativePlugin {
    /// À `load()` : la demande qui a lancé l'app, puis celles qui arrivent app ouverte.
    func listenForTalk() {
        NotificationCenter.default.addObserver(self, selector: #selector(deliverTalk), name: TalkRequest.posted, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(deliverTalk), name: UIApplication.didBecomeActiveNotification, object: nil)
        deliverTalk()
    }

    /// Seulement app au premier plan : le micro ne s'ouvre jamais en arrière-plan. Sinon, au retour de l'app. L'événement
    /// attend que le JavaScript l'écoute (src/talk.ts, après le premier rendu).
    @objc func deliverTalk() {
        DispatchQueue.main.async {
            guard UIApplication.shared.applicationState == .active, let request = TalkRequest.take() else { return }
            self.notifyListeners("talk", data: request, retainUntilConsumed: true)
        }
    }

    /// La liste des agents a changé dans l'app : Siri et Raccourcis proposent les bons prénoms.
    @objc func talkTargets(_ call: CAPPluginCall) {
        let agents = (call.getArray("agents") ?? []).compactMap { $0 as? JSObject }.compactMap { item -> AgentEntity? in
            guard let id = item["id"] as? String, let name = item["name"] as? String else { return nil }
            return AgentEntity(id: id, name: name)
        }
        TalkAgents.set(agents)
        OrionShortcuts.updateAppShortcutParameters()
        call.resolve()
    }
}

/// Les minuteurs de la dictée lancée d'un geste (`startDictation({ endpointMs, silenceMs })`) : la fin de phrase, qui
/// repart à chaque nouveau mot, et le silence du début. Sur la file principale. Sans options, rien ne change : la dictée
/// attend qu'on l'arrête.
final class DictationTimers {
    private var endpoint: DispatchWorkItem?
    private var silence: DispatchWorkItem?
    private var endpointMs: Int?

    func start(endpointMs: Int?, silenceMs: Int?, nothingHeard: @escaping () -> Void) {
        cancel()
        self.endpointMs = endpointMs
        if let silenceMs { silence = schedule(silenceMs, nothingHeard) }
    }

    /// Le texte a changé : quelqu'un parle, la fin de phrase repart de zéro.
    func heard(_ text: String, endpointReached: @escaping () -> Void) {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        silence?.cancel()
        silence = nil
        guard let endpointMs else { return }
        endpoint?.cancel()
        endpoint = schedule(endpointMs, endpointReached)
    }

    func cancel() {
        endpoint?.cancel()
        silence?.cancel()
        endpoint = nil
        silence = nil
        endpointMs = nil
    }

    private func schedule(_ ms: Int, _ action: @escaping () -> Void) -> DispatchWorkItem {
        let work = DispatchWorkItem(block: action)
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms), execute: work)
        return work
    }
}
