import AppKit

// 只返回被测 PID 的窗口数量，不抓屏、不记录标题，无需给辅助功能或屏幕录制授权。
guard CommandLine.arguments.count == 3, let pid = Int32(CommandLine.arguments[1]) else { exit(2) }
if CommandLine.arguments[2] == "quit" {
    guard let app = NSRunningApplication(processIdentifier: pid) else { exit(2) }
    exit(app.terminate() ? 0 : 3)
}
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
    as? [[String: Any]] ?? []
let count = windows.filter { window in
    guard (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
          (window[kCGWindowLayer as String] as? Int) == 0,
          let bounds = window[kCGWindowBounds as String] as? [String: NSNumber] else { return false }
    return (bounds["Width"]?.intValue ?? 0) >= 500 && (bounds["Height"]?.intValue ?? 0) >= 350
}.count
print(count)
