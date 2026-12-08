import Capacitor
import UIKit

/// La webview d'Orion, avec son plugin natif (OrionNative.swift).
class OrionViewController: CAPBridgeViewController {
    /// Le fond de la conversation (--bg dans styles.css), clair ou sombre selon le thème : le papier le jour, le ciel le soir.
    static let background = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0x0B / 255, green: 0x10 / 255, blue: 0x24 / 255, alpha: 1)
            : UIColor(red: 0xF5 / 255, green: 0xF3 / 255, blue: 0xEC / 255, alpha: 1)
    }

    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(OrionNativePlugin())
        // Le pont vient de poser son délégué des notifications : le nôtre reprend la main et lui transmet le reste.
        OrionNotifications.adopt(bridge?.notificationRouter)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // Avant même le chargement de la page : pas d'éclair blanc en mode sombre.
        let background = Self.background
        view.backgroundColor = background
        webView?.isOpaque = false
        webView?.backgroundColor = background
        webView?.scrollView.backgroundColor = background
    }
}
