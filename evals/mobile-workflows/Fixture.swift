import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ app: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: scene)
        window?.rootViewController = WorkflowController()
        window?.makeKeyAndVisible()
    }
}

class WorkflowController: UIViewController, UIScrollViewDelegate {
    let stack = UIStackView()
    let scroll = UIScrollView()
    var state = ["route": "None", "scrolled": "no", "name": "Guest", "alerts": "off", "cancelled": "no"]

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        stack.axis = .vertical
        stack.spacing = 8
        scroll.delegate = self
        scroll.translatesAutoresizingMaskIntoConstraints = false
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        scroll.addSubview(stack)
        let safe = view.safeAreaLayoutGuide
        let content = scroll.contentLayoutGuide
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: safe.topAnchor), scroll.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: safe.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -16),
            stack.topAnchor.constraint(equalTo: content.topAnchor), stack.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -32)
        ])
        home()
        persist()
    }

    func persist() {
        let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("state.json")
        do { try JSONEncoder().encode(state).write(to: url, options: .atomic) }
        catch { fatalError(error.localizedDescription) }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if scrollView.contentOffset.y > 100 && state["scrolled"] == "no" {
            state["scrolled"] = "yes"
            persist()
        }
    }

    func page(_ title: String) {
        for row in stack.arrangedSubviews { row.removeFromSuperview() }
        scroll.setContentOffset(.zero, animated: false)
        let heading = UILabel()
        heading.text = title
        stack.addArrangedSubview(heading)
    }

    @discardableResult
    func button(_ title: String, _ action: @escaping () -> Void) -> UIButton {
        let control = UIButton(type: .system)
        control.setTitle(title, for: .normal)
        control.heightAnchor.constraint(equalToConstant: 48).isActive = true
        control.addAction(UIAction { _ in action() }, for: .touchUpInside)
        stack.addArrangedSubview(control)
        return control
    }

    func home() {
        page("Travel preferences")
        button("City search") { self.citySearch() }
        let pass = button("Travel pass") {}
        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(favoritePass))
        doubleTap.numberOfTapsRequired = 2
        pass.addGestureRecognizer(doubleTap)
        button("Routes") {
            self.page("Routes")
            for i in 1...30 {
                let name = "Route " + String(i)
                let route = self.button(name) {
                    self.state["route"] = name
                    self.persist()
                    self.home()
                }
                route.addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(self.pinRoute(_:))))
            }
        }
        button("Profile") {
            self.page("Profile")
            let field = UITextField()
            field.borderStyle = .roundedRect
            field.accessibilityLabel = "Display name"
            field.text = self.state["name"]
            self.stack.addArrangedSubview(field)
            self.button("Save") {
                let value = field.text ?? ""
                self.confirm("Save display name?", apply: {
                    self.state["name"] = value
                    self.home()
                })
            }
        }
        button("Notifications") {
            self.page("Notifications")
            let heading = UILabel()
            heading.text = "Trip alerts"
            self.stack.addArrangedSubview(heading)
            let toggle = UISwitch()
            toggle.accessibilityLabel = "Trip alerts"
            toggle.isOn = self.state["alerts"] == "on"
            self.stack.addArrangedSubview(toggle)
            self.button("Apply") {
                self.confirm("Apply alerts?", apply: {
                    self.state["alerts"] = toggle.isOn ? "on" : "off"
                    self.home()
                })
            }
        }
    }

    @objc func favoritePass() {
        state["favorite"] = "Travel pass"
        persist()
        page("Favorite saved")
        button("Done") { self.home() }
    }

    func citySearch() {
        page("City search")
        let input = UITextField()
        input.borderStyle = .roundedRect
        input.accessibilityLabel = "Search cities"
        input.autocorrectionType = .no
        stack.addArrangedSubview(input)
        input.addAction(UIAction { [weak self, weak input] _ in
            guard let self = self, let query = input?.text else { return }
            for row in self.stack.arrangedSubviews.dropFirst(2) { row.removeFromSuperview() }
            guard !query.isEmpty else { return }
            for city in ["Oslo Central", "Oslo Airport", "Paris Central", "Berlin Central"]
                    where city.localizedCaseInsensitiveContains(query) {
                self.button(city) {
                    self.state["query"] = query
                    self.state["city"] = city
                    self.persist()
                    self.page(city)
                }
            }
        }, for: .editingChanged)
    }

    @objc func pinRoute(_ gesture: UILongPressGestureRecognizer) {
        guard gesture.state == .began, let route = (gesture.view as? UIButton)?.currentTitle else { return }
        confirm("Pin " + route + "?", apply: {
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            let reject = FileManager.default.fileExists(atPath: docs.appendingPathComponent("reject-pin").path)
            self.state[reject ? "rejectedPin" : "pinned"] = route
            self.home()
        })
    }

    func confirm(_ title: String, apply: @escaping () -> Void) {
        let dialog = UIAlertController(title: title, message: nil, preferredStyle: .alert)
        dialog.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in
            self.state["cancelled"] = "yes"
            self.persist()
        })
        dialog.addAction(UIAlertAction(title: "Confirm", style: .default) { _ in
            apply()
            self.persist()
        })
        present(dialog, animated: true)
    }
}
