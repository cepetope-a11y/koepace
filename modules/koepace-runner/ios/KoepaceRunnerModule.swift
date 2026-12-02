import ExpoModulesCore
import AVFoundation
import UserNotifications
import UIKit

// iPhone版：Android の RunnerService・Speaker と同じ働きをする。
// 画面を消していても読み上げるため、レース中は無音を鳴らし続けて（音楽アプリとは混ぜる）アプリを起こしておく。
// 予定地点の通知は、スタート時にまとめて予約する（アプリが止められてもウォッチに届く）。

enum KoeLang {
  static var lang = "ja"
  static var en: Bool { lang == "en" }
  static func t(_ ja: String, _ en: String) -> String { self.en ? en : ja }
  static var voiceCode: String { en ? "en-US" : "ja-JP" }
}

public class KoepaceRunnerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KoepaceRunner")

    // 通知の「着いた」を受け取れるように、最初に用意しておく
    OnCreate {
      DispatchQueue.main.async { _ = Runner.shared }
    }

    Function("start") { (opts: [String: Any]) in
      DispatchQueue.main.async { Runner.shared.start(opts) }
    }
    Function("stop") {
      DispatchQueue.main.async { Runner.shared.stop() }
    }
    Function("setLang") { (lang: String) in
      KoeLang.lang = lang == "en" ? "en" : "ja"
    }
    Function("speak") { (text: String, chime: Bool) in
      DispatchQueue.main.async { Speaker.shared.speak(text, chime: chime) }
    }
    // iPhone では使わない（ロック画面の上に出す仕組みは無い）
    Function("setShowWhenLocked") { (_: Bool) in }
    Function("isRunning") { () -> Bool in Runner.shared.running }
    Function("getStartAt") { () -> Double in Runner.shared.startAt }
    Function("getLog") { () -> [[String: Any]] in Runner.shared.snapshotLog() }
    Function("takeArrivals") { () -> [[Double]] in Runner.shared.takeArrivals() }
    Function("getBattery") { () -> Int in Runner.battery() }
    // iPhone には「電池の最適化」が無いので、いつも true（案内を出さない）
    Function("isIgnoringBatteryOptimizations") { () -> Bool in true }
    Function("openBatterySettings") {
      DispatchQueue.main.async {
        if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
      }
    }
  }
}

final class Runner: NSObject, UNUserNotificationCenterDelegate {
  static let shared = Runner()
  private static let staleMs = 60_000.0
  private static let maxPending = 60 // iPhone の予約できる通知は64件まで

  private(set) var running = false
  private(set) var startAt = 0.0
  private var raceId = 0.0
  private var offsets: [Double] = []
  private var texts: [String] = []
  private var titles: [String] = []
  private var bodies: [String] = []
  private var points: [Int] = []
  private var index = 0
  private var fired = Set<String>()
  private var voiceOn = true
  private var notifyOn = true
  private var chimeOn = true
  private var timer: DispatchSourceTimer?
  private var lastArrivalAt = 0.0
  private let lock = NSLock()
  private var log: [[String: Any]] = []
  private var arrivals: [[Double]] = []

  override init() {
    super.init()
    let c = UNUserNotificationCenter.current()
    c.delegate = self
    registerCategories()
  }

  static func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

  static func battery() -> Int {
    UIDevice.current.isBatteryMonitoringEnabled = true
    let l = UIDevice.current.batteryLevel
    return l < 0 ? -1 : Int((l * 100).rounded())
  }

  func snapshotLog() -> [[String: Any]] { lock.lock(); defer { lock.unlock() }; return log }

  func takeArrivals() -> [[Double]] {
    lock.lock(); defer { lock.unlock() }
    let a = arrivals; arrivals.removeAll(); return a
  }

  private func key(_ o: Double, _ t: String) -> String { "\(Int64(o))|\(t)" }

  func start(_ opts: [String: Any]) {
    func num(_ k: String) -> Double { (opts[k] as? NSNumber)?.doubleValue ?? 0 }
    func bool(_ k: String, _ d: Bool) -> Bool { (opts[k] as? Bool) ?? d }
    func nums(_ k: String) -> [Double] { (opts[k] as? [Any])?.map { ($0 as? NSNumber)?.doubleValue ?? 0 } ?? [] }
    func strs(_ k: String) -> [String] { (opts[k] as? [Any])?.map { ($0 as? String) ?? "" } ?? [] }

    let newStart = num("startAt") > 0 ? num("startAt") : Runner.nowMs()
    let newRace = opts["raceId"] is NSNumber ? num("raceId") : newStart
    let newOffsets = nums("offsets"), newTexts = strs("texts"), newTitles = strs("titles"), newBodies = strs("bodies")
    let newPoints = nums("points").map { Int($0) }
    voiceOn = bool("voice", true); notifyOn = bool("notify", true); chimeOn = bool("chime", true)
    if let l = opts["lang"] as? String { KoeLang.lang = l == "en" ? "en" : "ja" }

    if !running || newRace != raceId {
      fired.removeAll()
      lock.lock(); log.removeAll(); arrivals.removeAll(); lock.unlock()
      lastArrivalAt = 0
    }
    startAt = newStart
    raceId = newRace
    running = true

    let now = Runner.nowMs()
    let idx = newOffsets.indices
      .filter { $0 < newTexts.count }
      .filter { !fired.contains(key(newOffsets[$0], newTexts[$0])) && now - (startAt + newOffsets[$0]) < Runner.staleMs }
      .sorted { newOffsets[$0] < newOffsets[$1] }
    offsets = idx.map { newOffsets[$0] }
    texts = idx.map { newTexts[$0] }
    titles = idx.map { $0 < newTitles.count ? newTitles[$0] : newTexts[$0] }
    bodies = idx.map { $0 < newBodies.count ? newBodies[$0] : "" }
    points = idx.map { $0 < newPoints.count ? newPoints[$0] : -1 }
    index = 0

    Speaker.shared.startKeepAlive()
    scheduleNotifications()
    scheduleNext()
  }

  func stop() {
    running = false
    timer?.cancel(); timer = nil
    UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
    Speaker.shared.stopAll()
    Speaker.shared.stopKeepAlive()
  }

  private func scheduleNext() {
    timer?.cancel(); timer = nil
    guard running, index < offsets.count else { return }
    let delay = max(0, (startAt + offsets[index] - Runner.nowMs()) / 1000)
    let t = DispatchSource.makeTimerSource(queue: .main)
    t.schedule(deadline: .now() + delay, leeway: .milliseconds(50))
    t.setEventHandler { [weak self] in self?.fire() }
    t.resume()
    timer = t
  }

  private func fire() {
    guard running, index < offsets.count else { return }
    let target = startAt + offsets[index]
    let now = Runner.nowMs()
    if now < target - 30 { scheduleNext(); return }
    if voiceOn { Speaker.shared.speak(texts[index], chime: chimeOn) }
    fired.insert(key(offsets[index], texts[index]))
    lock.lock()
    log.append([
      "no": log.count + 1,
      "plannedMs": offsets[index],
      "actualMs": now - startAt,
      "battery": Runner.battery(),
      "focus": true,
    ])
    lock.unlock()
    index += 1
    scheduleNext()
  }

  // 予定地点の通知：スタート時にまとめて予約する（音は鳴らさず、ウォッチとスマホに表示）
  private func scheduleNotifications() {
    let c = UNUserNotificationCenter.current()
    c.removeAllPendingNotificationRequests()
    guard notifyOn else { return }
    c.requestAuthorization(options: [.alert, .badge]) { [weak self] ok, _ in
      guard ok else { return }
      DispatchQueue.main.async { self?.addNotificationRequests() }
    }
  }

  private func addNotificationRequests() {
    guard running else { return }
    let c = UNUserNotificationCenter.current()
    let now = Runner.nowMs()
    var n = 0
    for i in index..<offsets.count {
      if n >= Runner.maxPending { break }
      let at = startAt + offsets[i]
      let content = UNMutableNotificationContent()
      content.title = titles[i]
      content.body = bodies[i]
      content.sound = nil
      content.userInfo = ["point": points[i]]
      if points[i] >= 0 { content.categoryIdentifier = "KOE_POINT_" + KoeLang.lang }
      let wait = (at - now) / 1000
      let trigger: UNNotificationTrigger? = wait > 1 ? UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false) : nil
      if wait < -5 { continue }
      c.add(UNNotificationRequest(identifier: "koe.point.\(i).\(Int64(at))", content: content, trigger: trigger))
      n += 1
    }
  }

  private func registerCategories() {
    func cat(_ lang: String, _ title: String) -> UNNotificationCategory {
      let a = UNNotificationAction(identifier: "KOE_ARRIVED", title: title, options: [])
      return UNNotificationCategory(identifier: "KOE_POINT_" + lang, actions: [a], intentIdentifiers: [], options: [])
    }
    UNUserNotificationCenter.current().setNotificationCategories([cat("ja", "着いた"), cat("en", "Reached")])
  }

  // 通知の「着いた」（ウォッチからも）。同じ通知の押し直しは1分以内なら無視
  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
    if response.actionIdentifier == "KOE_ARRIVED" {
      let point = (response.notification.request.content.userInfo["point"] as? NSNumber)?.intValue ?? -1
      DispatchQueue.main.async {
        let now = Runner.nowMs()
        if self.running && now - self.lastArrivalAt > 60_000 {
          self.lastArrivalAt = now
          self.lock.lock(); self.arrivals.append([now, Double(point)]); self.lock.unlock()
          if self.voiceOn { Speaker.shared.speak(KoeLang.t("着いたことを記録しました。", "Arrival recorded."), chime: false) }
        }
        completionHandler()
      }
      return
    }
    completionHandler()
  }

  // アプリを開いているときも通知を出す
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    if #available(iOS 14.0, *) { completionHandler([.banner, .list]) } else { completionHandler([.alert]) }
  }
}

final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
  static let shared = Speaker()
  private let synth = AVSpeechSynthesizer()
  private let engine = AVAudioEngine()
  private let silentNode = AVAudioPlayerNode()
  private let chimeNode = AVAudioPlayerNode()
  private let format = AVAudioFormat(standardFormatWithSampleRate: 22050, channels: 1)!
  private var keepAlive = false
  private var speaking = 0
  private var ducked = false

  override init() {
    super.init()
    synth.delegate = self
    engine.attach(silentNode)
    engine.attach(chimeNode)
    engine.connect(silentNode, to: engine.mainMixerNode, format: format)
    engine.connect(chimeNode, to: engine.mainMixerNode, format: format)
    NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(mediaReset), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
  }

  private func setSession(duck: Bool) {
    let s = AVAudioSession.sharedInstance()
    var o: AVAudioSession.CategoryOptions = [.mixWithOthers]
    if duck { o.insert(.duckOthers) }
    try? s.setCategory(.playback, mode: .spokenAudio, options: o)
    try? s.setActive(true)
  }

  private func startEngine() {
    if !engine.isRunning { try? engine.start() }
  }

  // レース中は無音を流し続けて、画面オフでもアプリを止めさせない（音楽とは混ぜる）
  func startKeepAlive() {
    keepAlive = true
    if !ducked { setSession(duck: false) }
    startEngine()
    playSilence()
  }

  private func playSilence() {
    guard keepAlive, engine.isRunning else { return }
    if silentNode.isPlaying { return }
    let frames = AVAudioFrameCount(format.sampleRate)
    guard let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return }
    buf.frameLength = frames // 中身は0（無音）
    silentNode.scheduleBuffer(buf, at: nil, options: .loops, completionHandler: nil)
    silentNode.play()
  }

  func stopKeepAlive() {
    keepAlive = false
    silentNode.stop()
    if speaking == 0 { release() }
  }

  func stopAll() {
    synth.stopSpeaking(at: .immediate)
    chimeNode.stop()
    speaking = 0
  }

  /** chime=true なら先に「ピロン♪」を鳴らしてから読み上げる。話している間だけ音楽の音量を下げてもらう */
  func speak(_ text: String, chime: Bool) {
    speaking += 1
    if !ducked { setSession(duck: true); ducked = true }
    startEngine()
    if keepAlive { playSilence() }
    if chime {
      let ms = playChime()
      DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms + 80)) { self.say(text) }
    } else {
      say(text)
    }
  }

  /** 入っている声のうち、いちばん品質の高いもの（拡張・プレミアムを入れていればそれ）を使う */
  static func bestVoice() -> AVSpeechSynthesisVoice? {
    var vs = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == KoeLang.voiceCode }
    if #available(iOS 17.0, *) {
      vs = vs.filter { !$0.voiceTraits.contains(.isNoveltyVoice) && !$0.voiceTraits.contains(.isPersonalVoice) }
    }
    if let v = vs.max(by: { $0.quality.rawValue < $1.quality.rawValue }) { return v }
    return AVSpeechSynthesisVoice(language: KoeLang.voiceCode)
  }

  private func say(_ text: String) {
    let u = AVSpeechUtterance(string: text)
    u.voice = Speaker.bestVoice()
    u.rate = AVSpeechUtteranceDefaultSpeechRate
    synth.speak(u)
  }

  /** 予定地点の合図「ピロン♪」（Android と同じ音）。鳴らす長さ(ms)を返す */
  private func playChime() -> Int {
    let rate = format.sampleRate
    let total = 0.42
    let n = AVAudioFrameCount(rate * total)
    guard let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: n), let ch = buf.floatChannelData?[0] else { return 0 }
    buf.frameLength = n
    for i in 0..<Int(n) { ch[i] = 0 }
    for (f, len, start) in [(988.0, 0.11, 0.0), (1319.0, 0.26, 0.13)] {
      let s0 = Int(start * rate), cnt = Int(len * rate)
      for i in 0..<cnt {
        let k = s0 + i
        if k >= Int(n) { break }
        let t = Double(i) / rate
        let v = sin(2 * Double.pi * f * t) * min(t / 0.008, 1) * exp(-t * 9) * 0.55
        ch[k] = max(-1, min(1, ch[k] + Float(v)))
      }
    }
    chimeNode.scheduleBuffer(buf, at: nil, options: [], completionHandler: nil)
    chimeNode.play()
    return Int(total * 1000)
  }

  private func finishedOne() {
    speaking = max(0, speaking - 1)
    if speaking == 0 { release() }
  }

  // 話し終わったら音楽の音量を戻す。レース中は無音を流し直して、アプリを起こしたままにする
  private func release() {
    guard ducked || !keepAlive else { return }
    ducked = false
    let s = AVAudioSession.sharedInstance()
    if keepAlive {
      silentNode.stop()
      engine.pause()
      try? s.setActive(false, options: .notifyOthersOnDeactivation)
      setSession(duck: false)
      startEngine()
      playSilence()
    } else {
      engine.stop()
      try? s.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { self.finishedOne() }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { self.finishedOne() }
  }

  // 電話などで止められたあと、レース中なら無音を流し直す
  @objc private func interrupted(_ n: Notification) {
    guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: raw), type == .ended else { return }
    DispatchQueue.main.async {
      guard self.keepAlive else { return }
      self.setSession(duck: self.ducked)
      self.startEngine()
      self.silentNode.stop()
      self.playSilence()
    }
  }

  @objc private func mediaReset() {
    DispatchQueue.main.async {
      guard self.keepAlive else { return }
      self.setSession(duck: false)
      self.startEngine()
      self.playSilence()
    }
  }
}
