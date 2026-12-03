/* 
  ESP32 Attendance client — R503 fingerprint edition (dual-core optimized)
  WITH enrollment polling + master-triggered enrollment mode + fid mapping in SPIFFS
  (LED: fingerprint-only feedback — green/red briefly)
  
  IMPORTANT: Edit WIFI_SSID, WIFI_PASS, SUPABASE_URL, CLASS_ID, SCRIPT_AUTH before use.
*/

/* ========= CONFIG - EDIT THESE ========== */

// Central Apps Script endpoint (single router web app)
const char* SUPABASE_URL = "https://tvlbcknirasvtwkikkpf.supabase.co/functions/v1/log-attendance";

// Each device authenticates with its OWN key, sent as x-device-secret. It is
// stored in this device's NVS, never compiled in: a build carries no secret,
// and a key read out of one device can't speak for any other class. Set it
// once over USB serial (115200 baud, line ending Newline) with the line the
// dashboard's Devices page shows:
//   SETKEY <64 hex characters>
// KEYINFO prints its fingerprint, CLEARKEY removes it. Until a key is set the
// device scans and queues as usual but sends nothing (screen: NO KEY).
// See handleSerialCommands() and backend/supabase/functions/_shared/auth.ts.

// Supabase enrollment edge functions
const char* ENROLL_GET_URL = "https://tvlbcknirasvtwkikkpf.supabase.co/functions/v1/get-enrollment-job";
const char* ENROLL_UPD_URL = "https://tvlbcknirasvtwkikkpf.supabase.co/functions/v1/update-enrollment-job";

// Device identity / class
#define SYSTEM_TYPE        "OLAG"   
#define DEVICE_CONFIG_FILE "/device_config.json"
String CLASS_ID   = "";
String CLASS_NAME = "";

/* ========= OTA CONFIG ========= */
#define FIRMWARE_VERSION     "1.15.0"        // increment this on each flash (1.2.0: SPIFFS-only scan queue, no GET fallback, permanent rejections dropped. 1.3.0: ArduinoJson v7. 1.4.0: master finger needs a confirming 2nd scan; portal idle timeout. 1.5.0: failed enrollment reports retried from flash. 1.6.0: deleting one finger deletes THAT finger's slot. 1.7.0: won't enroll over an occupied sensor slot unless approved. 1.8.0: server-reachability + heap watchdog. 1.9.0: OTA never downgrades; boot check jittered. 1.10.0: OLED -- boot splash + idle clock screen. 1.11.0: OLED scan cards with the server's verdict. 1.12.0: OLED enrollment, master-confirm and setup-portal screens. 1.13.0: OLED status screens -- offline banner, OTA progress, NO SENSOR / AUTH FAIL / NO CLASS. 1.13.1: portal can't hang on a lock held by a suspended task. 1.13.2: OTA from the private Supabase `firmware` bucket via firmware-latest (GitHub releases of the private repo were unreachable); certs.h trusts Google's roots, not just the WE1 intermediate. 1.13.3: OTA test build, no code change. 1.13.4: setup portal has a Show/Hide button on the WiFi password; the OTA check runs once the device is online, so one that boots offline checks when it connects, and an unanswered check is retried; the random wait is 0-30 s before a download instead of 0-120 s before every check. 1.14.0: no secret compiled in -- each device has its own key in NVS, set over USB serial with SETKEY (KEYINFO, CLEARKEY); NO KEY screen; scan verdicts for wrong_device / clock_ahead / too_old. 1.15.0: the setup portal's Wi-Fi password is per device, derived from its key (shown on the Devices page); setup1234 only before a key is set)
#define FIRMWARE_LATEST_URL  "https://tvlbcknirasvtwkikkpf.supabase.co/functions/v1/firmware-latest"
#define OTA_SETTLE_MS          10000UL              // online this long before the check: lets the reconnect flush and enrollment poll take their TLS sessions first
#define OTA_RETRY_MS           (5UL * 60UL * 1000UL) // a check that got no answer is retried this often while online (and at once on coming back online)
#define OTA_DOWNLOAD_JITTER_MS 30000UL              // a new build: wait a random 0-30 s before downloading it, so devices that came online together don't all pull it at once
/* ============================== */

/* Fingerprint UART pins (change to your wiring) */
#define R503_RX_PIN 16  // to sensor TX
#define R503_TX_PIN 17  // to sensor RX
#define R503_BAUD   57600

/* LED fallbacks (same as your original) */
#define FINGERPRINT_LED_OFF       0x00
#define FINGERPRINT_LED_ON        0x01
#define FINGERPRINT_LED_FLASHING  0x02
#define FINGERPRINT_LED_BREATHING 0x03

#define FINGERPRINT_LED_RED       0x01
#define FINGERPRINT_LED_BLUE      0x02
#define FINGERPRINT_LED_PURPLE    0x03
#define FINGERPRINT_LED_GREEN     0x04
#define FINGERPRINT_LED_WHITE     0x06
#define FINGERPRINT_LED_YELLOW    0x05

/* Constants */
#define MAX_FID 127
#define SCAN_COOLDOWN_MS 60000UL  // minimum ms between accepted scans per finger
#define ENROLL_POLL_MS 10000UL  // normal poll interval
#define ENROLL_POLL_FAST_MS 2000UL  // fast poll interval after a job is found
#define QUEUE_FILE "/queue.txt"
#define QUEUE_INFLIGHT_FILE "/queue_inflight.txt"  // flushQueue's snapshot while it sends (rotate-then-process)
#define FID_MAP_FILE "/fid_map.csv" // csv lines: fid,uniqueId,role,name
#define WIFI_CREDS_FILE "/wifi_creds.json"
#define AP_SSID         "Attendance-Setup"
#define AP_PASS         "setup1234"   // only until the device has a key; then setupPortalPassword()
#define DNS_PORT        53
#define PORTAL_IDLE_TIMEOUT_MS  (5UL * 60UL * 1000UL)  // master-opened portal closes after 5 min with no client
#define MASTER_CONFIRM_MS       8000UL                 // second master scan must land within this window
#define QUEUE_MAX_AGE_MS    (7UL * 24 * 3600 * 1000)  // discard queued scans older than 7 days
#define QUEUE_MAX_SPIFFS_ENTRIES       1000                    // SPIFFS queue: hard cap on entry count
#define QUEUE_MAX_SPIFFS_BYTES         (256UL * 1024UL)       // SPIFFS queue: hard cap on total bytes (256 KB)
#define QUEUE_SPIFFS_TRIM_INTERVAL_MS  (5UL * 60UL * 1000UL)  // run SPIFFS trim at most this often while offline (5 minutes)

// Scan log file
#define SCAN_LOG_FILE "/scan_log.txt"
#define SCAN_LOG_MAX_BYTES (200UL * 1024UL)  // trim when file exceeds 200 KB

// Enrollment status reports that failed to send, retried by NetworkTask
#define ENROLL_REPORT_QUEUE_FILE "/enroll_reports.txt"
#define ENROLL_REPORT_MAX_BYTES  (16UL * 1024UL)

/* OLED status display (optional -- the firmware runs headless if it's absent
   or fails to init). 128x64 I2C at 0x3C on the same bus as the DS3231 (0x68).
   Pick the panel: the two controllers are NOT interchangeable -- driving a
   1.3" SH1106 with the SSD1306 library fills the screen with noise (the
   SH1106 ignores horizontal-addressing mode, so only the top page updates). */
#define OLED_PANEL_SH1106   1        // 1 = 1.3" SH1106 (lib "Adafruit SH110X"); 0 = 0.96" SSD1306 (lib "Adafruit SSD1306")
#define OLED_ADDR           0x3C
#define SCREEN_WIDTH        128
#define SCREEN_HEIGHT       64
#define DISPLAY_SLEEP_MS    (120UL * 1000UL)  // panel off after 2 min idle; any finger wakes it
#define OLED_TZ_OFFSET_MIN  0        // local time = UTC + this (Ghana: UTC+0, no DST). The RTC keeps UTC.
// How much of a student's name a scan card shows: "full" | "first" |
// "initial_last" | "sid" | "none". Enrollment cards always show the full name
// (an admin is present).
#define OLED_NAME_DISPLAY   "first"

/* ============ END CONFIG ================ */

/* Libraries */
#include <WiFi.h>
#include "esp_wifi.h"
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <SPIFFS.h>
#include <time.h>
#include <vector>
#include <string>
#include <Adafruit_Fingerprint.h>
#include <Wire.h>
#include <RTClib.h>
#include <WebServer.h>
#include <DNSServer.h>
#include "esp_task_wdt.h"
#include <Update.h>
#include <ArduinoJson.h>  // v7.x (the elastic JsonDocument API; v6 won't compile)
#include <Preferences.h>  // NVS: the device key
#include "mbedtls/sha256.h"  // key fingerprint
#include "mbedtls/md.h"      // HMAC for the setup portal's password
#include "certs.h"

/* FreeRTOS primitives */
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"

/*RTC*/
RTC_DS3231 rtc;

/* OLED driver -- see OLED_PANEL_SH1106 */
#include <Adafruit_GFX.h>
#if OLED_PANEL_SH1106
  #include <Adafruit_SH110X.h>
  Adafruit_SH1106G display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
  #define OLED_WHITE      SH110X_WHITE
  #define OLED_BEGIN()    display.begin(OLED_ADDR, true)
  #define OLED_POWER(on)  display.oled_command((on) ? SH110X_DISPLAYON : SH110X_DISPLAYOFF)
#else
  #include <Adafruit_SSD1306.h>
  Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
  #define OLED_WHITE      SSD1306_WHITE
  // periphBegin=false: Wire is already started (pins 21/22) at the top of setup()
  #define OLED_BEGIN()    display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR, false, false)
  #define OLED_POWER(on)  display.ssd1306_command((on) ? SSD1306_DISPLAYON : SSD1306_DISPLAYOFF)
#endif

/* Hardware serial for fingerprint */
HardwareSerial r503Serial(2);
Adafruit_Fingerprint finger = Adafruit_Fingerprint(&r503Serial);

/* Globals */
// The SPIFFS queue file is the only queue (there is no in-memory copy any more);
// spiffsMutex guards it. memQueueSem is just a wake-up signal: FingerprintTask
// gives it after queueing a scan so NetworkTask sends it right away.
SemaphoreHandle_t memQueueSem = NULL;
SemaphoreHandle_t spiffsMutex = NULL;
SemaphoreHandle_t enrollMutex = NULL;
SemaphoreHandle_t enrollSem = NULL;

String wifiSSID = "";
String wifiPASS = "";

TaskHandle_t hFingerprint = NULL;
TaskHandle_t hNetwork     = NULL;
TaskHandle_t hEnrollment  = NULL;

std::vector<String> fidMap;  // index 0 unused; fidMap[fid] == uniqueId (or empty)
std::vector<String> fidMapRole; // role per fid
std::vector<String> fidMapName; // name per fid

// Enrollment job struct
struct EnrollJob {
  String id;           // UUID of the enrollment_jobs row
  String studentId;    // UUID of the student (for fin1/fin2 update)
  String uniqueId;     // student's sid text (stored in fid_map, sent with attendance)
  String name;         // student's fullname
  String fingerSlot;   // 'fin1' or 'fin2'
  String command;      // 'register', 'delete', 'clearall'
  int    requestedFid; // fid from the job (sensor slot to use)
  int    deleteFid;    // student-finger delete: the finger's recorded slot (0 = unknown)
  bool   allowOverwrite; // operator approved replacing a template already in the slot
  bool   redelivered;    // server handed this job out before (its report never arrived)
};
volatile bool enrollmentJobPending = false;
EnrollJob currentEnrollJob;

volatile bool otaInProgress = false;
volatile bool enrollmentBusy = false;  // FingerprintTask is running an enrollment job right now

static unsigned long lastScanMillis[MAX_FID + 1];
static bool fidEverScanned[MAX_FID + 1];

/* Master-finger confirmation (FingerprintTask only, no locking needed): the
   first master press arms it; the SAME finger again within MASTER_CONFIRM_MS
   opens the setup portal; any other finger cancels and is processed normally. */
bool          masterConfirmArmed      = false;
int           masterConfirmFid        = -1;
unsigned long masterConfirmDeadlineMs = 0;

/* ---- Display state mailbox ----
   Any task may post or clear a tier's content through postDisplayState() /
   clearDisplayState(); none of them touches `display` directly.
   FingerprintTask (Core 1) is the ONLY task that draws, via
   renderDisplayIfDirty(), so the ~1 KB I2C frame never interleaves with
   itself. Guarded by displayMutex; tier 0 is the highest priority, and the
   highest active tier is what's shown. Idle is always active as the floor. */
enum DisplayTier {
  TIER_TAKEOVER    = 0,  // setup portal, OTA, fatal init -- exclusive, never sleeps
  TIER_INTERACTION = 1,  // scan outcomes, enrollment steps, master confirm -- timeboxed
  TIER_BLOCKED     = 2,  // a setup problem that stops normal work -- never sleeps
  TIER_DEGRADED    = 3,  // offline banner drawn over the idle screen
  TIER_IDLE        = 4,  // clock, class name, link state -- always active
  TIER_COUNT       = 5
};
SemaphoreHandle_t displayMutex = NULL;
bool          displayAvailable           = false;  // false if the panel didn't answer at boot
volatile bool tierActive[TIER_COUNT]     = { false, false, false, false, true };
unsigned long tierExpiresAtMs[TIER_COUNT] = { 0, 0, 0, 0, 0 };  // 0 = no expiry
String        tierHeadline[TIER_COUNT];   // size-2 text: short, firmware-authored status
String        tierLine2[TIER_COUNT];      // size-1 text: names, SSIDs -- less predictable
String        tierLine3[TIER_COUNT];
volatile bool displayDirty          = true;   // forces the first render
volatile bool displayAsleep         = false;
volatile bool displayWakeRequested  = false;  // any task may request; only Core 1 sends the I2C command
unsigned long displayLastActivityMs = 0;
unsigned long lastIdleRenderMs      = 0;

/* How long the scan card's steps stay up. A typical scan reads CHECKING for
   1-3 s (the device's own TLS handshake is 1-3 s, the server ~0.5-1 s), then
   PRESENT: ~4-6 s in all. A send that fails switches to SAVED at once
   (postScanDeferred); only a send that hangs reaches the cap, for a worst
   case of SCAN_VERDICT_WAIT_MS + SCAN_SAVED_CARD_MS. None of it holds up the
   next student -- a new scan replaces the card at once. (4 s was too tight:
   with an enrollment poll handshaking at the same moment, real answers
   landed just after it.) */
#define SCAN_VERDICT_WAIT_MS     6000UL  // CHECKING stays up until the verdict, at most this long
#define SCAN_PRESENT_CARD_MS     3000UL  // PRESENT, counted from when it appears
#define SCAN_REJECTED_CARD_MS    4000UL  // NOT LOGGED + reason: a little longer, there's a reason to read
#define SCAN_SAVED_CARD_MS       2000UL  // no verdict in time: SAVED / Sends later

/* Scan verdicts: a scan card shows "CHECKING" at once, then is patched in
   place with the server's answer (PRESENT / NOT LOGGED) when flushQueue
   (NetworkTask, Core 0) gets it. Single slot keyed by scan_id, under
   displayMutex: flushing a backlog after an outage overwrites it over and
   over, and FingerprintTask only picks up the one matching the scan it's
   watching -- so old verdicts never flash up. That's the whole batch-flush
   suppression mechanism. */
volatile bool verdictPending  = false;
String        verdictScanId   = "";
String        verdictHeadline = "";
String        verdictReason   = "";

/* Unsent-scan count + scans lost for good, for the offline banner. Kept in RAM
   and adjusted by whoever adds/removes queue lines (both cores, so under
   displayMutex) -- never recounted from SPIFFS on repaint. Seeded from disk
   once at boot. "Lost" counts only real data loss: aged out, rejected for
   good, or evicted by the size caps -- never a successful send. */
long queueDepth         = 0;
long droppedRecordCount = 0;

/* Tier 2 (blocked): a setup problem that stops part of normal work. One at a
   time, by priority; NetworkTask re-evaluates it every loop. */
enum BlockedReason { BLOCKED_NONE, BLOCKED_NO_SENSOR, BLOCKED_NO_KEY, BLOCKED_AUTH, BLOCKED_NO_CLASS };
BlockedReason currentBlockedReason = BLOCKED_NONE;  // NetworkTask only
bool          sensorMissing        = false;          // set once in setupFingerprint()

/* This device's key (x-device-secret): 64 lowercase hex characters from the
   dashboard, kept in NVS namespace "auth", key "key". Empty = not set yet.
   postJSONToUrl reads it on both cores; only loop() writes it (SETKEY /
   CLEARKEY), so readers take a copy under keyMux. */
#define DEVICE_KEY_LEN 64
#define KEY_NVS_NAMESPACE "auth"
#define KEY_NVS_NAME      "key"
portMUX_TYPE keyMux = portMUX_INITIALIZER_UNLOCKED;
char deviceKey[DEVICE_KEY_LEN + 1] = "";

void copyDeviceKey(char out[DEVICE_KEY_LEN + 1]) {
  taskENTER_CRITICAL(&keyMux);
  memcpy(out, deviceKey, DEVICE_KEY_LEN + 1);
  taskEXIT_CRITICAL(&keyMux);
}

bool hasDeviceKey() {
  taskENTER_CRITICAL(&keyMux);
  const bool has = deviceKey[0] != '\0';
  taskEXIT_CRITICAL(&keyMux);
  return has;
}

void setDeviceKey(const char *key) {  // "" clears it
  taskENTER_CRITICAL(&keyMux);
  strncpy(deviceKey, key, DEVICE_KEY_LEN);
  deviceKey[DEVICE_KEY_LEN] = '\0';
  taskEXIT_CRITICAL(&keyMux);
}

/* First 8 hex characters of SHA-256(key): the fingerprint the dashboard shows
   for this key. Not secret -- the hash can't be turned back into the key. */
String keyFingerprint(const char *key) {
  uint8_t digest[32];
  mbedtls_sha256((const unsigned char *)key, strlen(key), digest, 0);
  char hex[9];
  for (int i = 0; i < 4; i++) snprintf(hex + 2 * i, 3, "%02x", digest[i]);
  return String(hex);
}

/* The setup portal's Wi-Fi password. With a key: 10 characters derived from
   it, so each device has its own and only people who can open the dashboard's
   Devices page know it (the page computes the same thing from
   devices.secret_hash -- frontend/lib/devices-server.ts). Without a key:
   the shared AP_PASS, which first-time setup needs (Wi-Fi comes before the
   key). Derivation: HMAC-SHA256(key = SHA-256(device key) as lowercase hex
   text, message = "olag-setup-portal-v1"), first 10 bytes, each mapped onto
   an alphabet without look-alike characters. Changing it means changing
   devices-server.ts the same way. */
#define PORTAL_PASS_LEN 10
String setupPortalPassword() {
  char key[DEVICE_KEY_LEN + 1];
  copyDeviceKey(key);
  if (key[0] == '\0') return String(AP_PASS);

  uint8_t hash[32];
  mbedtls_sha256((const unsigned char *)key, strlen(key), hash, 0);
  char hashHex[65];
  for (int i = 0; i < 32; i++) snprintf(hashHex + 2 * i, 3, "%02x", hash[i]);

  static const char *MSG = "olag-setup-portal-v1";
  uint8_t mac[32];
  mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256),
                  (const unsigned char *)hashHex, 64,
                  (const unsigned char *)MSG, strlen(MSG), mac);

  static const char *ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";  // 31, no i/l/o/0/1
  String pass;
  for (int i = 0; i < PORTAL_PASS_LEN; i++) pass += ALPHABET[mac[i] % 31];
  return pass;
}

/* Exactly DEVICE_KEY_LEN lowercase hex characters? */
bool isDeviceKey(const String &s) {
  if (s.length() != DEVICE_KEY_LEN) return false;
  for (size_t i = 0; i < s.length(); i++) {
    const char c = s[i];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
  }
  return true;
}

/* Boot: load the key from NVS (read-only open; a missing namespace just means
   no key has been set). A malformed value is ignored, not sent. */
void loadDeviceKey() {
  Preferences prefs;
  if (!prefs.begin(KEY_NVS_NAMESPACE, true)) {
    Serial.println("Device key: not set (SETKEY over USB serial)");
    return;
  }
  String k = prefs.getString(KEY_NVS_NAME, "");
  prefs.end();
  if (isDeviceKey(k)) {
    setDeviceKey(k.c_str());
    Serial.println("Device key: set, fingerprint " + keyFingerprint(k.c_str()));
  } else {
    Serial.println("Device key: not set (SETKEY over USB serial)");
  }
}

/* The scan FingerprintTask is waiting on a verdict for (Core 1 only). */
String        pendingScanId         = "";
String        pendingScanName       = "";
unsigned long pendingScanStartMs    = 0;
unsigned long pendingScanDeadlineMs = 0;  // give up after 4 s

/* Forward declarations */
void showReadyState();
void setSensorLED(uint8_t mode, uint8_t speed, uint8_t color);
int fingerSearch();
String makeScanId(const String &id);
void queueAndSignal(const String &payloadJson);
bool initFS();
bool loadFidMapFromFS();
bool saveFidMapToFS();
int findFidByUnique(const String &uniqueId);
void clearAllFidMap();
void applyFidMapToSerialPrint();
int enrollID_toFid(const EnrollJob &job, int requestedFid);
void enrollCard(unsigned long timeboxMs, const String &headline, const String &l2, const String &l3);
void enrollment_doRegister(const EnrollJob &job, const String &role = "student");
void enrollment_doDeleteByFid(const EnrollJob &job, int fid);
void enrollment_doDeleteByUnique(const EnrollJob &job);
void enrollment_doDeleteStudentFinger(const EnrollJob &job);
void reportEnrollUpdate(const String &jobId, const String &status, int fingerId, const String &note, const String &fingerSlot, const String &studentId);
bool initRTC();
void syncRTCFromNTP();
String getRTCTimestamp();
bool parsePayloadAgeSec(const String &payload, long nowEpoch, long &outAgeSec);
void trimSPIFFSQueue_locked();
bool appendToSPIFFSQueue_locked(const String &line);
void flushQueue();
static void recoverInflightQueue();
static void appendEnrollReport_locked(const String &line);
void flushEnrollReports();

/* Networking helpers */
#define POST_MAX_RETRIES 3
#define POST_BASE_DELAY_MS 500
#define POST_TIMEOUT_MS 30000

bool postJSONToUrl(const String &jsonPayload, const char* targetUrl, int &outHttpCode, String &outBody);
void markPostResult(bool answered, int httpCode);

/* Display */
void postDisplayState(DisplayTier tier, unsigned long timeboxMs,
                      const String &headline, const String &line2, const String &line3);
void clearDisplayState(DisplayTier tier);
void noteDisplayActivity();
void renderDisplayIfDirty();
String sanitizeForDisplay(const String &s);
void postScanVerdict(const String &entryPayload, bool ok, int httpCode, const String &body);
void postVerdictSlot(const String &scanId, const String &headline, const String &reason);
void postScanDeferred(const String &entryPayload);
void checkScanVerdict();
String resolveScanCardName(const String &name, const String &sid);
void queueDepthAdjust(long delta);
void droppedCountAdjust(long delta);
void getQueueStats(long &depth, long &dropped);

/* Watchdog thresholds (see markPostResult / NetworkTask) */
#define NET_UNREACHABLE_FAILS   5                       // consecutive failed POSTs (link still up) => "no server"
#define NET_REASSOC_INTERVAL_MS 60000UL                 // while unreachable, force a WiFi re-associate this often
#define NET_REBOOT_AFTER_MS     (5UL * 60UL * 1000UL)   // unreachable this long on a live link => ESP.restart()
#define NET_MIN_LARGEST_BLOCK   30000UL                 // largest free heap block below this can't fit a TLS session => reboot

/* ---------------- Implementation ---------------- */

void setSensorLED(uint8_t mode, uint8_t speed, uint8_t color) {
  finger.LEDcontrol(mode, speed, color);
}

void setSensorLED(int mode) {
  if (mode == 1) {
    setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_GREEN);
    return;
  }
  if (mode == 2) {
    setSensorLED(FINGERPRINT_LED_BREATHING, 25, FINGERPRINT_LED_GREEN);
    return;
  }
  if (mode == 3) {
    setSensorLED(FINGERPRINT_LED_BREATHING, 25, FINGERPRINT_LED_RED);
    return;
  }
  setSensorLED(FINGERPRINT_LED_OFF, 0, 0);
}

void showReadyState() {
  if (WiFi.status() == WL_CONNECTED) {
    setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_BLUE);
  } else {
    setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_PURPLE);
  }
}

/* ================== WiFi Credentials (SPIFFS) ================== */
bool loadWiFiCreds() {
  if (!SPIFFS.exists(WIFI_CREDS_FILE)) return false;
  File f = SPIFFS.open(WIFI_CREDS_FILE, FILE_READ);
  if (!f) return false;
  String ssid = "", pass = "";
  while (f.available()) {
    String ln = f.readStringUntil('\n');
    ln.trim();
    if (ln.startsWith("ssid=")) ssid = ln.substring(5);
    else if (ln.startsWith("pass=")) pass = ln.substring(5);
  }
  f.close();
  if (ssid.length() == 0) return false;
  wifiSSID = ssid;
  wifiPASS = pass;
  return true;
}

void saveWiFiCreds(const String &ssid, const String &pass) {
  File f = SPIFFS.open(WIFI_CREDS_FILE, FILE_WRITE);
  if (!f) { Serial.println("Failed to write WiFi creds"); return; }
  f.println("ssid=" + ssid);
  f.println("pass=" + pass);
  f.close();
  Serial.println("WiFi credentials saved.");
}

/* ================== Device Identity (SPIFFS) ================== */
bool loadDeviceConfig() {
  if (!SPIFFS.exists(DEVICE_CONFIG_FILE)) return false;
  File f = SPIFFS.open(DEVICE_CONFIG_FILE, FILE_READ);
  if (!f) return false;
  while (f.available()) {
    String ln = f.readStringUntil('\n');
    ln.trim();
    if (ln.startsWith("classId="))   CLASS_ID   = ln.substring(8);
    if (ln.startsWith("className=")) CLASS_NAME = ln.substring(10);
  }
  f.close();
  return (CLASS_ID.length() > 0);
}

void saveDeviceConfig(const String &id, const String &name) {
  File f = SPIFFS.open(DEVICE_CONFIG_FILE, FILE_WRITE);
  if (!f) { Serial.println("Failed to write device config"); return; }
  f.println("classId=" + id);
  f.println("className=" + name);
  f.close();
  Serial.println("Device config saved: " + id + " / " + name);
}

/* ================== Captive Portal ================== */
WebServer portalServer(80);
DNSServer dnsServer;

const char PORTAL_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Attendance Device Setup</title>
<style>
  body{font-family:sans-serif;max-width:420px;margin:50px auto;padding:20px;background:#f5f5f5;}
  .card{background:white;border-radius:10px;padding:24px;box-shadow:0 2px 8px rgba(0,0,0,0.1);}
  h2{color:#1565C0;margin-top:0;}
  input{width:100%;padding:10px;margin:8px 0 16px 0;border:1px solid #ccc;
        border-radius:6px;font-size:15px;box-sizing:border-box;}
  button{width:100%;padding:13px;background:#1565C0;color:white;
         border:none;border-radius:6px;font-size:16px;cursor:pointer;}
  button:hover{background:#0D47A1;}
  #msg{margin-top:14px;font-size:14px;color:#333;}
  .lbl{font-size:13px;font-weight:bold;color:#555;}
  .pw{position:relative;margin:8px 0 16px 0;}
  .pw input{margin:0;padding-right:72px;}
  .pw button{position:absolute;top:4px;bottom:4px;right:4px;width:auto;padding:0 12px;
             background:#E3F2FD;color:#1565C0;font-size:13px;font-weight:bold;border-radius:4px;}
  .pw button:hover{background:#BBDEFB;}
</style></head>
<body><div class="card">
<h2>&#128246; WiFi Setup</h2>
<p style="color:#555;font-size:14px;">Enter the school WiFi details for this attendance device.</p>
<div class="lbl">WiFi Name (SSID)</div>
<input type="text" id="ssid" placeholder="e.g. GHS-Staff" autocomplete="off"/>
<div class="lbl">Password</div>
<div class="pw">
<input type="password" id="pass" placeholder="WiFi password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"/>
<button type="button" id="passtog" aria-label="Show password" aria-pressed="false"
  onmousedown="event.preventDefault()" onclick="togglePass()">Show</button>
</div>
<div class="lbl">Class ID <span id="cidnote" style="color:#888;font-weight:normal;">(optional if already set)</span></div>
<input type="text" id="cid" placeholder="e.g. 2-SCI-2"/>
<div class="lbl">Class Name <span style="color:#888;font-weight:normal;">(optional if already set)</span></div>
<input type="text" id="cname" placeholder="e.g. 2 Science 2"/>
<script>
fetch('/identity').then(r=>r.json()).then(function(d){
  if(d.id){
    document.getElementById('cid').value=d.id;
    document.getElementById('cname').value=d.name;
    document.getElementById('cidnote').innerText='(currently: '+d.id+')';
  }
});
</script>
<button onclick="save()">Save &amp; Connect</button>
<br/><br/>
<a href="/log" target="_blank"><button type="button" style="background:#2E7D32;">&#128203; View Scan Log</button></a>
<div id="msg"></div>
</div>
<script>
function togglePass(){
  var i=document.getElementById('pass'),b=document.getElementById('passtog');
  var show=(i.type==='password');
  i.type=show?'text':'password';
  b.innerText=show?'Hide':'Show';
  b.setAttribute('aria-label',show?'Hide password':'Show password');
  b.setAttribute('aria-pressed',show?'true':'false');
  // Keep typing where you left off: focus back in the field, caret at the end.
  i.focus();
  var n=i.value.length;
  try{i.setSelectionRange(n,n);}catch(e){}
}
function save(){
  var s=document.getElementById('ssid').value.trim();
  var p=document.getElementById('pass').value;
  if(!s){document.getElementById('msg').innerText='Please enter a WiFi name.';return;}
  document.getElementById('msg').innerText='Saving...';
  var b=document.getElementById('cid').value.trim();
  var bn=document.getElementById('cname').value.trim();
  fetch('/save?ssid='+encodeURIComponent(s)+'&pass='+encodeURIComponent(p)+'&cid='+encodeURIComponent(b)+'&cname='+encodeURIComponent(bn))
    .then(function(r){return r.text();})
    .then(function(t){document.getElementById('msg').innerText=t;});
}
</script></body></html>
)rawliteral";

void startCaptivePortal() {
  esp_task_wdt_delete(NULL); // remove this task from watchdog

  // Suspend other tasks so they don't interfere with AP mode -- but never
  // while one of them holds a lock the portal needs: a task suspended inside
  // a spiffsMutex section (mid flush) would hang the portal's /log page, and
  // one inside displayMutex would hang the portal screen's draw, forever.
  // Holding both locks (spiffs before display, the order used everywhere)
  // guarantees neither task is inside either section when it's suspended.
  xSemaphoreTake(spiffsMutex, portMAX_DELAY);
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  if (hNetwork    != NULL) vTaskSuspend(hNetwork);
  if (hEnrollment != NULL) vTaskSuspend(hEnrollment);
  xSemaphoreGive(displayMutex);
  xSemaphoreGive(spiffsMutex);

  Serial.println("Starting captive portal (AP mode)...");
  WiFi.disconnect(true);
  delay(200);
  WiFi.mode(WIFI_AP);
  // Per-device password once the device has a key (shown on the dashboard's
  // Devices page); the shared AP_PASS only before that. Never printed.
  const String apPass = setupPortalPassword();
  WiFi.softAP(AP_SSID, apPass.c_str());
  Serial.print("Portal AP IP: "); Serial.println(WiFi.softAPIP());
  Serial.println(hasDeviceKey() ? "Portal password: this device's own (Devices page -> key button)"
                                : "Portal password: the default (device has no key yet)");

  // Takeover screen: network name and address only -- never the AP password
  // (anyone walking past can read the screen). Drawn directly: this always
  // runs on Core 1 (FingerprintTask, or setup() before the tasks exist), the
  // display's owner, and nothing about the screen changes afterwards.
  postDisplayState(TIER_TAKEOVER, 0, "SETUP", AP_SSID, "Open " + WiFi.softAPIP().toString());
  renderDisplayIfDirty();

  dnsServer.start(DNS_PORT, "*", WiFi.softAPIP());

  portalServer.on("/", []() {
    portalServer.send(200, "text/html", PORTAL_HTML);
  });
  portalServer.on("/save", []() {
    String ssid = portalServer.arg("ssid");
    String pass = portalServer.arg("pass");
    if (ssid.length() == 0) {
      portalServer.send(400, "text/plain", "SSID cannot be empty.");
      return;
    }
    saveWiFiCreds(ssid, pass);
    String cid   = portalServer.arg("cid");
    String cname = portalServer.arg("cname");
    if (cid.length()) saveDeviceConfig(cid, cname);
    portalServer.send(200, "text/plain", "Saved! Device will restart now...");
    delay(1500);
    ESP.restart();
  });
  portalServer.on("/identity", []() {
    JsonDocument doc;
    doc["id"]   = CLASS_ID;
    doc["name"] = CLASS_NAME;
    String json;
    serializeJson(doc, json);
    portalServer.send(200, "application/json", json);
  });
  portalServer.on("/log", []() {
    xSemaphoreTake(spiffsMutex, portMAX_DELAY);
    if (!SPIFFS.exists(SCAN_LOG_FILE)) {
      xSemaphoreGive(spiffsMutex);
      portalServer.send(200, "text/plain", "No scan log yet.");
      return;
    }
    File f = SPIFFS.open(SCAN_LOG_FILE, FILE_READ);
    if (!f) {
      xSemaphoreGive(spiffsMutex);
      portalServer.send(500, "text/plain", "Could not open log.");
      return;
    }
    // Stream line by line to avoid loading full file into RAM
    portalServer.setContentLength(CONTENT_LENGTH_UNKNOWN);
    portalServer.send(200, "text/plain", "");
    while (f.available()) {
      String line = f.readStringUntil('\n');
      portalServer.sendContent(line + "\n");
    }
    f.close();
    xSemaphoreGive(spiffsMutex);
  });
  portalServer.onNotFound([]() {
    portalServer.sendHeader("Location", "http://192.168.4.1/", true);
    portalServer.send(302, "text/plain", "");
  });
  portalServer.begin();
  Serial.println("Portal running. Connect to: " AP_SSID);

  // Idle timeout: a device that already has WiFi credentials (i.e. the portal
  // was opened with the master finger, not first-boot setup) restarts back
  // into normal operation after PORTAL_IDLE_TIMEOUT_MS with no phone/laptop
  // connected to the AP. Otherwise one stray master touch would keep the
  // classroom device offline until someone saved WiFi or pulled the plug.
  // A connected client counts as activity, so nobody is cut off mid-setup.
  const bool canTimeOut = wifiSSID.length() > 0;
  unsigned long lastActivityMs = millis();
  unsigned long lastBlinkMs = 0;
  bool ledOn = false;

  while (true) {
    dnsServer.processNextRequest();
    portalServer.handleClient();

    unsigned long now = millis();
    if (WiFi.softAPgetStationNum() > 0) lastActivityMs = now;
    if (canTimeOut && now - lastActivityMs > PORTAL_IDLE_TIMEOUT_MS) {
      Serial.println("Portal idle timeout -- restarting into normal operation.");
      finger.LEDcontrol(FINGERPRINT_LED_OFF, 0, 0);
      delay(200);
      ESP.restart();
    }

    // Purple blink, 1 Hz -- timed off millis() so the web server is serviced
    // every few ms instead of once a second.
    if (now - lastBlinkMs >= 500) {
      lastBlinkMs = now;
      ledOn = !ledOn;
      if (ledOn) finger.LEDcontrol(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_PURPLE);
      else       finger.LEDcontrol(FINGERPRINT_LED_OFF, 0, 0);
    }
    delay(5);
  }
}
/* ================== End Captive Portal ================== */

/* Fingerprint initialization */
void setupFingerprint() {
  Serial.println("Initializing fingerprint sensor...");
  r503Serial.begin(R503_BAUD, SERIAL_8N1, R503_RX_PIN, R503_TX_PIN);
  finger.begin(R503_BAUD);
  delay(100);
  if (finger.verifyPassword()) {
    Serial.println("Found fingerprint sensor");
    sensorMissing = false;
  } else {
    Serial.println("Fingerprint sensor not found :(");
    sensorMissing = true;  // shown as NO SENSOR by updateStatusScreens()
  }
  finger.getParameters();
  Serial.print("Template count: "); Serial.println(finger.templateCount);
  Serial.print("Sensor capacity: "); Serial.println(finger.capacity);
}

/* Helper: generate a unique scanId using millis + id */
String makeScanId(const String &id) {
  DateTime now = rtc.now();
  char buf[32];
  sprintf(buf, "scan-%04d%02d%02d%02d%02d%02d-",
          now.year(), now.month(), now.day(),
          now.hour(), now.minute(), now.second());
  return String(buf) + id;
}

/*RTC Initialization and Sync*/
bool initRTC() {
  if (!rtc.begin()) {
    Serial.println("RTC not found");
    return false;
  }

  if (rtc.lostPower()) {
    Serial.println("RTC lost power, will sync when WiFi available");
  }

  Serial.println("RTC initialized");
  return true;
}

void syncRTCFromNTP() {
  struct tm timeinfo;
  if (!getLocalTime(&timeinfo, 10000)) {
    Serial.println("Failed to get NTP time");
    return;
  }

  rtc.adjust(DateTime(
    timeinfo.tm_year + 1900,
    timeinfo.tm_mon + 1,
    timeinfo.tm_mday,
    timeinfo.tm_hour,
    timeinfo.tm_min,
    timeinfo.tm_sec
  ));

  Serial.println("RTC synced from NTP");
}

String getRTCTimestamp() {
  DateTime now = rtc.now();
  char buf[25];
  sprintf(buf, "%04d-%02d-%02d %02d:%02d:%02d",
          now.year(), now.month(), now.day(),
          now.hour(), now.minute(), now.second());
  return String(buf);
}

void appendScanLog(const String &entry) {
  xSemaphoreTake(spiffsMutex, portMAX_DELAY);

  // Trim if too large: delete and recreate (simple strategy)
  if (SPIFFS.exists(SCAN_LOG_FILE)) {
    File check = SPIFFS.open(SCAN_LOG_FILE, FILE_READ);
    if (check && check.size() > SCAN_LOG_MAX_BYTES) {
      check.close();
      SPIFFS.remove(SCAN_LOG_FILE);
      Serial.println("Scan log trimmed (size limit reached)");
    } else if (check) {
      check.close();
    }
  }

  File f = SPIFFS.open(SCAN_LOG_FILE, FILE_APPEND);
  if (f) {
    f.println(entry);
    f.close();
  }
  xSemaphoreGive(spiffsMutex);
}
/* ================== SPIFFS Fid Map ================== */

bool initFS() {
  if (!SPIFFS.begin(true)) {
    Serial.println("SPIFFS mount failed");
    return false;
  }
  return true;
}

bool loadFidMapFromFS() {
  fidMap.assign(MAX_FID + 1, "");
  fidMapRole.assign(MAX_FID + 1, "");
  fidMapName.assign(MAX_FID + 1, "");
  // load fallback teachers into mapping (only applies if fidMap empty later)
  xSemaphoreTake(spiffsMutex, portMAX_DELAY);
  if (!SPIFFS.exists(FID_MAP_FILE)) {
    xSemaphoreGive(spiffsMutex);
    Serial.println("No fid_map file; starting with empty map.");
    return true;
  }
  File f = SPIFFS.open(FID_MAP_FILE, FILE_READ);
  if (!f) {
    xSemaphoreGive(spiffsMutex);
    Serial.println("Failed to open fid map for read");
    return false;
  }
  while (f.available()) {
    String ln = f.readStringUntil('\n');
    ln.trim();
    if (ln.length() == 0) continue;
    // expected format: fid,uniqueId,role,name
    int p1 = ln.indexOf(',');
    if (p1 < 0) continue;
    int p2 = ln.indexOf(',', p1+1);
    if (p2 < 0) continue;
    int p3 = ln.indexOf(',', p2+1);
    String sFid = ln.substring(0,p1);
    String sUnique = ln.substring(p1+1, p2);
    String sRole = (p3>0) ? ln.substring(p2+1, p3) : ln.substring(p2+1);
    String sName = (p3>0) ? ln.substring(p3+1) : "";
    int fid = sFid.toInt();
    if (fid >= 1 && fid <= MAX_FID) {
      fidMap[fid] = sUnique;
      fidMapRole[fid] = sRole;
      fidMapName[fid] = sName;
    }
  }
  f.close();
  xSemaphoreGive(spiffsMutex);
  Serial.println("Fid map loaded from SPIFFS.");
  return true;
}

bool saveFidMapToFS() {
  xSemaphoreTake(spiffsMutex, portMAX_DELAY);
  File f = SPIFFS.open(FID_MAP_FILE, FILE_WRITE);
  if (!f) {
    xSemaphoreGive(spiffsMutex);
    Serial.println("Failed to open fid map for write");
    return false;
  }
  for (int fid=1; fid<=MAX_FID; ++fid) {
    if (fidMap[fid].length()) {
      String line = String(fid) + "," + fidMap[fid] + "," + fidMapRole[fid] + "," + fidMapName[fid];
      f.println(line);
    }
  }
  f.close();
  xSemaphoreGive(spiffsMutex);
  Serial.println("Fid map saved to SPIFFS.");
  return true;
}

int findFidByUnique(const String &uniqueId) {
  for (int fid=1; fid<=MAX_FID; ++fid) {
    if (fidMap[fid].length() && fidMap[fid] == uniqueId) return fid;
  }
  return -1;
}

void clearAllFidMap() {
  for (int f=1; f<=MAX_FID; ++f) { fidMap[f] = ""; fidMapRole[f] = ""; fidMapName[f] = ""; }
  saveFidMapToFS();
}

/* ================== HTTP helpers ================== */

bool postJSONToUrl(const String &jsonPayload, const char* targetUrl, int &outHttpCode, String &outBody) {
  if (WiFi.status() != WL_CONNECTED) { outHttpCode = -1; outBody = "WiFi not connected"; return false; }

  // No key yet: there's nothing to authenticate with, so don't ask (every
  // call would be a 401). Not counted by markPostResult either -- the server
  // isn't unreachable, and the watchdog would reboot the device over it.
  // Callers treat -3 like a network error and keep their payloads queued.
  char key[DEVICE_KEY_LEN + 1];
  copyDeviceKey(key);
  if (key[0] == '\0') { outHttpCode = -3; outBody = "No device key (SETKEY)"; return false; }

  for (int attempt = 1; attempt <= POST_MAX_RETRIES; ++attempt) {
    WiFiClientSecure client;
    client.setCACert(ROOT_CA_BUNDLE);
    HTTPClient http;
    http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
    http.setTimeout(20000);
    if (!http.begin(client, targetUrl)) {
      outHttpCode = -2; outBody = "HTTP begin failed";
      Serial.println("HTTP begin failed");
      break;
    }
    http.addHeader("Content-Type", "application/json");
    // Authenticate with the edge functions — every device-facing function checks this header.
    http.addHeader("x-device-secret", key);
    int code = http.POST(jsonPayload);
    outHttpCode = code;
    if (code > 0) {
      outBody = http.getString();
      Serial.printf("POST -> code=%d body=%s\n", code, outBody.c_str());
      http.end();
      // Only a 2xx is success. (A 400 used to count as one, which silently
      // threw away every scan the server rejected.) Callers decide what a
      // non-2xx means for their payload -- see isPermanentScanRejection().
      if (code >= 200 && code < 300) { markPostResult(true, code); return true; }
      if (code >= 500 || code == 429) {
        Serial.printf("Server transient %d; will retry\n", code);
      } else {
        // Any other 4xx: the server answered and will answer the same way
        // again, so retrying here is pointless. It IS reachable, though --
        // a rejected payload must not trip the unreachable watchdog.
        Serial.printf("HTTP %d; not retrying\n", code);
        markPostResult(true, code);
        return false;
      }
    } else {
      outBody = http.errorToString(code);
      Serial.printf("HTTP client error: %s\n", outBody.c_str());
      http.end();
    }
    if (attempt < POST_MAX_RETRIES) {
      unsigned long backoff = POST_BASE_DELAY_MS * (1UL << (attempt - 1));
      vTaskDelay(backoff / portTICK_PERIOD_MS);
    } else {
      Serial.println("Max POST attempts reached");
    }
  }
  markPostResult(false, outHttpCode);
  return false;
}

/* ---- Server-reachability watchdog ----
   The device used to be unable to tell "WiFi associated" from "server
   reachable": with the link up but every HTTPS call failing (a wedged TLS /
   socket stack, a stale DHCP lease, a filtering middlebox) it just kept
   queueing forever. postJSONToUrl feeds every outcome in here; NetworkTask
   escalates on it. Written from both cores (reportEnrollUpdate runs on
   Core 1), hence the spinlock. Failures only count while WiFi is up -- a
   dropped link is a different, already-handled state. */
portMUX_TYPE  netHealthMux         = portMUX_INITIALIZER_UNLOCKED;
bool          serverReachable      = true;
int           consecutivePostFails = 0;
unsigned long lastPostOkMs         = 0;   // last time the server answered at all (any 2xx/4xx)
bool          serverAuthRejected   = false;  // last answer was 401: the server doesn't accept this device's key

void markPostResult(bool answered, int httpCode) {
  if (WiFi.status() != WL_CONNECTED) return;
  taskENTER_CRITICAL(&netHealthMux);
  if (answered) {
    consecutivePostFails = 0;
    lastPostOkMs = millis();
    serverReachable = true;
    serverAuthRejected = (httpCode == 401);
  } else {
    if (consecutivePostFails < 100000) consecutivePostFails++;
    if (consecutivePostFails >= NET_UNREACHABLE_FAILS) serverReachable = false;
  }
  taskEXIT_CRITICAL(&netHealthMux);
}

void getNetHealth(bool &reachable, int &fails, unsigned long &lastOkMs) {
  taskENTER_CRITICAL(&netHealthMux);
  reachable = serverReachable;
  fails     = consecutivePostFails;
  lastOkMs  = lastPostOkMs;
  taskEXIT_CRITICAL(&netHealthMux);
}

/* ================== OLED display ================== */

// Post content for a tier. Safe from any task: only touches the shared tier
// table under displayMutex and never draws. timeboxMs = 0 means "until
// cleared". The draw happens on FingerprintTask's next renderDisplayIfDirty()
// -- call sites on Core 1 call that right after posting so the card changes
// in the same instant as the sensor LED.
void postDisplayState(DisplayTier tier, unsigned long timeboxMs,
                      const String &headline, const String &line2, const String &line3) {
  if (!displayMutex) return;
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  tierActive[tier] = true;
  tierExpiresAtMs[tier] = timeboxMs ? (millis() + timeboxMs) : 0;
  tierHeadline[tier] = headline;
  tierLine2[tier] = line2;
  tierLine3[tier] = line3;
  displayDirty = true;
  if (tier <= TIER_BLOCKED) {
    // Tiers 0-2 wake the panel (the I2C command itself runs on Core 1).
    displayWakeRequested = true;
    displayLastActivityMs = millis();
  }
  xSemaphoreGive(displayMutex);
}

void clearDisplayState(DisplayTier tier) {
  if (!displayMutex) return;
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  tierActive[tier] = false;
  tierExpiresAtMs[tier] = 0;
  displayDirty = true;
  xSemaphoreGive(displayMutex);
}

// Queue counters for the offline banner (see queueDepth). Callers pass deltas
// they already know -- nothing here re-reads SPIFFS.
void queueDepthAdjust(long delta) {
  if (delta == 0 || !displayMutex) return;
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  queueDepth += delta;
  if (queueDepth < 0) queueDepth = 0;
  xSemaphoreGive(displayMutex);
}

void droppedCountAdjust(long delta) {
  if (delta == 0 || !displayMutex) return;
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  droppedRecordCount += delta;
  xSemaphoreGive(displayMutex);
}

void getQueueStats(long &depth, long &dropped) {
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  depth = queueDepth;
  dropped = droppedRecordCount;
  xSemaphoreGive(displayMutex);
}

// NetworkTask only. Deduped, so calling it every loop doesn't redraw.
void setBlockedReason(BlockedReason reason) {
  if (reason == currentBlockedReason) return;
  currentBlockedReason = reason;
  switch (reason) {
    case BLOCKED_NONE:      clearDisplayState(TIER_BLOCKED); break;
    case BLOCKED_NO_SENSOR: postDisplayState(TIER_BLOCKED, 0, "NO SENSOR", "Fingerprint sensor", "not found"); break;
    // No key in NVS yet (a fresh flash): nothing is sent. Scans keep
    // queueing and go through once SETKEY is done over USB.
    case BLOCKED_NO_KEY:    postDisplayState(TIER_BLOCKED, 0, "NO KEY", "Set it over USB:", "SETKEY (Devices pg)"); break;
    // 401 from the server: it doesn't accept this device's key (a new key was
    // made on the Devices page, or this one was removed). Scans keep queueing
    // and go through once the current key is entered -- but without this
    // screen the device just looks "Online" while nothing reaches the dashboard.
    case BLOCKED_AUTH:      postDisplayState(TIER_BLOCKED, 0, "AUTH FAIL", "Server rejects key", "SETKEY again (USB)"); break;
    // No class name: the device can't fetch enrollment jobs (it's looked up
    // by class). Scanning still works.
    case BLOCKED_NO_CLASS:  postDisplayState(TIER_BLOCKED, 0, "NO CLASS", "Set it in setup:", "master finger x2"); break;
  }
}

// Called on any real finger contact: wakes the panel and restarts the sleep timer.
void noteDisplayActivity() {
  if (!displayMutex) return;
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  displayWakeRequested = true;
  displayLastActivityMs = millis();
  xSemaphoreGive(displayMutex);
}

// A few common multi-byte codepoints transliterated to ASCII, plus the
// Latin-1 accented letters names may contain. '?' for anything else.
String transliterateCodepoint(uint32_t cp) {
  switch (cp) {
    case 0x2013: case 0x2014: return "-";   // en/em dash
    case 0x2018: case 0x2019: return "'";   // curly single quotes
    case 0x201C: case 0x201D: return "\"";  // curly double quotes
    case 0x2026: return "...";              // ellipsis
    case 0x2022: return "*";                // bullet
    case 0x00C6: return "AE";
    case 0x00E6: return "ae";
    case 0x00DF: return "ss";
  }
  if (cp >= 0x00C0 && cp <= 0x00C5) return "A";
  if (cp == 0x00C7) return "C";
  if (cp >= 0x00C8 && cp <= 0x00CB) return "E";
  if (cp >= 0x00CC && cp <= 0x00CF) return "I";
  if (cp == 0x00D0) return "D";
  if (cp == 0x00D1) return "N";
  if ((cp >= 0x00D2 && cp <= 0x00D6) || cp == 0x00D8) return "O";
  if (cp >= 0x00D9 && cp <= 0x00DC) return "U";
  if (cp == 0x00DD) return "Y";
  if (cp >= 0x00E0 && cp <= 0x00E5) return "a";
  if (cp == 0x00E7) return "c";
  if (cp >= 0x00E8 && cp <= 0x00EB) return "e";
  if (cp >= 0x00EC && cp <= 0x00EF) return "i";
  if (cp == 0x00F0) return "d";
  if (cp == 0x00F1) return "n";
  if ((cp >= 0x00F2 && cp <= 0x00F6) || cp == 0x00F8) return "o";
  if (cp >= 0x00F9 && cp <= 0x00FC) return "u";
  if (cp == 0x00FD || cp == 0x00FF) return "y";
  return "?";
}

// Adafruit_GFX's built-in font is single-byte CP437, not UTF-8: a raw em dash
// (E2 80 94) renders as three garbage glyphs. Names and class names typed on
// phones or in Word often carry smart quotes, dashes and accents. Applied only
// where text reaches display.print(); the raw UTF-8 stays everywhere else.
String sanitizeForDisplay(const String &s) {
  String out;
  out.reserve(s.length());
  size_t i = 0;
  while (i < s.length()) {
    uint8_t c = (uint8_t)s[i];
    if (c < 0x80) {
      out += (char)c;
      i++;
    } else if ((c & 0xE0) == 0xC0 && i + 1 < s.length()) {
      uint32_t cp = ((uint32_t)(c & 0x1F) << 6) | ((uint8_t)s[i + 1] & 0x3F);
      out += transliterateCodepoint(cp);
      i += 2;
    } else if ((c & 0xF0) == 0xE0 && i + 2 < s.length()) {
      uint32_t cp = ((uint32_t)(c & 0x0F) << 12) | (((uint8_t)s[i + 1] & 0x3F) << 6) | ((uint8_t)s[i + 2] & 0x3F);
      out += transliterateCodepoint(cp);
      i += 3;
    } else if ((c & 0xF8) == 0xF0 && i + 3 < s.length()) {
      i += 4;  // outside the BMP (emoji) -- nothing sensible to show
    } else {
      i++;     // stray continuation byte / malformed input
    }
  }
  return out;
}

// Name on a scan card, per OLED_NAME_DISPLAY. "none" is a deliberate privacy
// choice and never falls back to the sid; the others fall back to the sid
// when no name is on record. Unknown policy values show nothing.
String resolveScanCardName(const String &name, const String &sid) {
  String policy = OLED_NAME_DISPLAY;
  if (policy == "none") return "";
  if (name.length() == 0) return sid;
  if (policy == "full") return name;
  if (policy == "sid") return sid;
  if (policy == "first") {
    int sp = name.indexOf(' ');
    return sp < 0 ? name : name.substring(0, sp);
  }
  if (policy == "initial_last") {
    int sp = name.indexOf(' ');
    if (sp < 0) return name;
    return String(name[0]) + ". " + name.substring(name.lastIndexOf(' ') + 1);
  }
  return "";
}

// Core 0 (flushQueue): deposit the server's answer for a queued scan. Doesn't
// check whether anyone is watching -- that's checkScanVerdict()'s job.
// `ok` = 2xx; otherwise a permanent rejection (transient failures never get
// here: they're retried, so there's no final answer yet).
void postScanVerdict(const String &entryPayload, bool ok, int httpCode, const String &body) {
  JsonDocument reqDoc;
  if (deserializeJson(reqDoc, entryPayload)) return;  // we built it; shouldn't happen
  String scanId = reqDoc["scan_id"] | "";
  if (scanId.length() == 0) return;

  String code = "", message = "";
  JsonDocument respDoc;
  if (!deserializeJson(respDoc, body)) {
    code    = respDoc["code"]    | "";
    message = respDoc["message"] | "";
  }

  String headline, reason;
  if (ok) {
    // "duplicate" means a present row already exists today -- still present,
    // and the student should see that this scan didn't need to count.
    // (The message checks cover a log-attendance deployed before the codes.)
    const bool dup = code == "duplicate" || (code.length() == 0 && message.startsWith("Duplicate"));
    if (code == "logged" || dup ||
        (code.length() == 0 && message.startsWith("Attendance logged"))) {
      headline = "PRESENT";
      if (dup) reason = "Already in";
    } else {
      headline = "NOT LOGGED";
      reason = code == "weekend"     ? "Weekend"
             : code == "holiday"     ? "Holiday"
             : code == "before_term" ? "Before term"
             : code == "after_term"  ? "After term"
             :                         "";
    }
  } else {
    headline = "NOT LOGGED";
    // 422 codes from log-attendance (see _shared/auth.ts): a scan for a
    // student enrolled on another device, or a clock far off the server's.
    reason = (httpCode == 404)         ? "Not on roster"
           : code == "wrong_device"    ? "Wrong device"
           : code == "clock_ahead"     ? "Clock wrong"
           : code == "too_old"         ? "Too old"
           :                             "Rejected";
  }

  postVerdictSlot(scanId, headline, reason);
}

void postVerdictSlot(const String &scanId, const String &headline, const String &reason) {
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  verdictScanId   = scanId;
  verdictHeadline = headline;
  verdictReason   = reason;
  verdictPending  = true;
  xSemaphoreGive(displayMutex);
}

/* A send of this scan just failed in a way that will be retried (network,
   5xx, 429, 401). Not a verdict -- the scan stays queued -- but if it's the
   one on screen, the card can say so at once instead of waiting out
   SCAN_VERDICT_WAIT_MS. Ignored unless FingerprintTask is watching it. */
void postScanDeferred(const String &entryPayload) {
  JsonDocument reqDoc;
  if (deserializeJson(reqDoc, entryPayload)) return;
  String scanId = reqDoc["scan_id"] | "";
  if (scanId.length() == 0) return;
  postVerdictSlot(scanId, "SAVED", "Sends later");
}

// Core 1, every loop: patch the live scan card if its verdict has arrived.
// Both early-outs are lock-free, so this is free when nothing is pending.
void checkScanVerdict() {
  if (pendingScanId.length() == 0) return;
  if ((long)(millis() - pendingScanDeadlineMs) > 0) {
    // No answer in time (slow link, server busy). The scan is safe in the
    // queue and goes later; say so rather than leaving CHECKING up or
    // silently dropping back to idle.
    postDisplayState(TIER_INTERACTION, SCAN_SAVED_CARD_MS, "SAVED", pendingScanName, "Sends later");
    pendingScanId = "";
    return;
  }
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  bool have = verdictPending && verdictScanId == pendingScanId;
  String headline = verdictHeadline, reason = verdictReason;
  if (have) verdictPending = false;
  xSemaphoreGive(displayMutex);
  if (!have) return;

  // The verdict gets its full time from when it appears, however long the
  // server took.
  const unsigned long showMs = (headline == "PRESENT") ? SCAN_PRESENT_CARD_MS
                             : (headline == "SAVED")   ? SCAN_SAVED_CARD_MS
                             :                           SCAN_REJECTED_CARD_MS;
  postDisplayState(TIER_INTERACTION, showMs, headline, pendingScanName, reason);
  pendingScanId = "";
}

// Core 1 only (FingerprintTask, or setup() before the tasks exist).
void showBootSplash() {
  if (!displayAvailable) return;
  display.clearDisplay();
  display.setTextColor(OLED_WHITE);
  display.setTextSize(2);
  display.setCursor(0, 0);
  display.print("v" FIRMWARE_VERSION);
  display.setTextSize(1);
  display.setCursor(0, 24);
  display.print(CLASS_NAME.length() ? sanitizeForDisplay(CLASS_NAME) : String("Starting..."));
  display.display();
}

// Idle screen: clock, class name, link state. The RTC keeps UTC (NTP sync uses
// configTime(0, 0, ...)); local time adds OLED_TZ_OFFSET_MIN on raw unixtime.
// CLASS_NAME is only ever written in setup() (or the portal, which restarts),
// so reading it here on Core 1 needs no lock.
void renderIdleScreen() {
  DateTime utcNow = rtc.now();
  display.setTextColor(OLED_WHITE);
  display.setTextSize(2);
  display.setCursor(0, 0);
  if (utcNow.year() < 2024) {
    display.print("--:--");  // RTC lost power and hasn't synced from NTP yet
  } else {
    DateTime local(utcNow.unixtime() + (int32_t)OLED_TZ_OFFSET_MIN * 60);
    char clockBuf[6];
    snprintf(clockBuf, sizeof(clockBuf), "%02d:%02d", local.hour(), local.minute());
    display.print(clockBuf);
  }

  display.setTextSize(1);
  display.setCursor(0, 24);
  display.print(CLASS_NAME.length() ? sanitizeForDisplay(CLASS_NAME) : String("No class set"));

  // "No server" = associated, but every HTTPS call is failing -- otherwise the
  // screen would say "Online" while nothing reaches the dashboard.
  bool reachable = true; int fails = 0; unsigned long lastOk = 0;
  getNetHealth(reachable, fails, lastOk);
  display.setCursor(0, 36);
  display.print(WiFi.status() != WL_CONNECTED ? "Offline" : reachable ? "Online" : "No server");

  // Degraded banner (NetworkTask raises TIER_DEGRADED while scans can't get
  // through): how many are waiting, and -- only if any -- how many were lost.
  // The real audience for data loss is the admin on the dashboard; this is
  // just a hint that something's wrong right now.
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  bool degraded = tierActive[TIER_DEGRADED];
  xSemaphoreGive(displayMutex);
  if (degraded) {
    long depth = 0, dropped = 0;
    getQueueStats(depth, dropped);
    String banner = String(depth) + " queued";
    if (dropped > 0) banner += " (" + String(dropped) + " lost)";
    display.setCursor(0, 48);
    display.print(banner);
  }
}

// Generic card for tiers whose content lives in tierHeadline/Line2/Line3.
void renderCard(DisplayTier tier) {
  xSemaphoreTake(displayMutex, portMAX_DELAY);
  String headline = tierHeadline[tier];
  String l2 = tierLine2[tier];
  String l3 = tierLine3[tier];
  xSemaphoreGive(displayMutex);

  display.setTextColor(OLED_WHITE);
  display.setTextSize(2);
  display.setCursor(0, 0);
  display.print(sanitizeForDisplay(headline));
  display.setTextSize(1);
  if (l2.length()) { display.setCursor(0, 24); display.print(sanitizeForDisplay(l2)); }
  if (l3.length()) { display.setCursor(0, 36); display.print(sanitizeForDisplay(l3)); }
}

// Dirty-flag render, called every FingerprintTask loop. Only pushes a frame
// when something changed (or once a second for the idle clock) -- never
// repaint at loop frequency: the I2C bus is shared with the RTC.
void renderDisplayIfDirty() {
  if (!displayAvailable) return;
  unsigned long now = millis();
  bool tierChanged = false;

  xSemaphoreTake(displayMutex, portMAX_DELAY);
  for (int t = 0; t < TIER_COUNT; t++) {
    if (tierActive[t] && tierExpiresAtMs[t] && (long)(now - tierExpiresAtMs[t]) > 0) {
      tierActive[t] = false;   // timebox over: fall back to the next active tier
      tierExpiresAtMs[t] = 0;
      tierChanged = true;
    }
  }
  int activeTier = TIER_IDLE;
  for (int t = 0; t < TIER_COUNT; t++) {
    if (tierActive[t]) { activeTier = t; break; }
  }
  bool wakeRequested = displayWakeRequested;
  displayWakeRequested = false;
  unsigned long lastActivity = displayLastActivityMs;
  xSemaphoreGive(displayMutex);

  if (tierChanged) displayDirty = true;
  bool neverSleeps = (activeTier == TIER_TAKEOVER || activeTier == TIER_BLOCKED);

  if (displayAsleep) {
    if (!wakeRequested && !neverSleeps) return;
    OLED_POWER(true);
    displayAsleep = false;
    displayDirty = true;
  } else if (!neverSleeps && now - lastActivity > DISPLAY_SLEEP_MS) {
    OLED_POWER(false);
    displayAsleep = true;
    return;
  }

  bool idleTick = (activeTier >= TIER_DEGRADED) && (now - lastIdleRenderMs >= 1000);
  if (!displayDirty && !idleTick) return;

  display.clearDisplay();
  if (activeTier <= TIER_BLOCKED) renderCard((DisplayTier)activeTier);
  else renderIdleScreen();
  display.display();

  displayDirty = false;
  if (activeTier >= TIER_DEGRADED) lastIdleRenderMs = now;
}

/* Should a queued scan the server just rejected be dropped for good?
   Only when retrying can never change the answer: a malformed payload (400)
   or a student who isn't on the roster (404). Everything else stays queued
   until it goes through or ages out (QUEUE_MAX_AGE_MS):
     - network errors, 5xx, 429 -- transient;
     - 401/403 -- this device's secret doesn't match the server's (e.g. right
       after a secret rotation). That's fixable by reflashing, and the queued
       scans are still good, so never throw them away over it;
     - "No active academic term" -- an admin hasn't activated the term yet.
       The backend now answers that with a 503; the 404 check below covers a
       server still running the old log-attendance. */
bool isPermanentScanRejection(int httpCode, const String &body) {
  if (httpCode == 404 && body.indexOf("academic term") >= 0) return false;
  return httpCode == 400 || httpCode == 404 || httpCode == 409 || httpCode == 422;
}

/* Worth retrying an enrollment report later? Network errors, 5xx and 429 are
   transient; 401/403 means the device secret is wrong, which a reflash fixes.
   Any other 4xx (job gone, bad request) is final. */
bool isRetryableReportFailure(int httpCode) {
  return httpCode <= 0 || httpCode >= 500 || httpCode == 429 || httpCode == 401 || httpCode == 403;
}

/* ================== Enrollment support: report update to Supabase ================== */
void reportEnrollUpdate(const String &jobId, const String &status, int fingerId, const String &note, const String &fingerSlot, const String &studentId) {
  if (jobId.length() == 0) return;

  // Optional fields stay omitted (not null) when unset -- update-enrollment-job
  // branches on their presence.
  JsonDocument doc;
  doc["id"]     = jobId;
  doc["status"] = status;
  if (fingerId > 0)        doc["fid"]         = fingerId;
  if (note.length())       doc["note"]        = note;
  if (fingerSlot.length()) doc["finger_slot"] = fingerSlot;
  if (studentId.length())  doc["student_id"]  = studentId;
  String payload;
  serializeJson(doc, payload);

  Serial.printf("reportEnrollUpdate: jobId=%s status=%s fid=%d\n", jobId.c_str(), status.c_str(), fingerId);
  int httpCode = 0; String body;
  bool ok = postJSONToUrl(payload, ENROLL_UPD_URL, httpCode, body);
  Serial.printf("update-enrollment-job -> code=%d body=%s\n", httpCode, body.c_str());
  // A lost report used to strand the job at in_progress (fire-and-forget).
  // Persist it and let NetworkTask retry it (flushEnrollReports).
  if (!ok && isRetryableReportFailure(httpCode)) {
    Serial.println("reportEnrollUpdate: POST failed -- queued for retry");
    xSemaphoreTake(spiffsMutex, portMAX_DELAY);
    appendEnrollReport_locked(payload);
    xSemaphoreGive(spiffsMutex);
  }
}

/* Durable enrollment reports. A failed report is appended to
   ENROLL_REPORT_QUEUE_FILE and NetworkTask retries it (flushEnrollReports) on
   its periodic tick and at boot. Bounded; on overflow the OLDEST line is
   dropped (get-enrollment-job also re-delivers a job stuck in_progress, so a
   truly lost report still heals). Caller holds spiffsMutex. */
static void appendEnrollReport_locked(const String &line) {
  size_t sz = 0;
  if (SPIFFS.exists(ENROLL_REPORT_QUEUE_FILE)) {
    File fr = SPIFFS.open(ENROLL_REPORT_QUEUE_FILE, FILE_READ);
    if (fr) { sz = fr.size(); fr.close(); }
  }
  if (sz + line.length() + 1 > ENROLL_REPORT_MAX_BYTES) {
    std::vector<String> keep;
    File fr = SPIFFS.open(ENROLL_REPORT_QUEUE_FILE, FILE_READ);
    if (fr) {
      while (fr.available()) { String l = fr.readStringUntil('\n'); l.trim(); if (l.length()) keep.push_back(l); }
      fr.close();
    }
    size_t total = line.length() + 1;
    for (auto &k : keep) total += k.length() + 1;
    while (!keep.empty() && total > ENROLL_REPORT_MAX_BYTES) {
      total -= keep.front().length() + 1;
      keep.erase(keep.begin());
    }
    File fw = SPIFFS.open(ENROLL_REPORT_QUEUE_FILE, FILE_WRITE);
    if (fw) { for (auto &k : keep) fw.println(k); fw.close(); }
  }
  File f = SPIFFS.open(ENROLL_REPORT_QUEUE_FILE, FILE_APPEND);
  if (f) { f.println(line); f.close(); }
}

/* Retry queued enrollment reports (NetworkTask, Core 0). */
void flushEnrollReports() {
  if (WiFi.status() != WL_CONNECTED) return;

  xSemaphoreTake(spiffsMutex, portMAX_DELAY);
  if (!SPIFFS.exists(ENROLL_REPORT_QUEUE_FILE)) { xSemaphoreGive(spiffsMutex); return; }
  std::vector<String> lines;
  File f = SPIFFS.open(ENROLL_REPORT_QUEUE_FILE, FILE_READ);
  if (f) {
    while (f.available()) { String l = f.readStringUntil('\n'); l.trim(); if (l.length()) lines.push_back(l); }
    f.close();
  }
  SPIFFS.remove(ENROLL_REPORT_QUEUE_FILE);
  xSemaphoreGive(spiffsMutex);

  if (lines.empty()) return;
  Serial.printf("flushEnrollReports: retrying %u queued report(s)\n", (unsigned)lines.size());

  std::vector<String> keep;
  for (auto &line : lines) {
    int code = 0; String body;
    bool ok = postJSONToUrl(line, ENROLL_UPD_URL, code, body);
    Serial.printf("flushEnrollReports: -> code=%d\n", code);
    if (!ok && isRetryableReportFailure(code)) keep.push_back(line);
    vTaskDelay(pdMS_TO_TICKS(150));
  }

  // Appended (not written over): reportEnrollUpdate may have queued a new
  // report on Core 1 while these were being sent.
  if (!keep.empty()) {
    xSemaphoreTake(spiffsMutex, portMAX_DELAY);
    for (auto &l : keep) appendEnrollReport_locked(l);
    xSemaphoreGive(spiffsMutex);
  }
}

/* ================== Enrollment execution helpers ================== */

// Which finger an enrollment card is about: "Finger 1"/"Finger 2", or "Master".
String enrollSlotLabel(const EnrollJob &job) {
  if (job.command == "register-master") return "Master";
  return (job.fingerSlot == "fin2") ? "Finger 2" : "Finger 1";
}

// Post a Tier 1 enrollment card and draw it now (we're on Core 1 inside a
// blocking job, so the loop-top render won't run until the job ends). Any
// card here also cancels an older scan's verdict watch.
void enrollCard(unsigned long timeboxMs, const String &headline, const String &l2, const String &l3) {
  pendingScanId = "";
  postDisplayState(TIER_INTERACTION, timeboxMs, headline, l2, l3);
  renderDisplayIfDirty();
}

/* Two captures, image2Tz(1/2), createModel, storeModel(fid). Returns the
   stored fid or -1. Shows the step cards and a cause-specific failure card;
   the success card is the caller's. Enrollment cards show the full name --
   an admin is standing there. */
int enrollID_toFid(const EnrollJob &job, int requestedFid) {
  if (requestedFid < 1 || requestedFid > MAX_FID) {
    Serial.println("Requested fid invalid");
    return -1;
  }
  const String name = job.name;
  const String slotLabel = enrollSlotLabel(job);
  const unsigned long timeout = 20000;

  Serial.printf("Enrollment: starting for fid=%d\n", requestedFid);
  // Step 1: ask for first press
  Serial.println("Place finger: (first press) -- 20s timeout");
  setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_YELLOW);
  enrollCard(timeout, "PRESS 1/2", name, slotLabel);
  unsigned long start = millis();
  int p;
  while (millis() - start < timeout) {
    p = finger.getImage();
    if (p == FINGERPRINT_OK) break;
    if (p == FINGERPRINT_NOFINGER) { delay(120); continue; }
    Serial.printf("getImage error (1): %d\n", p);
    enrollCard(1500, "BAD SCAN", name, "");
    return -1;
  }
  if (millis() - start >= timeout) {
    Serial.println("Timeout waiting for first press");
    enrollCard(1500, "TIMED OUT", name, "");
    return -1;
  }
  Serial.println("Image captured (1). Converting...");
  p = finger.image2Tz(1);
  if (p != FINGERPRINT_OK) {
    Serial.printf("image2Tz (1) failed: %d\n", p);
    enrollCard(1500, "BAD SCAN", name, "");
    return -1;
  }

  Serial.println("Remove finger.");
  setSensorLED(FINGERPRINT_LED_OFF, 0, 0);
  enrollCard(1500, "REMOVE", name, "");
  delay(1200);

  // Step 2
  Serial.println("Place same finger again: (second press) -- 20s timeout");
  setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_YELLOW);
  enrollCard(timeout, "PRESS 2/2", name, slotLabel);
  start = millis();
  while (millis() - start < timeout) {
    p = finger.getImage();
    if (p == FINGERPRINT_OK) break;
    if (p == FINGERPRINT_NOFINGER) { delay(120); continue; }
    Serial.printf("getImage error (2): %d\n", p);
    enrollCard(1500, "BAD SCAN", name, "");
    return -1;
  }
  if (millis() - start >= timeout) {
    Serial.println("Timeout waiting for second press");
    enrollCard(1500, "TIMED OUT", name, "");
    return -1;
  }
  Serial.println("Image captured (2). Converting...");
  p = finger.image2Tz(2);
  if (p != FINGERPRINT_OK) {
    Serial.printf("image2Tz (2) failed: %d\n", p);
    enrollCard(1500, "BAD SCAN", name, "");
    return -1;
  }

  // Create model -- fails (almost always ENROLLMISMATCH) when the two presses
  // weren't the same finger.
  Serial.println("Creating model...");
  p = finger.createModel();
  if (p != FINGERPRINT_OK) {
    Serial.printf("createModel failed: %d\n", p);
    enrollCard(1500, "MISMATCH", name, "Use one finger");
    return -1;
  }

  Serial.printf("Storing model to ID %d\n", requestedFid);
  p = finger.storeModel(requestedFid);
  if (p == FINGERPRINT_OK) {
    Serial.println("Stored successfully!");
    return requestedFid;
  }
  Serial.printf("Failed to store model, code: %d\n", p);
  enrollCard(1500, "STORE FAIL", name, "");
  return -1;
}

/* enrollment_doRegister: handles a register command */
void enrollment_doRegister(const EnrollJob &job, const String &role) {
  int fidToUse = job.requestedFid;
  if (fidToUse < 1 || fidToUse > MAX_FID) {
    for (int f = 1; f <= MAX_FID; ++f) {
      if (fidMap[f].length() == 0) { fidToUse = f; break; }
    }
    if (fidToUse < 1 || fidToUse > MAX_FID) {
      Serial.println("No free fid available on device");
      enrollCard(2500, "FULL", "No free slot", "");
      reportEnrollUpdate(job.id, "failed", -1, "no-free-fid", job.fingerSlot, job.studentId);
      return;
    }
  }

  // Sensor-truth overwrite guard. The dashboard's occupancy check works off
  // students.fin1/fin2 and job history, and can miss a slot that is occupied
  // on the physical sensor (an orphaned template from a failed delete, an
  // out-of-band enrollment). Ask the sensor itself: loadModel() returning OK
  // means a real template lives in that slot. Only FingerprintTask touches
  // the sensor and it runs this whole job without yielding to another sensor
  // user, so there's no check-then-store race. Refuse unless the operator
  // explicitly approved the overwrite (enrollment_jobs.allow_overwrite).
  if (!job.allowOverwrite && finger.loadModel(fidToUse) == FINGERPRINT_OK) {
    // A re-delivered job (its report was lost) may have already enrolled
    // this very finger here: the fid map says so. Report that, rather than
    // refusing the student's own fingerprint as "occupied".
    String expectedId = job.uniqueId.length() ? job.uniqueId : String("AUTO_") + String(fidToUse);
    if (job.redelivered && fidMap[fidToUse] == expectedId && fidMapRole[fidToUse] == role) {
      Serial.printf("Enrollment: fid %d already holds this %s (re-delivered job) -- reporting done.\n",
                    fidToUse, role.c_str());
      enrollCard(1500, "ENROLLED", job.name, enrollSlotLabel(job));
      reportEnrollUpdate(job.id, "completed", fidToUse, "", job.fingerSlot, job.studentId);
      return;
    }
    Serial.printf("Enrollment refused: sensor slot %d already holds a template (%s) "
                  "and overwrite was not approved.\n", fidToUse, fidMap[fidToUse].c_str());
    setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_RED);
    enrollCard(2500, "OCCUPIED", job.name, "Slot " + String(fidToUse) + " in use");
    vTaskDelay(800 / portTICK_PERIOD_MS);
    showReadyState();
    reportEnrollUpdate(job.id, "failed", fidToUse, "slot-occupied", job.fingerSlot, job.studentId);
    return;
  }
  if (fidMap[fidToUse].length()) {
    Serial.printf("Overwriting fid %d (was %s), approved by operator.\n", fidToUse, fidMap[fidToUse].c_str());
  }

  setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_PURPLE);
  int resFid = enrollID_toFid(job, fidToUse);
  if (resFid > 0) {
    fidMap[resFid]     = job.uniqueId.length() ? job.uniqueId : String("AUTO_") + String(resFid);
    fidMapRole[resFid] = role;
    fidMapName[resFid] = job.name;
    saveFidMapToFS();
    Serial.printf("Saved fid %d -> %s name=%s\n", resFid, fidMap[resFid].c_str(), fidMapName[resFid].c_str());
    setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_GREEN);
    enrollCard(1500, "ENROLLED", job.name, enrollSlotLabel(job));
    vTaskDelay(800 / portTICK_PERIOD_MS);
    showReadyState();
    reportEnrollUpdate(job.id, "completed", resFid, "", job.fingerSlot, job.studentId);
  } else {
    // enrollID_toFid() already showed why (timed out / bad scan / mismatch / store fail).
    setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_RED);
    vTaskDelay(800 / portTICK_PERIOD_MS);
    showReadyState();
    reportEnrollUpdate(job.id, "failed", -1, "enroll-failed", job.fingerSlot, job.studentId);
  }
}

/* enrollment_doDeleteByFid: deletes fingerprint template at fid and mapping */
void enrollment_doDeleteByFid(const EnrollJob &job, int fid) {
  String who = job.name.length() ? job.name : (job.command == "delete-master" ? String("Master") : String(""));
  if (fid < 1 || fid > MAX_FID) {
    enrollCard(1500, "DEL FAILED", who, "Bad slot");
    reportEnrollUpdate(job.id, "failed", -1, "invalid-fid", job.fingerSlot, job.studentId);
    return;
  }
  int p = finger.deleteModel(fid);
  if (p == FINGERPRINT_OK) {
    fidMap[fid]     = "";
    fidMapRole[fid] = "";
    fidMapName[fid] = "";
    saveFidMapToFS();
    enrollCard(1500, "REMOVED", who, "Slot " + String(fid));
    reportEnrollUpdate(job.id, "completed", fid, "", job.fingerSlot, job.studentId);
  } else {
    Serial.printf("deleteModel failed: %d\n", p);
    enrollCard(1500, "DEL FAILED", who, "Sensor error");
    reportEnrollUpdate(job.id, "failed", fid, String(p), job.fingerSlot, job.studentId);
  }
}

/* enrollment_doDeleteByUnique: find fid by student sid and delete */
void enrollment_doDeleteByUnique(const EnrollJob &job) {
  int fid = findFidByUnique(job.uniqueId);
  if (fid <= 0) {
    enrollCard(1500, "DEL FAILED", job.name, "Not found");
    reportEnrollUpdate(job.id, "failed", -1, "not-found", job.fingerSlot, job.studentId);
    return;
  }
  enrollment_doDeleteByFid(job, fid);
}

/* Delete ONE finger of a student. Both of a student's fingers map to the same
   sid in the fid map, so the sid alone can't say which finger: the old by-sid
   lookup took whichever slot came first -- often Finger 1 when Finger 2 was
   asked for -- while the dashboard cleared Finger 2. The server now sends the
   finger's recorded slot as delete_fid:
     slot holds this student -> delete exactly that slot;
     it doesn't              -> the finger isn't where the dashboard thinks:
                                delete NOTHING and report "not-found" (the
                                server then frees the dashboard slot). Never a
                                slot that may now be another student's (a stale
                                record after a clear-all or an overwrite), and
                                never this student's other finger;
     no slot sent            -> (older job) by sid, but only if the student has
                                exactly one finger here -- otherwise
                                "ambiguous", not a guess. */
void enrollment_doDeleteStudentFinger(const EnrollJob &job) {
  const int fid = job.deleteFid;
  if (fid >= 1 && fid <= MAX_FID && job.uniqueId.length() && fidMap[fid] == job.uniqueId) {
    enrollment_doDeleteByFid(job, fid);
    return;
  }
  int found = -1, count = 0;
  if (fid <= 0 && job.uniqueId.length()) {
    for (int f = 1; f <= MAX_FID; ++f) {
      if (fidMap[f] == job.uniqueId) { if (found < 0) found = f; count++; }
    }
    if (count == 1) { enrollment_doDeleteByFid(job, found); return; }
  }
  Serial.printf("Delete %s %s: slot %d not theirs / %d candidate(s) -- nothing deleted\n",
                job.uniqueId.c_str(), job.fingerSlot.c_str(), fid, count);
  enrollCard(1500, "DEL FAILED", job.name, count > 1 ? "Which finger?" : "Not found");
  reportEnrollUpdate(job.id, "failed", -1, count > 1 ? "ambiguous" : "not-found", job.fingerSlot, job.studentId);
}

/* =============== Finger search wrapper =============== */
/* Block until no finger is on the sensor (or maxMs passes). */
void waitForFingerLift(unsigned long maxMs) {
  unsigned long start = millis();
  while (millis() - start < maxMs) {
    if (finger.getImage() == FINGERPRINT_NOFINGER) return;
    vTaskDelay(50 / portTICK_PERIOD_MS);
  }
}

/*
   fingerSearch() wrapper: getImage -> image2Tz -> fingerFastSearch
   RETURNS:
     >0 = matched fingerID
     -1 = no finger present
     -4 = scanned but no match found
     -2 = other error
*/
int fingerSearch() {
  uint8_t p = finger.getImage();
  if (p == FINGERPRINT_NOFINGER) return -1; // no finger present
  if (p != FINGERPRINT_OK) {
    Serial.print("getImage error: "); Serial.println(p);
    return -2;
  }

  p = finger.image2Tz();
  if (p != FINGERPRINT_OK) {
    Serial.print("image2Tz error: "); Serial.println(p);
    return -2;
  }

  p = finger.fingerSearch();
  if (p == FINGERPRINT_OK) {
    Serial.print("Found ID #"); Serial.print(finger.fingerID);
    Serial.print(" with confidence "); Serial.println(finger.confidence);
    return (int)finger.fingerID;
  } else if (p == FINGERPRINT_NOTFOUND) {
    Serial.println("No match");
    return -4; // distinct code for "no match"
  } else {
    Serial.print("fingerFastSearch error: "); Serial.println(p);
    return -2;
  }
}

/* Parses embedded "timestamp":"YYYY-MM-DD HH:MM:SS" from a payload.
   On success, writes age in seconds (relative to nowEpoch) to outAgeSec and returns true.
   A negative age means the timestamp is in the future (e.g., pre-NTP boot).
   Returns false if the timestamp is missing or malformed. */
bool parsePayloadAgeSec(const String &payload, long nowEpoch, long &outAgeSec) {
  int tsIdx = payload.indexOf("\"timestamp\":\"");
  if (tsIdx < 0) return false;
  int tsStart = tsIdx + 13;
  int tsEnd   = payload.indexOf("\"", tsStart);
  if (tsEnd < 0) return false;
  String tsStr = payload.substring(tsStart, tsEnd);
  if (tsStr.length() < 19) return false;
  int yr = tsStr.substring(0,4).toInt();
  int mo = tsStr.substring(5,7).toInt();
  int dy = tsStr.substring(8,10).toInt();
  int hr = tsStr.substring(11,13).toInt();
  int mn = tsStr.substring(14,16).toInt();
  int sc = tsStr.substring(17,19).toInt();
  if (yr < 2020) return false;
  DateTime entryTime(yr, mo, dy, hr, mn, sc);
  outAgeSec = nowEpoch - (long)entryTime.unixtime();
  return true;
}

/* Is an entry stale per QUEUE_MAX_AGE_MS?
   Unparseable or future-dated entries are NOT considered stale (keep them). */
static inline bool entryIsStale(long ageSec, bool parsed) {
  if (!parsed) return false;
  if (ageSec <= 0) return false;
  return (unsigned long)ageSec * 1000UL > QUEUE_MAX_AGE_MS;
}

/* Trim the SPIFFS queue file in-place:
     1. Drop entries older than QUEUE_MAX_AGE_MS
     2. If over QUEUE_MAX_SPIFFS_ENTRIES, drop oldest (from front) to fit
     3. If over QUEUE_MAX_SPIFFS_BYTES, drop oldest (from front) to fit
   CALLER MUST HOLD spiffsMutex. */
void trimSPIFFSQueue_locked() {
  if (!SPIFFS.exists(QUEUE_FILE)) return;
  File f = SPIFFS.open(QUEUE_FILE, FILE_READ);
  if (!f) return;

  long nowEpoch = rtc.now().unixtime();
  std::vector<String> kept;
  kept.reserve(64);
  size_t droppedAge = 0;

  while (f.available()) {
    String ln = f.readStringUntil('\n');
    ln.trim();
    if (!ln.length()) continue;
    long ageSec = 0;
    bool parsed = parsePayloadAgeSec(ln, nowEpoch, ageSec);
    if (entryIsStale(ageSec, parsed)) { droppedAge++; continue; }
    kept.push_back(ln);
  }
  f.close();

  // Count cap: drop oldest (front)
  size_t droppedCount = 0;
  if (kept.size() > QUEUE_MAX_SPIFFS_ENTRIES) {
    droppedCount = kept.size() - QUEUE_MAX_SPIFFS_ENTRIES;
    kept.erase(kept.begin(), kept.begin() + droppedCount);
  }

  // Byte cap: measure from newest backward, keep as many as fit
  size_t droppedBytes = 0;
  {
    size_t totalBytes = 0;
    size_t firstKeep = 0;
    bool byteCapHit = false;
    for (size_t i = kept.size(); i > 0; --i) {
      size_t idx = i - 1;
      totalBytes += kept[idx].length() + 1; // +1 for newline
      if (totalBytes > QUEUE_MAX_SPIFFS_BYTES) {
        firstKeep = idx + 1;
        byteCapHit = true;
        break;
      }
    }
    if (byteCapHit && firstKeep > 0) {
      droppedBytes = firstKeep;
      kept.erase(kept.begin(), kept.begin() + firstKeep);
    }
  }

  // Rewrite (or delete if empty)
  if (kept.empty()) {
    SPIFFS.remove(QUEUE_FILE);
  } else {
    File wf = SPIFFS.open(QUEUE_FILE, FILE_WRITE);
    if (wf) {
      for (auto &ln : kept) wf.println(ln);
      wf.close();
    } else {
      Serial.println("trimSPIFFSQueue: rewrite failed to open");
    }
  }

  size_t totalDropped = droppedAge + droppedCount + droppedBytes;
  if (totalDropped) {
    Serial.printf("SPIFFS queue trimmed: dropped %u (age=%u count=%u bytes=%u), kept %u\n",
                  (unsigned)totalDropped, (unsigned)droppedAge,
                  (unsigned)droppedCount, (unsigned)droppedBytes,
                  (unsigned)kept.size());
    // Nothing trimmed here was ever sent: all of it is lost.
    queueDepthAdjust(-(long)totalDropped);
    droppedCountAdjust((long)totalDropped);
  }
}

/* Append one line to the SPIFFS queue. If adding the line would push the file
   past QUEUE_MAX_SPIFFS_BYTES, runs a trim pass first so the cap is enforced
   even when flushQueue hasn't had a chance to run (prolonged offline).
   CALLER MUST HOLD spiffsMutex. */
bool appendToSPIFFSQueue_locked(const String &line) {
  size_t currentSize = 0;
  if (SPIFFS.exists(QUEUE_FILE)) {
    File fr = SPIFFS.open(QUEUE_FILE, FILE_READ);
    if (fr) {
      currentSize = fr.size();
      fr.close();
    }
  }
  if (currentSize + line.length() + 1 > QUEUE_MAX_SPIFFS_BYTES) {
    Serial.printf("SPIFFS queue near cap (%u bytes); trimming before append\n", (unsigned)currentSize);
    trimSPIFFSQueue_locked();
  }

  File f = SPIFFS.open(QUEUE_FILE, FILE_APPEND);
  if (!f) {
    Serial.println("SPIFFS queue append failed to open");
    return false;
  }
  f.println(line);
  f.close();
  return true;
}

/* =============== queueAndSignal =============== */
/* The SPIFFS file is the single source of truth for unsent scans. A scan is
   appended here (durable across a power cut) and NetworkTask is woken to send
   it straight away; it only leaves the file once the server has accepted it.
   Called from FingerprintTask (Core 1).

   This replaced an in-memory queue that ran alongside the file: every online
   scan was POSTed twice (once from memory, again on the next file flush), and
   flushQueue() rewrote the file after its sends, clobbering any scan appended
   while it was busy. */
void queueAndSignal(const String &payloadJson) {
  xSemaphoreTake(spiffsMutex, portMAX_DELAY);
  bool persisted = appendToSPIFFSQueue_locked(payloadJson);
  xSemaphoreGive(spiffsMutex);
  if (persisted) {
    Serial.println("[queue] Persisted to SPIFFS: " + payloadJson);
    queueDepthAdjust(1);
  }
  // Non-blocking: if NetworkTask is mid-flush the signal stays latched and is
  // picked up on its next loop.
  xSemaphoreGive(memQueueSem);
}

/* flushQueue: send every queued scan (NetworkTask, Core 0).
   Rotate-then-process: under the lock, rename QUEUE_FILE to
   QUEUE_INFLIGHT_FILE and release the lock at once, so FingerprintTask keeps
   appending new scans to a fresh QUEUE_FILE while the (slow) network sends
   run unlocked. Whatever still needs retrying is APPENDED back to QUEUE_FILE
   at the end -- never written over it -- so a scan taken mid-flush can't be
   lost. If power is cut mid-flush, recoverInflightQueue() merges the orphaned
   inflight file back on the next boot. */
void flushQueue() {
  if (WiFi.status() != WL_CONNECTED) return;

  xSemaphoreTake(spiffsMutex, portMAX_DELAY);
  if (!SPIFFS.exists(QUEUE_FILE)) {
    xSemaphoreGive(spiffsMutex);
    return;
  }
  bool renamed = SPIFFS.rename(QUEUE_FILE, QUEUE_INFLIGHT_FILE);
  xSemaphoreGive(spiffsMutex);
  if (!renamed) {
    Serial.println("flushQueue: rotate rename failed");
    return;
  }

  // No lock needed from here on for the inflight file: only this function
  // (and recoverInflightQueue(), before any task exists) touches it.
  std::vector<String> pending;
  size_t droppedStale = 0;
  long nowEpoch = rtc.now().unixtime();

  File f = SPIFFS.open(QUEUE_INFLIGHT_FILE, FILE_READ);
  if (f) {
    while (f.available()) {
      String ln = f.readStringUntil('\n');
      ln.trim();
      if (!ln.length()) continue;
      long ageSec = 0;
      bool parsed = parsePayloadAgeSec(ln, nowEpoch, ageSec);
      if (entryIsStale(ageSec, parsed)) { droppedStale++; continue; }
      pending.push_back(ln);
    }
    f.close();
  }
  if (droppedStale) {
    Serial.printf("flushQueue: dropped %u stale entries on read\n", (unsigned)droppedStale);
    queueDepthAdjust(-(long)droppedStale);
    droppedCountAdjust((long)droppedStale);
  }
  if (pending.empty()) {
    SPIFFS.remove(QUEUE_INFLIGHT_FILE);
    return;
  }

  Serial.printf("Flushing %u queued records\n", (unsigned)pending.size());
  std::vector<String> keep;
  for (size_t i = 0; i < pending.size(); i++) {
    const String &entry = pending[i];
    int httpCode = 0; String body;
    if (postJSONToUrl(entry, SUPABASE_URL, httpCode, body)) {
      Serial.println("flushQueue: sent OK");
      postScanVerdict(entry, true, httpCode, body);
      queueDepthAdjust(-1);
      continue;
    }
    if (isPermanentScanRejection(httpCode, body)) {
      Serial.printf("flushQueue: rejected for good (code=%d). Dropping: %s\n", httpCode, entry.c_str());
      appendScanLog(getRTCTimestamp() + " | DROPPED (HTTP " + String(httpCode) + ") | " + entry);
      postScanVerdict(entry, false, httpCode, body);
      queueDepthAdjust(-1);
      droppedCountAdjust(1);
      continue;
    }
    // A retryable failure (server down, wrong secret, network) will hit the
    // rest of the batch the same way. Stop here and keep everything left for
    // the next flush, instead of spending up to a minute of retries+timeouts
    // per queued scan.
    Serial.printf("flushQueue: send failed (code=%d). Keeping it and the %u after it.\n",
                  httpCode, (unsigned)(pending.size() - i - 1));
    // If a student is watching this scan's card, tell them now rather than
    // leaving CHECKING up until the timeout.
    postScanDeferred(entry);
    keep.insert(keep.end(), pending.begin() + i, pending.end());
    break;
  }

  // Re-append (not overwrite) whatever needs another try. appendToSPIFFSQueue_locked
  // enforces the byte cap as it goes, so a huge backlog can't overrun flash.
  if (!keep.empty()) {
    xSemaphoreTake(spiffsMutex, portMAX_DELAY);
    for (auto &ln : keep) appendToSPIFFSQueue_locked(ln);
    xSemaphoreGive(spiffsMutex);
    Serial.printf("flushQueue: re-queued %u records\n", (unsigned)keep.size());
  } else {
    Serial.println("Queue cleared.");
  }

  // Fully processed. A crash before this line just means recoverInflightQueue()
  // replays the batch on the next boot; the server de-duplicates by scan_id.
  SPIFFS.remove(QUEUE_INFLIGHT_FILE);
}

/* Boot crash-recovery: if power was cut while flushQueue() held the inflight
   file, merge it back into QUEUE_FILE so those scans are retried, not lost.
   Runs in setup() before any task exists, so no lock is needed. */
static void recoverInflightQueue() {
  if (!SPIFFS.exists(QUEUE_INFLIGHT_FILE)) return;
  Serial.println("Boot recovery: merging inflight queue into live queue");
  File inf = SPIFFS.open(QUEUE_INFLIGHT_FILE, FILE_READ);
  if (!inf) { SPIFFS.remove(QUEUE_INFLIGHT_FILE); return; }
  File live = SPIFFS.open(QUEUE_FILE, FILE_APPEND);
  if (!live) { inf.close(); return; }  // leave the inflight file for the next boot
  while (inf.available()) {
    String ln = inf.readStringUntil('\n');
    ln.trim();
    if (ln.length()) live.println(ln);
  }
  live.close();
  inf.close();
  SPIFFS.remove(QUEUE_INFLIGHT_FILE);
}

/* Boot only, after recoverInflightQueue(): seed the in-RAM queue counter from
   what's on disk. The one place the queue is counted by reading SPIFFS. */
static void seedQueueDepthFromDisk() {
  queueDepth = 0;
  if (!SPIFFS.exists(QUEUE_FILE)) return;
  File f = SPIFFS.open(QUEUE_FILE, FILE_READ);
  if (!f) return;
  while (f.available()) {
    String ln = f.readStringUntil('\n');
    ln.trim();
    if (ln.length()) queueDepth++;
  }
  f.close();
  Serial.printf("Queue depth at boot: %ld\n", queueDepth);
}

/* =================== OTA Update =================== */
/* Parse "MAJOR.MINOR.PATCH"; true only if `latest` is strictly newer than
   `current`. If either string can't be parsed, fall back to "differs", so a
   legitimate update is never blocked by a parsing quirk. */
bool otaIsNewer(const String &latest, const String &current) {
  int lM = 0, lm = 0, lp = 0, cM = 0, cm = 0, cp = 0;
  int ln = sscanf(latest.c_str(), "%d.%d.%d", &lM, &lm, &lp);
  int cn = sscanf(current.c_str(), "%d.%d.%d", &cM, &cm, &cp);
  if (ln < 1 || cn < 1) return latest != current;
  if (lM != cM) return lM > cM;
  if (lm != cm) return lm > cm;
  return lp > cp;
}

/* Asks firmware-latest for a newer build and, if there is one, flashes it
   and reboots. Returns true when the question is settled for this boot (the
   server answered, whatever happened next), false when it got no answer
   (link or TLS failure, 5xx, 429, WiFi gone) and should be asked again --
   see loop(). A failed download is settled: the device keeps its firmware
   and tries again on its next boot, as before. */
bool checkAndApplyOTA() {
  if (WiFi.status() != WL_CONNECTED) return false;

  Serial.println("OTA: Checking for update...");
  String binUrl = "";

  // === Scope 1: ask the server — freed completely before download begins ===
  // firmware-latest names the newest <SYSTEM_TYPE>-v<version>.bin in the
  // private `firmware` Storage bucket and hands back a short-lived signed URL
  // for it. The function checks x-device-secret (postJSONToUrl sends this
  // device's key) like the other device functions; without a key there is
  // no check at all (-3, asked again later).
  {
    JsonDocument req;
    req["system_type"] = SYSTEM_TYPE;
    req["version"]     = FIRMWARE_VERSION;
    String reqBody;
    serializeJson(req, reqBody);

    int code = 0;
    String body;
    if (!postJSONToUrl(reqBody, FIRMWARE_LATEST_URL, code, body)) {
      Serial.printf("OTA: firmware-latest returned %d\n", code);
      // Any other 4xx (401: the server doesn't accept this device's key) will
      // get the same answer again; asking again only helps when there wasn't one.
      return code > 0 && code < 500 && code != 429;
    }

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, body);
    if (err) { Serial.printf("OTA: JSON parse failed: %s\n", err.c_str()); return true; }

    String latestTag = doc["tag_name"] | "";
    if (latestTag.length() == 0) { Serial.println("OTA: No firmware published."); return true; }

    // Check this release belongs to this variant
    String expectedPrefix = String(SYSTEM_TYPE) + "-v";
    if (!latestTag.startsWith(expectedPrefix)) {
      Serial.printf("OTA: Release tag '%s' is not for this variant. Skipping.\n", latestTag.c_str());
      return true;
    }

    // Strip prefix to get bare version e.g. "1.1.6"
    String latestVersion = latestTag.substring(expectedPrefix.length());

    Serial.printf("OTA: Current=%s  Latest=%s\n", FIRMWARE_VERSION, latestVersion.c_str());
    // Only a strictly newer version: a mistagged "latest" release must not
    // silently DOWNGRADE every device (the old check flashed anything that
    // merely differed).
    if (!otaIsNewer(latestVersion, FIRMWARE_VERSION)) {
      Serial.println("OTA: No newer firmware available.");
      return true;
    }

    binUrl = doc["url"] | "";
    // body and doc destroyed here as scope exits
  }

  if (binUrl.length() == 0) { Serial.println("OTA: No download URL in response"); return true; }

  // A newer build is up. After a school-wide power cut, or the router coming
  // back, every device asks at the same moment; a random wait spreads their
  // downloads (~1.2 MB each) over the school's connection. Scanning carries
  // on meanwhile, and the signed URL stays valid for 10 minutes.
  uint32_t jitterMs = esp_random() % OTA_DOWNLOAD_JITTER_MS;
  Serial.printf("OTA: waiting %ums before downloading\n", (unsigned)jitterMs);
  delay(jitterMs);
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("OTA: WiFi dropped before the download; will ask again");
    return false;
  }

  Serial.printf("OTA: Downloading from %s\n", binUrl.c_str());
  Serial.printf("OTA: Free heap before download: %u bytes\n", esp_get_free_heap_size());

  otaInProgress = true;
  // checkAndApplyOTA() runs from loop() (loopTask), a different task from
  // FingerprintTask, so it posts to the mailbox and FingerprintTask -- whose
  // render loop keeps running during OTA -- draws it.
  postDisplayState(TIER_TAKEOVER, 0, "OTA UPDATE", "Starting...", "Do not unplug");
  delay(600); // give FingerprintTask time to set the LED before download blocks

  // === Scope 2: Redirect resolution ===
  {
    WiFiClientSecure redirectClient;
    redirectClient.setCACert(ROOT_CA_BUNDLE);
    HTTPClient redirectHttp;
    redirectHttp.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    redirectHttp.setTimeout(15000);
    redirectHttp.setUserAgent("ESP32-Attendance/1.0");
    if (redirectHttp.begin(redirectClient, binUrl)) {
      int rCode = redirectHttp.GET();
      if (rCode == 301 || rCode == 302) {
        String location = redirectHttp.getLocation();
        if (location.length()) {
          Serial.printf("OTA: Redirect -> %s\n", location.c_str());
          binUrl = location;
        }
      }
      redirectHttp.end();
    }
    // redirectClient destroyed here
  }

  // === Scope 3: Binary download and flash ===
  {
    WiFiClientSecure binClient;
    binClient.setCACert(ROOT_CA_BUNDLE);
    HTTPClient binHttp;
    binHttp.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
    binHttp.setTimeout(60000);
    binHttp.setUserAgent("ESP32-Attendance/1.0");

    if (!binHttp.begin(binClient, binUrl)) {
      Serial.printf("OTA: Failed to begin binary download. Free heap: %u\n", esp_get_free_heap_size());
      otaInProgress = false;
      clearDisplayState(TIER_TAKEOVER);
      return true;
    }
    int binCode = binHttp.GET();
    if (binCode != HTTP_CODE_OK) {
      Serial.printf("OTA: Binary download returned %d\n", binCode);
      binHttp.end();
      otaInProgress = false;
      clearDisplayState(TIER_TAKEOVER);
      return true;
    }

    int contentLen = binHttp.getSize();
    Serial.printf("OTA: Binary size = %d bytes\n", contentLen);

    if (!Update.begin(contentLen > 0 ? contentLen : UPDATE_SIZE_UNKNOWN)) {
      Serial.printf("OTA: Update.begin failed, error: %s\n", Update.errorString());
      binHttp.end();
      otaInProgress = false;
      clearDisplayState(TIER_TAKEOVER);
      return true;
    }

    // Progress on screen through Update's own hook, alongside the untouched
    // writeStream() call -- this function is the one place a fault isn't
    // remotely recoverable, so the download/flash path itself stays as is.
    Update.onProgress([](size_t done, size_t total) {
      static unsigned long lastUiMs = 0;
      unsigned long now = millis();
      if (now - lastUiMs < 500 && done < total) return;  // throttled; always show the final tick
      lastUiMs = now;
      char progress[12];
      if (total > 0) snprintf(progress, sizeof(progress), "%d%%", (int)(100ULL * done / total));
      else           snprintf(progress, sizeof(progress), "%uKB", (unsigned)(done / 1024));
      postDisplayState(TIER_TAKEOVER, 0, "OTA UPDATE", progress, "Do not unplug");
    });
    WiFiClient *stream = binHttp.getStreamPtr();
    size_t written = Update.writeStream(*stream);
    Serial.printf("OTA: Written %u / %d bytes\n", written, contentLen);
    binHttp.end();

    if (Update.end()) {
      if (Update.isFinished()) {
        Serial.println("OTA: Update complete! Rebooting...");
        postDisplayState(TIER_TAKEOVER, 0, "OTA UPDATE", "100%", "Rebooting...");
        setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_GREEN);
        delay(1500);
        ESP.restart();
      } else {
        Serial.println("OTA: Update did not finish correctly.");
      }
    } else {
      Serial.printf("OTA: Update.end error: %s\n", Update.errorString());
    }
  }

  otaInProgress = false;
  clearDisplayState(TIER_TAKEOVER);
  return true;
}
/* =================== End OTA =================== */

/* Watchdog reboots must never interrupt a firmware download or a fingerprint
   enrollment (a student mid-press). */
bool safeToReboot() {
  return !otaInProgress && !enrollmentJobPending && !enrollmentBusy;
}

/* NetworkTask: keep the status screens in step with reality. The offline
   banner (Tier 3) is up whenever scans can't get through -- link down, or
   link up with the server not answering; the blocked screen (Tier 2) shows
   the most serious setup problem, if any. Both setters dedupe. */
void updateStatusScreens() {
  static bool degradedShown = false;
  const bool linkUp = (WiFi.status() == WL_CONNECTED);
  bool reachable = true; int fails = 0; unsigned long lastOk = 0;
  getNetHealth(reachable, fails, lastOk);
  const bool degraded = !linkUp || !reachable;
  if (degraded && !degradedShown)      postDisplayState(TIER_DEGRADED, 0, "", "", "");
  else if (!degraded && degradedShown) clearDisplayState(TIER_DEGRADED);
  degradedShown = degraded;

  taskENTER_CRITICAL(&netHealthMux);
  const bool authRejected = serverAuthRejected;
  taskEXIT_CRITICAL(&netHealthMux);
  setBlockedReason(sensorMissing              ? BLOCKED_NO_SENSOR
                   : !hasDeviceKey()          ? BLOCKED_NO_KEY
                   : authRejected             ? BLOCKED_AUTH
                   : CLASS_NAME.length() == 0 ? BLOCKED_NO_CLASS
                   :                            BLOCKED_NONE);
}

/* =================== NetworkTask (Core 0) =================== */
/* Waits for FingerprintTask's "scan queued" signal (queueAndSignal) or the
   periodic 15 s tick, then flushes the SPIFFS queue. Also owns NTP sync,
   WiFi reconnects, and offline queue trimming. */
void NetworkTask(void *pvParameters) {
  const TickType_t flushIntervalTicks = pdMS_TO_TICKS(15000); // 15s
  esp_task_wdt_delete(NULL); // this task does long HTTP calls; remove from watchdog
  static bool rtcSynced = false;

  updateStatusScreens();
  // On boot, flush any SPIFFS-queued records immediately without waiting for the interval.
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("NetworkTask: boot flush — sending any queued records.");
    flushQueue();
    flushEnrollReports();
  }

  for (;;) {
    updateStatusScreens();
    // pdTRUE = a scan was just queued; pdFALSE = the 15 s tick. Either way, flush.
    xSemaphoreTake(memQueueSem, flushIntervalTicks);
    // Swallow signals that stacked up while the last flush was running --
    // the flush below sends everything in the file regardless.
    while (xSemaphoreTake(memQueueSem, 0) == pdTRUE) {}

    const bool linkUp = (WiFi.status() == WL_CONNECTED);
    bool reachable = true; int netFails = 0; unsigned long lastOkMs = 0;
    if (linkUp) getNetHealth(reachable, netFails, lastOkMs);
    static unsigned long lastReassocMs      = 0;
    static unsigned long unreachableSinceMs = 0;

    if (linkUp && reachable) {
      unreachableSinceMs = 0;
      // Scans first: a student may be watching the screen for this one's
      // verdict. The clock sync below can take 2-12 s (2 s settle + up to
      // 10 s NTP wait) and used to run first after every reconnect, so the
      // first scan back missed its verdict window. The RTC keeps time
      // meanwhile; a few seconds' delay in resyncing doesn't matter.
      flushQueue();
      flushEnrollReports();
      if (!rtcSynced) {
        configTime(0, 0, "pool.ntp.org", "time.nist.gov");
        vTaskDelay(pdMS_TO_TICKS(2000));
        syncRTCFromNTP();
        rtcSynced = true;
      }
    } else if (linkUp && !reachable) {
      // Associated, but the server won't answer -- a wedged TLS/socket stack,
      // a stale lease, or a filtering middlebox. Keep trying (the next POST
      // that gets an answer clears this), and escalate.
      rtcSynced = false;
      const unsigned long now = millis();
      if (unreachableSinceMs == 0) unreachableSinceMs = now;

      flushQueue();
      flushEnrollReports();

      // Step 1: force a fresh association now and then -- often clears a
      // half-wedged supplicant or stale DHCP lease without a reboot.
      if (now - lastReassocMs > NET_REASSOC_INTERVAL_MS) {
        lastReassocMs = now;
        Serial.printf("NetworkTask: server unreachable (%d fails) -- forcing WiFi re-associate\n", netFails);
        WiFi.disconnect(true);
        vTaskDelay(pdMS_TO_TICKS(1000));
        WiFi.begin(wifiSSID.c_str(), wifiPASS.c_str());
      }

      // Step 2: a live link with no answer for NET_REBOOT_AFTER_MS means the
      // network stack is wedged; only a reboot clears it. Nothing is lost --
      // the queue is on flash. Never mid-OTA or mid-enrollment.
      const bool tooLong = (lastOkMs != 0 && now - lastOkMs > NET_REBOOT_AFTER_MS) ||
                           (now - unreachableSinceMs > NET_REBOOT_AFTER_MS);
      if (tooLong && safeToReboot()) {
        Serial.println("NetworkTask: server unreachable too long -- rebooting to clear the network stack");
        vTaskDelay(pdMS_TO_TICKS(200));
        ESP.restart();
      }
    } else {
      // The WiFi link itself is down.
      rtcSynced = false;
      unreachableSinceMs = 0;
      Serial.println("NetworkTask: WiFi not connected; attempting reconnect");
      //(full reconnect cycle so it re-scans all APs):
      WiFi.disconnect(true);
      vTaskDelay(pdMS_TO_TICKS(1000));
      WiFi.begin(wifiSSID.c_str(), wifiPASS.c_str());

      // While offline, flushQueue isn't running so age-based trimming
      // wouldn't otherwise happen. Run a periodic SPIFFS trim to keep
      // flash healthy across long WiFi outages.
      static unsigned long lastSPIFFSTrimMs = 0;
      unsigned long nowMs = millis();
      if (lastSPIFFSTrimMs == 0 ||
          (nowMs - lastSPIFFSTrimMs) > QUEUE_SPIFFS_TRIM_INTERVAL_MS) {
        lastSPIFFSTrimMs = nowMs;
        xSemaphoreTake(spiffsMutex, portMAX_DELAY);
        trimSPIFFSQueue_locked();
        xSemaphoreGive(spiffsMutex);
      }
    }

    // Heap watch: a heap so fragmented that the largest free block can't hold
    // a TLS session is an unrecoverable HTTPS wedge -- reboot out of it.
    {
      static unsigned long lastHeapCheckMs = 0;
      const unsigned long now = millis();
      if (now - lastHeapCheckMs > 60000UL) {
        lastHeapCheckMs = now;
        const size_t largest = ESP.getMaxAllocHeap();
        Serial.printf("Heap: free=%u largest=%u\n", (unsigned)esp_get_free_heap_size(), (unsigned)largest);
        // 5-minute grace after boot: a real fragmentation wedge takes hours
        // to build, and a device that merely boots tight must not loop.
        if (largest < NET_MIN_LARGEST_BLOCK && now > 300000UL && safeToReboot()) {
          Serial.println("NetworkTask: heap too fragmented for TLS -- rebooting");
          vTaskDelay(pdMS_TO_TICKS(200));
          ESP.restart();
        }
      }
    }
  }
  vTaskDelete(NULL);
}

/* =================== EnrollmentTask (polls Supabase) =================== */
void EnrollmentTask(void *pvParameters) {
  (void) pvParameters;
  esp_task_wdt_delete(NULL);
  for (;;) {
    if (WiFi.status() == WL_CONNECTED && CLASS_NAME.length() > 0) {
      Serial.println("EnrollmentTask: polling for enrollment job...");
      JsonDocument reqDoc;
      reqDoc["class_name"] = CLASS_NAME;
      String payload;
      serializeJson(reqDoc, payload);
      int code = 0; String body = "";
      postJSONToUrl(payload, ENROLL_GET_URL, code, body);
      Serial.printf("EnrollmentTask: HTTP %d body=%s\n", code, body.c_str());

      // Job fields are read from the nested "job" object, not searched for
      // across the whole body -- the old hand-rolled parser took the first
      // "id"/"fid" it found anywhere, so any new top-level key could shadow a
      // job field of the same name.
      JsonDocument doc;
      JsonObject jobObj;
      if (code >= 200 && code < 300 && body.length()) {
        DeserializationError err = deserializeJson(doc, body);
        if (err) Serial.printf("EnrollmentTask: JSON parse failed: %s\n", err.c_str());
        else jobObj = doc["job"].as<JsonObject>();
      }
      if (!jobObj.isNull()) {
        EnrollJob job;
        job.id           = jobObj["id"]          | "";
        job.command      = jobObj["command"]     | "";
        job.fingerSlot   = jobObj["finger_slot"] | "";
        job.studentId    = jobObj["student_id"]  | "";
        job.uniqueId     = jobObj["sid"]         | "";
        job.name         = jobObj["fullname"]    | "";
        job.requestedFid = jobObj["fid"]         | 0;
        job.deleteFid    = jobObj["delete_fid"]  | 0;
        job.allowOverwrite = jobObj["allow_overwrite"] | false;
        job.redelivered    = jobObj["redelivered"]     | false;

        if (job.id.length() > 0 && job.command.length() > 0) {
          xSemaphoreTake(enrollMutex, portMAX_DELAY);
          currentEnrollJob = job;
          enrollmentJobPending = true;
          xSemaphoreGive(enrollMutex);
          Serial.printf("EnrollmentTask: job queued id=%s cmd=%s fid=%d slot=%s uid=%s\n",
                        job.id.c_str(), job.command.c_str(), job.requestedFid,
                        job.fingerSlot.c_str(), job.uniqueId.c_str());
          xSemaphoreGive(enrollSem);
          vTaskDelay(pdMS_TO_TICKS(ENROLL_POLL_FAST_MS));
          continue;
        }
      }
    } else {
      Serial.println("EnrollmentTask: WiFi not connected or no CLASS_NAME; skipping poll");
    }

    vTaskDelay(pdMS_TO_TICKS(enrollmentJobPending ? ENROLL_POLL_FAST_MS : ENROLL_POLL_MS));
  }
  vTaskDelete(NULL);
}

/* =================== FingerprintTask (Core 1) =================== */
void FingerprintTask(void *pvParameters) {
  (void) pvParameters;
  const unsigned long feedbackDuration = 600; // ms (green or red hold)

  for (;;) {
    // Pick up a verdict for the live scan card before rendering, so it shows
    // in this same iteration.
    checkScanVerdict();
    // This task owns the display. Cheap no-op unless something changed.
    renderDisplayIfDirty();

    // If OTA is running, hold red breathing and wait
    if (otaInProgress) {
      setSensorLED(FINGERPRINT_LED_BREATHING, 15, FINGERPRINT_LED_RED);
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }

    // An armed master confirmation expires at its deadline even if no other
    // finger ever arrives -- checked every loop, not only on the next scan.
    if (masterConfirmArmed && (long)(millis() - masterConfirmDeadlineMs) > 0) {
      masterConfirmArmed = false;
      Serial.println("Master confirm timed out (no second scan within 8s).");
      pendingScanId = "";
      postDisplayState(TIER_INTERACTION, 1500, "CANCELLED", "Setup not opened", "");
      renderDisplayIfDirty();
    }

    // show ready (blue or purple depending on WiFi state); steady yellow
    // while a master confirmation is armed
    if (masterConfirmArmed) setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_YELLOW);
    else showReadyState();

    // If an enrollment job is pending from server, process it
    if (xSemaphoreTake(enrollSem, 0) == pdTRUE) {
      if (enrollmentJobPending) {
        xSemaphoreTake(enrollMutex, portMAX_DELAY);
        EnrollJob job = currentEnrollJob;
        enrollmentBusy = true;  // set before clearing pending: no gap a watchdog reboot could slip into
        enrollmentJobPending = false;
        xSemaphoreGive(enrollMutex);

        Serial.printf("Processing enroll job id=%s cmd=%s slot=%s\n", job.id.c_str(), job.command.c_str(), job.fingerSlot.c_str());
        if (job.command == "register") {
          enrollment_doRegister(job, "student");
        } else if (job.command == "register-master") {
          enrollment_doRegister(job, "master");
        } else if (job.command == "delete") {
          enrollment_doDeleteStudentFinger(job);
        } else if (job.command == "delete-master") {
          if (job.requestedFid > 0) enrollment_doDeleteByFid(job, job.requestedFid);
          else if (job.uniqueId.length()) enrollment_doDeleteByUnique(job);
          else reportEnrollUpdate(job.id, "failed", -1, "no-id-specified", job.fingerSlot, job.studentId);
        } else if (job.command == "clearall") {
          Serial.println("Performing clearAll on sensor and local map");
          int rc = finger.emptyDatabase();
          if (rc == FINGERPRINT_OK) {
            clearAllFidMap();
            // No on-device confirmation (the admin already confirmed in the
            // dashboard), but a long notice given the scale of it.
            enrollCard(5000, "ERASED", "All fingerprints", "");
            reportEnrollUpdate(job.id, "completed", 0, "", "", "");
          } else {
            Serial.printf("emptyDatabase returned %d\n", rc);
            enrollCard(5000, "ERASE FAIL", "Sensor error " + String(rc), "");
            reportEnrollUpdate(job.id, "failed", 0, String(rc), "", "");
          }
        } else {
          reportEnrollUpdate(job.id, "failed", -1, "unknown-cmd", "", "");
        }
        enrollmentBusy = false;
      }
    }

    // Normal scan behavior
    int fid = fingerSearch();
    // Any real finger contact (match, no match, or a read error) wakes the
    // panel; -1 is "no finger", the idle polling case.
    if (fid != -1) noteDisplayActivity();
    if (fid > 0) {
      // matched -> immediate green feedback, then back to ready color
      Serial.print("Fingerprint matched ID: "); Serial.println(fid);

      String mapped = fidMap[fid];
      String role = fidMapRole[fid];
      role.toLowerCase();  // normalize for safety

      // Master-finger confirmation. Evaluated BEFORE the cooldown gate: the
      // first press stamps nothing, but if it did, the 60 s attendance
      // cooldown would swallow the confirming second press. Master presses
      // never touch the cooldown bookkeeping -- they aren't attendance.
      if (masterConfirmArmed) {
        masterConfirmArmed = false;
        if (fid == masterConfirmFid) {
          Serial.println("Master confirmed: launching WiFi captive portal.");
          pendingScanId = "";
          postDisplayState(TIER_INTERACTION, 1000, "CONFIRMED", "Starting setup", "");
          renderDisplayIfDirty();
          for (int i = 0; i < 5; i++) {
            setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_YELLOW);
            vTaskDelay(120 / portTICK_PERIOD_MS);
            setSensorLED(FINGERPRINT_LED_OFF, 0, 0);
            vTaskDelay(120 / portTICK_PERIOD_MS);
          }
          startCaptivePortal(); // blocks until credentials saved or idle timeout, then restarts
          continue;
        }
        // A different finger cancels; it is then processed normally below.
        Serial.println("Master confirm cancelled: different finger scanned.");
      }

      if (role == "master") {
        // First press: arm instead of acting. Steady yellow (see the top of
        // this loop) until the second press or the window runs out.
        masterConfirmArmed = true;
        masterConfirmFid = fid;
        masterConfirmDeadlineMs = millis() + MASTER_CONFIRM_MS;
        Serial.println("Master scanned: scan the same finger again within 8s to open setup.");
        setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_YELLOW);
        pendingScanId = "";
        // Timebox a touch longer than the 8 s window, so the CANCELLED card
        // posted at the deadline (top of loop) always wins over a silent
        // fall-back to idle.
        postDisplayState(TIER_INTERACTION, MASTER_CONFIRM_MS + 500, "CONFIRM?", "Scan again to", "open setup");
        renderDisplayIfDirty();
        // The confirmation must be a second, deliberate press: a finger
        // simply left resting on the sensor would otherwise match again on
        // the very next read and "confirm" itself.
        waitForFingerLift(3000);
        continue;
      }

      // --- Cooldown check ---
      unsigned long nowMs = millis();
      if (fidEverScanned[fid] && (nowMs - lastScanMillis[fid] < SCAN_COOLDOWN_MS)) {
          unsigned long remaining = (SCAN_COOLDOWN_MS - (nowMs - lastScanMillis[fid])) / 1000;
          Serial.printf("Cooldown: fid=%d, %lus remaining. Ignoring scan.\n", fid, remaining);
          // Every card that doesn't start its own verdict watch cancels the
          // previous one: a late verdict for an older scan must not
          // overwrite this newer card.
          pendingScanId = "";
          postDisplayState(TIER_INTERACTION, 1500, "COOLDOWN",
                           resolveScanCardName(fidMapName[fid], mapped), String(remaining) + "s left");
          // Draw now, in step with the LED -- not ~600 ms later at the top of
          // the next loop. (postDisplayState itself never draws: Core 0 calls it too.)
          renderDisplayIfDirty();
          vTaskDelay(600 / portTICK_PERIOD_MS);
          showReadyState();
          vTaskDelay(10 / portTICK_PERIOD_MS);
          String logEntry = getRTCTimestamp() + " | fid=" + String(fid) + " | COOLDOWN | id=" + fidMap[fid];
          appendScanLog(logEntry);
          continue;
      }
      lastScanMillis[fid] = nowMs;
      fidEverScanned[fid] = true;
      // --- End cooldown check ---

      if (mapped.length()) {
        // Every non-master mapping is a student (the dashboard only enrolls
        // students and masters; the old "teacher" payload was never accepted
        // by log-attendance).
        String studentId = mapped;
        setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_GREEN);
        String scanId = makeScanId(studentId);
        String studentName = fidMapName[fid];
        String ts = getRTCTimestamp();
        // serializeJson writes compact JSON (no spaces), which
        // parsePayloadAgeSec relies on when it scans queued lines for
        // "timestamp":" -- keep it compact.
        JsonDocument doc;
        doc["type"]      = "student";
        doc["sid"]       = studentId;
        doc["scan_id"]   = scanId;
        doc["timestamp"] = ts;
        String payload;
        serializeJson(doc, payload);

        // Two-phase card: "CHECKING" now, replaced by the server's verdict
        // (checkScanVerdict) or, after SCAN_VERDICT_WAIT_MS, by SAVED. When the device
        // already knows no answer can come (offline / server unreachable /
        // no device key yet), say "SAVED" instead of promising a confirmation.
        String cardName = resolveScanCardName(studentName, studentId);
        bool reachable = true; int fails = 0; unsigned long lastOk = 0;
        getNetHealth(reachable, fails, lastOk);
        if (!hasDeviceKey()) {
          pendingScanId = "";
          postDisplayState(TIER_INTERACTION, 1500, "SAVED", cardName, "No key");
        } else if (WiFi.status() == WL_CONNECTED && reachable) {
          pendingScanId = scanId;
          pendingScanName = cardName;
          pendingScanStartMs = millis();
          pendingScanDeadlineMs = pendingScanStartMs + SCAN_VERDICT_WAIT_MS;
          // Stays up until checkScanVerdict() replaces it with the verdict or,
          // at the deadline, SAVED; the extra 500 ms is only a backstop.
          postDisplayState(TIER_INTERACTION, SCAN_VERDICT_WAIT_MS + 500, "CHECKING", cardName, "");
        } else {
          pendingScanId = "";
          postDisplayState(TIER_INTERACTION, 1500, "SAVED", cardName,
                           WiFi.status() == WL_CONNECTED ? "No server" : "Offline");
        }
        renderDisplayIfDirty();

        // Queue first, then hold the green LED: the POST (and so the verdict)
        // starts ~600 ms sooner than when this came after the delay.
        queueAndSignal(payload);
        vTaskDelay(feedbackDuration / portTICK_PERIOD_MS);
        showReadyState();
        appendScanLog(getRTCTimestamp() + " | fid=" + String(fid) + " | SENT_STUDENT | id=" + studentId + " | name=" + studentName);
        vTaskDelay(200 / portTICK_PERIOD_MS);
      } else {
        Serial.printf("Matched fingerID %d but no mapping configured. Ignoring.\n", fid);
        setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_RED);
        pendingScanId = "";
        postDisplayState(TIER_INTERACTION, 1500, "NOT MAPPED", "See admin", "");
        renderDisplayIfDirty();
        vTaskDelay(feedbackDuration / portTICK_PERIOD_MS);
        showReadyState();
        appendScanLog(getRTCTimestamp() + " | fid=" + String(fid) + " | NO_MAPPING");
        vTaskDelay(100 / portTICK_PERIOD_MS);
      }
    } else if (fid == -1) {
      // no finger present -> short delay to be responsive
      vTaskDelay(20 / portTICK_PERIOD_MS);
    } else if (fid == -4) {
      // scanned but no match: steady red for feedbackDuration, then ready color
      Serial.println("No match - showing steady red briefly");
      setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_RED);
      pendingScanId = "";
      postDisplayState(TIER_INTERACTION, 1500, "NO MATCH", "Try again", "");
      renderDisplayIfDirty();
      vTaskDelay(feedbackDuration / portTICK_PERIOD_MS);
      showReadyState();
      appendScanLog(getRTCTimestamp() + " | fid=" + String(fid) + " | NO_MATCH");
      vTaskDelay(100 / portTICK_PERIOD_MS); // brief debounce

    } else {
      // other error: show red briefly then ready color (but keep short)
      setSensorLED(FINGERPRINT_LED_ON, 0, FINGERPRINT_LED_RED);
      pendingScanId = "";
      postDisplayState(TIER_INTERACTION, 1500, "SCAN ERROR", "Try again", "");
      renderDisplayIfDirty();
      vTaskDelay(200 / portTICK_PERIOD_MS);
      showReadyState();
    }

    vTaskDelay(10 / portTICK_PERIOD_MS);
  }

  vTaskDelete(NULL);
}

/* =================== Setup & main =================== */
void setup() {
  Serial.begin(115200);
  delay(200);

  // I2C + display first: the screen is most useful during the slow parts of
  // boot (the up-to-15 s WiFi connect, the first-boot setup portal), when the
  // sensor LED isn't under our control yet. The RTC shares this bus.
  Wire.begin(21, 22);
  displayAvailable = OLED_BEGIN();
  if (displayAvailable) {
    // begin() switches the panel on over whatever its RAM held at power-up
    // (noise) -- blank it straight away.
    display.clearDisplay();
    display.display();
  } else {
    Serial.println("OLED not found -- continuing without display.");
  }

  memQueueSem = xSemaphoreCreateBinary();
  spiffsMutex = xSemaphoreCreateMutex();
  enrollMutex = xSemaphoreCreateMutex();
  enrollSem = xSemaphoreCreateBinary();
  displayMutex = xSemaphoreCreateMutex();
  if (!memQueueSem || !spiffsMutex || !enrollMutex || !enrollSem || !displayMutex) {
    Serial.println("Failed to create RTOS primitives");
    // Draw directly, bypassing the mailbox: displayMutex may be the very thing
    // that failed, and no task exists yet to draw a post. Single-threaded
    // here, so a direct draw is safe.
    if (displayAvailable) {
      display.clearDisplay();
      display.setTextColor(OLED_WHITE);
      display.setTextSize(2);
      display.setCursor(0, 0);
      display.print("INIT FAIL");
      display.setTextSize(1);
      display.setCursor(0, 24);
      display.print("RTOS error");
      display.display();
    }
    while (1) delay(1000);
  }

  if (!initFS()) Serial.println("SPIFFS failed");
  loadDeviceKey();         // before any task sends anything
  recoverInflightQueue();  // merge a flush interrupted by a power cut back into the queue
  seedQueueDepthFromDisk();

  if (!loadDeviceConfig()) {
    Serial.println("No device config found — identity will be set via captive portal.");
  } else {
    Serial.printf("Device identity: %s / %s\n", CLASS_ID.c_str(), CLASS_NAME.c_str());
  }
  showBootSplash();
  displayLastActivityMs = millis();

  // Load fid map
  loadFidMapFromFS();
  memset(lastScanMillis, 0, sizeof(lastScanMillis));
  memset(fidEverScanned, 0, sizeof(fidEverScanned));

  // WiFi connect — load from SPIFFS, portal on first boot only
  bool hasCreds = loadWiFiCreds();
  if (!hasCreds) {
    Serial.println("No WiFi credentials found. Launching captive portal...");
    setupFingerprint();
    startCaptivePortal();
  }

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(true);
  wifi_config_t conf;
  esp_wifi_get_config(WIFI_IF_STA, &conf);
  conf.sta.bssid_set = 0;
  esp_wifi_set_config(WIFI_IF_STA, &conf);
  WiFi.begin(wifiSSID.c_str(), wifiPASS.c_str());
  Serial.print("Connecting to WiFi");
  int tries = 0;
  while (WiFi.status() != WL_CONNECTED && tries < 30) { delay(500); Serial.print("."); tries++; }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\nWiFi connected");
    Serial.print("IP: "); Serial.println(WiFi.localIP());
  } else {
    Serial.println("\nWiFi failed — continuing in offline mode. Scan master finger to reconfigure.");
  }
  Serial.printf("Free heap at boot: %u bytes\n", esp_get_free_heap_size());

  // RTC init (Wire was started at the top of setup())
  initRTC();
  
  // time (optional)
  configTime(0, 0, "pool.ntp.org");

  if (WiFi.status() == WL_CONNECTED) {
    syncRTCFromNTP();
  }

  // fingerprint init
  setupFingerprint();

  // Create tasks
  // 10 KB (was 8 KB): this task now also renders the display (GFX text calls).
  BaseType_t ok1 = xTaskCreatePinnedToCore(FingerprintTask, "FingerprintTask", 10240, NULL, 1, &hFingerprint, 1);
  BaseType_t ok2 = xTaskCreatePinnedToCore(NetworkTask, "NetworkTask", 16384, NULL, 1, &hNetwork, 0);
  BaseType_t ok3 = xTaskCreatePinnedToCore(EnrollmentTask, "EnrollmentTask", 12288, NULL, 1, &hEnrollment, 0);
  if (ok1 != pdPASS || ok2 != pdPASS || ok3 != pdPASS) {
    Serial.println("Failed to create tasks");
    // Mailbox, not a direct draw: FingerprintTask may already be running
    // (if only a later task failed) and owns the panel. If it isn't, this
    // just isn't drawn -- Serial still says why.
    postDisplayState(TIER_TAKEOVER, 0, "INIT FAIL", "Task error", "");
    while (1) delay(1000);
  }

  Serial.println("Tasks created; main loop runs the OTA check");
}

/* OTA: one check per boot, made as soon as the device is online -- online
   meaning WiFi up and the server not known to be unreachable. A device that
   boots offline (WiFi down, the router still starting after a power cut)
   checks once it gets through instead of waiting for its next boot. Each
   spell online waits OTA_SETTLE_MS first, so the check doesn't pile a third
   TLS session onto the reconnect flush and the enrollment poll. A check that
   got no answer is retried every OTA_RETRY_MS while online, and at once on
   coming back online. Runs on loopTask, not NetworkTask, so scans keep
   flowing while a build downloads; the sensor and tasks are already up, so
   the OTA screen and LED work. */
/* USB serial commands (115200 baud, line ending Newline). loop() checks for
   them every second.
     SETKEY <64 hex>  store this device's key (the line the dashboard's Devices
                      page shows when it creates one)
     KEYINFO          whether a key is set, and its fingerprint
     CLEARKEY         remove the key (the device then sends nothing)
   The key itself is never printed, only its fingerprint. A wrong key isn't
   detectable here: the server answers 401 and the screen says AUTH FAIL. */
void handleSerialCommands() {
  static String line;
  while (Serial.available() > 0) {
    const char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c != '\n') {
      if (line.length() < 120) line += c;  // a line can't grow without bound
      continue;
    }
    String cmd = line;
    line = "";
    cmd.trim();
    if (cmd.length() == 0) continue;
    String word = cmd;
    const int space = word.indexOf(' ');
    if (space >= 0) word = word.substring(0, space);
    word.toUpperCase();

    if (word == "SETKEY") {
      String key = space >= 0 ? cmd.substring(space + 1) : "";
      key.trim();
      key.toLowerCase();
      if (!isDeviceKey(key)) {
        Serial.println("SETKEY: expected 64 hex characters. Copy the whole line from the Devices page.");
        continue;
      }
      Preferences prefs;
      const bool saved = prefs.begin(KEY_NVS_NAMESPACE, false) &&
                         prefs.putString(KEY_NVS_NAME, key) == key.length();
      prefs.end();
      if (!saved) {
        Serial.println("SETKEY: could not save the key (NVS error). Nothing changed.");
        continue;
      }
      setDeviceKey(key.c_str());
      // A 401 for the previous key says nothing about this one. Wake
      // NetworkTask so the screen updates and queued scans go now.
      taskENTER_CRITICAL(&netHealthMux);
      serverAuthRejected = false;
      taskEXIT_CRITICAL(&netHealthMux);
      if (memQueueSem) xSemaphoreGive(memQueueSem);
      Serial.println("Key saved. Fingerprint: " + keyFingerprint(key.c_str()));
    } else if (word == "KEYINFO") {
      char key[DEVICE_KEY_LEN + 1];
      copyDeviceKey(key);
      if (key[0] == '\0') Serial.println("Device key: not set");
      else                Serial.println("Device key: set, fingerprint " + keyFingerprint(key));
    } else if (word == "CLEARKEY") {
      Preferences prefs;
      if (prefs.begin(KEY_NVS_NAMESPACE, false)) {
        prefs.remove(KEY_NVS_NAME);
        prefs.end();
      }
      setDeviceKey("");
      if (memQueueSem) xSemaphoreGive(memQueueSem);
      Serial.println("Key removed. The device sends nothing until SETKEY.");
    } else {
      Serial.println("Commands: SETKEY <key>, KEYINFO, CLEARKEY");
    }
  }
}

void loop() {
  handleSerialCommands();

  static bool          otaSettled  = false;  // firmware-latest answered this boot
  static bool          wasOnline   = false;
  static unsigned long onlineSince = 0;
  static bool          triedOnline = false;  // asked during this spell online
  static unsigned long lastTryMs   = 0;

  if (!otaSettled) {
    bool reachable = true; int fails = 0; unsigned long lastOk = 0;
    getNetHealth(reachable, fails, lastOk);
    const bool online = (WiFi.status() == WL_CONNECTED) && reachable;
    const unsigned long now = millis();
    if (online && !wasOnline) { onlineSince = now; triedOnline = false; }
    wasOnline = online;

    if (online && now - onlineSince >= OTA_SETTLE_MS &&
        (!triedOnline || now - lastTryMs >= OTA_RETRY_MS)) {
      triedOnline = true;
      lastTryMs = now;
      otaSettled = checkAndApplyOTA();
      if (!otaSettled) {
        Serial.printf("OTA: no answer; asking again in %lus or when back online\n", OTA_RETRY_MS / 1000UL);
      }
    }
  }
  delay(1000);
}

/* =================== END OF SKETCH =================== */