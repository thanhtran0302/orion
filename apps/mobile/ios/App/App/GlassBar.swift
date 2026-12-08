import UIKit

/// iPhone, iOS 26 et plus : la barre du bas de la liste, native, en Liquid Glass, posée par-dessus la webview.
/// L'interface décrit ses boutons (lib/nativeBar.ts, par la méthode `setBar` du plugin) et reçoit leurs touchers
/// (événement `barAction`). La liste défile dessous et se devine à travers le verre. La barre descend hors de l'écran
/// quand l'interface la cache (une conversation devant, une feuille ouverte) et tant que le clavier est ouvert.
@available(iOS 26.0, *)
final class GlassBar: UIView {
    /// Hauteur des boutons : la liste garde autant de place en bas (`.under-glass-bar` dans styles.css).
    static let height: CGFloat = 48

    struct Item: Equatable {
        let id: String
        let label: String
        /// Nom d'un SF Symbol.
        let symbol: String
        /// Le libellé s'affiche à côté de l'icône, et le bouton prend la place qui reste.
        let title: Bool

        init?(_ object: [String: Any]) {
            guard let id = object["id"] as? String, let label = object["label"] as? String, let symbol = object["symbol"] as? String else { return nil }
            self.id = id
            self.label = label
            self.symbol = symbol
            title = object["title"] as? Bool ?? false
        }
    }

    var onAction: ((String) -> Void)?
    private let row = UIStackView()
    private var items: [Item] = []
    private var wanted = false
    private var keyboard = false

    /// Pose la barre en bas de `view`, au-dessus de l'indicateur d'accueil, cachée.
    static func install(in view: UIView) -> GlassBar {
        let bar = GlassBar()
        bar.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(bar)
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            bar.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            bar.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            bar.bottomAnchor.constraint(equalTo: guide.bottomAnchor),
            bar.heightAnchor.constraint(equalToConstant: height),
        ])
        view.layoutIfNeeded()
        bar.update(animated: false)
        return bar
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        // Les boutons voisins se fondent l'un dans l'autre quand ils se rapprochent, comme dans les barres d'iOS.
        let container = UIVisualEffectView(effect: UIGlassContainerEffect())
        container.translatesAutoresizingMaskIntoConstraints = false
        addSubview(container)
        row.axis = .horizontal
        row.spacing = 12
        row.translatesAutoresizingMaskIntoConstraints = false
        container.contentView.addSubview(row)
        NSLayoutConstraint.activate([
            container.topAnchor.constraint(equalTo: topAnchor),
            container.bottomAnchor.constraint(equalTo: bottomAnchor),
            container.leadingAnchor.constraint(equalTo: leadingAnchor),
            container.trailingAnchor.constraint(equalTo: trailingAnchor),
            row.topAnchor.constraint(equalTo: container.contentView.topAnchor),
            row.bottomAnchor.constraint(equalTo: container.contentView.bottomAnchor),
            row.leadingAnchor.constraint(equalTo: container.contentView.leadingAnchor),
            row.trailingAnchor.constraint(equalTo: container.contentView.trailingAnchor),
        ])
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardWillShow), name: UIResponder.keyboardWillShowNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardWillHide), name: UIResponder.keyboardWillHideNotification, object: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) n'est pas utilisé")
    }

    /// Montre la barre avec ces boutons, ou la cache (`nil`).
    func show(_ items: [Item]?) {
        if let items, items != self.items { rebuild(items) }
        wanted = items != nil
        update(animated: true)
    }

    private func rebuild(_ items: [Item]) {
        self.items = items
        row.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for item in items {
            // `spacer` : un vide qui prend la place qui reste, entre les boutons de gauche et ceux de droite.
            if item.id == "spacer" {
                let space = UIView()
                space.setContentHuggingPriority(.defaultLow, for: .horizontal)
                space.isAccessibilityElement = false
                row.addArrangedSubview(space)
                continue
            }
            var config = UIButton.Configuration.glass()
            config.cornerStyle = .capsule
            config.baseForegroundColor = .label
            config.image = UIImage(systemName: item.symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .medium))
            if item.title {
                config.title = item.label
                config.imagePadding = 8
                config.titleLineBreakMode = .byTruncatingTail
                config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
                    var attributes = attributes
                    attributes.font = .systemFont(ofSize: 15, weight: .medium)
                    return attributes
                }
            }
            let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in self?.onAction?(item.id) })
            button.accessibilityLabel = item.label
            if !item.title {
                button.widthAnchor.constraint(equalToConstant: Self.height).isActive = true
                button.setContentHuggingPriority(.required, for: .horizontal)
            }
            row.addArrangedSubview(button)
        }
    }

    private func update(animated: Bool) {
        let visible = wanted && !keyboard
        isUserInteractionEnabled = visible
        // Cachée, elle descend sous le bord de l'écran. La marge du bas est celle de la fenêtre : la vue, elle, rétrécit
        // quand le clavier s'ouvre (sa marge tombe à zéro), et la barre dépasserait ensuite en bas de l'écran.
        let inset = superview?.window?.safeAreaInsets.bottom ?? superview?.safeAreaInsets.bottom ?? 0
        let below = Self.height + inset + 8
        if visible { isHidden = false }
        let place = { self.transform = visible ? .identity : CGAffineTransform(translationX: 0, y: below) }
        // Une fois descendue, elle disparaît aussi : une rotation, qui change la marge du bas, ne la fait pas dépasser.
        let settle = { (_: Bool) in
            if !(self.wanted && !self.keyboard) { self.isHidden = true }
        }
        if animated {
            UIView.animate(springDuration: 0.45, bounce: 0.12, animations: place, completion: settle)
        } else {
            place()
            settle(true)
        }
    }

    @objc private func keyboardWillShow() {
        keyboard = true
        update(animated: true)
    }

    @objc private func keyboardWillHide() {
        keyboard = false
        update(animated: true)
    }

    /// Entre les boutons, les touchers vont à la liste dessous.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let view = super.hitTest(point, with: event)
        return row.arrangedSubviews.contains { view?.isDescendant(of: $0) == true } ? view : nil
    }
}
