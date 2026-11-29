# Creator OS — Operating Modes Matrix (v2.2)

Creator OS enforces **three strictly independent operating mode axes** so manual workflows never break when optional AI or social API credentials are absent.

| Axis | Mode Option | Default | Status Without External Keys | Behavior & Guarantees |
| --- | --- | --- | --- | --- |
| **1. Content Assistance** | `MANUAL` | Yes | **Active & Full** | Full manual authoring for ideas, research citations, 8-beat scripts, storyboards, and metadata. Zero AI calls. |
| **1. Content Assistance** | `AI_GATEWAY` | No | **Locked (`NOT_CONFIGURED`)** | Visible in Settings and editors with honest status. Requires server-side `AI_PROVIDER_API_KEY` + explicit workspace owner opt-in + workspace kill switch off. Never produces fake AI text. |
| **2. Destination Metadata** | `MANUAL` | Yes | **Active & Full** | Per-platform titles, captions/descriptions, hashtags, tags/keywords, CTA, pinned comments, cover thumbnails, and privacy/publishing options editable anytime. |
| **2. Destination Metadata** | `AI_ASSISTED` | No | **Locked (`NOT_CONFIGURED`)** | Stored in a **separate field slot** from manual metadata. Switching modes never overwrites manual edits and preserves version history. |
| **3. Publishing Delivery** | `MANUAL_UPLOAD` | Yes | **Active & Full** | Always available on every destination regardless of AI or OAuth status. Generates platform-formatted **Manual Upload Handoff ZIP** (video + cover + copy sheets + checklist) and tracks `READY_FOR_MANUAL_UPLOAD` → `MANUALLY_PUBLISHED` with live URL receipt. |
| **3. Publishing Delivery** | `OFFICIAL_API` | No | **Locked (`Needs developer configuration`)** | Unlocked independently per platform (YouTube Shorts, Instagram Reels Professional, TikTok) only when server OAuth secrets are present, account is connected, and required scopes/account-type checks pass. TikTok enforces `SELF_ONLY` privacy until `TIKTOK_APP_AUDITED=true`. |

## Key Invariants (Verified in Automated Tests)
1. **No Silent Overwrites**: Switching metadata mode between `MANUAL` and `AI_ASSISTED` retains manual values verbatim (`domainLogic.test.ts`).
2. **Independent Delivery & Metadata**: Future `AI_ASSISTED` metadata can still be delivered via `MANUAL_UPLOAD` ZIP handoff.
3. **Per-Platform Isolation**: A failure or missing OAuth setup on one platform never blocks sibling platforms or manual upload handoffs (`v22.production.test.ts`).
4. **Provenance Integrity**: Every analytics snapshot, insight, and comment displays its exact provenance (`MANUAL_IMPORT`, `OFFICIAL_API`, or `DEMO`).
