// Optional, unprivileged companion for the same /botw/ session.
import AppKit
import WebKit
import CoreImage

// A separate non-activating hit target keeps the rest of the map click-through.
final class GearButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

struct PanelCommand: Decodable {
    let id: UInt64
    let key: String
    let value: String
}

final class MiniMap: NSObject, NSApplicationDelegate, WKNavigationDelegate, NSMenuDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let panel = NSPanel(
        contentRect: NSRect(x: 0, y: 0, width: 300, height: 300),
        styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
    private let gear = NSPanel(
        contentRect: NSRect(x: 0, y: 0, width: 34, height: 34),
        styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
    private let view = WKWebView(frame: .zero)
    private let defaults = UserDefaults(suiteName: "com.botwmap.xnavi.mac")!
    private static let initial = [
        "mode": "auto", "screen": "auto", "corner": "tr", "shape": "circle",
        "size": "300", "opacity": "92", "passthrough": "on"
    ]
    private var prefs = MiniMap.initial
    private var temporaryVisibility: Bool?
    private var screenIDs: Set<CGDirectDisplayID> = []
    private var lastScreen: CGDirectDisplayID?
    private var endpoint: URL?
    private var mapStarted = false
    private var menuOpen = false
    private var gearTimer: Timer?
    private var mobileOpen = false
    private var webPairID: UInt64?
    private var stopID: UInt64?
    private var pairingVersion = UUID().uuidString
    private var sharing = ProcessInfo.processInfo.environment["XNAVI_SHARING"] == "true"
    private let gamePID = Int32(ProcessInfo.processInfo.environment["XNAVI_GAME_PID"] ?? "")
    private var circle: Bool { prefs["shape"] == "circle" }
    private var automatic: Bool { prefs["mode"] == "auto" }

    // URL.path drops the trailing slash. The map uses /botw/ for relative assets.
    private func isMapURL(_ url: URL) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let port = parts.port else { return false }
        return parts.scheme == "http" && parts.host == "127.0.0.1" &&
            (8766...8770).contains(port) && parts.percentEncodedPath == "/botw/"
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let value = ProcessInfo.processInfo.environment["XNAVI_MAP_URL"],
              let url = URL(string: value), isMapURL(url) else {
            fputs("xnavi: 无效的本机地图地址\n", stderr)
            NSApp.terminate(nil)
            return
        }
        endpoint = url
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        panel.alphaValue = 0.92
        panel.hasShadow = false
        panel.contentView = view
        view.navigationDelegate = self
        view.wantsLayer = true
        view.layer?.masksToBounds = true
        view.layer?.borderColor = NSColor(calibratedRed: 0.86, green: 0.77, blue: 0.53, alpha: 0.8).cgColor
        view.layer?.borderWidth = 2
        // A mouse-transparent panel must never cover the map with a dialog
        // that requires a click. Keep the browser's announcement state intact.
        let script = """
            (() => {
              const style = document.createElement('style');
              style.textContent = `
                body > :not(#app), #app > :not(#mapArea), #mapArea > :not(canvas) {
                  display: none !important;
                }
                #mapArea { position: fixed !important; inset: 0 !important; }
              `;
              document.head.appendChild(style);
              window.__botwMap?._resize();
            })();
            """
        view.configuration.userContentController.addUserScript(
            WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        item.button?.title = "xnavi"
        let menu = NSMenu()
        menu.delegate = self
        item.menu = menu
        configureGear()
        if let saved = defaults.dictionary(forKey: "panel") as? [String: String] {
            for (key, value) in saved where valid(key, value) { prefs[key] = value }
        }
        screenIDs = currentIDs()
        apply()
        Timer.scheduledTimer(timeInterval: 1.5, target: self, selector: #selector(trackGame), userInfo: nil, repeats: true)
        // Keep stdin off the UI thread, including while a native dialog is open.
        DispatchQueue.global(qos: .utility).async {
            while let line = readLine() {
                DispatchQueue.main.async { self.receive(line) }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, isMapURL(url), url.port == endpoint?.port else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    private func receive(_ line: String) {
        if line == "unshared" {
            sharing = false
            pairingVersion = UUID().uuidString
            publish(stopID ?? 0)
            stopID = nil
            return
        }
        if line.hasPrefix("pair ") {
            showPairing(String(line.dropFirst(5)))
            return
        }
        guard line.hasPrefix("command "),
              let cmd = try? JSONDecoder().decode(PanelCommand.self, from: Data(line.dropFirst(8).utf8)) else { return }
        if cmd.key == "webPair" {
            // An automatic refresh may only retrieve a link that already exists.
            guard !mobileOpen, stopID == nil,
                  cmd.value == "enable" || (cmd.value == "view" && sharing) else {
                publish(cmd.id, accepted: false)
                return
            }
            mobileOpen = true
            webPairID = cmd.id
            print("share auto")
            fflush(stdout)
        } else if cmd.key == "mobile" {
            publish(cmd.id)
            mobile()
        } else if cmd.key == "stopSharing" {
            guard !mobileOpen, stopID == nil, sharing else { publish(cmd.id, accepted: false); return }
            stopID = cmd.id
            stopSharing()
        } else {
            change(cmd.key, cmd.value, id: cmd.id)
        }
    }

    private func publish(_ id: UInt64 = 0, accepted: Bool = true) {
        let snapshot: [String: Any] = [
            "id": id, "accepted": accepted, "prefs": prefs, "visible": panel.isVisible,
            "pairingVersion": pairingVersion,
            "temporary": temporaryVisibility != nil, "sharing": sharing,
            "screens": NSScreen.screens.map { ["id": String(displayID($0)), "name": $0.localizedName] }
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: snapshot) else { return }
        print("state " + String(decoding: data, as: UTF8.self))
        fflush(stdout)
    }

    private func valid(_ key: String, _ value: String) -> Bool {
        switch key {
        case "mode": return ["auto", "show", "hide"].contains(value)
        case "screen": return value == "auto" || UInt32(value) != nil
        case "corner": return ["tr", "br", "bl", "tl"].contains(value)
        case "shape": return ["circle", "square"].contains(value)
        case "size": return (220...440).contains(Int(value) ?? 0)
        case "opacity": return (50...100).contains(Int(value) ?? 0)
        case "passthrough": return ["on", "off"].contains(value)
        default: return false
        }
    }

    // Menu and browser share one reducer. A quick toggle in automatic mode
    // lasts only until the set of displays changes or the user selects Auto.
    private func change(_ key: String, _ value: String, id: UInt64 = 0) {
        switch key {
        case "reset":
            prefs = MiniMap.initial
            temporaryVisibility = nil
        case "visibility":
            guard value == "show" || value == "hide" else { publish(id, accepted: false); return }
            if automatic {
                let show = value == "show"
                temporaryVisibility = show == (screenIDs.count == 1) ? nil : show
            } else {
                prefs["mode"] = value
            }
        default:
            guard valid(key, value),
                  key != "screen" || value == "auto" || screenIDs.contains(UInt32(value) ?? 0)
            else { publish(id, accepted: false); return }
            prefs[key] = value
            if key == "mode" { temporaryVisibility = nil }
        }
        defaults.set(prefs, forKey: "panel")
        apply(id)
    }

    private func apply(_ id: UInt64 = 0) {
        let show = automatic ? (temporaryVisibility ?? (screenIDs.count == 1)) : prefs["mode"] == "show"
        if !show || screenIDs.isEmpty {
            gearTimer?.invalidate()
            gearTimer = nil
            gear.orderOut(nil)
            panel.orderOut(nil)
            publish(id)
            return
        }
        let size = CGFloat(Int(prefs["size"]!)!)
        panel.setContentSize(NSSize(width: size, height: size))
        panel.alphaValue = CGFloat(Int(prefs["opacity"]!)!) / 100
        panel.ignoresMouseEvents = prefs["passthrough"] == "on"
        place()
        if !mapStarted, let url = endpoint,
           let mini = URL(string: url.absoluteString + "&mini=1&shape=" + prefs["shape"]! + "&sync=0") {
            mapStarted = true
            view.load(URLRequest(url: mini))
        } else {
            updateShape()
        }
        panel.orderFrontRegardless()
        if gearTimer == nil {
            gearTimer = Timer.scheduledTimer(timeInterval: 0.1, target: self, selector: #selector(trackPointer), userInfo: nil, repeats: true)
        }
        trackPointer()
        publish(id)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { updateShape() }

    private func updateShape() {
        view.evaluateJavaScript("window.BOTW_SET_OVERLAY_SHAPE?.('" + (circle ? "circle" : "square") + "')")
    }

    private func configureGear() {
        gear.level = NSWindow.Level(rawValue: panel.level.rawValue + 1)
        gear.collectionBehavior = panel.collectionBehavior
        gear.hidesOnDeactivate = false
        gear.isOpaque = false
        gear.backgroundColor = .clear
        gear.hasShadow = false
        let button = GearButton(frame: NSRect(origin: .zero, size: gear.frame.size))
        button.isBordered = false
        button.title = "⚙"
        button.font = NSFont.systemFont(ofSize: 23)
        button.contentTintColor = .white
        button.attributedTitle = NSAttributedString(string: "⚙", attributes: [
            .foregroundColor: NSColor.white, .font: NSFont.systemFont(ofSize: 23)
        ])
        button.wantsLayer = true
        button.layer?.cornerRadius = 17
        button.layer?.backgroundColor = NSColor(calibratedRed: 0.06, green: 0.12, blue: 0.10, alpha: 0.96).cgColor
        button.layer?.borderWidth = 1.5
        button.layer?.borderColor = view.layer?.borderColor
        button.toolTip = "小地图设置"
        button.target = self
        button.action = #selector(openGear)
        gear.contentView = button
    }

    @objc private func trackPointer() {
        guard !menuOpen, panel.isVisible else { return }
        let mouse = NSEvent.mouseLocation
        let frame = panel.frame
        let dx = abs(mouse.x - frame.midX), dy = abs(mouse.y - frame.midY)
        let distance = circle ? hypot(dx, dy) : max(dx, dy)
        let radius = frame.width / 2
        // Once revealed, keep the gear reachable across the map interior.
        let near = distance <= radius + 10 && (gear.isVisible || distance >= radius - 36)
        if near || gear.frame.insetBy(dx: -5, dy: -5).contains(mouse) {
            if !gear.isVisible { gear.orderFrontRegardless() }
        } else if gear.isVisible {
            gear.orderOut(nil)
        }
    }

    @objc private func openGear() {
        menuOpen = true
        defer { menuOpen = false; trackPointer() }
        let menu = NSMenu()
        menuNeedsUpdate(menu)
        menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        func add(_ title: String, _ action: Selector) {
            menu.addItem(withTitle: title, action: action, keyEquivalent: "").target = self
        }
        func choices(_ title: String, _ key: String, _ options: [(String, String)]) {
            let group = NSMenu(title: title)
            let parent = menu.addItem(withTitle: title, action: nil, keyEquivalent: "")
            parent.submenu = group
            for (value, label) in options {
                let entry = group.addItem(withTitle: label, action: #selector(selectOption(_:)), keyEquivalent: "")
                entry.target = self
                entry.representedObject = [key, value]
                entry.state = prefs[key] == value ? .on : .off
            }
        }
        add((automatic ? "暂时" : "") + (panel.isVisible ? "隐藏小地图" : "显示小地图"), #selector(toggle))
        choices("显示模式", "mode", [("auto", "自动 · 单屏显示，多屏隐藏"), ("show", "始终显示"), ("hide", "始终隐藏")])
        var screens = [("auto", "跟随游戏")]
        for (i, screen) in NSScreen.screens.enumerated() {
            screens.append((String(displayID(screen)), String(i + 1) + " · " + screen.localizedName))
        }
        choices("所在显示器", "screen", screens)
        choices("窗口位置", "corner", [("tr", "右上角"), ("br", "右下角"), ("bl", "左下角"), ("tl", "左上角")])
        let sizes = Set([220, 260, 300, 360, 400, 440, Int(prefs["size"]!)!])
        choices("窗口大小", "size", sizes.sorted().map { (String($0), String($0) + " pt") })
        choices("窗口形状", "shape", [("circle", "圆形"), ("square", "方形")])
        let levels = Set([50, 65, 80, 92, 100, Int(prefs["opacity"]!)!])
        choices("不透明度", "opacity", levels.sorted().map { (String($0), String($0) + "%") })
        choices("鼠标穿透", "passthrough", [("on", "开启"), ("off", "关闭")])
        menu.addItem(.separator())
        add("手机访问…", #selector(mobile))
        if sharing { add("关闭手机访问", #selector(stopSharing)) }
        add("打开网页版地图", #selector(openBrowser))
        menu.addItem(.separator())
        add("退出小地图", #selector(quit))
    }

    @objc private func selectOption(_ sender: NSMenuItem) {
        guard let pair = sender.representedObject as? [String], pair.count == 2 else { return }
        change(pair[0], pair[1])
    }

    @objc private func toggle() { change("visibility", panel.isVisible ? "hide" : "show") }
    @objc private func openBrowser() {
        if let url = endpoint { NSWorkspace.shared.open(url) }
    }
    @objc private func quit() { NSApp.terminate(nil) }

    @objc private func stopSharing() {
        guard !mobileOpen, sharing else { return }
        print("share off")
        fflush(stdout)
    }

    @objc private func mobile() {
        guard !mobileOpen, stopID == nil else { return }
        mobileOpen = true
        NSApp.activate(ignoringOtherApps: true)
        if !sharing {
            let ask = NSAlert()
            ask.messageText = "开启手机访问？"
            ask.informativeText = "请只在可信的局域网使用。持有链接的设备可以查看位置和设置导航目标。使用明文 HTTP，关闭共享或退出定位器后失效。"
            ask.addButton(withTitle: "开启并显示二维码")
            ask.addButton(withTitle: "取消")
            guard ask.runModal() == .alertFirstButtonReturn else { mobileOpen = false; return }
        }
        print("share auto")
        fflush(stdout)
    }

    private func pairingImage(_ link: String) -> CIImage? {
        guard let image = CIFilter(name: "CIQRCodeGenerator", parameters: [
            "inputMessage": Data(link.utf8), "inputCorrectionLevel": "M"
        ])?.outputImage else { return nil }
        let white = CIImage(color: .white).cropped(to: image.extent.insetBy(dx: -5, dy: -5))
        return image.composited(over: white).transformed(by: CGAffineTransform(scaleX: 6, y: 6))
    }

    // Reply only to the requesting loopback POST. Keep credentials out of
    // the settings snapshot, logs and the original online QR service.
    private func replyToBrowser(_ id: UInt64, _ link: String) {
        var result: [String: Any] = ["id": id, "accepted": sharing, "pairingVersion": pairingVersion]
        if sharing {
            result["link"] = link
            if let code = pairingImage(link), let png = CIContext().pngRepresentation(
                of: code, format: .RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB()) {
                result["png"] = png.base64EncodedString()
            }
        }
        guard let data = try? JSONSerialization.data(withJSONObject: result) else { return }
        print("pairing " + String(decoding: data, as: UTF8.self))
        fflush(stdout)
    }

    private func showPairing(_ link: String) {
        defer { mobileOpen = false }
        sharing = link.hasPrefix("http://")
        publish()
        if let id = webPairID {
            webPairID = nil
            replyToBrowser(id, link)
            return
        }
        guard sharing else {
            let error = NSAlert()
            error.messageText = "无法开启手机访问"
            error.informativeText = "请检查 Wi-Fi，或启动时用 -lan 指定 Mac 的局域网 IPv4 地址。"
            error.runModal()
            return
        }
        let box = NSAlert()
        box.messageText = "手机访问"
        box.informativeText = "手机和 Mac 连接同一 Wi-Fi 后扫码。请勿转发，关闭共享后失效。\n\n" + link
        box.addButton(withTitle: "完成")
        box.addButton(withTitle: "复制链接")
        if let code = pairingImage(link) {
            let qr = NSImage(size: code.extent.size)
            qr.addRepresentation(NSCIImageRep(ciImage: code))
            let imageView = NSImageView(frame: NSRect(origin: .zero, size: qr.size))
            imageView.image = qr
            box.accessoryView = imageView
        }
        if box.runModal() == .alertSecondButtonReturn {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(link, forType: .string)
        }
    }

    @objc private func trackGame() {
        if panel.isVisible && prefs["screen"] == "auto" && screenIDs.count > 1 {
            place(onlyIfChanged: true)
        }
    }

    private func currentIDs() -> Set<CGDirectDisplayID> {
        Set(NSScreen.screens.map { displayID($0) })
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) {
        guard endpoint != nil else { return }
        let ids = currentIDs()
        if ids != screenIDs { temporaryVisibility = nil }
        screenIDs = ids
        apply()
    }

    private func displayID(_ screen: NSScreen) -> CGDirectDisplayID {
        (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
    }

    // Window and display bounds from Core Graphics use the same top-left origin.
    // Use AppKit coordinates only after selecting the display, also for vertical layouts.
    private func gameScreen() -> NSScreen? {
        guard let pid = gamePID, let windows = CGWindowListCopyWindowInfo(
            [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        var best: NSScreen?
        var area: CGFloat = 0
        for w in windows {
            guard (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
                  let bounds = w[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: bounds), rect.width >= 200, rect.height >= 150 else { continue }
            for screen in NSScreen.screens {
                let clip = rect.intersection(CGDisplayBounds(displayID(screen)))
                if !clip.isNull && clip.width * clip.height > area {
                    area = clip.width * clip.height
                    best = screen
                }
            }
        }
        return best
    }

    private func place(onlyIfChanged: Bool = false) {
        let screens = NSScreen.screens
        let pinned = UInt32(prefs["screen"]!)
        guard let screen = screens.first(where: { displayID($0) == pinned })
            ?? (screens.count > 1 ? gameScreen() : nil)
            ?? screens.first(where: { displayID($0) == lastScreen })
            ?? NSScreen.main else { return }
        let id = displayID(screen)
        if onlyIfChanged && lastScreen == id { return }
        lastScreen = id
        let bounds = screen.visibleFrame
        let d = panel.frame.width
        let corner = prefs["corner"]!
        let x = corner.hasSuffix("r") ? bounds.maxX - d - 18 : bounds.minX + 18
        let y = corner.hasPrefix("t") ? bounds.maxY - d - 18 : bounds.minY + 18
        panel.setFrameOrigin(NSPoint(x: x, y: y))
        view.layer?.cornerRadius = circle ? d / 2 : 14
        let inset = circle ? d * 0.16 : 22
        gear.setFrameOrigin(NSPoint(x: x + d - inset - 17, y: y + d - inset - 17))
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let miniMap = MiniMap()
app.delegate = miniMap
app.run()
