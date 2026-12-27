import SwiftUI
import UIKit
import WebKit
import Capacitor

public final class GameBridgeViewController: CAPBridgeViewController {
    public override func viewDidLoad() {
        super.viewDidLoad()
        configureWebViewForGame()
    }

    public override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        configureWebViewForGame()
    }

    private func configureWebViewForGame() {
        guard let webView = self.webView else { return }
        webView.allowsLinkPreview = false
        webView.scrollView.bounces = false
        webView.scrollView.pinchGestureRecognizer?.isEnabled = false
        disableMagnifierAndDoubleTap(in: webView)
    }

    private func disableMagnifierAndDoubleTap(in view: UIView) {
        if let recognizers = view.gestureRecognizers {
            for gr in recognizers {
                let name = String(describing: type(of: gr))
                if name.contains("Loupe") ||
                    name.contains("Text") ||
                    name.contains("Selection") ||
                    name.contains("Highlight") ||
                    name.contains("Callout") ||
                    name.contains("Drag") {
                    gr.isEnabled = false
                } else if let tap = gr as? UITapGestureRecognizer, tap.numberOfTapsRequired >= 2 {
                    tap.isEnabled = false
                } else if gr is UILongPressGestureRecognizer {
                    gr.isEnabled = false
                }
            }
        }
        for interaction in view.interactions {
            let name = String(describing: type(of: interaction))
            if name.contains("Text") || name.contains("EditMenu") || name.contains("Loupe") {
                view.removeInteraction(interaction)
            }
        }
        for subview in view.subviews {
            disableMagnifierAndDoubleTap(in: subview)
        }
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        GameBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
