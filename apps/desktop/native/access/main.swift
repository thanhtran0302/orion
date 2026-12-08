import AppKit
import Foundation

/// OrionAccess : le petit programme du Mac qui lit, pour les agents, ce que l'utilisateur a autorisé (DeviceData.swift :
/// position, contacts, agenda, rappels, photos), et y ajoute ou change ce qu'il a accepté (agenda, rappels, contacts). L'app Orion le lance (apps/desktop/src/main/deviceNative.ts) et lui
/// parle en lignes JSON sur l'entrée et la sortie standard :
///
///   → {"id":"1","op":"status","kind":"contacts"}             ← {"id":"1","ok":true,"result":{"permission":"granted"}}
///   → {"id":"2","op":"request","kind":"location"}            ← la fenêtre de macOS, puis {"permission":…}
///   → {"id":"3","op":"query","kind":"contacts","args":{…}}   ← {"id":"3","ok":true,"result":{…}} ou {"ok":false,"error":…}
///   → {"id":"4","op":"names","args":{"handles":["+33…"]}}   ← {"id":"4","ok":true,"result":{"names":{"+33…":"Marie Dupont"}}}
///   → {"id":"5","op":"change","kind":"reminders","args":{"action":"add",…}}  ← l'élément ajouté, modifié ou supprimé
///     (seulement après l'accord de l'utilisateur, demandé par le serveur ; ticket 13)
///
/// Pourquoi un programme à part : Electron ne sait pas demander la position à macOS (Core Location), ni lire Contacts,
/// Calendrier ou Photos. C'est une app (OrionAccess.app, dans les ressources d'Orion) pour que la position lui soit
/// accordée : Core Location ne passe pas l'autorisation d'Orion à ses enfants. Contacts, Calendrier et Photos, eux,
/// sont accordés à Orion, qui le lance. Il s'arrête quand Orion ferme son entrée.

let output = FileHandle.standardOutput
let writing = NSLock()

func send(_ message: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
    writing.lock()
    output.write(data)
    output.write(Data("\n".utf8))
    writing.unlock()
}

func handle(_ message: [String: Any]) {
    let id = message["id"] as? String ?? ""
    let kind = message["kind"] as? String ?? ""
    switch message["op"] as? String {
    case "status":
        send(["id": id, "ok": true, "result": ["permission": DeviceData.shared.status(kind)]])
    case "request":
        DeviceData.shared.request(kind) { permission in send(["id": id, "ok": true, "result": ["permission": permission]]) }
    case "names":
        let handles = (message["args"] as? [String: Any])?["handles"] as? [String] ?? []
        send(["id": id, "ok": true, "result": ["names": DeviceData.shared.names(handles)]])
    case "query", "change":
        let reply: DeviceData.Done = { result in
            switch result {
            case .success(let value): send(["id": id, "ok": true, "result": value])
            case .failure(let failure): send(["id": id, "ok": false, "error": failure.message])
            }
        }
        let args = message["args"] as? [String: Any] ?? [:]
        if message["op"] as? String == "change" { DeviceData.shared.change(kind, args: args, done: reply) } else { DeviceData.shared.query(kind, args: args, done: reply) }
    default:
        send(["id": id, "ok": false, "error": "Opération inconnue."])
    }
}

// L'entrée se lit à part ; chaque demande est traitée sur la file principale (Core Location y tient).
DispatchQueue.global(qos: .userInitiated).async {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8), let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
        DispatchQueue.main.async { handle(message) }
    }
    exit(0)
}

// Une app sans fenêtre ni icône dans le Dock (LSUIElement), pour que macOS puisse lui montrer ses fenêtres d'autorisation.
let application = NSApplication.shared
application.setActivationPolicy(.accessory)
send(["ready": true])
application.run()
