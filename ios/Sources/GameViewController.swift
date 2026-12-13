import AVFoundation
import UIKit
import WebKit

final class GameViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private var server: LocalAssetServer?
    private var webView: WKWebView!
    /// Port the page was loaded from. The origin (and therefore localStorage, i.e. all save data) is
    /// bound to it, so the asset server must come back on this same port after a suspension.
    private var loadedPort: UInt16 = 0

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .all }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .landscape }
    override var shouldAutorotate: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 20 / 255.0, green: 24 / 255.0, blue: 43 / 255.0, alpha: 1.0)
        configureAudioSession()
        UIApplication.shared.isIdleTimerDisabled = true

        guard let assetsURL = Bundle.main.resourceURL?.appendingPathComponent("assets", isDirectory: true) else {
            return
        }
        let assetServer = LocalAssetServer(rootURL: assetsURL)
        self.server = assetServer
        let serverReady = assetServer.start()

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = .default()
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        // Disable iOS pinch/double-tap zoom & long-press callout while preserving <input> editing
        let iosGuardJS = """
        (function() {
          document.addEventListener('gesturestart', function(e) { e.preventDefault(); }, { passive: false });
          document.addEventListener('gesturechange', function(e) { e.preventDefault(); }, { passive: false });
          document.addEventListener('gestureend', function(e) { e.preventDefault(); }, { passive: false });
          document.documentElement.style.webkitTouchCallout = 'none';
        })();
        """
        config.userContentController.addUserScript(
            WKUserScript(source: iosGuardJS, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )

        let wv = WKWebView(frame: view.bounds, configuration: config)
        wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.isOpaque = false
        wv.backgroundColor = view.backgroundColor
        wv.scrollView.backgroundColor = view.backgroundColor
        wv.scrollView.bounces = false
        wv.scrollView.isScrollEnabled = false
        wv.scrollView.showsVerticalScrollIndicator = false
        wv.scrollView.showsHorizontalScrollIndicator = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.allowsBackForwardNavigationGestures = false
        wv.allowsLinkPreview = false
        view.addSubview(wv)
        self.webView = wv

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: nil
        )

        if serverReady {
            loadedPort = assetServer.port
            wv.load(URLRequest(url: assetServer.entryURL))
        } else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
                guard let self = self, let srv = self.server, srv.start() else { return }
                self.loadedPort = srv.port
                self.webView?.load(URLRequest(url: srv.entryURL))
            }
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        server?.stop()
    }

    @objc private func handleWillEnterForeground() {
        configureAudioSession()
        restartServerIfNeeded()
        resumeWebAudio()
    }

    @objc private func handleDidBecomeActive() {
        configureAudioSession()
        restartServerIfNeeded()
        resumeWebAudio()
    }

    private func restartServerIfNeeded() {
        guard let server = server, server.start() else { return }
        // start() retries the current port first; only if the OS really refused it do we move the page,
        // because every relative fetch (songs, SE, cover art) would otherwise hit a dead port.
        if server.port != loadedPort, let wv = webView {
            loadedPort = server.port
            wv.load(URLRequest(url: server.entryURL))
        }
    }

    /// WebContent process killed (memory pressure while decoding songs, or a crash): without this the
    /// WKWebView stays blank/black forever. Reload; progress is in localStorage.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        restartServerIfNeeded()
        if let server = server {
            loadedPort = server.port
            webView.load(URLRequest(url: server.entryURL))
        }
    }

    @objc private func handleAudioInterruption(_ notification: Notification) {
        guard let info = notification.userInfo,
              let typeVal = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeVal),
              type == .ended else {
            return
        }
        configureAudioSession()
        resumeWebAudio()
    }

    private func resumeWebAudio() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
            self?.webView?.evaluateJavaScript("window.finaleResumeAudio && window.finaleResumeAudio();", completionHandler: nil)
        }
    }

    private func configureAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
        } catch {
            // Continue with default audio session if activation fails.
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "about" || scheme == "blob" || scheme == "data" {
            decisionHandler(.allow)
            return
        }
        if scheme == "http", url.host == "127.0.0.1" {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
    }
}
