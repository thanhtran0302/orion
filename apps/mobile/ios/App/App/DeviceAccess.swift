import Capacitor
import UIKit
import UniformTypeIdentifiers

/// Les données de l'iPhone pour les agents (src/main/deviceNative.ts) : les autorisations et la lecture passent par
/// DeviceData.swift, le même code que sur le Mac (apps/desktop/native) ; les dossiers que l'utilisateur partage, par
/// SharedFolders, plus bas. En lecture, sauf l'agenda, les rappels et les contacts, qui se changent après l'accord de
/// l'utilisateur (`accessChange`).
extension OrionNativePlugin {
    @objc func accessStatus(_ call: CAPPluginCall) {
        let kind = call.getString("kind") ?? ""
        DispatchQueue.main.async { call.resolve(["permission": DeviceData.shared.status(kind)]) }
    }

    @objc func accessRequest(_ call: CAPPluginCall) {
        let kind = call.getString("kind") ?? ""
        DispatchQueue.main.async {
            DeviceData.shared.request(kind) { permission in call.resolve(["permission": permission]) }
        }
    }

    @objc func accessQuery(_ call: CAPPluginCall) {
        let kind = call.getString("kind") ?? ""
        let args: [String: Any] = call.getObject("args") ?? [:]
        DispatchQueue.main.async {
            DeviceData.shared.query(kind, args: args) { result in
                switch result {
                case .success(let value): call.resolve(["result": value])
                case .failure(let failure): call.reject(failure.message)
                }
            }
        }
    }

    /// Ajouter, modifier ou supprimer dans l'agenda, les rappels ou les contacts (ticket 13), après l'accord de l'utilisateur.
    @objc func accessChange(_ call: CAPPluginCall) {
        let kind = call.getString("kind") ?? ""
        let args: [String: Any] = call.getObject("args") ?? [:]
        DispatchQueue.main.async {
            DeviceData.shared.change(kind, args: args) { result in
                switch result {
                case .success(let value): call.resolve(["result": value])
                case .failure(let failure): call.reject(failure.message)
                }
            }
        }
    }

    @objc func pickFolder(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController else { return call.reject("Fenêtre indisponible.") }
            SharedFolders.shared.pick(from: presenter) { picked in call.resolve(picked) }
        }
    }

    @objc func folderInfo(_ call: CAPPluginCall) {
        folders(call) { try SharedFolders.shared.info($0, call.getString("path") ?? "") }
    }

    @objc func folderList(_ call: CAPPluginCall) {
        folders(call) { try ["entries": SharedFolders.shared.list($0, call.getString("path") ?? "", limit: call.getInt("limit") ?? 200)] }
    }

    @objc func folderSearch(_ call: CAPPluginCall) {
        folders(call) { try ["entries": SharedFolders.shared.search($0, call.getString("query") ?? "", limit: call.getInt("limit") ?? 30)] }
    }

    @objc func folderRead(_ call: CAPPluginCall) {
        folders(call) { try ["data": SharedFolders.shared.read($0, call.getString("path") ?? "").base64EncodedString()] }
    }

    /// Le travail sur un dossier partagé, hors de la file principale ; une erreur part avec sa phrase.
    private func folders(_ call: CAPPluginCall, _ work: @escaping (String) throws -> [String: Any]) {
        guard let bookmark = call.getString("bookmark") else { return call.reject("Dossier manquant.") }
        SharedFolders.shared.queue.async {
            do {
                call.resolve(try work(bookmark))
            } catch let failure as DeviceData.Failure {
                call.reject(failure.message)
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }
}

/// Les dossiers que l'utilisateur choisit dans Fichiers (iCloud Drive, Sur mon iPhone…) : iOS ne laisse lire que
/// ceux-là. Orion en garde un signet, ouvert le temps de chaque lecture. Les chemins rendus sont relatifs au dossier.
final class SharedFolders: NSObject, UIDocumentPickerDelegate {
    static let shared = SharedFolders()
    let queue = DispatchQueue(label: "io.github.thanhtran0302.orion.folders", qos: .userInitiated)
    private var pending: (([String: Any]) -> Void)?
    private static let readMax = 25 * 1024 * 1024

    // MARK: Choisir

    func pick(from presenter: UIViewController, done: @escaping ([String: Any]) -> Void) {
        finish([:])
        pending = done
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        picker.delegate = self
        picker.allowsMultipleSelection = false
        presenter.present(picker, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return finish([:]) }
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        guard let bookmark = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) else { return finish([:]) }
        finish(["name": url.lastPathComponent, "bookmark": bookmark.base64EncodedString()])
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish([:])
    }

    private func finish(_ value: [String: Any]) {
        let done = pending
        pending = nil
        done?(value)
    }

    // MARK: Lire

    /// Ouvre le dossier d'un signet le temps de `body`.
    private func within<T>(_ bookmark: String, _ body: (URL) throws -> T) throws -> T {
        guard let data = Data(base64Encoded: bookmark) else { throw DeviceData.Failure(message: "Ce dossier partagé est illisible : retire-le et choisis-le de nouveau.") }
        var stale = false
        guard let root = try? URL(resolvingBookmarkData: data, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) else {
            throw DeviceData.Failure(message: "Ce dossier partagé n'existe plus (déplacé ou supprimé) : l'utilisateur peut le choisir de nouveau dans Orion.")
        }
        let access = root.startAccessingSecurityScopedResource()
        defer { if access { root.stopAccessingSecurityScopedResource() } }
        return try body(root.standardizedFileURL.resolvingSymlinksInPath())
    }

    /// `rel` dans le dossier, sans en sortir.
    private func target(_ root: URL, _ rel: String) throws -> URL {
        let url = (rel.isEmpty ? root : root.appendingPathComponent(rel)).standardizedFileURL.resolvingSymlinksInPath()
        guard url.path == root.path || url.path.hasPrefix(root.path + "/") else { throw DeviceData.Failure(message: "Ce chemin sort du dossier partagé.") }
        // Un fichier d'iCloud pas encore téléchargé peut n'exister que sous la forme « .nom.icloud ».
        if !FileManager.default.fileExists(atPath: url.path) {
            let placeholder = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).icloud")
            if FileManager.default.fileExists(atPath: placeholder.path) { return url }
        }
        return url
    }

    private static let keys: [URLResourceKey] = [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey]

    /// Une entrée pour l'app ; nil pour un fichier caché. « .nom.icloud » devient « nom ».
    private func entry(_ url: URL, root: URL) -> [String: Any]? {
        var name = url.lastPathComponent
        var placeholder = false
        if name.hasPrefix(".") {
            guard name.hasSuffix(".icloud"), name.count > 8 else { return nil }
            name = String(name.dropFirst().dropLast(7))
            placeholder = true
        }
        // Le dossier est lu en chemin canonique (« /var/… ») ; ce que rendent contentsOfDirectory et l'énumérateur garde
        // « /private/var/… ». Sans les remettre d'accord, le chemin relatif était coupé au mauvais endroit
        // (« Documents/cuments/facture.pdf ») et l'agent ne retrouvait plus le fichier.
        guard let relParent = Self.relative(url.deletingLastPathComponent().path, to: root.path) else { return nil }
        let path = relParent.isEmpty ? name : "\(relParent)/\(name)"
        let values = try? url.resourceValues(forKeys: Set(Self.keys))
        var entry: [String: Any] = ["path": path, "dir": values?.isDirectory == true]
        if values?.isDirectory != true {
            if !placeholder, let size = values?.fileSize { entry["size"] = size }
            if let date = values?.contentModificationDate { entry["modified"] = DeviceData.ms(date) }
        }
        return entry
    }

    /// `path` relatif à `root` (« » pour `root` lui-même), « /private » en tête ou non ; nil s'il n'est pas dedans.
    private static func relative(_ path: String, to root: String) -> String? {
        let strip = { (p: String) in p.hasPrefix("/private/") ? String(p.dropFirst("/private".count)) : p }
        let p = strip(path), r = strip(root)
        if p == r { return "" }
        guard p.hasPrefix(r + "/") else { return nil }
        return String(p.dropFirst(r.count + 1))
    }

    func info(_ bookmark: String, _ rel: String) throws -> [String: Any] {
        try within(bookmark) { root in
            let url = try target(root, rel)
            var isDir: ObjCBool = false
            let placeholder = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).icloud")
            guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) || FileManager.default.fileExists(atPath: placeholder.path) else {
                return ["missing": true]
            }
            let values = try? url.resourceValues(forKeys: Set(Self.keys))
            return ["dir": isDir.boolValue, "size": values?.fileSize ?? 0, "modified": values?.contentModificationDate.map { DeviceData.ms($0) } ?? 0]
        }
    }

    func list(_ bookmark: String, _ rel: String, limit: Int) throws -> [[String: Any]] {
        try within(bookmark) { root in
            let dir = try target(root, rel)
            let urls = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: Self.keys, options: [])
            return urls.compactMap { entry($0, root: root) }
                .sorted { ($0["path"] as? String ?? "").localizedStandardCompare($1["path"] as? String ?? "") == .orderedAscending }
                .prefix(limit).map { $0 }
        }
    }

    /// Les noms qui contiennent `query` (sans accents ni majuscules), 20 000 entrées parcourues au plus.
    func search(_ bookmark: String, _ query: String, limit: Int) throws -> [[String: Any]] {
        let wanted = DeviceData.fold(query)
        guard !wanted.isEmpty else { return [] }
        return try within(bookmark) { root in
            guard let walker = FileManager.default.enumerator(at: root, includingPropertiesForKeys: Self.keys, options: [.skipsPackageDescendants]) else { return [] }
            var found: [[String: Any]] = []
            var seen = 0
            for case let url as URL in walker {
                seen += 1
                if seen > 20_000 || found.count >= limit { break }
                guard let item = entry(url, root: root) else {
                    if url.lastPathComponent.hasPrefix(".") { walker.skipDescendants() }
                    continue
                }
                let name = (item["path"] as? String ?? "").split(separator: "/").last.map(String.init) ?? ""
                if DeviceData.fold(name).contains(wanted) { found.append(item) }
            }
            return found
        }
    }

    /// Le fichier, téléchargé d'iCloud s'il le faut (NSFileCoordinator s'en charge).
    func read(_ bookmark: String, _ rel: String) throws -> Data {
        try within(bookmark) { root in
            let url = try target(root, rel)
            var coordination: NSError?
            var result: Result<Data, Error> = .failure(DeviceData.Failure(message: "Le fichier n'a pas pu être lu."))
            NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordination) { real in
                let size = (try? real.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                if size > Self.readMax {
                    result = .failure(DeviceData.Failure(message: "Ce fichier est trop lourd (\(size / 1_048_576) Mo) pour qu'Orion le lise sur l'iPhone : 25 Mo au plus."))
                    return
                }
                result = Result { try Data(contentsOf: real) }
            }
            if let coordination { throw DeviceData.Failure(message: "Le fichier n'a pas pu être ouvert (\(coordination.localizedDescription)).") }
            return try result.get()
        }
    }
}
