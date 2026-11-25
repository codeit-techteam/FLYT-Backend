# Android Device QA Checklist — Phase 3 & 4

**Status:** Manual — not executed in this hardening pass  
**Do not mark Phase 4 complete until this checklist is filled with real device results.**

## Devices

| Device | OS | Battery saver | Result | Notes |
|--------|----|---------------|--------|-------|
| Low-end | Android 11+ | Off | ☐ | |
| Mid | Android 13 | Off | ☐ | |
| Mid/high | Android 14+ | On | ☐ | |

## Network

| Scenario | Result | Notes |
|----------|--------|-------|
| Stable Wi-Fi | ☐ | |
| Stable mobile data | ☐ | |
| Slow / throttled | ☐ | |
| Intermittent | ☐ | |
| Wi-Fi ↔ mobile switch | ☐ | |
| Full offline then reconnect | ☐ | |

## Background GPS (Pilot)

| Scenario | Result | Notes |
|----------|--------|-------|
| Background 1 min | ☐ | |
| Background 5 min | ☐ | |
| Background 15 min | ☐ | |
| Screen locked | ☐ | |
| Swiped from recents | ☐ | |
| App reopened | ☐ | |
| Phone reboot + recover | ☐ | |
| Precise location denied | ☐ | |
| Background location denied | ☐ | |

## Dispatch / trip

| Scenario | Result | Notes |
|----------|--------|-------|
| Two pilots race accept | ☐ | |
| Offer timeout → next pilot | ☐ | |
| Customer cancel during accept | ☐ | |
| OTP wrong / expire / limit | ☐ | |
| Live map updates for customer | ☐ | |
| App kill mid-trip → recovery | ☐ | |

## Build under test

- EAS profile:
- App version / build number:
- `EXPO_PUBLIC_DEMO_MODE=false` confirmed: ☐
- API base URL:
- Tester:
- Date:
