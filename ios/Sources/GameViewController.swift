import AVFoundation
import QuartzCore
import UIKit
import WebKit

final class GameViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private static let customEntryURL = URL(string: "rankfinale://app/index.html")!

    private var server: LocalAssetServer?
    private var schemeHandler: AssetSchemeHandler?
    private var webView: WKWebView!
    /// Port the page was loaded from when using LocalAssetServer. The origin (and localStorage) is bound to it.
    private var loadedPort: UInt16 = 0
    private var usingCustomScheme = false
    private var pageLoaded = false
    private var loadWatchdog: DispatchWorkItem?
    private var proMotionLink: CADisplayLink?
    private var targetRefreshHz: Int = 60

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .all }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .landscape }
    override var shouldAutorotate: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 20 / 255.0, green: 24 / 255.0, blue: 43 / 255.0, alpha: 1.0)
        configureAudioSession()
        configurePreferredRefreshRate()
        UIApplication.shared.isIdleTimerDisabled = true

        guard let assetsURL = Bundle.main.resourceURL?.appendingPathComponent("assets", isDirectory: true) else {
            return
        }
        let assetServer = LocalAssetServer(rootURL: assetsURL)
        self.server = assetServer
        let handler = AssetSchemeHandler(rootURL: assetsURL)
        self.schemeHandler = handler

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = .default()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.setURLSchemeHandler(handler, forURLScheme: "rankfinale")

        // Disable iOS pinch/double-tap zoom & long-press callout while preserving <input> editing
        let iosGuardJS = """
        (function() {
          window.__FINALE_TARGET_FPS__ = \(targetRefreshHz);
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
        wv.translatesAutoresizingMaskIntoConstraints = false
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
        NSLayoutConstraint.activate([
            wv.topAnchor.constraint(equalTo: view.topAnchor),
            wv.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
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
            selector: #selector(handleWillResignActive),
            name: UIApplication.willResignActiveNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: nil
        )

        // Primary: try localhost HTTP server (preserves existing save origin).
        // If localhost cannot start or fails/stalls (VPN, proxy, Local Network restriction, port conflict),
        // seamlessly fall back to the zero-network in-process `rankfinale://app/index.html` scheme handler.
        if assetServer.start() {
            usingCustomScheme = false
            loadedPort = assetServer.port
            loadEntry(url: assetServer.entryURL, armFallbackWatchdog: true)
        } else {
            switchToCustomScheme()
        }
    }

    private func loadEntry(url: URL, armFallbackWatchdog: Bool) {
        pageLoaded = false
        loadWatchdog?.cancel()
        loadWatchdog = nil
        webView?.load(URLRequest(url: url))
        if armFallbackWatchdog {
            let work = DispatchWorkItem { [weak self] in
                guard let self = self, !self.pageLoaded, !self.usingCustomScheme else { return }
                self.switchToCustomScheme()
            }
            loadWatchdog = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.2, execute: work)
        }
    }

    private func switchToCustomScheme() {
        guard !usingCustomScheme || !pageLoaded else { return }
        usingCustomScheme = true
        loadedPort = 0
        server?.stop()
        loadEntry(url: Self.customEntryURL, armFallbackWatchdog: false)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
    }

    deinit {
        loadWatchdog?.cancel()
        proMotionLink?.invalidate()
        proMotionLink = nil
        NotificationCenter.default.removeObserver(self)
        server?.stop()
    }

    private func configurePreferredRefreshRate() {
        let maxFps = UIScreen.main.maximumFramesPerSecond
        targetRefreshHz = maxFps >= 120 ? 120 : 60
        if targetRefreshHz >= 120 {
            if proMotionLink == nil {
                let link = CADisplayLink(target: self, selector: #selector(handleProMotionTick))
                if #available(iOS 15.0, *) {
                    link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
                } else {
                    link.preferredFramesPerSecond = 120
                }
                link.add(to: .main, forMode: .common)
                proMotionLink = link
            }
            proMotionLink?.isPaused = false
        } else {
            proMotionLink?.invalidate()
            proMotionLink = nil
        }
    }

    @objc private func handleProMotionTick() {
        // Keeps ProMotion compositor engaged at 120Hz during active gameplay on 120Hz iPad Pro / iPhone Pro.
    }

    @objc private func handleWillResignActive() {
        proMotionLink?.isPaused = true
    }

    @objc private func handleWillEnterForeground() {
        configurePreferredRefreshRate()
        configureAudioSession()
        restartServerIfNeeded()
        resumeWebAudio()
    }

    @objc private func handleDidBecomeActive() {
        configurePreferredRefreshRate()
        configureAudioSession()
        restartServerIfNeeded()
        resumeWebAudio()
    }

    private func restartServerIfNeeded() {
        if usingCustomScheme { return }
        guard let server = server else { return }
        if !server.start() {
            switchToCustomScheme()
            return
        }
        // start() retries the current port first; only if the OS really refused it do we move the page.
        if server.port != loadedPort {
            loadedPort = server.port
            loadEntry(url: server.entryURL, armFallbackWatchdog: true)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if usingCustomScheme {
            pageLoaded = true
            loadWatchdog?.cancel()
            loadWatchdog = nil
            return
        }
        // Guard against VPN/proxy intercepting 127.0.0.1 with an empty/error page:
        // only accept localhost load once `#game` is confirmed present in the DOM.
        webView.evaluateJavaScript("Boolean(document.getElementById('game'))") { [weak self] val, _ in
            guard let self = self else { return }
            if (val as? Bool) == true {
                self.pageLoaded = true
                self.loadWatchdog?.cancel()
                self.loadWatchdog = nil
            } else if !self.usingCustomScheme {
                self.switchToCustomScheme()
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if !usingCustomScheme {
            switchToCustomScheme()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if !pageLoaded && !usingCustomScheme {
            switchToCustomScheme()
        }
    }

    /// WebContent process killed (memory pressure while decoding songs, or a crash): without this the
    /// WKWebView stays blank/black forever. Reload; progress is in localStorage.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if usingCustomScheme {
            loadEntry(url: Self.customEntryURL, armFallbackWatchdog: false)
            return
        }
        restartServerIfNeeded()
        if !usingCustomScheme, let server = server {
            loadedPort = server.port
            loadEntry(url: server.entryURL, armFallbackWatchdog: true)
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
            // Ask for a 5 ms I/O buffer: hit sounds and the song clock follow the touch more closely
            // (iOS may grant a larger one; WebKit still picks its own render size on top of it).
            try? session.setPreferredIOBufferDuration(0.005)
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
        if scheme == "rankfinale" || scheme == "about" || scheme == "blob" || scheme == "data" {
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
