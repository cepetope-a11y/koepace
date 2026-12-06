// コエペース：ウェブ試作と同じ画面をアプリの中で表示し、読み上げだけをアプリの常駐サービスに任せる
// 画面（設定・走行・結果）は web/index.html。読み上げと時計は modules/koepace-runner（画面が消えても動く）
import { useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Linking, PermissionsAndroid, useColorScheme, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import Purchases, { CustomerInfo, PRODUCT_CATEGORY, PURCHASES_ERROR_CODE, PurchasesStoreProduct } from 'react-native-purchases';
import Runner from './modules/koepace-runner';
import { PAGE_HTML } from './web/page';

type ScheduleMsg = {
  type: 'schedule';
  running: boolean;
  voice?: boolean;
  lock?: boolean;
  notify?: boolean;
  chime?: boolean;
  lang?: string;
  start?: number;
  race?: number;
  items?: { ms: number; text: string; title?: string; body?: string; point?: number }[];
};
type SayMsg = { type: 'say'; text: string; chime?: boolean };
type ThemeMsg = { type: 'theme'; dark: boolean };
type UiMsg = { type: 'open'; url: string } | { type: 'battery' } | { type: 'sheet'; open: boolean } | { type: 'lang'; lang: string };
type ProMsg = { type: 'pro' } | { type: 'buy' } | { type: 'restore' } | { type: 'tip'; seen: boolean };

// Pro（買い切り）：RevenueCat で Google Play・App Store を同じ形で扱う
// 公開用のSDKキー（秘密の鍵ではない）。RevenueCat の設定が済んだら入れる。空のあいだは「準備中」
const RC_KEYS: { android: string; ios: string } = { android: 'goog_voFFESHefsCRYgOWhtomCCPnFjj', ios: 'appl_xUetjktJmMdFBtCQwhOaXmYUAQk' };
const PRO_PRODUCT = 'koepacer_pro';
const PRO_ENTITLEMENT = 'koepacer_pro';
const rcKey = Platform.OS === 'ios' ? RC_KEYS.ios : RC_KEYS.android;
let rcReady = false;
function hasPro(info: CustomerInfo) {
  return !!info.entitlements.active[PRO_ENTITLEMENT];
}

async function askNotification() {
  if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
    try {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    } catch {}
  }
}

function Main() {
  const insets = useSafeAreaInsets();
  const [batteryTip, setBatteryTip] = useState(false);
  const [dark, setDark] = useState(useColorScheme() === 'dark');
  const [en, setEn] = useState(false);
  const [error, setError] = useState(Runner ? '' : '裏で動く部分（KoepaceRunner）がアプリに入っていません');
  const asked = useRef(false);
  const sheetOpen = useRef(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const web = useRef<any>(null);

  // ウォッチ・通知の「着いた」を画面（記録）に渡す
  useEffect(() => {
    function pull() {
      if (!Runner) return;
      try {
        const list = Runner.takeArrivals();
        list.forEach(([at, pt]) => web.current?.injectJavaScript(`window.koeArrive&&window.koeArrive(${at},${pt});true;`));
      } catch {}
    }
    const t = setInterval(pull, 1000);
    const s = AppState.addEventListener('change', (st) => { if (st === 'active') pull(); });
    return () => { clearInterval(t); s.remove(); };
  }, []);

  // 戻るボタン：設定（⚙）が開いていれば閉じる
  useEffect(() => {
    const h = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!sheetOpen.current) return false;
      web.current?.injectJavaScript('window.koeBack&&window.koeBack();true;');
      return true;
    });
    return () => h.remove();
  }, []);


  const product = useRef<PurchasesStoreProduct | null>(null);
  function toWeb(o: object) {
    web.current?.injectJavaScript(`window.koePro&&window.koePro(${JSON.stringify(o)});true;`);
  }
  // 購入の状態を画面に渡す。電波がなくても、前に確かめた結果（端末に保存）で動く
  async function proStatus() {
    if (!rcKey) {
      toWeb({ ready: false });
      return;
    }
    try {
      if (!rcReady) {
        Purchases.configure({ apiKey: rcKey });
        rcReady = true;
      }
      const info = await Purchases.getCustomerInfo();
      toWeb({ ready: true, active: hasPro(info), checked: true });
      const list = await Purchases.getProducts([PRO_PRODUCT], PRODUCT_CATEGORY.NON_SUBSCRIPTION);
      product.current = list[0] ?? null;
      toWeb({ ready: !!product.current, price: product.current?.priceString });
    } catch {
      toWeb({ ready: rcReady && !!product.current });
    }
  }
  async function buyPro() {
    try {
      if (!product.current) await proStatus();
      if (!product.current) {
        toWeb({ msg: 'error' });
        return;
      }
      const r = await Purchases.purchaseStoreProduct(product.current);
      toWeb(hasPro(r.customerInfo) ? { active: true, msg: 'bought' } : { msg: 'error' });
    } catch (err) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const code = (err as any)?.code;
      toWeb({ msg: code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR ? 'cancel' : 'error' });
    }
  }
  async function restorePro() {
    try {
      if (!rcReady) await proStatus();
      const info = await Purchases.restorePurchases();
      toWeb(hasPro(info) ? { active: true, msg: 'restored' } : { msg: 'none' });
    } catch {
      toWeb({ msg: 'error' });
    }
  }

  async function onMessage(e: WebViewMessageEvent) {
    let m: ScheduleMsg | SayMsg | ThemeMsg | UiMsg | ProMsg;
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (m.type === 'pro') return void proStatus();
    if (m.type === 'buy') return void buyPro();
    if (m.type === 'restore') return void restorePro();
    // 電池の「制限なし」のおすすめは、最初に開いたときの1回だけ（見たかどうかは画面側に保存）
    if (m.type === 'tip') {
      try {
        if (!m.seen && Runner && !Runner.isIgnoringBatteryOptimizations()) {
          setBatteryTip(true);
          web.current?.injectJavaScript('window.koeTipShown&&window.koeTipShown();true;');
        }
      } catch {}
      return;
    }
    if (!Runner) return;
    try {
      if (m.type === 'sheet') {
        sheetOpen.current = !!m.open;
        return;
      }
      if (m.type === 'open') {
        // ポリシーとメールだけ開く（ほかのアドレスは開かない）
        if (/^(https:\/\/makatomakerapps\.github\.io\/|mailto:makatomakerapps@gmail\.com)/.test(m.url)) Linking.openURL(m.url).catch(() => {});
        return;
      }
      if (m.type === 'lang') {
        setEn(m.lang === 'en');
        Runner.setLang(m.lang === 'en' ? 'en' : 'ja');
        return;
      }
      if (m.type === 'battery') {
        Runner.openBatterySettings();
        return;
      }
      if (m.type === 'theme') {
        setDark(!!m.dark);
        return;
      }
      if (m.type === 'say') {
        Runner.speak(m.text, !!m.chime);
      } else if (m.type === 'schedule') {
        Runner.setShowWhenLocked(!!(m.running && m.lock));
        if (m.running && (m.voice || m.notify) && m.start && m.items) {
          if (!asked.current) {
            asked.current = true;
            await askNotification();
          }
          Runner.start({
            startAt: m.start,
            offsets: m.items.map((i) => i.ms),
            texts: m.items.map((i) => i.text),
            titles: m.items.map((i) => i.title ?? i.text),
            bodies: m.items.map((i) => i.body ?? ''),
            voice: !!m.voice,
            notify: m.notify !== false,
            raceId: m.race ?? m.start,
            points: m.items.map((i) => i.point ?? -1),
            chime: m.chime !== false,
            lang: m.lang === 'en' ? 'en' : 'ja',
          });
        } else {
          Runner.stop();
        }
      }
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom, backgroundColor: dark ? '#0B1220' : '#E6E3DE' }]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      {error !== '' && <Text style={styles.err}>エラー：{error}</Text>}
      {batteryTip && (
        <View style={styles.tip}>
          <Text style={styles.tipText}>
            {en
              ? 'Recommended: so calls keep going with the screen off, set App info → Battery to "Unrestricted". You can do this later from ⚙ Settings.'
              : 'おすすめ：画面を消しても読み上げが止まらないように、アプリ情報の「バッテリー（電池）」を「制限なし」にしておくと安心です。あとから⚙の設定でもできます。'}
          </Text>
          <View style={styles.tipRow}>
            <Pressable
              style={styles.tipBtn}
              accessibilityRole="button"
              onPress={() => {
                try { Runner?.openBatterySettings(); } catch {}
                setBatteryTip(false);
              }}
            >
              <Text style={styles.tipBtnText}>{en ? 'Settings' : '設定する'}</Text>
            </Pressable>
            <Pressable style={styles.tipLater} accessibilityRole="button" onPress={() => setBatteryTip(false)}>
              <Text style={styles.tipLaterText}>{en ? 'Later' : 'あとで'}</Text>
            </Pressable>
          </View>
        </View>
      )}
      <WebView
        ref={web}
        style={styles.web}
        source={{ html: PAGE_HTML, baseUrl: 'https://koepace.local/' }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        onMessage={onMessage}
        injectedJavaScriptBeforeContentLoaded={`window.KOE_OS=${JSON.stringify(Platform.OS)};true;`}
        textZoom={100}
        overScrollMode="never"
        setSupportMultipleWindows={false}
      />
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#111827' },
  web: { flex: 1, backgroundColor: 'transparent' },
  err: { color: '#FCA5A5', padding: 12, fontSize: 14 },
  tip: { backgroundColor: '#1F2937', padding: 12, gap: 8 },
  tipText: { color: '#FFFFFF', fontSize: 14, lineHeight: 20 },
  tipRow: { flexDirection: 'row', gap: 8 },
  tipBtn: { backgroundColor: '#FFFFFF', borderRadius: 10, paddingHorizontal: 16, minHeight: 44, justifyContent: 'center' },
  tipBtnText: { color: '#111827', fontWeight: '700', fontSize: 15 },
  tipLater: { paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' },
  tipLaterText: { color: '#D1D5DB', fontSize: 15 },
});
