# Tracking setup

Both sites (meetunmute.com and app.meetunmute.com) load `track.js` first in `<head>`. It:

- sets Google Consent Mode defaults: ads and the Meta pixel are **off until "Accept all"**; analytics is **on by default for UK visitors only** (UK statistics exemption, Google signals off), and asks everyone else first;
- loads Google Tag Manager `GTM-5S3BGBG2`;
- shows the cookie banner, and keeps the choice in `um_consent` on `.meetunmute.com` (shared by both sites). "Cookie settings" in the website footer reopens it;
- keeps the visitor's first UTMs, click ids (`gclid`, `fbclid`, `rdt_cid`) and referrer in `um_ft` for 90 days. The app saves it once to `profiles.first_touch` when onboarding finishes.

`public/track.js` (app repo) and `track.js` (landing repo) are the same file: change both together.

## Events in the dataLayer

| Event | Where | Extra fields |
| --- | --- | --- |
| `cta_click` | Website: any click through to the app | `cta_text`, `cta_location` |
| `sign_up` | App: account created | `method` |
| `login` | App: signed in | `method` |
| `onboarding_complete` | App: profile set up | |
| `brief_built` | App: a meeting brief was generated | `files_attached` |
| `live_started` | App: Live listening started (activation) | |
| `upgrade_viewed` | App: the Pro upgrade message was shown | `feature` |
| `consent_update` | Both: consent applied or changed | `consent_choice` (`all` / `essential`) |

## Importing the Tag Manager container

1. Tag Manager → Admin → **Import container** → choose `docs/gtm-container-unmute.json` → workspace **Default** → **Merge**, "Rename conflicting tags".
2. Variables → open **GA4 Measurement ID** and **Meta Pixel ID** and replace the placeholders with your IDs.
3. Preview on meetunmute.com, accept cookies, click "Start Free Trial", sign up in the app, and check the tags fire.
4. Submit / publish.

What it contains:

- **GA4 - Google tag**: fires on Initialization (all pages); consent handled by Consent Mode.
- **GA4 - funnel event**: sends each funnel event above to GA4 with its fields.
- **Meta - base pixel**: fires only after "Accept all" (on every page load once accepted).
- **Meta - CompleteRegistration** (on `sign_up`), **Meta - Activated** (custom, on `live_started`), **Meta - CTA click** (custom, on `cta_click`); all require `ad_storage` consent.

## GA4 settings to check

- Admin → Data collection: **Google signals off**. This is what keeps UK analytics within the exemption.
- Data stream → Configure tag settings → **Configure your domains**: add `meetunmute.com` and `app.meetunmute.com`.
- Events → mark **sign_up** and **live_started** as key events.
- Custom definitions: register `cta_location`, `feature` and `files_attached` as event-scoped dimensions if you want them in reports.
