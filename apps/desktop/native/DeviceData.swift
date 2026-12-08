import AVFoundation
import Contacts
import CoreLocation
import EventKit
import Foundation
import ImageIO
import Photos
import UniformTypeIdentifiers
import Vision

/// Les données de l'appareil que les agents peuvent lire, une fois autorisées (apps/desktop/src/main/deviceAccess.ts) :
/// position, contacts, agenda, rappels, photos. Le même fichier sert à l'iPhone (le plugin OrionNative.swift) et au Mac
/// (le petit programme OrionAccess, native/access/main.swift) : les frameworks d'Apple sont les mêmes.
///
/// - Tout se lit sur l'appareil. Rien ne part d'ici : l'app met en forme le résultat pour l'agent. L'agenda, les rappels
///   et les contacts se changent aussi (`change`), seulement après l'accord de l'utilisateur (ticket 13).
/// - Les dates partent en millisecondes depuis 1970 ; l'app les écrit à l'heure de l'appareil.
/// - Les autorisations : `granted`, `limited` (une partie : les photos choisies), `denied`, `not_determined`.
/// - Les méthodes s'appellent depuis la file principale ; `done` est appelé une seule fois, depuis n'importe quelle file.
final class DeviceData: NSObject, CLLocationManagerDelegate {
    static let shared = DeviceData()

    struct Failure: Error { let message: String }

    typealias Done = (Result<[String: Any], Failure>) -> Void

    private var events = EKEventStore()
    private let contacts = CNContactStore()
    private let work = DispatchQueue(label: "io.github.thanhtran0302.orion.device", qos: .userInitiated)

    static let kinds = ["location", "contacts", "calendar", "reminders", "photos"]

    // MARK: - Autorisations

    func status(_ kind: String) -> String {
        switch kind {
        case "location":
            switch location.authorizationStatus {
            case .notDetermined: return "not_determined"
            case .denied, .restricted: return "denied"
            default: return "granted"
            }
        case "contacts":
            let status = CNContactStore.authorizationStatus(for: .contacts)
            if status.rawValue == 4 { return "limited" } // .limited (iOS 18)
            switch status {
            case .authorized: return "granted"
            case .notDetermined: return "not_determined"
            default: return "denied"
            }
        case "calendar", "reminders":
            let status = EKEventStore.authorizationStatus(for: kind == "calendar" ? .event : .reminder)
            if #available(iOS 17.0, macOS 14.0, *) {
                if status == .fullAccess { return "granted" }
                if status == .writeOnly { return "denied" } // écrire sans lire : rien à lire pour l'agent
            }
            switch status {
            case .notDetermined: return "not_determined"
            case .denied, .restricted: return "denied"
            default: return "granted"
            }
        case "photos":
            switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
            case .authorized: return "granted"
            case .limited: return "limited"
            case .notDetermined: return "not_determined"
            default: return "denied"
            }
        default:
            return "unsupported"
        }
    }

    /// Demande l'autorisation au système (sa fenêtre s'affiche la première fois), puis rend l'état.
    func request(_ kind: String, done: @escaping (String) -> Void) {
        guard status(kind) == "not_determined" else { return done(status(kind)) }
        switch kind {
        case "location":
            authorizationWaiters.append(done)
            location.requestWhenInUseAuthorization()
            // Services de localisation coupés : le système ne demande rien, et ne répond pas.
            DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [weak self] in
                guard let self, !self.authorizationWaiters.isEmpty else { return }
                let waiters = self.authorizationWaiters
                self.authorizationWaiters = []
                waiters.forEach { $0(self.status("location")) }
            }
        case "contacts":
            contacts.requestAccess(for: .contacts) { _, _ in done(self.status(kind)) }
        case "calendar", "reminders":
            let finish: (Bool, Error?) -> Void = { _, _ in
                // Un nouveau magasin voit les calendriers qu'on vient d'autoriser.
                DispatchQueue.main.async {
                    self.events = EKEventStore()
                    done(self.status(kind))
                }
            }
            if #available(iOS 17.0, macOS 14.0, *) {
                if kind == "calendar" { events.requestFullAccessToEvents(completion: finish) } else { events.requestFullAccessToReminders(completion: finish) }
            } else {
                events.requestAccess(to: kind == "calendar" ? .event : .reminder, completion: finish)
            }
        case "photos":
            PHPhotoLibrary.requestAuthorization(for: .readWrite) { _ in done(self.status(kind)) }
        default:
            done("unsupported")
        }
    }

    // MARK: - Lire

    /// `args` : ce que l'app a déjà mis en forme (des dates en millisecondes, des nombres, des textes).
    func query(_ kind: String, args: [String: Any], done: @escaping Done) {
        let state = status(kind)
        guard state == "granted" || state == "limited" else {
            return done(.failure(Failure(message: "not_allowed")))
        }
        // Une seule réponse, et jamais d'attente sans fin.
        let lock = NSLock()
        var answered = false
        let once: Done = { result in
            lock.lock()
            let first = !answered
            answered = true
            lock.unlock()
            if first { done(result) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 75) { once(.failure(Failure(message: "L'appareil n'a pas fini de lire à temps."))) }
        switch kind {
        case "location": currentLocation(once)
        case "contacts": work.async { self.searchContacts(args, once) }
        case "calendar": work.async { self.calendarEvents(args, once) }
        case "reminders": reminders(args, once)
        case "photos":
            if let id = args["id"] as? String { photo(id, once) } else { work.async { self.listPhotos(args, once) } }
        default: once(.failure(Failure(message: "Donnée inconnue : \(kind).")))
        }
    }

    // MARK: - Position

    private lazy var location: CLLocationManager = {
        let manager = CLLocationManager()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
        return manager
    }()

    private var authorizationWaiters: [(String) -> Void] = []
    private var locationWaiters: [Done] = []

    private func currentLocation(_ done: @escaping Done) {
        locationWaiters.append(done)
        guard locationWaiters.count == 1 else { return }
        location.requestLocation()
        // Le GPS met parfois longtemps : au bout de 20 s, la dernière position connue fera l'affaire.
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in
            guard let self, !self.locationWaiters.isEmpty else { return }
            if let last = self.location.location { self.deliver(last) } else { self.failLocation("La position n'a pas pu être trouvée à temps (pas de GPS ni de Wi-Fi ?).") }
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager.authorizationStatus != .notDetermined, !authorizationWaiters.isEmpty else { return }
        let waiters = authorizationWaiters
        authorizationWaiters = []
        let state = status("location")
        waiters.forEach { $0(state) }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let best = locations.last, !locationWaiters.isEmpty else { return }
        deliver(best)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        guard !locationWaiters.isEmpty else { return }
        if let last = manager.location { return deliver(last) }
        failLocation("La position n'a pas pu être trouvée (\(error.localizedDescription)).")
    }

    private func failLocation(_ message: String) {
        let waiters = locationWaiters
        locationWaiters = []
        waiters.forEach { $0(.failure(Failure(message: message))) }
    }

    private func deliver(_ found: CLLocation) {
        let waiters = locationWaiters
        locationWaiters = []
        var result: [String: Any] = [
            "latitude": found.coordinate.latitude,
            "longitude": found.coordinate.longitude,
            "accuracy": found.horizontalAccuracy,
            "at": Self.ms(found.timestamp),
        ]
        if found.verticalAccuracy >= 0 { result["altitude"] = found.altitude }
        Self.address(of: found) { address in
            if let address { result["address"] = address }
            waiters.forEach { $0(.success(result)) }
        }
    }

    /// L'adresse d'un point (Apple, quelques secondes au plus) ; nil sans réseau.
    static func address(of point: CLLocation, done: @escaping (String?) -> Void) {
        let lock = NSLock()
        var answered = false
        let once: (String?) -> Void = { value in
            lock.lock()
            let first = !answered
            answered = true
            lock.unlock()
            if first { done(value) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { once(nil) }
        CLGeocoder().reverseGeocodeLocation(point, preferredLocale: Locale(identifier: "fr_FR")) { marks, _ in
            guard let mark = marks?.first else { return once(nil) }
            let street = [mark.subThoroughfare, mark.thoroughfare].compactMap { $0 }.joined(separator: " ")
            let city = [mark.postalCode, mark.locality].compactMap { $0 }.joined(separator: " ")
            var parts = [street, city, mark.country ?? ""].filter { !$0.isEmpty }
            if let name = mark.name, !parts.contains(where: { $0.contains(name) }) { parts.insert(name, at: 0) }
            once(parts.isEmpty ? nil : parts.joined(separator: ", "))
        }
    }

    // MARK: - Contacts

    private func searchContacts(_ args: [String: Any], _ done: @escaping Done) {
        let query = Self.fold(args["query"] as? String ?? "")
        let digits = query.filter(\.isNumber)
        let limit = min(max(Int(Self.num(args["limit"]) ?? 10), 1), 50)
        let keys: [CNKeyDescriptor] = [
            CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
            CNContactNicknameKey as CNKeyDescriptor, CNContactOrganizationNameKey as CNKeyDescriptor, CNContactJobTitleKey as CNKeyDescriptor,
            CNContactPhoneNumbersKey as CNKeyDescriptor, CNContactEmailAddressesKey as CNKeyDescriptor, CNContactPostalAddressesKey as CNKeyDescriptor,
            CNContactBirthdayKey as CNKeyDescriptor, CNContactUrlAddressesKey as CNKeyDescriptor,
        ]
        var found: [[String: Any]] = []
        var total = 0
        do {
            try contacts.enumerateContacts(with: CNContactFetchRequest(keysToFetch: keys)) { contact, _ in
                let name = CNContactFormatter.string(from: contact, style: .fullName) ?? ""
                let words = [name, contact.nickname, contact.organizationName, contact.jobTitle] + contact.emailAddresses.map { $0.value as String }
                let phones = contact.phoneNumbers.map { $0.value.stringValue }
                let byText = !query.isEmpty && words.contains { Self.fold($0).contains(query) }
                let byPhone = digits.count >= 3 && phones.contains { $0.filter(\.isNumber).contains(digits) || ("0" + $0.filter(\.isNumber).dropFirst(2)).contains(digits) }
                guard byText || byPhone else { return }
                total += 1
                guard found.count < limit else { return }
                var entry: [String: Any] = ["name": name.isEmpty ? contact.organizationName : name]
                if !contact.nickname.isEmpty { entry["nickname"] = contact.nickname }
                if !contact.organizationName.isEmpty, !name.isEmpty, name != contact.organizationName { entry["organization"] = contact.organizationName }
                if !contact.jobTitle.isEmpty { entry["jobTitle"] = contact.jobTitle }
                entry["phones"] = contact.phoneNumbers.map { ["label": Self.label($0.label), "value": $0.value.stringValue] }
                entry["emails"] = contact.emailAddresses.map { ["label": Self.label($0.label), "value": $0.value as String] }
                entry["addresses"] = contact.postalAddresses.map {
                    ["label": Self.label($0.label), "value": CNPostalAddressFormatter.string(from: $0.value, style: .mailingAddress).replacingOccurrences(of: "\n", with: ", ")]
                }
                entry["urls"] = contact.urlAddresses.map { $0.value as String }
                if let birthday = contact.birthday, let month = birthday.month, let day = birthday.day {
                    entry["birthday"] = String(format: "%@-%02d-%02d", birthday.year.map { String(format: "%04d", $0) } ?? "-", month, day)
                }
                found.append(entry)
            }
            done(.success(["contacts": found, "total": total, "limited": status("contacts") == "limited"]))
        } catch {
            done(.failure(Failure(message: "Les contacts n'ont pas pu être lus (\(error.localizedDescription)).")))
        }
    }

    /// Le nom de contact de chaque numéro ou e-mail (Messages, appels), quand les contacts sont autorisés ; rien sinon.
    func names(_ handles: [String]) -> [String: String] {
        let state = status("contacts")
        guard state == "granted" || state == "limited", !handles.isEmpty else { return [:] }
        var index: [String: String] = [:]
        let keys: [CNKeyDescriptor] = [
            CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
            CNContactOrganizationNameKey as CNKeyDescriptor, CNContactPhoneNumbersKey as CNKeyDescriptor, CNContactEmailAddressesKey as CNKeyDescriptor,
        ]
        try? contacts.enumerateContacts(with: CNContactFetchRequest(keysToFetch: keys)) { contact, _ in
            let full = CNContactFormatter.string(from: contact, style: .fullName) ?? ""
            let name = full.isEmpty ? contact.organizationName : full
            guard !name.isEmpty else { return }
            for phone in contact.phoneNumbers {
                if let key = Self.phoneKey(phone.value.stringValue), index[key] == nil { index[key] = name }
            }
            for mail in contact.emailAddresses { index[(mail.value as String).lowercased()] = name }
        }
        var found: [String: String] = [:]
        for handle in handles {
            let key = handle.contains("@") ? handle.lowercased() : Self.phoneKey(handle)
            if let key, let name = index[key] { found[handle] = name }
        }
        return found
    }

    /// Les 9 derniers chiffres d'un numéro : « +33 6 12… » et « 06 12… » se reconnaissent.
    static func phoneKey(_ value: String) -> String? {
        let digits = value.filter(\.isNumber)
        return digits.count >= 6 ? String(digits.suffix(9)) : nil
    }

    private static func label(_ raw: String?) -> String {
        guard let raw else { return "" }
        return CNLabeledValue<NSString>.localizedString(forLabel: raw)
    }

    // MARK: - Agenda et rappels

    private func calendarEvents(_ args: [String: Any], _ done: @escaping Done) {
        let from = Self.date(args["from"]) ?? Calendar.current.startOfDay(for: Date())
        let to = Self.date(args["to"]) ?? from.addingTimeInterval(8 * 86400)
        let query = Self.fold(args["query"] as? String ?? "")
        let predicate = events.predicateForEvents(withStart: from, end: to, calendars: nil)
        var list = events.events(matching: predicate).sorted { $0.startDate < $1.startDate }
        if !query.isEmpty {
            list = list.filter { [$0.title, $0.location, $0.notes].compactMap { $0 }.contains { Self.fold($0).contains(query) } }
        }
        let shown = list.prefix(300).map { event -> [String: Any] in
            var entry = Self.describe(event)
            if let place = event.location, !place.isEmpty { entry["location"] = place }
            if let notes = event.notes?.trimmingCharacters(in: .whitespacesAndNewlines), !notes.isEmpty { entry["notes"] = String(notes.prefix(300)) }
            if let url = event.url { entry["url"] = url.absoluteString }
            if let attendees = event.attendees, !attendees.isEmpty { entry["attendees"] = attendees.prefix(12).compactMap { $0.name } }
            return entry
        }
        done(.success(["from": Self.ms(from), "to": Self.ms(to), "events": Array(shown), "total": list.count]))
    }

    private func reminders(_ args: [String: Any], _ done: @escaping Done) {
        let completed = args["completed"] as? Bool ?? false
        let wantedList = Self.fold(args["list"] as? String ?? "")
        let query = Self.fold(args["query"] as? String ?? "")
        var lists = events.calendars(for: .reminder)
        if !wantedList.isEmpty { lists = lists.filter { Self.fold($0.title).contains(wantedList) } }
        if lists.isEmpty {
            let names = events.calendars(for: .reminder).map(\.title).joined(separator: ", ")
            return done(.success(["reminders": [], "total": 0, "lists": names]))
        }
        let predicate = completed
            ? events.predicateForCompletedReminders(withCompletionDateStarting: Date().addingTimeInterval(-30 * 86400), ending: Date(), calendars: lists)
            : events.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: lists)
        events.fetchReminders(matching: predicate) { found in
            var list = found ?? []
            if !query.isEmpty { list = list.filter { [$0.title, $0.notes].compactMap { $0 }.contains { Self.fold($0).contains(query) } } }
            // Ceux qui ont une échéance d'abord, la plus proche en tête.
            let due: (EKReminder) -> Date? = { $0.dueDateComponents.flatMap { Calendar.current.date(from: $0) } }
            list.sort { (due($0) ?? .distantFuture) < (due($1) ?? .distantFuture) }
            let shown = list.prefix(200).map { reminder -> [String: Any] in
                var entry = Self.describe(reminder)
                if let notes = reminder.notes?.trimmingCharacters(in: .whitespacesAndNewlines), !notes.isEmpty { entry["notes"] = String(notes.prefix(300)) }
                if let at = reminder.completionDate { entry["completedAt"] = Self.ms(at) }
                return entry
            }
            done(.success(["reminders": Array(shown), "total": list.count]))
        }
    }

    /// Un événement pour l'app : son identifiant (avec le début pour une occurrence d'un événement qui se répète), son
    /// titre, ses dates et son calendrier.
    static func describe(_ event: EKEvent) -> [String: Any] {
        let base = event.eventIdentifier ?? event.calendarItemIdentifier
        return [
            "id": event.hasRecurrenceRules ? "\(base)|\(Int(ms(event.startDate)))" : base,
            "title": event.title ?? "(sans titre)",
            "start": ms(event.startDate),
            "end": ms(event.endDate),
            "allDay": event.isAllDay,
            "calendar": event.calendar?.title ?? "",
        ]
    }

    static func describe(_ reminder: EKReminder) -> [String: Any] {
        var entry: [String: Any] = ["id": reminder.calendarItemIdentifier, "title": reminder.title ?? "(sans titre)", "list": reminder.calendar?.title ?? "", "completed": reminder.isCompleted]
        if let components = reminder.dueDateComponents, let date = Calendar.current.date(from: components) {
            entry["due"] = ms(date)
            entry["dueHasTime"] = components.hour != nil
        }
        if reminder.priority > 0 { entry["priority"] = reminder.priority }
        return entry
    }

    // MARK: - Changer : ajouter, modifier, supprimer (ticket 13)

    /// `args.action` : `lookup` (relire, pour la carte d'accord), `add`, `update` ou `delete`. Le serveur a déjà eu l'accord
    /// de l'utilisateur (ou son niveau de confiance le permet) ; l'app a revérifié ses interrupteurs. Dates en millisecondes.
    func change(_ kind: String, args: [String: Any], done: @escaping Done) {
        let state = status(kind)
        guard state == "granted" || state == "limited" else {
            return done(.failure(Failure(message: "not_allowed")))
        }
        let action = args["action"] as? String ?? ""
        work.async {
            do {
                switch (kind, action) {
                case ("calendar", "lookup"): done(.success(Self.describe(try self.event(args))))
                case ("calendar", "add"): done(.success(try self.addEvent(args)))
                case ("calendar", "update"): done(.success(try self.updateEvent(args)))
                case ("calendar", "delete"):
                    let found = try self.event(args)
                    let gone = Self.describe(found)
                    try self.events.remove(found, span: .thisEvent, commit: true)
                    done(.success(gone))
                case ("reminders", "lookup"): done(.success(Self.describe(try self.reminder(args))))
                case ("reminders", "add"): done(.success(try self.addReminder(args)))
                case ("reminders", "update"): done(.success(try self.updateReminder(args)))
                case ("reminders", "delete"):
                    let found = try self.reminder(args)
                    let gone = Self.describe(found)
                    try self.events.remove(found, commit: true)
                    done(.success(gone))
                case ("contacts", "add"): done(.success(try self.addContact(args)))
                default: done(.failure(Failure(message: "Cette modification n'existe pas ici (\(kind), \(action)).")))
                }
            } catch let failure as Failure {
                done(.failure(failure))
            } catch {
                done(.failure(Failure(message: "L'appareil n'a pas pu l'enregistrer (\(error.localizedDescription)).")))
            }
        }
    }

    /// Un événement par son identifiant ; « identifiant|début » : cette occurrence-là d'un événement qui se répète.
    private func event(_ args: [String: Any]) throws -> EKEvent {
        let raw = args["id"] as? String ?? ""
        let missing = Failure(message: "Cet événement n'existe plus dans l'agenda (ou l'identifiant est faux) : relis l'agenda avec device_calendar.")
        if let bar = raw.lastIndex(of: "|"), let at = Double(raw[raw.index(after: bar)...]) {
            let id = String(raw[..<bar])
            let start = Date(timeIntervalSince1970: at / 1000)
            let around = events.predicateForEvents(withStart: start.addingTimeInterval(-86400), end: start.addingTimeInterval(86400), calendars: nil)
            guard let found = events.events(matching: around).first(where: { ($0.eventIdentifier == id || $0.calendarItemIdentifier == id) && abs($0.startDate.timeIntervalSince(start)) < 1 }) else { throw missing }
            return found
        }
        if let found = events.event(withIdentifier: raw) ?? (events.calendarItem(withIdentifier: raw) as? EKEvent) { return found }
        throw missing
    }

    private func reminder(_ args: [String: Any]) throws -> EKReminder {
        guard let found = events.calendarItem(withIdentifier: args["id"] as? String ?? "") as? EKReminder else {
            throw Failure(message: "Ce rappel n'existe plus (ou l'identifiant est faux) : relis les rappels avec device_reminders.")
        }
        return found
    }

    /// Le calendrier (ou la liste de rappels) nommé, où l'on peut écrire ; sans nom, celui de l'appareil par défaut.
    private func writable(_ type: EKEntityType, _ wanted: String?) throws -> EKCalendar {
        let all = events.calendars(for: type).filter(\.allowsContentModifications)
        let name = Self.fold(wanted ?? "")
        let fallback = type == .event ? events.defaultCalendarForNewEvents : events.defaultCalendarForNewReminders()
        let found = name.isEmpty ? fallback : (all.first { Self.fold($0.title) == name } ?? all.first { Self.fold($0.title).contains(name) })
        guard let found, found.allowsContentModifications else {
            let what = type == .event ? "Aucun calendrier" : "Aucune liste de rappels"
            let names = all.map(\.title).joined(separator: ", ")
            let those = type == .event ? "Ceux de l'appareil" : "Celles de l'appareil"
            throw Failure(message: name.isEmpty ? "\(what) où écrire sur cet appareil." : "\(what) « \(wanted ?? "") » où écrire. \(those) : \(names.isEmpty ? "aucun" : names).")
        }
        return found
    }

    private static func text(_ value: Any?) -> String? {
        guard let text = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return text
    }

    private func addEvent(_ args: [String: Any]) throws -> [String: Any] {
        guard let title = Self.text(args["title"]), let start = Self.date(args["start"]), let end = Self.date(args["end"]) else {
            throw Failure(message: "Il faut un titre et un début.")
        }
        let event = EKEvent(eventStore: events)
        event.calendar = try writable(.event, args["calendar"] as? String)
        event.title = title
        event.isAllDay = args["allDay"] as? Bool ?? false
        event.startDate = start
        event.endDate = end
        if let place = Self.text(args["location"]) { event.location = place }
        if let notes = Self.text(args["notes"]) { event.notes = notes }
        try events.save(event, span: .thisEvent, commit: true)
        return Self.describe(event)
    }

    private func updateEvent(_ args: [String: Any]) throws -> [String: Any] {
        let event = try event(args)
        guard event.calendar?.allowsContentModifications != false else {
            throw Failure(message: "Ce calendrier (« \(event.calendar?.title ?? "") ») ne se modifie pas depuis cet appareil (un abonnement, ou des droits en lecture seule).")
        }
        if let title = Self.text(args["title"]) { event.title = title }
        if let allDay = args["allDay"] as? Bool { event.isAllDay = allDay }
        let duration = event.endDate.timeIntervalSince(event.startDate)
        if let start = Self.date(args["start"]) {
            event.startDate = start
            // Un nouveau début sans nouvelle fin : la même durée.
            if args["end"] == nil { event.endDate = start.addingTimeInterval(duration) }
        }
        if let end = Self.date(args["end"]) { event.endDate = end }
        guard event.endDate > event.startDate || event.isAllDay else { throw Failure(message: "La fin doit venir après le début.") }
        if let place = args["location"] as? String { event.location = place.isEmpty ? nil : place }
        if let notes = args["notes"] as? String { event.notes = notes.isEmpty ? nil : notes }
        try events.save(event, span: .thisEvent, commit: true)
        return Self.describe(event)
    }

    /// L'échéance d'un rappel : le jour seul, ou le jour et l'heure (avec une alerte à cette heure-là).
    private func setDue(_ reminder: EKReminder, _ args: [String: Any]) {
        guard let due = Self.date(args["due"]) else { return }
        let withTime = args["dueHasTime"] as? Bool ?? false
        let units: Set<Calendar.Component> = withTime ? [.year, .month, .day, .hour, .minute] : [.year, .month, .day]
        reminder.dueDateComponents = Calendar.current.dateComponents(units, from: due)
        reminder.alarms?.forEach { reminder.removeAlarm($0) }
        if withTime { reminder.addAlarm(EKAlarm(absoluteDate: due)) }
    }

    private func addReminder(_ args: [String: Any]) throws -> [String: Any] {
        guard let title = Self.text(args["title"]) else { throw Failure(message: "Il faut un titre.") }
        let reminder = EKReminder(eventStore: events)
        reminder.calendar = try writable(.reminder, args["list"] as? String)
        reminder.title = title
        setDue(reminder, args)
        if let priority = Self.num(args["priority"]) { reminder.priority = Int(priority) }
        if let notes = Self.text(args["notes"]) { reminder.notes = notes }
        try events.save(reminder, commit: true)
        return Self.describe(reminder)
    }

    private func updateReminder(_ args: [String: Any]) throws -> [String: Any] {
        let reminder = try reminder(args)
        if let title = Self.text(args["title"]) { reminder.title = title }
        setDue(reminder, args)
        if let priority = Self.num(args["priority"]) { reminder.priority = Int(priority) }
        if let notes = args["notes"] as? String { reminder.notes = notes.isEmpty ? nil : notes }
        if let completed = args["completed"] as? Bool { reminder.isCompleted = completed }
        try events.save(reminder, commit: true)
        return Self.describe(reminder)
    }

    /// Une fiche de contact, dans le compte par défaut (iCloud s'il s'en sert). Jamais de note : il faudrait un droit
    /// spécial d'Apple.
    private func addContact(_ args: [String: Any]) throws -> [String: Any] {
        let contact = CNMutableContact()
        if let given = Self.text(args["givenName"]) { contact.givenName = given }
        if let family = Self.text(args["familyName"]) { contact.familyName = family }
        if let organization = Self.text(args["organization"]) { contact.organizationName = organization }
        if contact.givenName.isEmpty, contact.familyName.isEmpty, contact.organizationName.isEmpty { throw Failure(message: "Il faut un prénom, un nom ou une entreprise.") }
        if contact.givenName.isEmpty, contact.familyName.isEmpty { contact.contactType = .organization }
        contact.phoneNumbers = (args["phones"] as? [String] ?? []).prefix(5).map { CNLabeledValue(label: CNLabelPhoneNumberMobile, value: CNPhoneNumber(stringValue: $0)) }
        contact.emailAddresses = (args["emails"] as? [String] ?? []).prefix(5).map { CNLabeledValue(label: CNLabelOther, value: $0 as NSString) }
        let request = CNSaveRequest()
        request.add(contact, toContainerWithIdentifier: nil)
        try contacts.execute(request)
        let name = CNContactFormatter.string(from: contact, style: .fullName) ?? contact.organizationName
        return [
            "id": contact.identifier,
            "name": name.isEmpty ? contact.organizationName : name,
            "phones": contact.phoneNumbers.map { $0.value.stringValue },
            "emails": contact.emailAddresses.map { $0.value as String },
        ]
    }

    // MARK: - Photos

    private func listPhotos(_ args: [String: Any], _ done: @escaping Done) {
        let options = PHFetchOptions()
        var predicates: [NSPredicate] = []
        if let from = Self.date(args["from"]) { predicates.append(NSPredicate(format: "creationDate >= %@", from as NSDate)) }
        if let to = Self.date(args["to"]) { predicates.append(NSPredicate(format: "creationDate < %@", to as NSDate)) }
        if args["favorites"] as? Bool == true { predicates.append(NSPredicate(format: "isFavorite == YES")) }
        switch args["type"] as? String {
        case "photo": predicates.append(NSPredicate(format: "mediaType == %d", PHAssetMediaType.image.rawValue))
        case "video": predicates.append(NSPredicate(format: "mediaType == %d", PHAssetMediaType.video.rawValue))
        case "screenshot": predicates.append(NSPredicate(format: "(mediaSubtypes & %d) != 0", PHAssetMediaSubtype.photoScreenshot.rawValue))
        default: predicates.append(NSPredicate(format: "mediaType == %d OR mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue))
        }
        options.predicate = NSCompoundPredicate(andPredicateWithSubpredicates: predicates)
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        let limit = min(max(Int(Self.num(args["limit"]) ?? 30), 1), 100)
        var near: CLLocation?
        if let lat = Self.num(args["nearLat"]), let lon = Self.num(args["nearLon"]) { near = CLLocation(latitude: lat, longitude: lon) }
        let radius = (Self.num(args["radiusKm"]) ?? 5) * 1000
        if near == nil { options.fetchLimit = limit }
        let assets = PHAsset.fetchAssets(with: options)
        var shown: [[String: Any]] = []
        var matched = 0
        // Près d'un point : Photos ne sait pas le filtrer, on parcourt (20 000 photos au plus).
        assets.enumerateObjects { asset, index, stop in
            if index >= 20_000 { stop.pointee = true; return }
            if let near {
                guard let place = asset.location, place.distance(from: near) <= radius else { return }
            }
            matched += 1
            if shown.count < limit { shown.append(Self.describe(asset)) }
        }
        done(.success(["photos": shown, "total": near == nil ? assets.count : matched, "limited": status("photos") == "limited"]))
    }

    private static func describe(_ asset: PHAsset) -> [String: Any] {
        var entry: [String: Any] = ["id": asset.localIdentifier, "width": asset.pixelWidth, "height": asset.pixelHeight, "favorite": asset.isFavorite]
        if let date = asset.creationDate { entry["at"] = ms(date) }
        if asset.mediaType == .video {
            entry["type"] = "video"
            entry["duration"] = asset.duration
        } else {
            entry["type"] = asset.mediaSubtypes.contains(.photoScreenshot) ? "screenshot" : "photo"
        }
        if let place = asset.location {
            entry["latitude"] = place.coordinate.latitude
            entry["longitude"] = place.coordinate.longitude
        }
        return entry
    }

    /// Une photo : réduite (1280 px de côté au plus), en JPEG, avec le texte qu'on y lit et le lieu.
    private func photo(_ id: String, _ done: @escaping Done) {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
            return done(.failure(Failure(message: "Cette photo n'existe plus (ou l'identifiant est faux) : redemande la liste.")))
        }
        var entry = Self.describe(asset)
        let finish: (CGImage?) -> Void = { image in
            guard let image, let jpeg = Self.jpeg(image) else {
                return done(.failure(Failure(message: "La photo n'a pas pu être ouverte (pas encore téléchargée d'iCloud ?).")))
            }
            entry["image"] = jpeg.base64EncodedString()
            entry["mime"] = "image/jpeg"
            self.work.async {
                if let text = Self.recognizeText(image), !text.isEmpty { entry["text"] = text }
                guard let place = asset.location else { return done(.success(entry)) }
                Self.address(of: place) { address in
                    if let address { entry["place"] = address }
                    done(.success(entry))
                }
            }
        }
        if asset.mediaType == .video {
            let options = PHVideoRequestOptions()
            options.isNetworkAccessAllowed = true
            options.deliveryMode = .highQualityFormat
            PHImageManager.default().requestAVAsset(forVideo: asset, options: options) { video, _, _ in
                guard let video else { return finish(nil) }
                let generator = AVAssetImageGenerator(asset: video)
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 1280, height: 1280)
                finish(try? generator.copyCGImage(at: CMTime(seconds: min(1, asset.duration / 2), preferredTimescale: 600), actualTime: nil))
            }
            return
        }
        let options = PHImageRequestOptions()
        options.isNetworkAccessAllowed = true
        options.deliveryMode = .highQualityFormat
        options.version = .current
        PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, _ in
            guard let data, let source = CGImageSourceCreateWithData(data as CFData, nil) else { return finish(nil) }
            let thumbnail: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 1280,
            ]
            finish(CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnail as CFDictionary))
        }
    }

    static func jpeg(_ image: CGImage, quality: Double = 0.8) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    /// Le texte d'une image (Vision, sur l'appareil) : un ticket, un document photographié, une capture d'écran.
    static func recognizeText(_ image: CGImage) -> String? {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = ["fr-FR", "en-US"]
        try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
        return lines.isEmpty ? nil : String(lines.joined(separator: "\n").prefix(6000))
    }

    // MARK: - Outils

    static func ms(_ date: Date) -> Double {
        (date.timeIntervalSince1970 * 1000).rounded()
    }

    static func date(_ value: Any?) -> Date? {
        num(value).map { Date(timeIntervalSince1970: $0 / 1000) }
    }

    /// Un nombre venu de JSON ou de la webview (NSNumber, Int ou Double selon le chemin).
    static func num(_ value: Any?) -> Double? {
        switch value {
        case let number as NSNumber: return number.doubleValue
        case let number as Double: return number
        case let number as Int: return Double(number)
        default: return nil
        }
    }

    /// Sans accents ni majuscules, pour chercher « helene » dans « Hélène ».
    static func fold(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "fr_FR")).trimmingCharacters(in: .whitespaces)
    }
}
