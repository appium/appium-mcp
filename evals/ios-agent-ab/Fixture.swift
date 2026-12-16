import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: scene)
        window?.rootViewController = SettingsController()
        window?.makeKeyAndVisible()
    }
}

class SettingsController: UIViewController {
    let stack = UIStackView()
    var state = ["timeout": "30 seconds", "timezone": "on", "time": "on", "name": "AB-iPhone"]
    let nameField = UITextField()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        stack.axis = .vertical
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20)
        ])
        home()
        persist()
    }

    func persist() {
        let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ab-state.json")
        do {
            try JSONEncoder().encode(state).write(to: url, options: .atomic)
        } catch { fatalError(error.localizedDescription) }
    }

    func page(_ title: String) {
        for row in stack.arrangedSubviews { row.removeFromSuperview() }
        let label = UILabel()
        label.text = title
        label.font = .preferredFont(forTextStyle: .headline)
        stack.addArrangedSubview(label)
    }

    func button(_ title: String, _ action: @escaping () -> Void) {
        let button = UIButton(type: .system)
        button.setTitle(title, for: .normal)
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        stack.addArrangedSubview(button)
    }

    func home() {
        page("Device Settings")
        button("Screen Timeout") { self.timeoutPage() }
        button("Date and Time") { self.timePage() }
        button("Device Name") { self.namePage() }
    }

    func timeoutPage() {
        page("Screen Timeout")
        for value in ["30 seconds", "1 minute", "2 minutes", "5 minutes"] {
            button(value) {
                self.state["timeout"] = value
                self.persist()
                self.home()
            }
        }
    }

    func timePage() {
        page("Date and Time")
        for (key, title) in [("time", "Automatic Date and Time"), ("timezone", "Automatic Time Zone")] {
            let label = UILabel()
            label.text = title
            let toggle = UISwitch()
            toggle.accessibilityLabel = title
            toggle.isOn = state[key] == "on"
            toggle.addAction(UIAction { _ in
                self.state[key] = toggle.isOn ? "on" : "off"
                self.persist()
            }, for: .valueChanged)
            stack.addArrangedSubview(UIStackView(arrangedSubviews: [label, toggle]))
        }
    }

    func namePage() {
        page("Device Name")
        nameField.borderStyle = .roundedRect
        nameField.accessibilityLabel = "Device Name"
        nameField.text = state["name"]
        stack.addArrangedSubview(nameField)
        button("Save") {
            self.state["name"] = self.nameField.text ?? ""
            self.persist()
            self.home()
        }
    }
}
