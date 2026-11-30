/*
 * Unmute tracking: consent, Google Tag Manager and first-touch attribution.
 * The same file is used on meetunmute.com and app.meetunmute.com: keep them in step.
 *
 * Consent (Google Consent Mode v2):
 *  - Ads and the Meta pixel are off for everyone until the visitor accepts.
 *  - Analytics (GA4, no Google signals) runs by default for UK visitors only,
 *    under the UK's statistics exemption; everyone else must accept first.
 *  - The choice is kept in the "um_consent" cookie on .meetunmute.com, so it
 *    carries from the website into the app.
 *
 * window.unmuteTrack(event, params)  pushes a funnel event to the dataLayer
 * window.unmuteConsent.open()        shows the cookie choice again
 * window.unmuteFirstTouch()          the visitor's first UTMs / click ids, or null
 */
(function () {
  var GTM_ID = "GTM-5S3BGBG2";
  var CONSENT_COOKIE = "um_consent";   // "all" | "essential"
  var TOUCH_COOKIE = "um_ft";          // first touch, JSON
  var YEAR = 365 * 24 * 3600, TOUCH_TTL = 90 * 24 * 3600;
  var PRIVACY_URL = "https://meetunmute.com/privacy.html";

  var host = location.hostname;
  var domainAttr = /(^|\.)meetunmute\.com$/.test(host) ? "; domain=.meetunmute.com" : "";

  function getCookie(name) {
    var m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function setCookie(name, value, maxAge) {
    document.cookie = name + "=" + encodeURIComponent(value) + "; path=/; max-age=" + maxAge + "; SameSite=Lax" + domainAttr + (location.protocol === "https:" ? "; Secure" : "");
  }

  // ── Consent Mode defaults: must run before Tag Manager loads ──────────────
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;
  gtag("consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "denied", wait_for_update: 500 });
  gtag("consent", "default", { analytics_storage: "granted", region: ["GB"] });
  gtag("set", "ads_data_redaction", true);

  var choice = getCookie(CONSENT_COOKIE);
  function applyConsent(value) {
    // "essential" turns analytics off too, even for UK visitors: they said no
    var v = value === "all" ? "granted" : "denied";
    gtag("consent", "update", { ad_storage: v, ad_user_data: v, ad_personalization: v, analytics_storage: v });
    window.dataLayer.push({ event: "consent_update", consent_choice: value });
  }
  if (choice === "all" || choice === "essential") applyConsent(choice);

  // ── Google Tag Manager ────────────────────────────────────────────────────
  window.dataLayer.push({ "gtm.start": new Date().getTime(), event: "gtm.js" });
  var s = document.createElement("script");
  s.async = true;
  s.src = "https://www.googletagmanager.com/gtm.js?id=" + GTM_ID;
  (document.head || document.documentElement).appendChild(s);

  window.unmuteTrack = function (event, params) {
    var payload = { event: event };
    for (var k in params || {}) if (Object.prototype.hasOwnProperty.call(params, k)) payload[k] = params[k];
    window.dataLayer.push(payload);
  };

  // ── First touch: where this visitor first came from ───────────────────────
  // Kept by Unmute only, to see which channel brought each customer.
  var KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "gclid", "fbclid", "rdt_cid"];
  function readTouch() { try { return JSON.parse(getCookie(TOUCH_COOKIE) || "null"); } catch (e) { return null; } }
  if (!readTouch()) {
    var q = new URLSearchParams(location.search), touch = {}, any = false;
    KEYS.forEach(function (k) { var v = q.get(k); if (v) { touch[k] = v.slice(0, 150); any = true; } });
    var ref = "";
    try { ref = document.referrer && !/(^|\.)meetunmute\.com$/.test(new URL(document.referrer).hostname) ? new URL(document.referrer).hostname : ""; } catch (e) { ref = ""; }
    if (ref) { touch.referrer = ref.slice(0, 150); any = true; }
    if (any) {
      touch.landing_page = (location.hostname + location.pathname).slice(0, 150);
      touch.at = new Date().toISOString().slice(0, 10);
      setCookie(TOUCH_COOKIE, JSON.stringify(touch), TOUCH_TTL);
    }
  }
  window.unmuteFirstTouch = readTouch;

  // ── Website: clicks through to the app ("Try it free", "Sign in", pricing) ─
  if (!/^app\./.test(host)) {
    document.addEventListener("click", function (e) {
      var a = e.target && e.target.closest ? e.target.closest("a[href*='app.meetunmute.com']") : null;
      if (!a) return;
      var section = a.closest("section, header, nav, footer");
      var where = section ? (section.id || (section.className && String(section.className).split(" ")[0]) || section.tagName.toLowerCase()) : "page";
      window.unmuteTrack("cta_click", { cta_text: (a.textContent || "").trim().slice(0, 60), cta_location: where.slice(0, 40) });
    }, true);
  }

  // ── Cookie banner ─────────────────────────────────────────────────────────
  function closeBanner() { var b = document.getElementById("um-consent"); if (b) b.remove(); }
  function decide(value) { setCookie(CONSENT_COOKIE, value, YEAR); applyConsent(value); closeBanner(); }
  function showBanner() {
    if (document.getElementById("um-consent")) return;
    var bar = document.createElement("div");
    bar.id = "um-consent";
    bar.setAttribute("role", "dialog");
    bar.setAttribute("aria-label", "Cookie choices");
    bar.style.cssText = "position:fixed;left:16px;right:16px;bottom:16px;z-index:2147483000;max-width:560px;margin:0 auto;background:#1E1033;color:#fff;border-radius:14px;padding:16px 18px;box-shadow:0 10px 40px rgba(30,16,51,.35);font:14px/1.5 'Plus Jakarta Sans',system-ui,sans-serif;display:flex;flex-wrap:wrap;gap:12px;align-items:center";
    var text = document.createElement("p");
    text.style.cssText = "margin:0;flex:1 1 260px";
    text.appendChild(document.createTextNode("We use cookies to understand how Unmute is used and to measure our ads. "));
    var link = document.createElement("a");
    link.href = PRIVACY_URL; link.textContent = "Privacy policy"; link.style.cssText = "color:#C4B5FD";
    text.appendChild(link);
    var btns = document.createElement("div");
    btns.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
    function btn(label, primary, value) {
      var b = document.createElement("button");
      b.type = "button"; b.textContent = label;
      b.style.cssText = "cursor:pointer;border-radius:10px;padding:10px 14px;font:600 13px/1 inherit;min-height:40px;" + (primary ? "background:#fff;color:#3B0764;border:none" : "background:transparent;color:#fff;border:1px solid rgba(255,255,255,.4)");
      b.addEventListener("click", function () { decide(value); });
      return b;
    }
    btns.appendChild(btn("Essential only", false, "essential"));
    btns.appendChild(btn("Accept all", true, "all"));
    bar.appendChild(text); bar.appendChild(btns);
    document.body.appendChild(bar);
  }
  window.unmuteConsent = { open: showBanner, get: function () { return getCookie(CONSENT_COOKIE); } };
  if (!choice) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", showBanner);
    else showBanner();
  }
})();
